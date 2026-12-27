/** Test helpers: an in-process API with the AI routes, a signed-in test user, and a fake run engine (no Temporal). */
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { randomBytes } from 'node:crypto';
import * as db from '@estraflow/backend';
import type { WorkflowDoc } from '@estraflow/core';
import { authenticate, HttpError } from '../../src/context.js';
import aiRoutes from '../../src/routes/ai.js';
import { deps } from '../../src/ai/workflowTools.js';
import { ensureAiSchema } from '../../src/ai/schema.js';

export async function startApp(extra?: (app: FastifyInstance) => Promise<void>): Promise<{ app: FastifyInstance; url: string }> {
  const app = Fastify({ logger: false });
  await app.register(cookie);
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));
  app.setErrorHandler((err: any, _req, reply) => {
    const code = err instanceof HttpError ? err.statusCode : err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (code >= 500) console.error(err);
    reply.code(code).send({ error: code >= 500 && !(err instanceof HttpError) ? 'Something went wrong on the server' : err.message, ...(err instanceof HttpError ? err.extra : {}) });
  });
  app.addHook('onRequest', async req => { await authenticate(req); });
  await db.migrateAuth(); await db.migrate(); await ensureAiSchema();
  await app.register(aiRoutes);
  if (extra) await app.register(extra);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as any).port;
  return { app, url: `http://127.0.0.1:${port}` };
}

export interface TestUser { userId: string; email: string; cookie: string; ws: string }
export async function signUp(prefix = 'ai-test'): Promise<TestUser> {
  const email = `${prefix}-${randomBytes(5).toString('hex')}@test.example`;
  const res = await db.auth.api.signUpEmail({ body: { email, password: 'Test-password-123!', name: 'Asha Test' }, asResponse: true }) as Response;
  if (!res.ok) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
  const cookie = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const userId = (await db.q(`select id from "user" where email=$1`, [email])).rows[0].id;
  const ws = (await db.q(`select workspace_id from memberships where user_id=$1`, [userId])).rows[0].workspace_id;
  return { userId, email, cookie, ws };
}
export async function cleanup(u: TestUser) {
  await db.q(`delete from workspaces where id=$1`, [u.ws]);
  await db.q(`delete from session where "userId"=$1`, [u.userId]).catch(() => undefined);
  await db.q(`delete from account where "userId"=$1`, [u.userId]).catch(() => undefined);
  await db.q(`delete from "user" where id=$1`, [u.userId]);
}

/** A fake engine: every run finishes after `ms` with one successful step echoing the trigger output, or waits for approval. */
export const engine = {
  started: [] as any[], signals: [] as any[],
  behaviour: 'success' as 'success' | 'waiting' | 'slow' | 'reply',
  install() {
    deps.pollMs = 20;
    deps.startRun = async (ws, p) => {
      engine.started.push(p);
      const run = await db.createRun(ws, { workflowId: p.workflowId, version: p.version, mode: p.mode, source: p.source, triggerOutput: p.triggerOutput });
      const b = engine.behaviour;
      setTimeout(async () => {
        if (b === 'slow') return;
        if (b === 'waiting') {
          await db.upsertStep(run.id, { seq: 1, nodeId: 'n2', key: 'review', type: 'approval', label: 'Wait for approval', status: 'waiting', output: { message: 'Please approve' } });
          await db.setRunStatus(run.id, 'waiting'); return;
        }
        const output = b === 'reply' ? { reply: `You said: ${(p.triggerOutput as any).message}`, seen: (p.triggerOutput as any).history?.length ?? 0 } : { text: 'done', got: p.triggerOutput };
        await db.upsertStep(run.id, { seq: 1, nodeId: 'n1', key: 'trigger', type: 'trigger.api', label: 'Trigger', status: 'success', output: p.triggerOutput });
        await db.upsertStep(run.id, { seq: 2, nodeId: 'n2', key: 'answer', type: 'ai.prompt', label: 'Ask Claude', status: 'success', output });
        await db.finishRun(run.id, 'success');
      }, 30);
      const { temporalId, workspaceId, parentRunId, ...pub } = run; return pub;
    };
    deps.signalDecision = async (temporalId, payload) => { engine.signals.push({ temporalId, ...payload }); };
  },
};

export const node = (id: string, type: string, key: string, config: Record<string, string> = {}) => ({ id, type, key, x: 0, y: 0, config });
export const apiDoc = (extra: WorkflowDoc['nodes'] = [], edges: WorkflowDoc['edges'] = []): WorkflowDoc => ({
  nodes: [node('n1', 'trigger.api', 'input', { inputs: 'text, language', sample: '{"text":"Hi"}' }), node('n2', 'ai.prompt', 'answer', { prompt: 'Translate {{input.text}}' }), ...extra],
  edges: [{ id: 'e1', from: 'n1', to: 'n2', port: 'out' }, ...edges],
});
export const json = async (r: Response) => { const t = await r.text(); try { return JSON.parse(t); } catch { return t; } };
