import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as db from '@estraflow/backend';
import { startApp, signUp, cleanup, engine, node, json, type TestUser } from './helpers.js';
import { chatLimits, replyFrom, widgetScript } from '../../src/ai/chat.js';
import { RateLimiter } from '../../src/ai/ratelimit.js';

let app: Awaited<ReturnType<typeof startApp>>, u: TestUser, chatId: string, draftChatId: string;
const SID = 'session_test_01';
const post = (id: string, body: unknown) => fetch(`${app.url}/chat/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

before(async () => {
  engine.install(); app = await startApp(); u = await signUp('chat');
  const doc = { nodes: [node('n1', 'trigger.chat', 'chat', { greeting: 'Hello there!' }), node('n2', 'ai.prompt', 'answer', { prompt: '{{chat.message}}' })], edges: [{ id: 'e1', from: 'n1', to: 'n2', port: 'out' }] };
  chatId = (await db.createWorkflow(u.ws, 'Website chat', '', doc)).id;
  await db.publishWorkflow(u.ws, chatId, u.email);
  draftChatId = (await db.createWorkflow(u.ws, 'Draft chat', '', doc)).id;
});
after(async () => { await cleanup(u); await app.app.close(); await db.pool.end(); });

test('replyFrom picks reply, text or a string from the last step', () => {
  const s = (output: unknown, type = 'ai.prompt') => ({ seq: 1, nodeId: 'n', key: 'k', type, label: 'l', status: 'success' as const, input: null, output, error: null, ms: 1, meta: null });
  assert.equal(replyFrom([s({ reply: 'A', text: 'B' })]), 'A');
  assert.equal(replyFrom([s({ text: 'B' })]), 'B');
  assert.equal(replyFrom([s('plain')]), 'plain');
  assert.equal(replyFrom([s({ message: 'hi' }, 'trigger.chat')]), null);
});

test('the widget script is valid JavaScript and escapes its config', async () => {
  const js = widgetScript({ base: 'https://api.example', workflowId: 'wf_1', greeting: '</script><b>hi</b>', title: 'Chat' });
  assert.doesNotThrow(() => new vm.Script(js));
  assert.ok(!js.includes('</script>'));
  const r = await fetch(`${app.url}/chat/${chatId}/widget.js`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type')!, /javascript/);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.match(await r.text(), /Hello there!/);
  assert.equal((await fetch(`${app.url}/chat/${draftChatId}/widget.js`)).status, 404);
});

test('POST messages runs the live chat workflow and replies; history is passed and stored', async () => {
  engine.behaviour = 'reply';
  const r1 = await post(chatId, { sessionId: SID, message: 'Do you have a plan for 20 users?' });
  assert.equal(r1.status, 200);
  const b1 = await json(r1);
  assert.equal(b1.reply, 'You said: Do you have a plan for 20 users?');
  assert.equal(b1.pending, false);
  const t1 = engine.started.at(-1);
  assert.equal(t1.mode, 'live'); assert.equal(t1.source, 'Chat');
  assert.deepEqual(t1.triggerOutput.history, []);
  assert.equal(t1.triggerOutput.sessionId, SID);

  await post(chatId, { sessionId: SID, message: 'And for 50?' });
  assert.equal(engine.started.at(-1).triggerOutput.history.length, 2, 'previous user + assistant message');

  const hist = await json(await fetch(`${app.url}/chat/${chatId}/messages?sessionId=${SID}`));
  assert.equal(hist.greeting, 'Hello there!');
  assert.deepEqual(hist.messages.map((m: any) => m.role), ['user', 'assistant', 'user', 'assistant']);
});

test('validation, unknown or draft workflows, CORS preflight', async () => {
  assert.equal((await post(chatId, { sessionId: 'x', message: 'hi' })).status, 400);
  assert.equal((await post(chatId, { sessionId: SID, message: '' })).status, 400);
  assert.equal((await post(draftChatId, { sessionId: SID, message: 'hi' })).status, 404);
  const pre = await fetch(`${app.url}/chat/${chatId}/messages`, { method: 'OPTIONS', headers: { origin: 'https://shop.example', 'access-control-request-method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-methods')!, /POST/);
});

test('slow runs reply later through GET messages', async () => {
  engine.behaviour = 'slow';
  const old = chatLimits.waitMs; chatLimits.waitMs = 100;
  const b = await json(await post(chatId, { sessionId: 'session_slow_01', message: 'hello?' }));
  assert.equal(b.pending, true); assert.equal(b.reply, null);
  chatLimits.waitMs = old; engine.behaviour = 'success';
});

test('rate limits per session', async () => {
  const sid = 'session_flood_1';
  let limited = 0;
  engine.behaviour = 'reply';
  for (let i = 0; i < 12; i++) if ((await post(chatId, { sessionId: sid, message: `m${i}` })).status === 429) limited++;
  assert.ok(limited >= 1, 'some requests were limited');
  const rl = new RateLimiter(2, 1000);
  assert.ok(rl.hit('a', 0)); assert.ok(rl.hit('a', 1)); assert.ok(!rl.hit('a', 2)); assert.ok(rl.hit('a', 1001));
});
