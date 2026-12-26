import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '@estraflow/backend';
import { seedWorkspace, cleanup, DOC, seedRun } from './helpers.js';
import { runRetention, RETENTION_LOCK_ID } from '../../src/platform/retention.js';

after(async () => { await cleanup(); await db.pool.end(); });

const exists = async (table: string, col: string, v: string) => !!(await db.q(`select 1 from ${table} where ${col}=$1`, [v])).rowCount;

test('deletes runs older than the plan keeps, with step runs and files; keeps the rest', async () => {
  const free = await seedWorkspace('free'), starter = await seedWorkspace('starter');
  const wfF = await db.createWorkflow(free.ws, 'Old stuff', '', DOC('x')), wfS = await db.createWorkflow(starter.ws, 'Kept longer', '', DOC('x'));
  const oldFree = await seedRun(free.ws, wfF.id, { daysAgo: 8 });
  const recentFree = await seedRun(free.ws, wfF.id, { daysAgo: 6 });
  const waitingOld = await seedRun(free.ws, wfF.id, { daysAgo: 30, status: 'waiting' });
  const starter20 = await seedRun(starter.ws, wfS.id, { daysAgo: 20 });
  const starter31 = await seedRun(starter.ws, wfS.id, { daysAgo: 31 });
  const file = await db.saveFile(free.ws, oldFree, 'report.pdf', 'application/pdf', Buffer.from('%PDF-1.4 test'));
  const keptFile = await db.saveFile(free.ws, recentFree, 'kept.txt', 'text/plain', Buffer.from('hi'));

  await db.q(`insert into oauth_states (state, workspace_id, user_id, app, scopes, created_at) values ($1,$2,$3,'gmail','[]', now() - interval '2 hours'), ($4,$2,$3,'gmail','[]', now())`,
    [`st_old_${free.ws}`, free.ws, free.userId, `st_new_${free.ws}`]);
  await db.q(`insert into invites (token_hash, workspace_id, email, role, expires_at) values ($1,$2,'a@test.example','editor', now() - interval '1 day'), ($3,$2,'b@test.example','editor', now() + interval '1 day')`,
    [`inv_old_${free.ws}`, free.ws, `inv_new_${free.ws}`]);

  const r = await runRetention({ workspaceIds: [free.ws, starter.ws] });
  assert.deepEqual(r, { ran: true, runs: 2, files: 1, oauthStates: 1, invites: 1, alertSlots: 0 });
  assert.equal(await exists('runs', 'id', oldFree), false);
  assert.equal(await exists('step_runs', 'run_id', oldFree), false, 'step runs go with the run');
  assert.equal(await exists('files', 'id', file.id), false);
  assert.equal(await exists('files', 'id', keptFile.id), true);
  assert.equal(await exists('runs', 'id', recentFree), true);
  assert.equal(await exists('runs', 'id', waitingOld), true, 'a run waiting for approval is never removed');
  assert.equal(await exists('runs', 'id', starter20), true, 'Starter keeps 30 days');
  assert.equal(await exists('runs', 'id', starter31), false);
  assert.equal(await exists('oauth_states', 'state', `st_old_${free.ws}`), false);
  assert.equal(await exists('oauth_states', 'state', `st_new_${free.ws}`), true);
  assert.equal(await exists('invites', 'token_hash', `inv_old_${free.ws}`), false);
  assert.equal(await exists('invites', 'token_hash', `inv_new_${free.ws}`), true);
  await db.q(`delete from oauth_states where workspace_id=$1`, [free.ws]);
});

test('skips the work while another instance holds the lock', async () => {
  const s = await seedWorkspace();
  const other = await db.pool.connect();
  try {
    await other.query(`select pg_advisory_lock($1::bigint)`, [RETENTION_LOCK_ID.toString()]);
    assert.equal((await runRetention({ workspaceIds: [s.ws] })).ran, false);
    await other.query(`select pg_advisory_unlock($1::bigint)`, [RETENTION_LOCK_ID.toString()]);
    assert.equal((await runRetention({ workspaceIds: [s.ws] })).ran, true);
  } finally { other.release(); }
});
