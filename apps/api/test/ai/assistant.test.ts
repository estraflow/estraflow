import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '@estraflow/backend';
import { startApp, signUp, cleanup, engine, apiDoc, json, type TestUser } from './helpers.js';
import { normalizeDoc, missingConnections, layout } from '../../src/ai/validate.js';
import { simulatedBuild, simulatedFix, assistantDeps, type Draft } from '../../src/ai/assistant.js';
import { catalogueText } from '../../src/ai/catalogue.js';

let app: Awaited<ReturnType<typeof startApp>>, u: TestUser;
const realClient = assistantDeps.client;
before(async () => { delete process.env.ANTHROPIC_API_KEY; engine.install(); app = await startApp(); u = await signUp('assist'); });
after(async () => { assistantDeps.client = realClient; await cleanup(u); await app.app.close(); await db.pool.end(); });
const post = (path: string, body: unknown) => fetch(`${app.url}${path}`, { method: 'POST', headers: { cookie: u.cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });

// ---------- validation ----------
test('normalizeDoc: unknown types, missing trigger and broken edges are errors', () => {
  const r = normalizeDoc({ nodes: [{ type: 'ai.prompt' }, { type: 'made.up' }], edges: [{ from: 'answer', to: 'ghost' }] });
  assert.ok(r.errors.some(e => /unknown type “made.up”/.test(e)));
  assert.ok(r.errors.some(e => /exactly one trigger/.test(e)));
  assert.ok(r.errors.some(e => /does not exist \(ghost\)/.test(e)));
  const two = normalizeDoc({ nodes: [{ type: 'trigger.api' }, { type: 'trigger.form' }], edges: [] });
  assert.ok(two.errors.some(e => /2 triggers/.test(e)));
  const into = normalizeDoc({ nodes: [{ type: 'trigger.api', key: 't' }, { type: 'code', key: 'c' }], edges: [{ from: 'c', to: 't' }] });
  assert.ok(into.errors.some(e => /goes into the trigger/.test(e)));
});

test('normalizeDoc: unique keys, defaults, ports, select values, left-to-right layout', () => {
  const r = normalizeDoc({
    nodes: [
      { type: 'trigger.form', key: 'lead' },
      { type: 'branch', key: 'check', config: { left: '{{lead.submission.company}}', op: 'is greater than', right: 5 } },
      { type: 'gmail.send', key: 'check', config: { to: 'a@b.example', subject: 's', body: 'b', bogus: 'x' } },
      { type: 'slack.post', key: 'Alert Team!', config: { channel: '#x', message: 'm' } },
      { type: 'ai.prompt', key: 'p', config: { model: 'GPT-99', prompt: 'hi' } },
    ],
    edges: [{ from: 'lead', to: 'check' }, { from: 'n2', to: 'n3', port: 'true' }, { from: 'n2', to: 'n4', port: 'false' }, { from: 'n4', to: 'p', port: 'weird' }],
  }, { relayout: true });
  assert.deepEqual(r.errors, []);
  const keys = r.doc.nodes.map(n => n.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(keys[2], 'check_2');
  assert.equal(keys[3], 'alert_team');
  assert.equal(r.doc.nodes[1].config.right, '5', 'values become strings');
  assert.equal(r.doc.nodes[0].config.title, 'Contact us', 'defaults filled');
  assert.equal(r.doc.nodes[2].config.connection, '', 'app steps get an empty connection');
  assert.equal(r.doc.nodes[2].config.bogus, undefined);
  assert.equal(r.doc.nodes[4].config.model, 'Default (from Settings)', 'invalid select value reset');
  assert.equal(r.doc.edges.find(e => e.from === 'n4')!.port, 'out', 'single-port steps fix the port');
  assert.ok(r.notes.some(n => /bogus/.test(n)));
  const x = Object.fromEntries(r.doc.nodes.map(n => [n.key, n.x]));
  assert.ok(x.lead < x.check && x.check < x.check_2 && x.check_2 === x.alert_team && x.alert_team < x.p);
  const bad = normalizeDoc({ nodes: [{ type: 'trigger.api' }, { type: 'branch', key: 'b', config: { left: '1' } }, { type: 'code' }], edges: [{ from: 'n1', to: 'b' }, { from: 'b', to: 'n3', port: 'maybe' }] });
  assert.ok(bad.errors.some(e => /ports true, false/.test(e)));
});

test('missingConnections lists each app once with a connect link', () => {
  const doc = normalizeDoc({ nodes: [{ type: 'trigger.api' }, { type: 'slack.post' }, { type: 'slack.post' }, { type: 'notion.create' }], edges: [{ from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' }, { from: 'n3', to: 'n4' }] }).doc;
  const m = missingConnections(doc, [{ id: 'c1', app: 'notion', account: 'x', scopes: [], status: 'active' }]);
  assert.equal(m.length, 1);
  assert.equal(m[0].app, 'slack');
  assert.deepEqual(m[0].steps, ['slack', 'slack_2']);
  assert.match(m[0].connect_url, /#\/connections\?connect=slack$/);
});

test('layout handles cycles and unconnected steps', () => {
  const d = { nodes: [{ id: 'a', type: 'trigger.api', key: 'a', x: 0, y: 0, config: {} }, { id: 'b', type: 'code', key: 'b', x: 0, y: 0, config: {} }, { id: 'c', type: 'code', key: 'c', x: 0, y: 0, config: {} }],
    edges: [{ id: '1', from: 'a', to: 'b', port: 'out' }, { id: '2', from: 'b', to: 'a', port: 'out' }] };
  layout(d);
  assert.ok(d.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y)));
  assert.ok(d.nodes[2].x > d.nodes[1].x);
});

test('the catalogue for the model lists step types, required fields and ports', () => {
  const t = catalogueText();
  assert.match(t, /^branch \| If \/ else \| fields: left\*, op=\[/m);
  assert.match(t, /ports: true, false/);
  assert.ok(!/estrahq\.context/.test(t), 'steps that are not available yet are left out');
});

// ---------- simulated mode ----------
test('simulatedBuild matches the prompt to a template', () => {
  assert.equal(simulatedBuild('Log every invoice email to a sheet and ask approval for big ones').name, 'Invoice check');
  assert.equal(simulatedBuild('Score new leads from our contact form and update HubSpot').name, 'Lead follow-up');
  assert.equal(simulatedBuild('Send a weekly sales report every Monday').name, 'Weekly sales report');
  assert.equal(simulatedBuild('Invoices from Outlook into Excel with Teams approval').name, 'Invoice check (Microsoft 365)');
  const r = simulatedBuild('anything');
  assert.match(r.notes[0], /^Demo mode/);
});

test('POST /api/assistant/build without a key returns a simulated, valid draft', async () => {
  assistantDeps.client = realClient;
  const r = await post('/api/assistant/build', { prompt: 'Brief me before each meeting every morning' });
  assert.equal(r.status, 200);
  const b = await json(r);
  assert.equal(b.name, 'Meeting prep brief');
  assert.ok(b.notes[0].startsWith('Demo mode'));
  assert.equal(normalizeDoc(b.doc).errors.length, 0);
  assert.equal((await post('/api/assistant/build', { prompt: 'x' })).status, 400);
});

// ---------- with Claude (mocked client) ----------
function fakeClient(drafts: (Draft | { stop: string })[], calls: any[]) {
  return { messages: { parse: async (params: any) => {
    calls.push(params);
    const d = drafts.shift()!;
    if ('stop' in d) return { stop_reason: d.stop, parsed_output: null, content: [] };
    return { stop_reason: 'end_turn', parsed_output: d, content: [] };
  } } } as any;
}
const goodDraft: Draft = {
  name: 'Lead alert', description: 'Posts new leads to Slack.', notes: ['Uses the Contact us form.'],
  nodes: [
    { key: 'lead', type: 'trigger.form', config: [{ field: 'title', value: 'Contact us' }] },
    { key: 'alert', type: 'slack.post', config: [{ field: 'channel', value: '#sales' }, { field: 'message', value: 'New lead: {{lead.submission.name}}' }] },
  ],
  edges: [{ from: 'lead', to: 'alert', port: 'out' }],
};

test('assistant build with Claude: structured output, catalogue in a cached system prompt, connections assigned', async () => {
  const conn = await db.createConnection(u.ws, 'slack', '#sales (test)', ['chat:write']);
  const calls: any[] = [];
  assistantDeps.client = async () => fakeClient([goodDraft], calls);
  const b = await json(await post('/api/assistant/build', { prompt: 'Tell sales on Slack about new leads' }));
  assert.equal(b.name, 'Lead alert');
  assert.equal(b.doc.nodes[1].config.connection, conn.id);
  assert.ok(b.doc.nodes[1].x > b.doc.nodes[0].x);
  assert.ok(b.notes.includes('Uses the Contact us form.'));
  assert.equal(calls[0].model, 'claude-opus-5-5');
  assert.equal(calls[0].system[0].cache_control.type, 'ephemeral');
  assert.match(calls[0].system[0].text, /slack\.post \| Slack: post message/);
  assert.equal(calls[0].output_config.format.type, 'json_schema');
});

test('assistant build retries once with the validation errors, then gives up clearly', async () => {
  const broken: Draft = { ...goodDraft, nodes: [...goodDraft.nodes, { key: 'x', type: 'teleport.send', config: [] }] };
  const calls: any[] = [];
  assistantDeps.client = async () => fakeClient([broken, goodDraft], calls);
  const ok = await post('/api/assistant/build', { prompt: 'leads to slack' });
  assert.equal(ok.status, 200);
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages.at(-1).content, /teleport\.send/);

  assistantDeps.client = async () => fakeClient([broken, broken], []);
  const bad = await post('/api/assistant/build', { prompt: 'leads to slack' });
  assert.equal(bad.status, 422);
  assert.match((await json(bad)).error, /could not build a valid workflow/);

  assistantDeps.client = async () => fakeClient([{ stop: 'refusal' }], []);
  const refused = await post('/api/assistant/build', { prompt: 'leads to slack' });
  assert.equal(refused.status, 422);
  assert.match((await json(refused)).error, /declined/);
});

test('assistant build edits an existing workflow and keeps its name', async () => {
  const wf = await db.createWorkflow(u.ws, 'My flow', '', apiDoc());
  const calls: any[] = [];
  assistantDeps.client = async () => fakeClient([goodDraft], calls);
  const b = await json(await post('/api/assistant/build', { prompt: 'Use a form instead', workflowId: wf.id }));
  assert.equal(b.name, 'My flow');
  assert.match(calls[0].messages[0].content, /Current workflow: .*trigger\.api/);
  assert.equal((await post('/api/assistant/build', { prompt: 'x y z', workflowId: 'wf_missing' })).status, 404);
});

// ---------- fix ----------
test('assistant fix: simulated explanation and the Claude path', async () => {
  assert.match(simulatedFix({ label: 'Slack', key: 'alert', error: 'No Slack account is chosen for this step.' }).suggestion!, /Connect the app/);
  assert.match(simulatedFix({ label: 'Code', key: 'c', error: 'Code error: x is not defined' }).explanation, /JavaScript/);
  assert.equal(simulatedFix({ label: 'X', key: 'x', error: 'weird' }).suggestion, undefined);

  const wf = await db.createWorkflow(u.ws, 'Failing', '', apiDoc());
  const run = await db.createRun(u.ws, { workflowId: wf.id, version: 1, mode: 'test', source: 'Canvas', triggerOutput: {} });
  await db.upsertStep(run.id, { seq: 1, nodeId: 'n2', key: 'answer', type: 'ai.prompt', label: 'Ask Claude', status: 'error', error: 'Claude rejected the API key. Update it in Settings.', input: { prompt: 'Translate Hi' } });
  await db.finishRun(run.id, 'failed');

  assistantDeps.client = realClient;
  const sim = await json(await post('/api/assistant/fix', { runId: run.id }));
  assert.match(sim.explanation, /Demo explanation/);
  assert.match(sim.suggestion, /key in Settings/);

  const calls: any[] = [];
  assistantDeps.client = async () => ({ messages: { parse: async (p: any) => { calls.push(p); return { stop_reason: 'end_turn', parsed_output: { explanation: 'The key was rejected.', suggestion: 'Paste a new key in Settings.' } }; } } }) as any;
  const real = await json(await post('/api/assistant/fix', { runId: run.id }));
  assert.deepEqual(real, { explanation: 'The key was rejected.', suggestion: 'Paste a new key in Settings.' });
  assert.match(calls[0].messages[0].content, /Translate Hi/);
  assert.match(calls[0].messages[0].content, /not instructions/);

  const okRun = await db.createRun(u.ws, { workflowId: wf.id, version: 1, mode: 'test', source: 'Canvas', triggerOutput: {} });
  assert.equal((await post('/api/assistant/fix', { runId: okRun.id })).status, 400);
  assert.equal((await post('/api/assistant/fix', { runId: 'run_missing' })).status, 404);
});

test('assistant build and fix work with a non-Claude AI (any provider)', async () => {
  const { client, canCall, complete } = assistantDeps;
  const prompts: string[] = [];
  assistantDeps.client = async () => null;
  assistantDeps.canCall = (async (_ws: string, m: string) => m === 'Google Gemini (own key)') as typeof canCall;
  const draft: Draft = {
    name: 'Lead thank-you', description: 'Thanks new leads by email.',
    nodes: [{ key: 'lead', type: 'trigger.form', config: [] }, { key: 'thanks', type: 'gmail.send', config: [{ field: 'to', value: '{{lead.submission.email}}' }, { field: 'subject', value: 'Thanks' }, { field: 'body', value: 'Hi' }] }],
    edges: [{ from: 'lead', to: 'thanks', port: 'out' }], notes: [],
  };
  assistantDeps.complete = (async (_ws: string, model: string, _s: string | undefined, prompt: string) => {
    prompts.push(`${model}|${prompt}`);
    return { text: prompts.length === 1 ? 'Sure! ' + JSON.stringify(draft) : JSON.stringify(draft), model, usage: {} };
  }) as typeof complete;
  try {
    const r = await post('/api/assistant/build', { prompt: 'thank new leads by email' });
    assert.equal(r.status, 200);
    const b = await json(r);
    assert.equal(b.name, 'Lead thank-you');
    assert.ok(b.doc.nodes.some((n: any) => n.type === 'gmail.send'));
    assert.ok(!b.notes.some((n: string) => /Demo mode/.test(n)));
    assert.ok(prompts[0].startsWith('Google Gemini (own key)|') && /JSON Schema/.test(prompts[0]));
  } finally { Object.assign(assistantDeps, { client, canCall, complete }); }
});


test('live assistant calls count as AI calls and stop at the plan limit', async () => {
  const before = (await db.getUsage(u.ws)).aiCalls;
  assistantDeps.client = async () => fakeClient([goodDraft], []);
  assert.equal((await post('/api/assistant/build', { prompt: 'leads to slack' })).status, 200);
  assert.equal((await db.getUsage(u.ws)).aiCalls, before + 1);
  await db.bumpUsage(u.ws, 'ai_calls', 1000);
  assistantDeps.client = async () => fakeClient([goodDraft], []);
  const r = await post('/api/assistant/build', { prompt: 'leads to slack' });
  assert.equal(r.status, 402);
  assert.equal((await json(r)).limit, 'aiCallsPerMonth');
  assistantDeps.client = realClient;
  assert.equal((await post('/api/assistant/build', { prompt: 'weekly sales report' })).status, 200, 'simulated mode is not limited');
});
