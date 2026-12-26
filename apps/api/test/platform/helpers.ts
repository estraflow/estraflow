/** Test helpers: fictional users and workspaces in the shared dev database, cleaned up after each file. */
import Fastify, { type FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import * as db from '@estraflow/backend';
import type { AuthContext } from '@estraflow/backend';
import type { PlanId, Role, WorkflowDoc } from '@estraflow/core';
import { HttpError } from '../../src/context.js';

process.env.RETENTION_DISABLED = '1';
process.env.LOG_LEVEL ??= 'silent';

const made = { workspaces: [] as string[], users: [] as string[] };
let migrated: Promise<void> | null = null;
export const ready = () => (migrated ??= db.migrate());

export interface Seed { ws: string; userId: string; email: string; ctx: (role?: Role) => AuthContext }
export async function seedWorkspace(plan: PlanId = 'free'): Promise<Seed> {
  await ready();
  const tag = randomUUID().slice(0, 8), userId = `usr_pt_${tag}`, email = `platform-test-${tag}@test.example`;
  await db.q(`insert into "user" (id, name, email, "emailVerified") values ($1, $2, $3, true)`, [userId, 'Platform Tester', email]);
  made.users.push(userId);
  const ws = await db.createWorkspace(`Platform test ${tag}`, userId);
  made.workspaces.push(ws);
  if (plan !== 'free') await db.setPlan(ws, plan);
  return { ws, userId, email, ctx: (role: Role = 'owner') => ({ userId, workspaceId: ws, role, actor: email, via: 'session' }) };
}

export async function cleanup(): Promise<void> {
  if (made.workspaces.length) {
    await db.q(`delete from billing_events where workspace_id = any($1)`, [made.workspaces]).catch(() => undefined);
    await db.q(`delete from workspaces where id = any($1)`, [made.workspaces]);
  }
  if (made.users.length) await db.q(`delete from "user" where id = any($1)`, [made.users]);
  made.workspaces = []; made.users = [];
}

/** A Fastify app with the platform routes and the server's error handler. `who()` is the signed-in caller. */
export async function buildApp(who: () => AuthContext | null): Promise<FastifyInstance> {
  const { default: platform } = await import('../../src/routes/platform.js');
  const app = Fastify({ logger: false });
  app.setErrorHandler((err: any, _req, reply) => {
    const code = err instanceof HttpError ? err.statusCode : err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    reply.code(code).send({ error: err.message, ...(err instanceof HttpError ? err.extra : {}) });
  });
  app.decorateRequest('ctx', null);
  app.addHook('onRequest', async req => { req.ctx = who(); });
  await app.register(platform);
  await app.ready();
  return app;
}

export const DOC = (label: string): WorkflowDoc => ({
  nodes: [{ id: 'n1', type: 'trigger.manual', key: 'start', x: 0, y: 0, config: { sample: JSON.stringify({ label }) } }], edges: [],
});

/** A finished run with one step, started `daysAgo` days ago. */
export async function seedRun(ws: string, workflowId: string, o: { daysAgo?: number; status?: string; mode?: 'test' | 'live'; stepError?: string | null } = {}) {
  const run = await db.createRun(ws, { workflowId, version: 1, mode: o.mode ?? 'test', source: 'Test', triggerOutput: {} });
  await db.upsertStep(run.id, { seq: 1, nodeId: 'n1', key: 'start', type: 'trigger.manual', label: 'Start', status: o.stepError ? 'error' : 'success', error: o.stepError ?? null });
  await db.q(`update runs set status=$2, started_at = now() - make_interval(days => $3), finished_at = now() - make_interval(days => $3) where id=$1`,
    [run.id, o.status ?? (o.stepError ? 'failed' : 'success'), o.daysAgo ?? 0]);
  return run.id;
}
