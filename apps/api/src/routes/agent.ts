/**
 * AI agent step: the tool catalogue, the test chat and memory status. Contract in packages/core/src/agent.ts.
 *  GET  /api/agent/tools?workflowId&nodeId -> AgentToolInfo[]
 *  POST /api/agent/test  {workflowId, nodeId, message, sessionId?, config?} -> { runId, sessionId }
 *  GET  /api/agent/memory/status -> { backend, healthy, missing? }
 *  GET  /api/models -> ModelInfo[]   every model choice and whether this workspace can use it now
 */
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import * as db from '@estraflow/backend';
import { AgentTestBody, agentToolCatalogue, parseMcpServers, triggerOf, STEPS, MODEL_IDS, MODEL_PROVIDER_LABELS, type CatalogueInput, type WorkflowDoc, type ModelInfo } from '@estraflow/core';
import { need, parseBody, HttpError } from '../context.js';
import { startRun } from '../runs.js';
import { audit } from './_shared.js';
// Shared with the worker (no worker-only dependencies): memory status and the MCP client with the private-network guard.
import { memoryStatus } from '../../../worker/src/memory/status.js';
import { listMcpTools } from '../../../worker/src/agent/mcp.js';

/** Swappable in tests. */
export const agentDeps = { startRun, listMcpTools };

const withTimeout = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} did not answer within ${ms / 1000} seconds`)), ms))]);

export default async function routes(app: FastifyInstance) {
  app.get<{ Querystring: { workflowId?: string; nodeId?: string } }>('/api/agent/tools', async req => {
    const c = need(req), ws = c.workspaceId;
    const [connections, workflows] = await Promise.all([db.listConnections(ws), db.listWorkflows(ws)]);
    const input: CatalogueInput = { connections, workflows, selfWorkflowId: req.query.workflowId };
    if (req.query.workflowId && req.query.nodeId) {
      const wf = workflows.find(w => w.id === req.query.workflowId);
      const node = wf?.doc.nodes.find(n => n.id === req.query.nodeId);
      const servers = parseMcpServers(node?.config.mcpServers);
      input.mcp = await Promise.all(servers.map(async s => {
        try { return { server: s.name, tools: (await withTimeout(agentDeps.listMcpTools(s), 10_000, `The MCP server “${s.name}”`)).map(t => ({ name: t.name, description: t.description, readOnly: t.readOnly })) }; }
        catch (e: any) { return { server: s.name, tools: [], error: `Could not list tools: ${String(e?.message || e).slice(0, 200)}` }; }
      }));
    }
    return agentToolCatalogue(input);
  });

  app.post('/api/agent/test', async req => {
    const c = need(req, 'editor'); const b = parseBody(AgentTestBody, req.body);
    const wf = await db.getWorkflow(c.workspaceId, b.workflowId); if (!wf) throw new HttpError(404, 'Workflow not found');
    const node = wf.doc.nodes.find(n => n.id === b.nodeId);
    if (!node) throw new HttpError(404, 'Step not found in this workflow');
    if (node.type !== 'ai.agent') throw new HttpError(400, `“${STEPS[node.type]?.label ?? node.type}” is not an AI agent step`);
    const config = { ...node.config, ...(b.config ?? {}) };
    if (!(config.goal ?? '').trim()) throw new HttpError(400, 'Write the agent’s instructions first');
    // Just this agent step, after a chat-style trigger that keeps the real trigger's key so {{key.…}} still resolves.
    const trig = triggerOf(wf.doc);
    const sessionId = b.sessionId || `test-${randomBytes(6).toString('hex')}`;
    const sample = db.sampleTriggerOutput(wf.doc);
    const triggerOutput = { ...(sample && typeof sample === 'object' && !Array.isArray(sample) ? sample as object : {}), message: b.message, sessionId, receivedAt: new Date().toISOString() };
    const agentNode = { ...node, config, x: 300, y: 0 };
    const doc: WorkflowDoc = {
      nodes: [{ id: 'agent-test-trigger', type: 'trigger.chat', key: trig?.key ?? 'trigger', x: 0, y: 0, config: {} }, agentNode],
      edges: [{ id: 'agent-test-edge', from: 'agent-test-trigger', to: agentNode.id, port: 'out' }],
    };
    const run = await agentDeps.startRun(c.workspaceId, { workflowId: wf.id, version: wf.version, doc, mode: 'test', source: 'Agent test chat', triggerOutput });
    await audit(c, 'agent.test', wf.id, { nodeId: node.id, runId: run.id });
    return { runId: run.id, sessionId };
  });

  app.get('/api/models', async req => {
    const ws = need(req).workspaceId;
    const secret = async (name: string) => { try { return !!(await db.getSecretSetting(ws, name)); } catch { return false; } };
    const str = async (k: string) => ((await db.getSetting<string>(ws, k)) ?? '').toString().trim();
    const claude = !!(await db.getAnthropicKey(ws).catch(() => null));
    const out: ModelInfo[] = Object.entries(MODEL_IDS).map(([label, id]) => ({ id, label, provider: 'anthropic', live: claude, ...(claude ? {} : { reason: 'Add a Claude key in Settings.' }) }));
    for (const [label, provider] of Object.entries(MODEL_PROVIDER_LABELS)) {
      if (provider === 'compatible') {
        const url = await str('compatible_base_url'), model = await str('compatible_model');
        const live = !!url && !!model;
        out.push({ id: label, label, provider, live, ...(model ? { model } : {}), ...(live ? {} : { reason: 'Add the server address and model name for "Any other AI" in Settings.' }) });
      } else {
        const live = await secret(provider);
        const model = (await str(`${provider}_model`)) || (provider === 'openai' ? process.env.OPENAI_MODEL || 'gpt-5.2' : process.env.GEMINI_MODEL || 'gemini-flash-latest');
        out.push({ id: label, label, provider, live, model, ...(live ? {} : { reason: `Add your ${provider === 'openai' ? 'OpenAI' : 'Google Gemini'} key in Settings.` }) });
      }
    }
    return out;
  });

  app.get('/api/agent/memory/status', async req => {
    need(req);
    return memoryStatus(async () => { try { await db.pool.query('select 1'); return true; } catch { return false; } });
  });
}
