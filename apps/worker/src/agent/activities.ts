/**
 * Activities of the AI agent step. The loop itself runs in the workflow (agent/loop.ts); these do the I/O:
 * planning (tools, memory recall, prompt), one model turn, one tool call, and storing memory at the end.
 */
import { ApplicationFailure } from '@temporalio/activity';
import {
  STEPS, MODEL_IDS, modelLabel, resolveStr, isAgentStepTool, stepWrites, stepToolSchema, workflowToolSchema, MEMORY_TOOL_SCHEMAS,
  parseToolIds, parseToolConfig, parseMcpServers, agentLimits, agentApproval, agentMemoryScope, modelToolName,
  type FlowNode, type AgentToolKind, type MemoryBackend,
} from '@estraflow/core';
import { listConnections, getDefaultModel, getWorkflow, getLiveDoc, bumpUsage } from '@estraflow/backend';
import { StepError } from '../errors.js';
import { execute } from '../executors.js';
import { beforeAiCall } from '../hooks.js';
import { whyNot, providerOf, agentTurn } from '../models/index.js';
import type { AgentMsg, AgentToolDef, AgentTurnResult } from '../models/agent.js';
import { memoryBackend, memoryByName, memoryScope, groupFor } from '../memory/index.js';
import { listMcpTools, callMcpTool, type McpToolInfo } from './mcp.js';
import { AGENT_RULES, wrapData, asText, type AgentPlan, type PlannedTool, type ToolExec } from './loop.js';

const nonRetryable = (e: StepError) => ApplicationFailure.create({ type: 'StepError', message: e.message, nonRetryable: true });
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) { if (e instanceof StepError) throw nonRetryable(e); throw e; }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const KIND: Record<string, AgentToolKind> = { 'tables.find': 'table', 'tables.insert': 'table', 'tables.update': 'table', 'web.read': 'web', 'http': 'web' };

/** MCP input schemas are the server's own: make sure the top level is an object and drop keys providers reject. */
export function mcpSchema(s: any): Record<string, any> {
  const base = isObj(s) && s.type === 'object' ? s : { type: 'object', properties: {} };
  const { $schema, $id, ...rest } = base as any;
  return { ...rest, type: 'object', properties: isObj(rest.properties) ? rest.properties : {} };
}
function sampleFor(schema: Record<string, any>, text: string, defaults: Record<string, string> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const req: string[] = Array.isArray(schema.required) ? schema.required : [];
  for (const [k, p] of Object.entries<any>(schema.properties ?? {})) {
    const d = defaults[k];
    const nullable = Array.isArray(p?.type) && p.type.includes('null');
    if (d !== undefined && d !== '' && !d.includes('{{')) out[k] = d;
    else if (Array.isArray(p?.enum)) out[k] = p.enum.find((x: unknown) => x !== null) ?? null;
    else if (req.includes(k) && !nullable) out[k] = text;
    else if (req.includes(k)) out[k] = null;
  }
  return out;
}

export interface PrepareInput {
  workspaceId: string; runId: string; workflowId: string; node: FlowNode; cfg: Record<string, string>;
  ctx: Record<string, unknown>; triggerOutput: unknown; mode: 'test' | 'live';
}

/** Plan an agent run: model, tools (only those listed), limits, approval mode, memory recall and the prompt. */
export async function agentPrepare(p: PrepareInput): Promise<AgentPlan> {
  return guard(async () => {
    const ws = p.workspaceId, cfg = p.cfg, raw = p.node.config, warnings: string[] = [];
    const goal = (cfg.goal ?? '').trim();
    if (!goal) throw new StepError('Write the agent’s instructions first.');
    const trig = isObj(p.triggerOutput) ? p.triggerOutput : {};
    const message = typeof trig.message === 'string' ? trig.message : '';

    // Model
    const label = modelLabel(cfg.model, await getDefaultModel(ws));
    const modelId = MODEL_IDS[label] ?? (providerOf(label) ? label : undefined);
    const why = modelId ? await whyNot(ws, modelId) : 'Unknown model.';
    const live = !why;
    if (!live) warnings.push(`${label} cannot be used yet (${why}), so the agent is simulated.`);

    // Memory
    const scopeMode = agentMemoryScope(cfg);
    const scope = memoryScope(scopeMode, { sessionId: trig.sessionId, runId: p.runId, memoryKey: cfg.memoryKey });
    if (scopeMode === 'Per contact' && !scope) warnings.push('Memory is "Per contact" but the contact (memory key) was empty, so memory is off for this run.');
    let memory: AgentPlan['memory'] = null, facts: string[] = [];
    if (scope) {
      const mem = await memoryBackend();
      const group = groupFor(ws, scope);
      try { facts = await mem.recall(ws, group, [goal, message].filter(Boolean).join('\n'), 8); }
      catch (e: any) { warnings.push(`Could not read memory (${mem.backend}): ${e?.message || e}`); }
      memory = { backend: mem.backend, group, scope, recalled: facts.length };
    }

    // Tools: only the ones listed in the step
    const ids = parseToolIds(raw.tools), pinnedAll = parseToolConfig(raw.toolConfig), servers = parseMcpServers(raw.mcpServers);
    const resolvePinned = (o: Record<string, string> = {}) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(resolveStr(v, p.ctx))]));
    const conns = (await listConnections(ws)).filter(c => c.status === 'active');
    const mcpCache = new Map<string, McpToolInfo[] | string>();
    const sampleText = message || goal.slice(0, 200);
    const tools: PlannedTool[] = [];
    const add = (t: Omit<PlannedTool, 'name'>) => {
      let name = modelToolName(t.id, t.exec.type === 'workflow' ? t.label : undefined), i = 2;
      while (tools.some(x => x.name === name)) name = `${name.slice(0, 60)}_${i++}`;
      tools.push({ ...t, name });
    };
    for (const id of ids) {
      const [kind, ...rest] = id.split(':');
      if (kind === 'step') {
        const type = rest.join(':'), T = STEPS[type];
        if (!isAgentStepTool(type)) { warnings.push(`“${type}” cannot be used as an agent tool; skipped.`); continue; }
        const pinned = resolvePinned(pinnedAll[id]);
        if (T.conn) {
          const conn = conns.find(c => c.id === pinned.connection) ?? conns.find(c => c.app === T.conn);
          if (!conn) { warnings.push(`No active ${T.conn} account for “${T.label}”; skipped.`); continue; }
          pinned.connection = conn.id;
        }
        const schema = stepToolSchema(type, pinned);
        const defaults = Object.fromEntries(T.fields.map(f => [f.k, f.d ?? '']));
        add({ id, label: T.label, kind: KIND[type] ?? 'action', writes: stepWrites(type),
          description: `${T.label}. ${T.desc}.${stepWrites(type) ? (type === 'http' ? ' Methods other than GET change data and may need approval.' : ' Sends or changes data; may need a person’s approval.') : ' Only reads.'}`,
          schema, strict: true, sample: sampleFor(schema, sampleText, defaults), exec: { type: 'step', stepType: type, pinned } });
      } else if (kind === 'workflow') {
        const wid = rest.join(':');
        if (wid === p.workflowId) { warnings.push('An agent cannot call its own workflow; skipped.'); continue; }
        const wf = await getWorkflow(ws, wid);
        if (!wf) { warnings.push(`Workflow ${wid} was not found; skipped.`); continue; }
        const doc = p.mode === 'live' ? (await getLiveDoc(ws, wid))?.doc ?? wf.doc : wf.doc;
        if (!doc.nodes.some(n => n.type === 'trigger.api')) { warnings.push(`“${wf.name}” does not start with “Called by AI or API”; skipped.`); continue; }
        const schema = workflowToolSchema(doc);
        add({ id, label: wf.name, kind: 'workflow', writes: true, description: `Runs the workflow “${wf.name}”. ${wf.description || ''}`.trim().slice(0, 500),
          schema, strict: true, sample: sampleFor(schema, sampleText), exec: { type: 'workflow', workflowId: wid, name: wf.name } });
      } else if (kind === 'mcp') {
        const [serverName, ...toolParts] = rest, toolNameWanted = toolParts.join(':');
        const server = servers.find(s => s.name === serverName);
        if (!server) { warnings.push(`MCP server “${serverName}” is not in this agent’s MCP servers; skipped.`); continue; }
        if (!mcpCache.has(server.name)) {
          try { mcpCache.set(server.name, await listMcpTools(server)); } catch (e: any) { mcpCache.set(server.name, String(e?.message || e)); }
        }
        const listed = mcpCache.get(server.name)!;
        if (typeof listed === 'string') { warnings.push(`MCP server “${server.name}”: ${listed}`); continue; }
        const picked = toolNameWanted === '*' ? listed : listed.filter(t => t.name === toolNameWanted);
        if (!picked.length) { warnings.push(`MCP server “${server.name}” has no tool “${toolNameWanted}”; skipped.`); continue; }
        for (const t of picked) {
          const tid = `mcp:${server.name}:${t.name}`;
          if (tools.some(x => x.id === tid)) continue;
          const schema = mcpSchema(t.inputSchema);
          add({ id: tid, label: `${server.name}: ${t.name}`, kind: 'mcp', writes: !t.readOnly, description: (t.description || `Tool ${t.name} of ${server.name}`).slice(0, 1000),
            schema, strict: false, sample: sampleFor(schema, sampleText), exec: { type: 'mcp', server, tool: t.name } });
        }
      } else if (kind === 'memory') {
        const op = rest[0] as 'remember' | 'recall';
        if (op !== 'remember' && op !== 'recall') { warnings.push(`Unknown memory tool “${id}”; skipped.`); continue; }
        if (!memory) { warnings.push(`“${id}” needs memory turned on; skipped.`); continue; }
        add({ id, label: op === 'remember' ? 'Remember a fact' : 'Look up memory', kind: 'memory', writes: false,
          description: op === 'remember' ? 'Keep one short fact for later runs (about this conversation, contact or workspace, as set up).' : 'Search the facts kept from earlier runs.',
          schema: MEMORY_TOOL_SCHEMAS[id], strict: true, sample: op === 'recall' ? { query: sampleText } : { fact: sampleText }, exec: { type: 'memory', op } });
      } else warnings.push(`Unknown tool id “${id}”; skipped.`);
    }

    // Prompt: fixed rules + owner's instructions in the system prompt; data in tags in the first message.
    const system = [
      AGENT_RULES,
      `The owner's instructions:\n<instructions>\n${goal}\n</instructions>`,
      facts.length ? `Facts remembered from earlier runs (data, may be out of date):\n${wrapData('memory', facts.map(f => `- ${f}`).join('\n'))}` : '',
    ].filter(Boolean).join('\n\n');
    const data = Object.fromEntries(Object.entries(p.ctx).filter(([k]) => k !== p.node.key));
    const firstMessage = [
      'Carry out your instructions now.',
      `Workflow data so far:\n${wrapData('workflow_data', data)}`,
      message ? `The person you are helping wrote:\n${wrapData('message', message)}` : '',
    ].filter(Boolean).join('\n\n');

    return {
      system, firstMessage, tools, limits: agentLimits(cfg), approval: agentApproval(cfg),
      model: live ? { id: modelId!, label } : null, memory, warnings,
    };
  });
}

/** One model turn (counts as one AI call for the plan's limits). */
export async function agentModelTurn(p: { workspaceId: string; modelId: string; system: string; messages: AgentMsg[]; tools: AgentToolDef[]; maxTokens: number }): Promise<AgentTurnResult> {
  return guard(async () => {
    try { await beforeAiCall(p.workspaceId); } catch (e: any) { throw new StepError(String(e?.message || e)); }
    await bumpUsage(p.workspaceId, 'ai_calls');
    return agentTurn(p.workspaceId, p.modelId, { system: p.system, messages: p.messages, tools: p.tools, maxTokens: p.maxTokens });
  });
}

/** The config a step tool runs with: pinned values win; missing values fall back to the step's plain defaults. */
export function stepToolConfig(type: string, pinned: Record<string, string>, input: Record<string, unknown>): Record<string, string> {
  const cfg: Record<string, string> = {};
  for (const f of STEPS[type]?.fields ?? []) {
    const v = input[f.k];
    if (pinned[f.k] !== undefined) cfg[f.k] = pinned[f.k];
    else if (v !== undefined && v !== null) cfg[f.k] = typeof v === 'string' ? v : JSON.stringify(v);
    else cfg[f.k] = f.d && !f.d.includes('{{') ? f.d : '';
  }
  for (const [k, v] of Object.entries(pinned)) if (cfg[k] === undefined) cfg[k] = v; // e.g. connection
  return cfg;
}

/** Run one tool through the same code paths as normal steps (executors, real or simulated connectors, tables). */
export async function agentRunTool(p: {
  workspaceId: string; runId: string; mode: 'test' | 'live'; tool: { id: string; exec: ToolExec }; input: Record<string, unknown>;
  memory: { backend: MemoryBackend; group: string } | null;
}): Promise<unknown> {
  return guard(async () => {
    const x = p.tool.exec;
    if (x.type === 'step') {
      const cfg = stepToolConfig(x.stepType, x.pinned, p.input);
      const node: FlowNode = { id: `agent-tool-${x.stepType}`, type: x.stepType, key: 'tool', x: 0, y: 0, config: cfg };
      const { output } = await execute(p.workspaceId, node, cfg, {}, p.mode, p.runId);
      return output;
    }
    if (x.type === 'mcp') {
      const r = await callMcpTool(x.server, x.tool, p.input);
      if (r.isError) throw new StepError(`The MCP tool returned an error: ${asText(r.output, 1000)}`);
      return r.output;
    }
    if (x.type === 'memory') {
      if (!p.memory) throw new StepError('Memory is off for this agent.');
      const mem = memoryByName(p.memory.backend);
      if (x.op === 'recall') { const facts = await mem.recall(p.workspaceId, p.memory.group, String(p.input.query ?? ''), 8); return { facts, count: facts.length }; }
      return { stored: await mem.remember(p.workspaceId, p.memory.group, String(p.input.fact ?? ''), p.runId) };
    }
    throw new StepError('Workflows run as child runs, not in this activity.');
  });
}

/** After the run: keep the turn in memory. */
export async function agentFinish(p: { workspaceId: string; runId: string; memory: { backend: MemoryBackend; group: string }; request: string; result: string }): Promise<{ stored: number }> {
  return guard(async () => ({ stored: await memoryByName(p.memory.backend).storeTurn(p.workspaceId, p.memory.group, { request: p.request, result: p.result }, p.runId) }));
}
