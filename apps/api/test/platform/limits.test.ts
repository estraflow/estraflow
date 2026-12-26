import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '@estraflow/backend';
import { PLANS } from '@estraflow/core';
import { seedWorkspace, cleanup, buildApp, DOC } from './helpers.js';
import { checkRunAllowed } from '../../src/runs.js';
import { assertAiCallsLeft } from '../../src/platform/limits.js';
import { PLANS_LIMIT_LIVE } from '../../src/routes/_shared.js';
import { beforeAiCall } from '../../../worker/src/hooks.js';
import { StepError } from '../../../worker/src/errors.js';

after(async () => { await cleanup(); await db.pool.end(); });

test('runs: 402 with details once the month is used up; upgrading lifts it', async () => {
  const s = await seedWorkspace();
  await checkRunAllowed(s.ws);
  await db.bumpUsage(s.ws, 'runs', PLANS.free.limits.runsPerMonth);
  await assert.rejects(checkRunAllowed(s.ws), (e: any) => e.statusCode === 402 && e.extra.code === 'plan_limit' && e.extra.limit === 'runsPerMonth' && e.extra.max === 500 && /Upgrade/.test(e.message));
  await db.setPlan(s.ws, 'starter');
  await checkRunAllowed(s.ws);
});

test('AI calls: 402 in the API and a StepError in the worker at the plan limit', async () => {
  const s = await seedWorkspace();
  await assertAiCallsLeft(s.ws); await beforeAiCall(s.ws);
  await db.bumpUsage(s.ws, 'ai_calls', PLANS.free.limits.aiCallsPerMonth - 1);
  await beforeAiCall(s.ws);
  await db.bumpUsage(s.ws, 'ai_calls', 1);
  await assert.rejects(assertAiCallsLeft(s.ws), (e: any) => e.statusCode === 402 && e.extra.limit === 'aiCallsPerMonth');
  await assert.rejects(beforeAiCall(s.ws), (e: any) => e instanceof StepError && /100 AI calls/.test(e.message));
});

test('live workflows: 402 past the plan limit', async () => {
  const s = await seedWorkspace();
  for (let i = 0; i < PLANS.free.limits.activeWorkflows; i++) {
    const wf = await db.createWorkflow(s.ws, `Live ${i}`, '', DOC('x')); await db.publishWorkflow(s.ws, wf.id, s.email);
  }
  await assert.rejects(PLANS_LIMIT_LIVE(s.ws, false), (e: any) => e.statusCode === 402);
  await PLANS_LIMIT_LIVE(s.ws, true);
});

test('GET /api/usage reports usage, plan and limits', async () => {
  const s = await seedWorkspace('team');
  await db.bumpUsage(s.ws, 'runs', 7); await db.bumpUsage(s.ws, 'ai_calls', 3);
  const app = await buildApp(() => s.ctx('viewer'));
  const u = (await app.inject({ method: 'GET', url: '/api/usage' })).json();
  assert.equal(u.month, new Date().toISOString().slice(0, 7));
  assert.deepEqual([u.runs, u.aiCalls, u.plan, u.limits.runsPerMonth, u.members, u.liveWorkflows], [7, 3, 'team', 25000, 1, 0]);
  await app.close();
});
