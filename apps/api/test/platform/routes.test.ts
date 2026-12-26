import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '@estraflow/backend';
import type { Role } from '@estraflow/core';
import { seedWorkspace, cleanup, buildApp, DOC, seedRun } from './helpers.js';
import { csvCell } from '../../src/platform/queries.js';
import { contentDisposition } from '../../src/routes/platform.js';

after(async () => { await cleanup(); await db.pool.end(); });

test('versions: list, read, restore into the draft (marks a live workflow changed), audit', async () => {
  const s = await seedWorkspace(); let role: Role = 'viewer';
  const app = await buildApp(() => s.ctx(role));
  const wf = await db.createWorkflow(s.ws, 'Versioned', '', DOC('v1'));
  await db.publishWorkflow(s.ws, wf.id, s.email);
  await db.updateWorkflow(s.ws, wf.id, { doc: DOC('v2') });
  await db.publishWorkflow(s.ws, wf.id, s.email);
  await db.updateWorkflow(s.ws, wf.id, { doc: DOC('draft') });
  await db.q(`update workflows set changed=false where id=$1`, [wf.id]);

  const list = (await app.inject({ method: 'GET', url: `/api/workflows/${wf.id}/versions` })).json();
  assert.deepEqual(list.map((v: any) => v.version), [2, 1]);
  assert.equal(list[0].publishedBy, s.email);
  const v1 = (await app.inject({ method: 'GET', url: `/api/workflows/${wf.id}/versions/1` })).json();
  assert.equal(JSON.parse(v1.doc.nodes[0].config.sample).label, 'v1');
  assert.equal((await app.inject({ method: 'GET', url: `/api/workflows/${wf.id}/versions/9` })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: `/api/workflows/wf_nope/versions` })).statusCode, 404);

  assert.equal((await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/versions/1/restore` })).statusCode, 403, 'viewers cannot restore');
  role = 'editor';
  const r = await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/versions/1/restore` });
  assert.equal(r.statusCode, 200, r.body);
  const after = r.json();
  assert.equal(JSON.parse(after.doc.nodes[0].config.sample).label, 'v1');
  assert.equal(after.changed, true); assert.equal(after.liveVersion, 2, 'what is live does not change');
  role = 'admin';
  const log = (await app.inject({ method: 'GET', url: '/api/audit?limit=5' })).json();
  assert.equal(log[0].action, 'workflow.version_restored'); assert.deepEqual(log[0].detail, { version: 1 });

  // another workspace cannot see these versions
  const other = await seedWorkspace(); const app2 = await buildApp(() => other.ctx('owner'));
  assert.equal((await app2.inject({ method: 'GET', url: `/api/workflows/${wf.id}/versions/1` })).statusCode, 404);
  await app.close(); await app2.close();
});

test('audit: admins only, paged with before', async () => {
  const s = await seedWorkspace(); let role: Role = 'editor';
  const app = await buildApp(() => s.ctx(role));
  for (let i = 0; i < 5; i++) await db.audit(s.ws, s.email, `test.${i}`);
  assert.equal((await app.inject({ method: 'GET', url: '/api/audit' })).statusCode, 403);
  role = 'admin';
  const p1 = (await app.inject({ method: 'GET', url: '/api/audit?limit=2' })).json();
  assert.deepEqual(p1.map((e: any) => e.action), ['test.4', 'test.3']);
  const p2 = (await app.inject({ method: 'GET', url: `/api/audit?limit=2&before=${p1[1].id}` })).json();
  assert.deepEqual(p2.map((e: any) => e.action), ['test.2', 'test.1']);
  await app.close();
});

test('runs search: filters, text search over names, ids and step errors, paging, workspace scope', async () => {
  const s = await seedWorkspace(), other = await seedWorkspace();
  const app = await buildApp(() => s.ctx('viewer'));
  const a = await db.createWorkflow(s.ws, 'Invoice reminders', '', DOC('x')), b = await db.createWorkflow(s.ws, 'Lead router', '', DOC('x'));
  const r1 = await seedRun(s.ws, a.id, { daysAgo: 3 });
  const r2 = await seedRun(s.ws, a.id, { daysAgo: 2, mode: 'live', stepError: 'WhatsApp template 50%_off was rejected' });
  const r3 = await seedRun(s.ws, b.id, { daysAgo: 1 });
  const ow = await db.createWorkflow(other.ws, 'Invoice reminders', '', DOC('x')); await seedRun(other.ws, ow.id);
  const get = async (qs: string) => (await app.inject({ method: 'GET', url: `/api/runs?${qs}` })).json();

  const all = await get('');
  assert.deepEqual(all.map((r: any) => r.id), [r3, r2, r1], 'newest first, only this workspace');
  assert.equal(all[0].workflowName, 'Lead router');
  assert.deepEqual((await get('q=invoice')).map((r: any) => r.id), [r2, r1]);
  assert.deepEqual((await get('q=template')).map((r: any) => r.id), [r2], 'matches step errors');
  assert.deepEqual((await get('q=50%25_off')).map((r: any) => r.id), [r2], 'wildcards are taken literally');
  assert.deepEqual((await get('q=5_%25')).map((r: any) => r.id), [], 'wildcards are taken literally');
  assert.deepEqual((await get(`q=${r3}`)).map((r: any) => r.id), [r3], 'matches run ids');
  assert.deepEqual((await get('status=failed')).map((r: any) => r.id), [r2]);
  assert.deepEqual((await get('status=failed,success&mode=test')).map((r: any) => r.id), [r3, r1]);
  assert.deepEqual((await get(`workflowId=${b.id}`)).map((r: any) => r.id), [r3]);
  const page1 = await get('limit=2');
  assert.deepEqual((await get(`limit=2&before=${encodeURIComponent(page1[1].startedAt)}`)).map((r: any) => r.id), [r1]);
  await app.close();
});

test('data tables: CRUD, roles, paging and CSV export', async () => {
  const s = await seedWorkspace(); let role: Role = 'viewer';
  const app = await buildApp(() => s.ctx(role));
  const call = (method: any, url: string, payload?: unknown) => app.inject({ method, url, payload: payload as any });
  assert.equal((await call('POST', '/api/tables', { name: 'Customers' })).statusCode, 403);
  role = 'editor';
  const t = (await call('POST', '/api/tables', { name: 'Customers', columns: ['name', 'email'] })).json();
  assert.deepEqual(t.columns, ['name', 'email']);
  assert.equal((await call('POST', '/api/tables', { name: 'customers' })).statusCode, 409);
  assert.equal((await call('POST', '/api/tables', { name: '' })).statusCode, 400);

  const row1 = (await call('POST', `/api/tables/${t.id}/rows`, { data: { name: 'Asha Rao', email: 'asha@test.example' } })).json();
  const row2 = (await call('POST', `/api/tables/${t.id}/rows`, { data: { name: 'Dev "D" Kumar', note: '=HYPERLINK("x")', tags: ['a', 'b'] } })).json();
  assert.equal((await call('POST', `/api/tables/${t.id}/rows`, { name: 'no data wrapper' })).statusCode, 400);
  const patched = (await call('PATCH', `/api/tables/${t.id}/rows/${row1.id}`, { data: { city: 'Pune' } })).json();
  assert.deepEqual(patched.data, { name: 'Asha Rao', email: 'asha@test.example', city: 'Pune' });
  assert.equal((await call('PATCH', `/api/tables/${t.id}/rows/999999999`, { data: { a: 1 } })).statusCode, 404);
  assert.equal((await call('PATCH', `/api/tables/${t.id}/rows/abc`, { data: { a: 1 } })).statusCode, 404);

  const list = (await call('GET', '/api/tables')).json();
  assert.equal(list.find((x: any) => x.id === t.id).rows, 2);
  const rows = (await call('GET', `/api/tables/${t.id}/rows?limit=1`)).json();
  assert.deepEqual(rows.map((r: any) => r.id), [row2.id]);
  assert.deepEqual((await call('GET', `/api/tables/${t.id}/rows?limit=1&before=${row2.id}`)).json().map((r: any) => r.id), [row1.id]);

  role = 'viewer';
  const csv = await call('GET', `/api/tables/${t.id}/export.csv`);
  assert.equal(csv.statusCode, 200);
  assert.match(String(csv.headers['content-type']), /text\/csv/);
  assert.match(String(csv.headers['content-disposition']), /filename="Customers.csv"/);
  const lines = csv.body.replace(/^﻿/, '').trim().split('\r\n');
  // the table keeps columns in the order they first appeared
  assert.equal(lines[0], 'id,name,email,note,tags,city,created_at,updated_at', 'no column from the failed patch');
  assert.ok(lines[1].startsWith(`${row1.id},Asha Rao,asha@test.example,,,Pune,`), 'oldest first');
  assert.ok(lines[2].includes('"Dev ""D"" Kumar"'));
  assert.ok(lines[2].includes(`"'=HYPERLINK(""x"")"`), 'formulas are neutralised');
  assert.ok(lines[2].includes('"[""a"",""b""]"'));

  assert.equal((await call('DELETE', `/api/tables/${t.id}/rows/${row2.id}`)).statusCode, 403);
  role = 'editor';
  assert.deepEqual((await call('DELETE', `/api/tables/${t.id}/rows/${row2.id}`)).json(), { ok: true });
  assert.deepEqual((await call('DELETE', `/api/tables/${t.id}`)).json(), { ok: true });
  assert.equal((await call('GET', `/api/tables/${t.id}/rows`)).statusCode, 404);
  assert.equal((await call('GET', `/api/tables/${t.id}/export.csv`)).statusCode, 404);
  await app.close();
});

test('files: session download is workspace-scoped; public links need the right signature', async () => {
  const s = await seedWorkspace(), other = await seedWorkspace();
  let who = s.ctx('viewer');
  const app = await buildApp(() => who);
  const f = await db.saveFile(s.ws, null, 'Rapport été.pdf', 'application/pdf', Buffer.from('%PDF-1.4 fictional'));
  const r = await app.inject({ method: 'GET', url: `/api/files/${f.id}` });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['content-type'], 'application/pdf');
  assert.equal(r.headers['content-disposition'], `attachment; filename="Rapport _t_.pdf"; filename*=UTF-8''Rapport%20%C3%A9t%C3%A9.pdf`);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.body, '%PDF-1.4 fictional');
  who = other.ctx('owner');
  assert.equal((await app.inject({ method: 'GET', url: `/api/files/${f.id}` })).statusCode, 404);

  const ok = await app.inject({ method: 'GET', url: `/files/public/${f.id}/${db.fileSignature(f.id)}` });
  assert.equal(ok.statusCode, 200); assert.equal(ok.body, '%PDF-1.4 fictional');
  assert.equal((await app.inject({ method: 'GET', url: `/files/public/${f.id}/${'A'.repeat(32)}` })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: `/files/public/${f.id}/short` })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: `/files/public/file_missing/${db.fileSignature('file_missing')}` })).statusCode, 404);
  await app.close();
});

test('csv and header helpers', () => {
  assert.equal(csvCell(null), ''); assert.equal(csvCell(3), '3'); assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('-1'), "'-1"); assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)"); assert.equal(csvCell({ a: 1 }), '"{""a"":1}"');
  assert.equal(contentDisposition('a"b\\c.txt'), `attachment; filename="a_b_c.txt"; filename*=UTF-8''a%22b%5Cc.txt`);
});
