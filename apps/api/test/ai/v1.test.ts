import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '@estraflow/backend';
import { startApp, signUp, cleanup, engine, apiDoc, json, type TestUser } from './helpers.js';

let app: Awaited<ReturnType<typeof startApp>>, u: TestUser, tok: string, buildOnly: string, liveId: string, draftId: string, otherId: string;
const call = (path: string, init: RequestInit = {}, t = tok) => fetch(`${app.url}${path}`, { ...init, headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });

before(async () => {
  engine.install(); app = await startApp(); u = await signUp('v1');
  tok = (await db.createApiToken(u.ws, 'Developer', ['run'], u.email)).token;
  buildOnly = (await db.createApiToken(u.ws, 'Build only', ['build'], u.email)).token;
  liveId = (await db.createWorkflow(u.ws, 'Translate text', 'Translate', apiDoc(), { enabled: true, allowBuild: false, confirm: false })).id;
  await db.publishWorkflow(u.ws, liveId, u.email);
  draftId = (await db.createWorkflow(u.ws, 'Draft flow', '', apiDoc(), { enabled: true, allowBuild: false, confirm: false })).id;
  otherId = (await db.createWorkflow(u.ws, 'Not for AI', '', apiDoc(), { enabled: false, allowBuild: false, confirm: false })).id;
});
after(async () => { await cleanup(u); await app.app.close(); await db.pool.end(); });

test('auth: a token is required, with the run scope', async () => {
  const r = await fetch(`${app.url}/v1/workflows`);
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate') ?? '', /resource_metadata/);
  assert.equal((await call('/v1/workflows', {}, buildOnly)).status, 403);
  const cookieOnly = await fetch(`${app.url}/v1/workflows`, { headers: { cookie: u.cookie } });
  assert.equal(cookieOnly.status, 401);
});

test('GET /v1/workflows lists AI-enabled workflows, ?all=1 lists all', async () => {
  const list = await json(await call('/v1/workflows'));
  assert.deepEqual(list.map((w: any) => w.id).sort(), [liveId, draftId].sort());
  const live = list.find((w: any) => w.id === liveId);
  assert.equal(live.tool, 'translate_text');
  assert.deepEqual(live.inputs.map((i: any) => i.name), ['text', 'language']);
  const all = await json(await call('/v1/workflows?all=1'));
  assert.ok(all.some((w: any) => w.id === otherId));
});

test('POST /v1/workflows/:id/runs starts live workflows only', async () => {
  const notLive = await call(`/v1/workflows/${draftId}/runs`, { method: 'POST', body: JSON.stringify({ input: { text: 'x' } }) });
  assert.equal(notLive.status, 409);
  assert.match((await json(notLive)).error, /not live/);
  assert.equal((await call('/v1/workflows/wf_missing/runs', { method: 'POST', body: '{}' })).status, 404);

  engine.behaviour = 'success';
  const r = await call(`/v1/workflows/${liveId}/runs`, { method: 'POST', body: JSON.stringify({ input: { text: 'Bonjour', ignored: 'x' } }) });
  assert.equal(r.status, 202);
  const run = await json(r);
  assert.equal(run.mode, 'live');
  assert.match(run.source, /^API: Developer/);
  const out = engine.started.at(-1).triggerOutput;
  assert.equal(out.text, 'Bonjour');
  assert.equal(out.ignored, undefined, 'only declared inputs pass through');

  const waited = await call(`/v1/workflows/${liveId}/runs`, { method: 'POST', body: JSON.stringify({ input: { text: 'Hi' }, wait: 5 }) });
  assert.equal(waited.status, 200);
  assert.equal((await json(waited)).result.status, 'success');

  await new Promise(res => setTimeout(res, 150));
  const got = await json(await call(`/v1/runs/${run.id}`));
  assert.equal(got.status, 'success');
  assert.equal(got.result.lastStep.key, 'answer');
  assert.equal(got.temporalId, undefined);
  assert.ok(Array.isArray(got.steps));
});

test('POST /v1/runs/:id/decision', async () => {
  engine.behaviour = 'success';
  const done = await json(await call(`/v1/workflows/${liveId}/runs`, { method: 'POST', body: JSON.stringify({ wait: 5 }) }));
  assert.equal((await call(`/v1/runs/${done.id}/decision`, { method: 'POST', body: JSON.stringify({ approved: true }) })).status, 409);
  assert.equal((await call(`/v1/runs/${done.id}/decision`, { method: 'POST', body: JSON.stringify({ approved: 'yes' }) })).status, 400);
  engine.behaviour = 'waiting';
  const w = await json(await call(`/v1/workflows/${liveId}/runs`, { method: 'POST', body: JSON.stringify({ wait: 5 }) }));
  assert.equal(w.status, 'waiting');
  const d = await call(`/v1/runs/${w.id}/decision`, { method: 'POST', body: JSON.stringify({ approved: false }) });
  assert.equal(d.status, 200);
  assert.equal(engine.signals.at(-1).approved, false);
  engine.behaviour = 'success';
});

test('GET /v1/openapi.json is an OpenAPI 3.1 document covering every endpoint', async () => {
  const doc = await json(await fetch(`${app.url}/v1/openapi.json`, { headers: { authorization: `Bearer ${tok}` } }));
  assert.equal(doc.openapi, '3.1.0');
  assert.deepEqual(Object.keys(doc.paths).sort(), ['/v1/runs/{id}', '/v1/runs/{id}/decision', '/v1/workflows', '/v1/workflows/{id}/runs']);
  assert.equal(doc.components.securitySchemes.bearer.scheme, 'bearer');
  // every $ref resolves
  const refs = JSON.stringify(doc).match(/"#\/components\/[^"]+"/g) ?? [];
  for (const r of refs) {
    const path = JSON.parse(r).slice(2).split('/');
    let v: any = doc; for (const p of path) v = v?.[p];
    assert.ok(v, `unresolved ${r}`);
  }
});
