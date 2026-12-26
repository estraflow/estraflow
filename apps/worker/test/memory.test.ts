/** Agent memory: Postgres backend (real database) and Graphiti backend (mocked Graphiti HTTP service). */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { q, pool, newId, migrate } from '@estraflow/backend';
import { PgMemory, rank, factsFromTurn } from '../src/memory/pg.js';
import { GraphitiMemory } from '../src/memory/graphiti.js';
import { memoryBackend, memoryScope, groupFor, memoryStatus } from '../src/memory/index.js';
import { resetMemoryStatusCache } from '../src/memory/status.js';

const wsA = newId('ws'), wsB = newId('ws');
const env = { url: process.env.GRAPHITI_URL, key: process.env.GRAPHITI_OPENAI_API_KEY };
before(async () => {
  await migrate();
  await q(`insert into workspaces (id, name) values ($1, 'Memory A'), ($2, 'Memory B')`, [wsA, wsB]);
});
after(async () => {
  await q(`delete from workspaces where id = any($1)`, [[wsA, wsB]]);
  await pool.end();
});
afterEach(() => {
  if (env.url === undefined) delete process.env.GRAPHITI_URL; else process.env.GRAPHITI_URL = env.url;
  if (env.key === undefined) delete process.env.GRAPHITI_OPENAI_API_KEY; else process.env.GRAPHITI_OPENAI_API_KEY = env.key;
  resetMemoryStatusCache();
});

test('scopes and group ids', () => {
  assert.equal(memoryScope('Off', { runId: 'r1' }), null);
  assert.equal(memoryScope('This conversation', { runId: 'r1', sessionId: 's9' }), 'conversation:s9');
  assert.equal(memoryScope('This conversation', { runId: 'r1' }), 'conversation:r1');
  assert.equal(memoryScope('Per contact', { runId: 'r1', memoryKey: ' Priya@Kaverifoods.example ' }), 'contact:priya@kaverifoods.example');
  assert.equal(memoryScope('Per contact', { runId: 'r1', memoryKey: '' }), null);
  assert.equal(memoryScope('Whole workspace', { runId: 'r1' }), 'workspace');
  const g = groupFor('ws_abc', 'contact:priya@kaverifoods.example');
  assert.match(g, /^ef_ws_abc_[0-9a-f]{24}$/);
  assert.notEqual(g, groupFor('ws_other', 'contact:priya@kaverifoods.example'));
  assert.doesNotMatch(g, /priya/);
});

test('Postgres: remember, store a turn, recall by keywords; workspaces never mix', async () => {
  const m = new PgMemory(), g = groupFor(wsA, 'contact:priya@kaverifoods.example');
  assert.equal(await m.remember(wsA, g, 'Prefers WhatsApp over email for follow-ups.', null), 1);
  const n = await m.storeTurn(wsA, g, { request: 'Hi, I am the ops lead at Kaveri Foods. Our budget is 2 lakh. Can you send pricing?', result: 'Sent the pricing sheet.' }, null);
  assert.ok(n >= 2);
  const facts = await m.recall(wsA, g, 'what is their budget?');
  assert.match(facts[0], /budget is 2 lakh/);
  assert.deepEqual(await m.recall(wsB, g, 'budget'), [], 'another workspace sees nothing, even with the same group id');
  assert.deepEqual(await m.recall(wsA, groupFor(wsA, 'contact:someone@else.example'), 'budget'), []);
});

test('rank and factsFromTurn', () => {
  assert.deepEqual(rank([{ fact: 'likes tea', at: 1 }, { fact: 'budget 5 lakh', at: 2 }, { fact: 'budget 2 lakh', at: 3 }], 'budget', 2), ['budget 2 lakh', 'budget 5 lakh']);
  assert.deepEqual(rank([{ fact: 'a', at: 1 }, { fact: 'b', at: 2 }], 'zzz', 5), ['b', 'a']);
  const f = factsFromTurn({ request: 'My name is Rohan. Weather is nice.', result: 'ok' }, '2026-12-26');
  assert.equal(f.length, 2); assert.match(f[0], /My name is Rohan/); assert.match(f[1], /On 2026-12-26/);
});

test('Graphiti: status, search and messages against a mocked service', async () => {
  const got: { path: string; body: any }[] = [];
  const srv = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    got.push({ path: req.url!, body: raw ? JSON.parse(raw) : null });
    if (req.url === '/healthcheck') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"healthy"}');
    if (req.url === '/search') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ facts: [
      { uuid: '1', name: 'PREFERS', fact: 'Priya prefers WhatsApp', valid_at: null, invalid_at: null, created_at: '2026-12-01T00:00:00Z', expired_at: null, source_node_uuid: 'a', target_node_uuid: 'b', episodes: [] },
      { uuid: '2', name: 'USES', fact: 'Priya used email (old)', valid_at: null, invalid_at: '2026-12-10T00:00:00Z', created_at: '2026-11-01T00:00:00Z', expired_at: null, source_node_uuid: 'a', target_node_uuid: 'c', episodes: [] },
    ] }));
    if (req.url === '/messages') return res.writeHead(202, { 'content-type': 'application/json' }).end('{"message":"Messages added to processing queue","success":true}');
    res.writeHead(404).end();
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try {
    process.env.GRAPHITI_URL = `http://127.0.0.1:${(srv.address() as any).port}`;
    delete process.env.GRAPHITI_OPENAI_API_KEY;
    let s = await memoryStatus();
    assert.equal(s.backend, 'postgres');
    assert.ok(s.missing?.some(m => m.startsWith('GRAPHITI_OPENAI_API_KEY')));
    assert.equal((await memoryBackend()).backend, 'postgres');

    process.env.GRAPHITI_OPENAI_API_KEY = 'sk-test-not-real'; resetMemoryStatusCache();
    s = await memoryStatus();
    assert.deepEqual(s, { backend: 'graphiti', healthy: true });
    assert.equal((await memoryBackend()).backend, 'graphiti');

    const m = new GraphitiMemory(), g = groupFor(wsA, 'workspace');
    assert.deepEqual(await m.recall(wsA, g, 'how to contact Priya', 5), ['Priya prefers WhatsApp'], 'invalidated facts are left out');
    const search = got.find(x => x.path === '/search')!;
    assert.deepEqual(search.body, { group_ids: [g], query: 'how to contact Priya', max_facts: 5 });
    assert.equal(await m.remember(wsA, g, 'Priya prefers WhatsApp', 'run_1'), 1);
    assert.equal(await m.storeTurn(wsA, g, { request: 'Hi', result: 'Hello' }, 'run_1'), 1);
    const posts = got.filter(x => x.path === '/messages');
    assert.equal(posts.length, 2);
    assert.equal(posts[0].body.group_id, g);
    assert.equal(posts[0].body.messages[0].content, 'Priya prefers WhatsApp');
    assert.deepEqual(posts[1].body.messages.map((x: any) => x.role_type), ['user', 'assistant']);
    for (const msg of posts.flatMap(p => p.body.messages)) assert.ok('role' in msg && 'content' in msg && 'role_type' in msg);
  } finally { await new Promise(r => srv.close(r)); }
});

test('Graphiti not reachable: status says what is missing and memory falls back to Postgres', async () => {
  process.env.GRAPHITI_URL = 'http://127.0.0.1:9'; process.env.GRAPHITI_OPENAI_API_KEY = 'sk-test-not-real';
  const s = await memoryStatus();
  assert.equal(s.backend, 'postgres');
  assert.ok(s.missing?.some(m => /Graphiti service running/.test(m)));
  delete process.env.GRAPHITI_URL; resetMemoryStatusCache();
  assert.ok((await memoryStatus()).missing?.some(m => m.startsWith('GRAPHITI_URL')));
});
