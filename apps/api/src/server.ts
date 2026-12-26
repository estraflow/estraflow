/** EstraFlow API entry point. Route modules live in ./routes; each workstream owns its own file. */
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import * as db from '@estraflow/backend';
import { config } from '@estraflow/backend';
import { temporalOk } from './temporal.js';
import { authenticate, HttpError } from './context.js';
import auth from './routes/auth.js';
import workflows from './routes/workflows.js';
import triggers from './routes/triggers.js';
import oauth from './routes/oauth.js';         // connectors workstream
import platform from './routes/platform.js';   // platform workstream (billing, audit, usage, versions, runs search, tables, files, alerts)
import ai from './routes/ai.js';
import connectorsA from './routes/connectors-a.js'; // connectors group A
import connectorsB from './routes/connectors-b.js'; // connectors group B
import connectorsC from './routes/connectors-c.js'; // connectors group C               // AI workstream (MCP server, public API /v1, assistant, chat trigger)
import agent from './routes/agent.js';         // AI agent step (tool catalogue, test chat, memory status)
import simple from './routes/simple.js';       // simple experience (pickers, write it for me, activity, approvals)

const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, bodyLimit: 5 * 1024 * 1024 });
await app.register(cookie);
app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));
app.setErrorHandler((err: any, _req, reply) => {
  const code = err instanceof HttpError ? err.statusCode : err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
  if (code >= 500) app.log.error(err);
  reply.code(code).send({ error: code >= 500 && !(err instanceof HttpError) ? 'Something went wrong on the server' : err.message, ...(err instanceof HttpError ? err.extra : {}) });
});
app.addHook('onRequest', async req => { await authenticate(req); });

app.get('/api/health', async () => {
  let dbOk = true; try { await db.pool.query('select 1'); } catch { dbOk = false; }
  return { ok: dbOk, db: dbOk, temporal: await temporalOk() };
});
for (const r of [auth, workflows, triggers, oauth, platform, ai, agent, simple, connectorsA, connectorsB, connectorsC]) await app.register(r);

await db.migrateAuth();
await db.migrate();
await app.listen({ port: config.apiPort, host: config.apiHost });
app.log.info(`EstraFlow API on http://localhost:${config.apiPort}`);
