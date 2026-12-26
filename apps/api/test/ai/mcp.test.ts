import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as db from '@estraflow/backend';
import { startApp, signUp, cleanup, engine, apiDoc, node, json, type TestUser } from './helpers.js';

let app: Awaited<ReturnType<typeof startApp>>, u: TestUser, runToken: string, buildToken: string;
let translateId: string, notifyId: string, hiddenId: string;

async function connect(token: string) {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}
const textOf = (r: any) => r.content.map((c: any) => c.text).join('');
const jsonOf = (r: any) => JSON.parse(textOf(r));

before(async () => {
  engine.install();
  app = await startApp();
  u = await signUp('mcp');
  runToken = (await db.createApiToken(u.ws, 'Test run', ['run'], u.email)).token;
  buildToken = (await db.createApiToken(u.ws, 'Test build', ['run', 'build'], u.email)).token;
  translateId = (await db.createWorkflow(u.ws, 'Translate text', 'Translates text into another language.', apiDoc(), { enabled: true, allowBuild: false, confirm: true })).id;
  const slack = await db.createConnection(u.ws, 'slack', '#team (test)', ['chat:write']);
  notifyId = (await db.createWorkflow(u.ws, 'Notify team', 'Posts a note to Slack.', apiDoc([node('n3', 'slack.post', 'post', { channel: '#team', message: '{{answer.text}}', connection: slack.id })], [{ id: 'e2', from: 'n2', to: 'n3', port: 'out' }]), { enabled: true, allowBuild: false, confirm: true })).id;
  hiddenId = (await db.createWorkflow(u.ws, 'Private flow', '', apiDoc(), { enabled: false, allowBuild: false, confirm: true })).id;
});
after(async () => { await cleanup(u); await app.app.close(); await db.pool.end(); });

test('no token: 401 with WWW-Authenticate pointing to the resource metadata', async () => {
  const r = await fetch(`${app.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate') ?? '', /^Bearer resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/mcp"/);
  const bad = await fetch(`${app.url}/mcp`, { method: 'POST', headers: { authorization: 'Bearer ef_nope', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(bad.status, 401);
  assert.match(bad.headers.get('www-authenticate') ?? '', /error="invalid_token"/);
  const get = await fetch(`${app.url}/mcp`, { headers: { authorization: `Bearer ${runToken}` } });
  assert.equal(get.status, 405);
});

test('run scope lists one tool per AI-enabled workflow, with inputs from the trigger', async () => {
  const c = await connect(runToken);
  const { tools } = await c.listTools();
  const names = tools.map(t => t.name);
  assert.ok(names.includes('translate_text'));
  assert.ok(names.includes('notify_team'));
  assert.ok(!names.includes('private_flow'), 'disabled workflows are hidden');
  for (const g of ['list_workflows', 'get_run', 'list_runs', 'approve_step', 'reject_step']) assert.ok(names.includes(g), g);
  assert.ok(!names.includes('create_workflow'), 'no build tools without build scope');
  const t = tools.find(x => x.name === 'translate_text')!;
  assert.deepEqual(Object.keys((t.inputSchema as any).properties).sort(), ['language', 'text']);
  assert.match(t.description!, /Translates text/);
  assert.match(t.description!, /Not published yet/);
  const n = tools.find(x => x.name === 'notify_team')!;
  assert.match(n.description!, /Sends or changes data in: Slack/);
  assert.ok((n.inputSchema as any).properties.confirmed);
  await c.close();
});

test('calling a workflow tool runs the draft as a test and returns the result', async () => {
  engine.behaviour = 'success';
  const c = await connect(runToken);
  const r = await c.callTool({ name: 'translate_text', arguments: { text: 'Namaste', language: 'English' } });
  assert.ok(!r.isError, textOf(r));
  const out = jsonOf(r);
  assert.equal(out.status, 'success');
  assert.equal(out.mode, 'test');
  assert.equal(out.lastStep.key, 'answer');
  assert.equal(out.lastStep.output.got.text, 'Namaste');
  const started = engine.started.at(-1);
  assert.equal(started.mode, 'test');
  assert.match(started.source, /^MCP: Test run/);
  // get_run and list_runs see it
  const g = jsonOf(await c.callTool({ name: 'get_run', arguments: { runId: out.runId } }));
  assert.equal(g.runId, out.runId);
  const l = jsonOf(await c.callTool({ name: 'list_runs', arguments: { limit: 5 } }));
  assert.ok(l.some((x: any) => x.runId === out.runId));
  await c.close();
});

test('live workflows run their published version', async () => {
  await db.publishWorkflow(u.ws, translateId, u.email);
  await db.updateWorkflow(u.ws, translateId, { doc: apiDoc([node('n9', 'code', 'extra', { code: 'return 1' })], []) });
  const c = await connect(runToken);
  const out = jsonOf(await c.callTool({ name: 'translate_text', arguments: { text: 'Hola' } }));
  assert.equal(out.mode, 'live');
  assert.equal(engine.started.at(-1).doc.nodes.length, 2, 'the live version, not the changed draft');
  await c.close();
});

test('confirmation gate: writes need confirmed: true', async () => {
  const c = await connect(runToken);
  const before = engine.started.length;
  const ask = jsonOf(await c.callTool({ name: 'notify_team', arguments: { text: 'Lunch at 1' } }));
  assert.equal(ask.needs_confirmation, true);
  assert.match(ask.message, /Ask the user to confirm/);
  assert.equal(engine.started.length, before, 'nothing ran');
  const ok = jsonOf(await c.callTool({ name: 'notify_team', arguments: { text: 'Lunch at 1', confirmed: true } }));
  assert.equal(ok.status, 'success');
  assert.equal(engine.started.at(-1).triggerOutput.confirmed, undefined, 'confirmed is not passed to the workflow');
  await c.close();
});

test('approvals: waiting runs explain how to approve; approve_step signals the run', async () => {
  engine.behaviour = 'waiting';
  const c = await connect(runToken);
  const out = jsonOf(await c.callTool({ name: 'translate_text', arguments: { text: 'x' } }));
  assert.equal(out.status, 'waiting');
  assert.match(out.waitingFor.how, /approve_step/);
  const a = jsonOf(await c.callTool({ name: 'approve_step', arguments: { runId: out.runId } }));
  assert.equal(a.ok, true);
  assert.equal(engine.signals.at(-1).approved, true);
  assert.match(engine.signals.at(-1).by, /MCP/);
  engine.behaviour = 'success';
  await c.close();
});

test('runs of workflows not available to AI are hidden', async () => {
  const run = await db.createRun(u.ws, { workflowId: hiddenId, version: 1, mode: 'test', source: 'Canvas', triggerOutput: {} });
  const c = await connect(runToken);
  const r = await c.callTool({ name: 'get_run', arguments: { runId: run.id } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /not found/);
  await c.close();
});

test('build tools: create_workflow validates and returns missing connections with connect links', async () => {
  const c = await connect(buildToken);
  const names = (await c.listTools()).tools.map(t => t.name);
  for (const g of ['list_connectors', 'list_connections', 'create_workflow', 'update_workflow', 'test_run', 'publish_workflow']) assert.ok(names.includes(g), g);
  const cat = jsonOf(await c.callTool({ name: 'list_connectors', arguments: {} }));
  assert.ok(cat.steps.some((s: any) => s.type === 'whatsapp.send'));
  assert.equal(cat.apps.find((a: any) => a.app === 'slack').connected, true);

  const bad = await c.callTool({ name: 'create_workflow', arguments: { name: 'Broken', doc: { nodes: [{ type: 'nope.step' }], edges: [] } } });
  assert.equal(bad.isError, true);
  assert.match(textOf(bad), /unknown type/);

  const created = jsonOf(await c.callTool({ name: 'create_workflow', arguments: { name: 'Meeting reminders', description: 'Reminds clients on WhatsApp.', doc: {
    nodes: [{ type: 'trigger.schedule', key: 'trigger' }, { type: 'calendar.events', key: 'meetings' }, { type: 'whatsapp.send', key: 'remind', config: { to: '+91 90000 00000', message: 'See you tomorrow' } }],
    edges: [{ from: 'trigger', to: 'meetings' }, { from: 'meetings', to: 'remind' }],
  } } }));
  assert.ok(created.workflowId);
  const apps = created.missing_connections.map((m: any) => m.app).sort();
  assert.deepEqual(apps, ['google', 'whatsapp']);
  assert.match(created.missing_connections[0].connect_url, /\/#\/connections\?connect=(google|whatsapp)$/);
  assert.match(created.link, /\/#\/w\//);
  const wf = (await db.getWorkflow(u.ws, created.workflowId))!;
  assert.equal(wf.status, 'draft');
  assert.deepEqual(wf.ai, { enabled: false, allowBuild: true, confirm: true });
  assert.ok(wf.doc.nodes[1].x > wf.doc.nodes[0].x, 'laid out left to right');

  const tr = jsonOf(await c.callTool({ name: 'test_run', arguments: { workflowId: created.workflowId } }));
  assert.equal(tr.ran, false);
  assert.equal(tr.missing_connections.length, 2);

  const pub = jsonOf(await c.callTool({ name: 'publish_workflow', arguments: { workflowId: created.workflowId } }));
  assert.equal(pub.published, false);
  assert.match(pub.link, /publish=1/);
  assert.equal((await db.getWorkflow(u.ws, created.workflowId))!.status, 'draft', 'never publishes');

  const up = jsonOf(await c.callTool({ name: 'update_workflow', arguments: { workflowId: created.workflowId, name: 'Client reminders' } }));
  assert.equal(up.name, 'Client reminders');
  const denied = await c.callTool({ name: 'update_workflow', arguments: { workflowId: translateId, name: 'Hacked' } });
  assert.equal(denied.isError, true);
  assert.match(textOf(denied), /does not allow AI/);
  await c.close();
});

test('test_run on a buildable draft with everything connected runs it', async () => {
  const c = await connect(buildToken);
  const created = jsonOf(await c.callTool({ name: 'create_workflow', arguments: { name: 'Echo', doc: {
    nodes: [{ id: 'a', type: 'trigger.api', config: { inputs: 'text' } }, { id: 'b', type: 'ai.prompt', config: { prompt: 'Echo {{input.text}}' } }], edges: [{ from: 'a', to: 'b' }],
  } } }));
  assert.deepEqual(created.missing_connections, []);
  const r = jsonOf(await c.callTool({ name: 'test_run', arguments: { workflowId: created.workflowId, input: { text: 'ping' } } }));
  assert.equal(r.status, 'success');
  assert.deepEqual(r.inputs, ['text']);
  await c.close();
});

test('every MCP tool call is audited', async () => {
  const rows = (await db.q(`select target, detail from audit_log where workspace_id=$1 and action='mcp.call'`, [u.ws])).rows;
  const tools = new Set(rows.map(r => r.target));
  for (const t of ['translate_text', 'notify_team', 'get_run', 'create_workflow', 'publish_workflow']) assert.ok(tools.has(t), t);
  assert.ok(rows.some(r => r.detail.ok === false), 'failures are logged too');
});

test('GET /api/mcp/info lists tools for the session user', async () => {
  const r = await fetch(`${app.url}/api/mcp/info`, { headers: { cookie: u.cookie } });
  assert.equal(r.status, 200);
  const b = await json(r);
  assert.match(b.url, /\/mcp$/);
  assert.equal(b.oauth, true);
  assert.equal(b.tools.find((t: any) => t.name === 'private_flow').enabled, false);
  assert.equal(b.tools.find((t: any) => t.name === 'translate_text').enabled, true);
  const tok = await fetch(`${app.url}/api/mcp/info`, { headers: { authorization: `Bearer ${runToken}` } });
  assert.equal(tok.status, 400);
});
