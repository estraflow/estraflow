import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '@estraflow/backend';
import { startApp, signUp, cleanup, engine, type TestUser } from './helpers.js';
import workflowRoutes from '../../src/routes/workflows.js';

let app: Awaited<ReturnType<typeof startApp>>, u: TestUser;
before(async () => { engine.install(); app = await startApp(workflowRoutes); u = await signUp('delete'); });
after(async () => { await cleanup(u); await app.app.close(); await db.pool.end(); });
const call = (method: string, path: string, body?: unknown) => fetch(`${app.url}${path}`, {
  method, headers: { cookie: u.cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined,
});

test('deleting an automation needs the password; wrong or missing passwords are refused', async () => {
  const wf = await db.createWorkflow(u.ws, 'Lead follow-up', '', { nodes: [], edges: [] });
  assert.deepEqual(await (await call('GET', '/api/account/has-password')).json(), { hasPassword: true });
  const none = await call('DELETE', `/api/workflows/${wf.id}`);
  assert.equal(none.status, 403);
  assert.match((await none.json()).error, /Enter your password/);
  const wrong = await call('DELETE', `/api/workflows/${wf.id}`, { password: 'nope' });
  assert.equal(wrong.status, 403);
  assert.match((await wrong.json()).error, /not right/);
  assert.ok(await db.getWorkflow(u.ws, wf.id), 'still there');
  const ok = await call('DELETE', `/api/workflows/${wf.id}`, { password: 'Test-password-123!' });
  assert.equal(ok.status, 200);
  assert.equal(await db.getWorkflow(u.ws, wf.id), null);
});

test('accounts without a password confirm with the automation name', async () => {
  await db.q(`update account set password=null where "userId"=$1`, [u.userId]);
  const wf = await db.createWorkflow(u.ws, 'Invoice check', '', { nodes: [], edges: [] });
  const bad = await call('DELETE', `/api/workflows/${wf.id}`, { confirmName: 'Invoice' });
  assert.equal(bad.status, 403);
  assert.match((await bad.json()).error, /Type the automation/);
  assert.equal((await call('DELETE', `/api/workflows/${wf.id}`, { confirmName: 'Invoice check' })).status, 200);
});
