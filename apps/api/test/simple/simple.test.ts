/** The simple experience: pickers, write it for me, activity, approvals, profile and fix buttons. Fictional data in the dev database. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import * as db from '@estraflow/backend';
import type { AuthContext } from '@estraflow/backend';
import { TEMPLATES, docFromTemplate, type Role } from '@estraflow/core';
import { HttpError } from '../../src/context.js';
import { seedWorkspace, cleanup } from '../platform/helpers.js';
import simple, { simpleDeps, availableTokens, simulatedDraft } from '../../src/routes/simple.js';
import workflows from '../../src/routes/workflows.js';

after(async () => { await cleanup(); await db.pool.end(); });

async function buildApp(who: () => AuthContext | null) {
  const app = Fastify({ logger: false });
  app.setErrorHandler((err: any, _req, reply) => {
    const code = err instanceof HttpError ? err.statusCode : err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    reply.code(code).send({ error: err.message, ...(err instanceof HttpError ? err.extra : {}) });
  });
  app.decorateRequest('ctx', null);
  app.addHook('onRequest', async req => { req.ctx = who(); });
  await app.register(simple); await app.register(workflows);
  await app.ready();
  return app;
}

test('options: demo choices for simulated accounts, real ones through the connector, plain errors', async () => {
  const s = await seedWorkspace(); const app = await buildApp(() => s.ctx('viewer'));
  const none = await app.inject({ method: 'GET', url: '/api/options/sheets' });
  assert.equal(none.statusCode, 400); assert.equal(none.json().error, 'Connect Google first.'); assert.equal(none.json().fix.action, 'reconnect');
  assert.equal((await app.inject({ method: 'GET', url: '/api/options/nope' })).statusCode, 404);

  const g = await db.createConnection(s.ws, 'google', 'demo@yourcompany.example', ['sheets']);
  const demo = (await app.inject({ method: 'GET', url: '/api/options/sheetTabs?parent=Sales%20tracker' })).json();
  assert.equal(demo.demo, true); assert.deepEqual(demo.options.map((o: any) => o.value), ['This week', 'Yesterday', 'Targets']);

  await db.setConnectionStatus(s.ws, g.id, 'revoked');
  const rev = await app.inject({ method: 'GET', url: `/api/options/sheets?connectionId=${g.id}` });
  assert.equal(rev.statusCode, 400); assert.deepEqual(rev.json().fix, { action: 'reconnect', app: 'google', label: 'Reconnect Google' });

  const real = await db.createConnection(s.ws, 'slack', 'Acme Slack', ['chat:write'], { real: true, secret: { accessToken: 'fictional' } });
  const origBuild = simpleDeps.buildContext, origReal = simpleDeps.realOptions;
  try {
    simpleDeps.buildContext = (async () => ({ app: 'slack' })) as any;
    simpleDeps.realOptions = (async (_c: any, src: string) => ({ options: [{ value: '#sales', label: '#sales' }], demo: false, src })) as any;
    const r = (await app.inject({ method: 'GET', url: `/api/options/slackChannels?connectionId=${real.id}` })).json();
    assert.deepEqual(r.options, [{ value: '#sales', label: '#sales' }]);
    simpleDeps.realOptions = (async () => { const e = new Error('Slack refused access for Acme Slack. Reconnect Slack in Connections.'); e.name = 'StepError'; throw e; }) as any;
    const bad = await app.inject({ method: 'GET', url: `/api/options/slackChannels?connectionId=${real.id}` });
    assert.equal(bad.statusCode, 400); assert.equal(bad.json().fix.label, 'Reconnect Slack');
  } finally { simpleDeps.buildContext = origBuild; simpleDeps.realOptions = origReal; }
});

test('write it for me: tokens from earlier steps; simulated without a key; any provider with one', async () => {
  const s = await seedWorkspace(); let role: Role = 'viewer'; const app = await buildApp(() => s.ctx(role));
  const t = TEMPLATES.find(x => x.id === 'lead-whatsapp')!;
  const wf = await db.createWorkflow(s.ws, t.name, t.desc, docFromTemplate(t));
  const tokens = availableTokens(wf.doc, wf.doc.nodes[1], db.sampleTriggerOutput(wf.doc));
  assert.ok(tokens.includes('{{lead.submission.name}}') && tokens.includes('{{lead.submission.phone}}'), tokens.join(' '));
  assert.ok(!tokens.some(x => /submittedAt/.test(x)));
  assert.match(simulatedDraft('whatsapp.send', 'message', tokens, { ...(await db.getProfile(s.ws)), companyName: 'Kaveri Foods' }), /^Hi \{\{lead.submission.name\}\}, thanks for getting in touch with Kaveri Foods/);

  const body = { workflowId: wf.id, nodeId: 'n2', field: 'message' };
  assert.equal((await app.inject({ method: 'POST', url: '/api/assistant/write', payload: body })).statusCode, 403, 'viewers cannot');
  role = 'editor';
  const origCan = simpleDeps.canCall, origComplete = simpleDeps.complete;
  try {
    simpleDeps.canCall = (async () => false) as any;
    const sim = (await app.inject({ method: 'POST', url: '/api/assistant/write', payload: body })).json();
    assert.match(sim.text, /\{\{lead.submission.name\}\}/); assert.match(sim.note, /without AI/);
    assert.equal((await app.inject({ method: 'POST', url: '/api/assistant/write', payload: { ...body, field: 'to' } })).statusCode, 400);

    const seen: any[] = [];
    simpleDeps.canCall = (async (_ws: string, m: string) => m === 'Google Gemini (own key)') as any;
    simpleDeps.complete = (async (_ws: string, model: string, system: string, prompt: string) => { seen.push({ model, system, prompt }); return { text: '"Hi {{lead.submission.name}}, thanks!"', model, usage: null }; }) as any;
    const r = (await app.inject({ method: 'POST', url: '/api/assistant/write', payload: { ...body, instructions: 'Mention our Diwali offer' } })).json();
    assert.equal(r.text, 'Hi {{lead.submission.name}}, thanks!'); assert.equal(r.note, undefined);
    assert.equal(seen[0].model, 'Google Gemini (own key)');
    assert.match(seen[0].system, /\{\{lead.submission.phone\}\}/); assert.match(seen[0].prompt, /Diwali offer/);
    assert.equal((await db.getUsage(s.ws)).aiCalls, 1);
  } finally { simpleDeps.canCall = origCan; simpleDeps.complete = origComplete; }
});

test('activity: one sentence per live run, totals, days and minutes saved', async () => {
  const s = await seedWorkspace(); const app = await buildApp(() => s.ctx('viewer'));
  const t = TEMPLATES.find(x => x.id === 'lead-whatsapp')!;
  const wf = await db.createWorkflow(s.ws, t.name, t.desc, docFromTemplate(t));
  const custom = await db.createWorkflow(s.ws, 'My own flow', '', { nodes: [{ id: 'a', type: 'trigger.manual', key: 'trigger', x: 0, y: 0, config: {} }, { id: 'b', type: 'slack.post', key: 'slack', x: 0, y: 0, config: {} }], edges: [] });
  const trig = { seq: 1, nodeId: 'n1', key: 'lead', type: 'trigger.form', label: 'Form submitted', status: 'success', output: { form: 'Contact us', submission: { name: 'Priya Nair' } } };
  const ok = await db.createRun(s.ws, { workflowId: wf.id, version: 1, mode: 'live', source: 'Form', triggerOutput: {} });
  await db.upsertStep(ok.id, trig);
  await db.upsertStep(ok.id, { seq: 2, nodeId: 'n2', key: 'reply', type: 'whatsapp.send', label: 'WhatsApp', status: 'success', input: { to: '+91 1' }, output: {} });
  await db.upsertStep(ok.id, { seq: 3, nodeId: 'n3', key: 'logged', type: 'sheets.append', label: 'Sheets', status: 'success', input: { spreadsheet: 'Leads' }, output: {} });
  await db.finishRun(ok.id, 'success');
  const bad = await db.createRun(s.ws, { workflowId: wf.id, version: 1, mode: 'live', source: 'Form', triggerOutput: {} });
  await db.upsertStep(bad.id, trig);
  await db.upsertStep(bad.id, { seq: 2, nodeId: 'n2', key: 'reply', type: 'whatsapp.send', label: 'WhatsApp', status: 'error', error: 'WhatsApp Business access for +91 1 was revoked. Reconnect it in Connections.' });
  await db.finishRun(bad.id, 'failed', 'WhatsApp: WhatsApp Business access for +91 1 was revoked. Reconnect it in Connections.');
  const c1 = await db.createRun(s.ws, { workflowId: custom.id, version: 1, mode: 'live', source: 'Webhook', triggerOutput: {} });
  await db.upsertStep(c1.id, { seq: 1, nodeId: 'a', key: 'trigger', type: 'trigger.manual', label: 'Run', status: 'success', output: {} });
  await db.upsertStep(c1.id, { seq: 2, nodeId: 'b', key: 'slack', type: 'slack.post', label: 'Slack', status: 'success', output: {} });
  await db.finishRun(c1.id, 'success');
  await db.createRun(s.ws, { workflowId: wf.id, version: 1, mode: 'test', source: 'Canvas test', triggerOutput: {} }); // not counted
  const old = await db.createRun(s.ws, { workflowId: wf.id, version: 1, mode: 'live', source: 'Form', triggerOutput: {} });
  await db.q(`update runs set started_at = now() - interval '20 days', status='success' where id=$1`, [old.id]);

  const a = (await app.inject({ method: 'GET', url: '/api/activity?days=7' })).json();
  assert.deepEqual(a.summary, { runs: 3, succeeded: 2, failed: 1, waiting: 0, minutesSaved: 5 + 2 });
  assert.equal(a.byDay.length, 7); assert.equal(a.byDay.at(-1).runs, 3); assert.equal(a.byDay.at(-1).failed, 1);
  const by = Object.fromEntries(a.items.map((i: any) => [i.runId, i]));
  assert.equal(by[ok.id].sentence, 'Handled a new form entry from Priya Nair — sent a WhatsApp and added a row to Leads');
  assert.equal(by[ok.id].minutesSaved, 5);
  assert.equal(by[bad.id].sentence, 'Stopped: WhatsApp Business needs reconnecting');
  assert.deepEqual(by[bad.id].fix, { action: 'reconnect', app: 'whatsapp', label: 'Reconnect WhatsApp Business' });
  assert.equal(by[c1.id].minutesSaved, 2, 'custom workflows use per-step estimates');
  assert.equal((await app.inject({ method: 'GET', url: '/api/activity?days=30' })).json().summary.runs, 4);
});

test('approvals inbox lists waiting steps, including agent approvals', async () => {
  const s = await seedWorkspace(); const app = await buildApp(() => s.ctx('viewer'));
  const wf = await db.createWorkflow(s.ws, 'Invoice check', '', docFromTemplate(TEMPLATES.find(x => x.id === 'invoice')!));
  const r1 = await db.createRun(s.ws, { workflowId: wf.id, version: 1, mode: 'live', source: 'Webhook', triggerOutput: {} });
  await db.upsertStep(r1.id, { seq: 4, nodeId: 'n4', key: 'approve', type: 'approval', label: 'Wait for approval', status: 'waiting', input: { message: 'Approve invoice INV-2041 from Northwind Supplies?' } });
  await db.setRunStatus(r1.id, 'waiting');
  const r2 = await db.createRun(s.ws, { workflowId: wf.id, version: 1, mode: 'test', source: 'Canvas test', triggerOutput: {} });
  await db.upsertStep(r2.id, { seq: 3, nodeId: 'a', key: 'agent', type: 'ai.agent', label: 'Approve: Slack: post message', status: 'waiting', input: { message: 'The AI agent wants to run “Slack: post message”.' }, meta: { agentApproval: { id: 'step:slack.post' } } });
  await db.setRunStatus(r2.id, 'waiting');
  const r3 = await db.createRun(s.ws, { workflowId: wf.id, version: 1, mode: 'live', source: 'Webhook', triggerOutput: {} }); // decided already
  await db.upsertStep(r3.id, { seq: 4, nodeId: 'n4', key: 'approve', type: 'approval', label: 'Wait for approval', status: 'success' });
  const list = (await app.inject({ method: 'GET', url: '/api/approvals' })).json();
  assert.equal(list.length, 2);
  assert.deepEqual({ ...list[0], since: undefined }, { runId: r1.id, workflowId: wf.id, workflowName: 'Invoice check', step: 'Wait for approval', message: 'Approve invoice INV-2041 from Northwind Supplies?', since: undefined, agent: false });
  assert.equal(list[1].agent, true);
});

test('profile in settings; recipes use its time zone; fix buttons on step errors and runs', async () => {
  const s = await seedWorkspace(); let role: Role = 'editor'; const app = await buildApp(() => s.ctx(role));
  assert.equal((await app.inject({ method: 'PUT', url: '/api/settings', payload: { profile: { currency: 'USD' } } })).statusCode, 403);
  role = 'admin';
  const before = (await app.inject({ method: 'GET', url: '/api/settings' })).json();
  assert.equal(before.profile.timezone, 'Asia/Kolkata'); assert.equal(before.profile.currency, 'INR');
  const put = await app.inject({ method: 'PUT', url: '/api/settings', payload: { profile: { companyName: 'Kaveri Foods', businessType: 'Online shop', timezone: 'Europe/London', currency: 'GBP' } } });
  assert.equal(put.statusCode, 200, put.body);
  assert.deepEqual(put.json().profile, { companyName: 'Kaveri Foods', businessType: 'Online shop', role: '', timezone: 'Europe/London', currency: 'GBP', language: 'English', whatsappNumber: '' });
  assert.equal((await app.inject({ method: 'PUT', url: '/api/settings', payload: { profile: { timezone: 'Mars/Base' } } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/settings', payload: { profile: { currency: 'rupees' } } })).statusCode, 400);

  const wf = (await app.inject({ method: 'POST', url: '/api/workflows', payload: { templateId: 'daily-sales-email' } })).json();
  assert.equal(wf.doc.nodes[0].config.tz, 'Europe/London');
  const run = await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { preview: true } });
  assert.equal(run.statusCode, 400); assert.deepEqual(run.json().fix, { action: 'open-step', app: 'google', label: 'Choose a Google account' });

  const r = await db.createRun(s.ws, { workflowId: wf.id, version: 1, mode: 'live', source: 'Schedule', triggerOutput: {} });
  await db.upsertStep(r.id, { seq: 2, nodeId: 'n2', key: 'sales', type: 'sheets.read', label: 'Read', status: 'error', error: 'Couldn’t find a sheet called “Sales tracker”. Paste the sheet’s link instead.', meta: { auth: { connector: 'Google' } } });
  let st = (await db.getRun(s.ws, r.id, true))!.steps![0];
  assert.deepEqual(st.meta, { auth: { connector: 'Google' }, fix: { action: 'choose-again', app: 'google', label: 'Choose the sheet again' } });
  await db.upsertStep(r.id, { seq: 2, nodeId: 'n2', key: 'sales', type: 'sheets.read', label: 'Read', status: 'success', output: { rows: [] } });
  st = (await db.getRun(s.ws, r.id, true))!.steps![0];
  assert.deepEqual(st.meta, { auth: { connector: 'Google' } }, 'the fix goes away when a retry succeeds');
  await db.finishRun(r.id, 'failed', 'This workspace has used its 500 runs for 2026-12. Upgrade the plan to keep running.');
  assert.deepEqual((await db.getRun(s.ws, r.id))!.fix, { action: 'upgrade', label: 'See plans' });
});
