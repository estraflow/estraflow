/** AI agent routes: tool catalogue (with an in-process MCP server), test chat runs and memory status. No Temporal. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import * as db from '@estraflow/backend';
import type { AgentToolInfo, WorkflowDoc } from '@estraflow/core';
import { authenticate, HttpError } from '../../src/context.js';
import agentRoutes, { agentDeps } from '../../src/routes/agent.js';
import workflowRoutes from '../../src/routes/workflows.js';
import { signUp, cleanup, json, node, type TestUser } from '../ai/helpers.js';
import { startMcpServer } from '../../../worker/test/helpers/mcpServer.js';

let app: FastifyInstance, url: string, u: TestUser, mcp: Awaited<ReturnType<typeof startMcpServer>>;
const started: any[] = [];
const savedPrivate = process.env.ALLOW_PRIVATE_NETWORK, savedGraphiti = process.env.GRAPHITI_URL;
before(async () => {
  app = Fastify({ logger: false });
  await app.register(cookie);
  app.setErrorHandler((err: any, _req, reply) => {
    const code = err instanceof HttpError ? err.statusCode : err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (code >= 500) console.error(err);
    reply.code(code).send({ error: err.message, ...(err instanceof HttpError ? err.extra : {}) });
  });
  app.addHook('onRequest', async req => { await authenticate(req); });
  await db.migrateAuth(); await db.migrate();
  await app.register(agentRoutes); await app.register(workflowRoutes);
  await app.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(app.server.address() as any).port}`;
  u = await signUp('agent-test');
  mcp = await startMcpServer();
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  agentDeps.startRun = (async (ws: string, p: any) => { started.push({ ws, ...p }); return { id: `run_fake_${started.length}` }; }) as any;
});
after(async () => {
  await cleanup(u); await app.close(); await mcp.close(); await db.pool.end();
  if (savedPrivate === undefined) delete process.env.ALLOW_PRIVATE_NETWORK; else process.env.ALLOW_PRIVATE_NETWORK = savedPrivate;
  if (savedGraphiti === undefined) delete process.env.GRAPHITI_URL; else process.env.GRAPHITI_URL = savedGraphiti;
});
const call = (path: string, init: RequestInit = {}) => fetch(url + path, { ...init, headers: { cookie: u.cookie, 'content-type': 'application/json', ...(init.headers ?? {}) } });

const agentDoc = (mcpUrl: string): WorkflowDoc => ({
  nodes: [
    node('t', 'trigger.form', 'lead', { title: 'Contact', sample: '{"email":"priya@kaverifoods.example","name":"Priya"}' }),
    node('a', 'ai.agent', 'agent', { goal: 'Help {{lead.submission.name}}', tools: '["step:slack.post"]', mcpServers: JSON.stringify([{ name: 'orders', url: mcpUrl }]) }),
  ],
  edges: [{ id: 'e', from: 't', to: 'a', port: 'out' }],
});

test('GET /api/agent/tools lists actions, tables, workflows, MCP tools and memory', async () => {
  await db.createConnection(u.ws, 'slack', '#sales (simulated)', ['chat:write']);
  const sub = await db.createWorkflow(u.ws, 'Enrich lead', 'Looks up a company', { nodes: [node('t', 'trigger.api', 'input', { inputs: 'email' })], edges: [] });
  const wf = await db.createWorkflow(u.ws, 'Agent flow', '', agentDoc(mcp.url));
  let r = await call('/api/agent/tools');
  assert.equal(r.status, 200);
  let list: AgentToolInfo[] = await r.json();
  const by = Object.fromEntries(list.map(t => [t.id, t]));
  assert.equal(by['step:slack.post'].available, true);
  assert.equal(by['step:gmail.send'].available, false);
  assert.ok(by['step:tables.insert'] && by['step:web.read'] && by['memory:recall']);
  assert.equal(by[`workflow:${sub.id}`].label, 'Enrich lead');
  assert.ok(!Object.keys(by).some(k => k.startsWith('mcp:')), 'MCP tools only with a node');
  r = await call(`/api/agent/tools?workflowId=${wf.id}&nodeId=a`);
  list = await r.json();
  const ids = list.map(t => t.id);
  assert.ok(ids.includes('mcp:orders:*'));
  assert.equal(list.find(t => t.id === 'mcp:orders:lookup_order')!.writes, false);
  assert.equal(list.find(t => t.id === 'mcp:orders:refund_order')!.writes, true);
  assert.ok(!ids.includes(`workflow:${wf.id}`), 'an agent never calls its own workflow');
});

test('an unreachable MCP server shows a reason instead of failing the list', async () => {
  const wf = await db.createWorkflow(u.ws, 'Broken MCP', '', agentDoc('http://127.0.0.1:9/mcp'));
  const list: AgentToolInfo[] = await (await call(`/api/agent/tools?workflowId=${wf.id}&nodeId=a`)).json();
  const all = list.find(t => t.id === 'mcp:orders:*')!;
  assert.equal(all.available, false);
  assert.match(all.reason!, /Could not list tools/);
});

test('POST /api/agent/test starts a test run of just the agent step', async () => {
  const wf = await db.createWorkflow(u.ws, 'Agent test', '', agentDoc(mcp.url));
  const r = await call('/api/agent/test', { method: 'POST', body: JSON.stringify({ workflowId: wf.id, nodeId: 'a', message: 'Do you ship to Pune?', config: { goal: 'Answer {{lead.message}}' } }) });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.match(body.runId, /^run_fake_/);
  assert.match(body.sessionId, /^test-/);
  const p = started.at(-1);
  assert.equal(p.mode, 'test');
  assert.equal(p.source, 'Agent test chat');
  assert.deepEqual(p.doc.nodes.map((n: any) => [n.type, n.key]), [['trigger.chat', 'lead'], ['ai.agent', 'agent']]);
  assert.equal(p.doc.nodes[1].config.goal, 'Answer {{lead.message}}', 'the draft config from the editor wins');
  assert.equal(p.triggerOutput.message, 'Do you ship to Pune?');
  assert.equal(p.triggerOutput.submission.email, 'priya@kaverifoods.example', 'sample trigger data is kept');
  const again = await (await call('/api/agent/test', { method: 'POST', body: JSON.stringify({ workflowId: wf.id, nodeId: 'a', message: 'And Delhi?', sessionId: body.sessionId }) })).json();
  assert.equal(again.sessionId, body.sessionId);

  assert.equal((await call('/api/agent/test', { method: 'POST', body: JSON.stringify({ workflowId: wf.id, nodeId: 't', message: 'x' }) })).status, 400);
  assert.equal((await call('/api/agent/test', { method: 'POST', body: JSON.stringify({ workflowId: wf.id, nodeId: 'nope', message: 'x' }) })).status, 404);
  assert.equal((await call('/api/agent/test', { method: 'POST', body: JSON.stringify({ workflowId: wf.id, nodeId: 'a' }) })).status, 400);
});

test('GET /api/agent/memory/status says which backend is used and what Graphiti needs', async () => {
  delete process.env.GRAPHITI_URL;
  const s = await json(await call('/api/agent/memory/status'));
  assert.equal(s.backend, 'postgres');
  assert.equal(s.healthy, true);
  assert.ok(s.missing.some((m: string) => m.startsWith('GRAPHITI_URL')));
  assert.equal((await fetch(url + '/api/agent/memory/status')).status, 401);
});

test('settings: model names and "Any other AI" (key write-only), and GET /api/models', async () => {
  let models = await json(await call('/api/models'));
  const other = models.find((m: any) => m.id === 'Any other AI (from Settings)');
  assert.equal(other.provider, 'compatible'); assert.equal(other.live, false); assert.match(other.reason, /server address/);
  assert.ok(models.some((m: any) => m.id === 'claude-opus-5-5' && m.provider === 'anthropic'));
  assert.equal(models.find((m: any) => m.provider === 'openai').live, false);

  let r = await call('/api/settings', { method: 'PUT', body: JSON.stringify({ compatibleBaseUrl: 'ftp://nope' }) });
  assert.equal(r.status, 400);
  r = await call('/api/settings', { method: 'PUT', body: JSON.stringify({ compatibleBaseUrl: 'https://api.mistral.ai/v1', compatibleModel: 'mistral-large-latest', compatibleKey: 'mk-test-not-real-1234', openaiModel: 'gpt-5.2-mini', openaiKey: 'sk-test-not-real' }) });
  assert.equal(r.status, 200);
  const s = await r.json();
  assert.equal(s.compatibleBaseUrl, 'https://api.mistral.ai/v1'); assert.equal(s.compatibleModel, 'mistral-large-latest');
  assert.equal(s.hasCompatibleKey, true); assert.equal(s.compatibleKeyHint, '••••1234'); assert.equal(s.openaiModel, 'gpt-5.2-mini');
  assert.ok(!JSON.stringify(s).includes('mk-test-not-real'), 'keys are never sent back');
  models = await json(await call('/api/models'));
  assert.deepEqual(models.find((m: any) => m.provider === 'compatible'), { id: 'Any other AI (from Settings)', label: 'Any other AI (from Settings)', provider: 'compatible', live: true, model: 'mistral-large-latest' });
  assert.equal(models.find((m: any) => m.provider === 'openai').model, 'gpt-5.2-mini');
  assert.equal(models.find((m: any) => m.provider === 'openai').live, true);
  r = await call('/api/settings', { method: 'PUT', body: JSON.stringify({ compatibleBaseUrl: '', compatibleKey: '' }) });
  const cleared = await r.json();
  assert.equal(cleared.compatibleBaseUrl, ''); assert.equal(cleared.hasCompatibleKey, false);
});
