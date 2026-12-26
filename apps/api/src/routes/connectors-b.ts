/**
 * Connector group B: public webhook routes (signature-checked) and adding the webhook to the app. Owned by the group-b connectors engineer.
 *
 *  GET    /api/connectors-b/hooks/:workflowId   where the workflow's app trigger sends events, and whether EstraFlow added the webhook
 *  POST   /api/connectors-b/hooks/:workflowId   add the webhook in the app (Trello, Asana, ClickUp, monday.com, GitHub, Shopify, WooCommerce, PayPal)
 *  DELETE /api/connectors-b/hooks/:workflowId   remove it again
 *
 *  (PUBLIC) HEAD|POST /hooks/trello/:workflowId · POST /hooks/asana/:workflowId (with the X-Hook-Secret handshake) · POST /hooks/clickup/:workflowId
 *           POST /hooks/monday/:workflowId?t=… (challenge) · POST /hooks/jira/:workflowId?t=… · POST /hooks/github/:workflowId
 *           POST /hooks/shopify/:workflowId · POST /hooks/woocommerce/:workflowId · POST /hooks/cashfree/:workflowId · POST /hooks/paypal/:workflowId
 * Each checks the app's signature (or the address token), ignores events the trigger does not start on, drops repeats
 * (claimWebhookEvent) and starts a live run.
 */
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import * as db from '@estraflow/backend';
import { CONNECTORS, STEPS, triggerOf } from '@estraflow/core';
import { need, HttpError } from '../context.js';
import { startRun } from '../runs.js';
import { liveWithTrigger } from './triggers.js';
import { buildContext } from '../../../worker/src/connectors/index.js';
import { call } from '../../../worker/src/connectors/http.js';
import {
  verifyTrello, verifyAsana, verifyClickup, verifyGithub, verifyShopify, verifyWoo, verifyCashfree, verifyPaypal, safeEqual, hookToken,
  trelloEvent, asanaEvents, asanaTaskOut, clickupEvent, clickupTaskOut, mondayEvent, jiraEvent, githubEvent, shopifyOrderEvent, wooOrderEvent, cashfreeEvent, paypalEvent,
  registerHook, unregisterHook, MANUAL_HOOKS, type HookInfo,
} from '../../../worker/src/connectors/extra/b/hooks.js';
import { clickupAuth } from '../../../worker/src/connectors/extra/b/work.js';

declare module 'fastify' { interface FastifyRequest { rawBody?: string } }

/** Trigger step -> app, and the apps whose address carries a token. */
const TRIGGER_APP: Record<string, string> = {
  'trigger.trello': 'trello', 'trigger.asana': 'asana', 'trigger.clickup': 'clickup', 'trigger.monday': 'monday', 'trigger.jira': 'jira', 'trigger.github': 'github',
  'trigger.shopify': 'shopify', 'trigger.woocommerce': 'woocommerce', 'trigger.cashfree': 'cashfree', 'trigger.paypal': 'paypal',
};
const TOKEN_IN_ADDRESS = new Set(['monday', 'jira']);
/** The exact address an app calls for a workflow (Trello signs over it, so it must not change between adding and receiving). */
export function hookAddress(app: string, workflowId: string): string {
  const base = `${db.config.publicUrl.replace(/\/+$/, '')}/hooks/${app}/${encodeURIComponent(workflowId)}`;
  return TOKEN_IN_ADDRESS.has(app) ? `${base}?t=${hookToken(app, workflowId)}` : base;
}

type Secret = Record<string, any> & { hooks?: Record<string, HookInfo> };
async function saveHook(ws: string, connectionId: string, workflowId: string, info: HookInfo | null): Promise<void> {
  const cur = await db.getConnectionSecret<Secret>(ws, connectionId); if (!cur?.secret) return;
  const hooks = { ...(cur.secret.hooks ?? {}) };
  if (info) hooks[workflowId] = info; else delete hooks[workflowId];
  await db.updateConnectionSecret(connectionId, { ...cur.secret, hooks }, null);
}
const connOf = (row: { conn: { id: string; app: string; account: string; scopes: string[]; real: boolean } }) =>
  ({ id: row.conn.id, app: row.conn.app, account: row.conn.account, scopes: row.conn.scopes, real: row.conn.real });

export default async function routes(app: FastifyInstance) {
  // Signatures are computed over the exact bytes received, so keep the raw body (this plugin's routes only).
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = String(body ?? '');
    req.rawBody = raw;
    if (!raw.trim()) return done(null, {});
    try { done(null, JSON.parse(raw)); } catch { const e: any = new Error('The request body is not valid JSON'); e.statusCode = 400; done(e, undefined); }
  });

  const raw = (req: FastifyRequest) => req.rawBody ?? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
  const header = (req: FastifyRequest, h: string) => { const v = req.headers[h]; return Array.isArray(v) ? v[0] : v; };
  const notLive = (reply: FastifyReply) => reply.code(404).send({ error: 'No live workflow starts from this app at this address' });
  const badSig = (reply: FastifyReply) => reply.code(401).send({ error: 'The signature does not match' });
  const noSecret = (reply: FastifyReply, appId: string, what: string) => reply.code(401).send({ error: `This workflow's ${CONNECTORS[appId]?.name ?? appId} connection has no ${what}. Add it in Connections.` });
  const ignored = (reply: FastifyReply, reason: string) => reply.code(200).send({ accepted: false, reason });

  /** The live workflow, its trigger and the decrypted secret on the trigger's connection. */
  async function target(workflowId: string, appId: string) {
    const trig = Object.entries(TRIGGER_APP).find(([, a]) => a === appId)![0];
    const x = await liveWithTrigger(workflowId, [trig]);
    if (!x) return null;
    const connId = x.t.config.connection;
    const s = connId ? await db.getConnectionSecret<Secret>(x.ws, connId) : null;
    if (!s || s.conn.app !== appId || s.conn.status !== 'active' || !s.conn.real || !s.secret) return { ...x, secret: null as Secret | null, row: null };
    return { ...x, secret: s.secret as Secret, row: s };
  }
  type Target = NonNullable<Awaited<ReturnType<typeof target>>>;
  /** Drops repeats, then starts one live run per event. */
  async function start(reply: FastifyReply, x: Target, source: string, appId: string, outputs: { key: string; out: Record<string, unknown> }[]) {
    const runs: string[] = []; let duplicates = 0;
    for (const { key, out } of outputs) {
      if (!(await db.claimWebhookEvent(`${appId}:${x.wf.id}:${key}`))) { duplicates++; continue; }
      const run = await startRun(x.ws, { workflowId: x.wf.id, version: x.live.version, doc: x.live.doc, mode: 'live', source, triggerOutput: { ...out, receivedAt: new Date().toISOString() } });
      runs.push(run.id);
    }
    if (!runs.length) return reply.code(200).send({ accepted: duplicates > 0, duplicate: duplicates > 0, runIds: [] });
    return reply.code(202).send({ accepted: true, runId: runs[0], runIds: runs });
  }
  const bodyKey = (req: FastifyRequest) => createHash('sha256').update(raw(req)).digest('hex').slice(0, 32);

  // ---------------------------------------------------------------- Trello (HEAD check when the webhook is added)
  app.head('/hooks/trello/:workflowId', async (_req, reply) => reply.code(200).send());
  app.post<{ Params: { workflowId: string } }>('/hooks/trello/:workflowId', async (req, reply) => {
    const x = await target(req.params.workflowId, 'trello'); if (!x) return notLive(reply);
    if (!x.secret?.apiSecret) return noSecret(reply, 'trello', 'API secret');
    if (!verifyTrello(raw(req), hookAddress('trello', x.wf.id), header(req, 'x-trello-webhook'), x.secret.apiSecret)) return badSig(reply);
    const out = trelloEvent(req.body, x.t.config); if (!out) return ignored(reply, 'Not a card being created or moved that this workflow starts on');
    return start(reply, x, 'Trello', 'trello', [{ key: String(out.eventId ?? bodyKey(req)), out }]);
  });

  // ---------------------------------------------------------------- Asana (X-Hook-Secret handshake, then X-Hook-Signature)
  app.post<{ Params: { workflowId: string } }>('/hooks/asana/:workflowId', async (req, reply) => {
    const handshake = header(req, 'x-hook-secret');
    if (handshake) {
      // Only while EstraFlow is adding the webhook (a short window), and only for the workflow's own Asana connection.
      const ws = await db.workspaceOfWorkflow(req.params.workflowId); if (!ws) return reply.code(404).send({ error: 'Unknown workflow' });
      const wf = await db.getWorkflow(ws, req.params.workflowId); const t = wf && triggerOf(wf.doc);
      const connId = t?.type === 'trigger.asana' ? t.config.connection : undefined;
      const s = connId ? await db.getConnectionSecret<Secret>(ws, connId) : null;
      const pending = s?.secret?.hooks?.[req.params.workflowId];
      if (!s?.secret || s.conn.app !== 'asana' || !pending?.pendingUntil || pending.pendingUntil < Date.now()) return reply.code(403).send({ error: 'EstraFlow is not adding an Asana webhook for this workflow right now' });
      await saveHook(ws, connId!, req.params.workflowId, { ...pending, secret: handshake, pendingUntil: undefined });
      return reply.header('X-Hook-Secret', handshake).code(200).send();
    }
    const x = await target(req.params.workflowId, 'asana'); if (!x) return notLive(reply);
    const secret = x.secret?.hooks?.[x.wf.id]?.secret as string | undefined;
    if (!secret) return noSecret(reply, 'asana', 'webhook secret (add the trigger’s webhook again)');
    if (!verifyAsana(raw(req), header(req, 'x-hook-signature'), secret)) return badSig(reply);
    const events = asanaEvents(req.body);
    if (!events.length) return ignored(reply, 'No new tasks in this notification');
    const ctx = await buildContext(x.ws, connOf(x.row!));
    const outs = [];
    for (const e of events) {
      const t = await call(ctx, `https://app.asana.com/api/1.0/tasks/${e.taskId}`, { query: { opt_fields: 'name,notes,assignee.name,due_on,permalink_url' }, okStatuses: [403, 404] }).catch(() => null);
      outs.push({ key: `${e.taskId}:added`, out: asanaTaskOut(t && t.status === 200 ? t.body?.data : null, e) });
    }
    return start(reply, x, 'Asana', 'asana', outs);
  });

  // ---------------------------------------------------------------- ClickUp (X-Signature)
  app.post<{ Params: { workflowId: string } }>('/hooks/clickup/:workflowId', async (req, reply) => {
    const x = await target(req.params.workflowId, 'clickup'); if (!x) return notLive(reply);
    const secret = x.secret?.hooks?.[x.wf.id]?.secret as string | undefined;
    if (!secret) return noSecret(reply, 'clickup', 'webhook secret (add the trigger’s webhook again)');
    if (!verifyClickup(raw(req), header(req, 'x-signature'), secret)) return badSig(reply);
    const ev = clickupEvent(req.body, x.t.config); if (!ev) return ignored(reply, 'Not an event this workflow starts on');
    const ctx = await buildContext(x.ws, connOf(x.row!));
    const t = ev.taskId ? await call(ctx, `https://api.clickup.com/api/v2/task/${encodeURIComponent(ev.taskId)}`, { auth: clickupAuth(ctx), okStatuses: [401, 403, 404] }).catch(() => null) : null;
    return start(reply, x, 'ClickUp', 'clickup', [{ key: String(ev.eventId ?? bodyKey(req)), out: { ...ev, ...clickupTaskOut(t && t.status === 200 ? t.body : null) } }]);
  });

  // ---------------------------------------------------------------- monday.com (challenge; the address carries a token)
  app.post<{ Params: { workflowId: string }; Querystring: { t?: string } }>('/hooks/monday/:workflowId', async (req, reply) => {
    if (!safeEqual(req.query?.t, hookToken('monday', req.params.workflowId))) return badSig(reply);
    const body = (req.body ?? {}) as any;
    if (body.challenge) return reply.send({ challenge: body.challenge });
    const x = await target(req.params.workflowId, 'monday'); if (!x) return notLive(reply);
    const out = mondayEvent(body); if (!out) return ignored(reply, 'Not a new item');
    return start(reply, x, 'monday.com', 'monday', [{ key: String(out.eventId ?? bodyKey(req)), out }]);
  });

  // ---------------------------------------------------------------- Jira (admin webhook; the address carries a token)
  app.post<{ Params: { workflowId: string }; Querystring: { t?: string } }>('/hooks/jira/:workflowId', async (req, reply) => {
    if (!safeEqual(req.query?.t, hookToken('jira', req.params.workflowId))) return badSig(reply);
    const x = await target(req.params.workflowId, 'jira'); if (!x) return notLive(reply);
    const out = jiraEvent(req.body, x.t.config); if (!out) return ignored(reply, 'Not a new issue this workflow starts on');
    return start(reply, x, 'Jira', 'jira', [{ key: `${out.issueId ?? out.key}:created`, out }]);
  });

  // ---------------------------------------------------------------- GitHub (X-Hub-Signature-256)
  app.post<{ Params: { workflowId: string } }>('/hooks/github/:workflowId', async (req, reply) => {
    const event = header(req, 'x-github-event');
    if (!verifyGithub(raw(req), header(req, 'x-hub-signature-256'), hookToken('github', req.params.workflowId))) return badSig(reply);
    if (event === 'ping') return reply.code(200).send({ ok: true }); // sent when the webhook is added, maybe before the workflow is live
    const x = await target(req.params.workflowId, 'github'); if (!x) return notLive(reply);
    if (!x.secret) return noSecret(reply, 'github', 'token');
    const out = githubEvent(event, req.body, x.t.config); if (!out) return ignored(reply, `Ignored ${event ?? 'event'}; this workflow starts on: ${x.t.config.event}`);
    return start(reply, x, 'GitHub', 'github', [{ key: header(req, 'x-github-delivery') ?? bodyKey(req), out }]);
  });

  // ---------------------------------------------------------------- Shopify (X-Shopify-Hmac-Sha256)
  app.post<{ Params: { workflowId: string } }>('/hooks/shopify/:workflowId', async (req, reply) => {
    const x = await target(req.params.workflowId, 'shopify'); if (!x) return notLive(reply);
    if (!x.secret?.apiSecret) return noSecret(reply, 'shopify', 'API secret key');
    if (!verifyShopify(raw(req), header(req, 'x-shopify-hmac-sha256'), x.secret.apiSecret)) return badSig(reply);
    const topic = header(req, 'x-shopify-topic');
    if (topic && topic !== 'orders/create') return ignored(reply, `Ignored ${topic}`);
    return start(reply, x, 'Shopify', 'shopify', [{ key: header(req, 'x-shopify-event-id') ?? header(req, 'x-shopify-webhook-id') ?? bodyKey(req), out: shopifyOrderEvent(req.body ?? {}) }]);
  });

  // ---------------------------------------------------------------- WooCommerce (X-WC-Webhook-Signature)
  app.post<{ Params: { workflowId: string } }>('/hooks/woocommerce/:workflowId', async (req, reply) => {
    const body = (req.body ?? {}) as any;
    if (!req.rawBody && body.webhook_id) return reply.code(200).send({ ok: true }); // the ping WooCommerce sends when the webhook is saved
    if (!verifyWoo(raw(req), header(req, 'x-wc-webhook-signature'), hookToken('woocommerce', req.params.workflowId))) return badSig(reply);
    const x = await target(req.params.workflowId, 'woocommerce'); if (!x) return notLive(reply);
    const topic = header(req, 'x-wc-webhook-topic');
    if (topic && topic !== 'order.created') return ignored(reply, `Ignored ${topic}`);
    return start(reply, x, 'WooCommerce', 'woocommerce', [{ key: header(req, 'x-wc-webhook-delivery-id') ?? `${body.id}:created`, out: wooOrderEvent(body) }]);
  });

  // ---------------------------------------------------------------- Cashfree (x-webhook-signature + x-webhook-timestamp)
  app.post<{ Params: { workflowId: string } }>('/hooks/cashfree/:workflowId', async (req, reply) => {
    const x = await target(req.params.workflowId, 'cashfree'); if (!x) return notLive(reply);
    if (!x.secret?.secretKey) return noSecret(reply, 'cashfree', 'secret key');
    if (!verifyCashfree(raw(req), header(req, 'x-webhook-timestamp'), header(req, 'x-webhook-signature'), x.secret.secretKey)) return badSig(reply);
    const out = cashfreeEvent(req.body); if (!out) return ignored(reply, `Ignored ${(req.body as any)?.type ?? 'event'}; this workflow starts on successful payments`);
    return start(reply, x, 'Cashfree', 'cashfree', [{ key: out.paymentId ?? bodyKey(req), out }]);
  });

  // ---------------------------------------------------------------- PayPal (verified through PayPal's API)
  app.post<{ Params: { workflowId: string } }>('/hooks/paypal/:workflowId', async (req, reply) => {
    const x = await target(req.params.workflowId, 'paypal'); if (!x) return notLive(reply);
    const webhookId = (x.secret?.hooks?.[x.wf.id]?.id as string | undefined) ?? x.secret?.webhookId;
    if (!x.secret || !webhookId) return noSecret(reply, 'paypal', 'webhook ID');
    const ctx = await buildContext(x.ws, connOf(x.row!));
    const h = Object.fromEntries(['paypal-auth-algo', 'paypal-cert-url', 'paypal-transmission-id', 'paypal-transmission-sig', 'paypal-transmission-time'].map(k => [k, header(req, k)]));
    let ok = false;
    try { ok = await verifyPaypal(ctx, h, raw(req), webhookId); } catch (e: any) { req.log.warn({ err: { message: e?.message } }, 'paypal verify failed'); return reply.code(503).send({ error: 'Could not check the PayPal signature right now' }); }
    if (!ok) return badSig(reply);
    const out = paypalEvent(req.body); if (!out) return ignored(reply, `Ignored ${(req.body as any)?.event_type ?? 'event'}`);
    return start(reply, x, 'PayPal', 'paypal', [{ key: String(out.eventId ?? bodyKey(req)), out }]);
  });

  // ---------------------------------------------------------------- adding the webhook (signed-in editors)
  async function setup(req: FastifyRequest<{ Params: { workflowId: string } }>) {
    const c = need(req, 'editor');
    const wf = await db.getWorkflow(c.workspaceId, req.params.workflowId);
    if (!wf) throw new HttpError(404, 'Workflow not found');
    const t = triggerOf(wf.doc); const appId = t ? TRIGGER_APP[t.type] : undefined;
    if (!t || !appId) throw new HttpError(400, 'This workflow does not start from Trello, Asana, ClickUp, monday.com, Jira, GitHub, Shopify, WooCommerce, Cashfree or PayPal.');
    const connId = t.config.connection;
    const row = connId ? await db.getConnectionSecret<Secret>(c.workspaceId, connId) : null;
    if (!row || row.conn.app !== appId) throw new HttpError(400, `Choose a ${CONNECTORS[appId].name} account on the “${STEPS[t.type].label}” step first.`);
    if (!row.conn.real) throw new HttpError(400, `This is a simulated ${CONNECTORS[appId].name} account. Connect a real one to receive live events.`);
    return { c, wf, t, appId, connId: connId!, row };
  }
  const asHttp = (e: any): never => { if (e?.name === 'StepError' || e?.constructor?.name === 'StepError') throw new HttpError(400, e.message); throw e; };

  app.get<{ Params: { workflowId: string } }>('/api/connectors-b/hooks/:workflowId', async req => {
    const s = await setup(req);
    const info = s.row.secret?.hooks?.[s.wf.id];
    const manual = MANUAL_HOOKS[s.appId];
    return { app: s.appId, address: hookAddress(s.appId, s.wf.id), added: !!info?.id || !!(s.appId === 'paypal' && s.row.secret?.webhookId), automatic: !manual,
      ...(manual ? { howTo: manual } : {}), live: s.wf.status === 'live' };
  });

  app.post<{ Params: { workflowId: string } }>('/api/connectors-b/hooks/:workflowId', async req => {
    const s = await setup(req);
    const address = hookAddress(s.appId, s.wf.id);
    if (MANUAL_HOOKS[s.appId]) return { app: s.appId, address, added: false, automatic: false, howTo: MANUAL_HOOKS[s.appId] };
    if (!/^https:\/\//.test(address) && process.env.NODE_ENV === 'production') throw new HttpError(400, 'PUBLIC_URL must be an https address the app can reach.');
    const ctx = await buildContext(s.c.workspaceId, connOf(s.row));
    const old = s.row.secret?.hooks?.[s.wf.id];
    if (old?.id) await unregisterHook(s.appId, ctx, old).catch(() => undefined);
    if (s.appId === 'asana') await saveHook(s.c.workspaceId, s.connId, s.wf.id, { pendingUntil: Date.now() + 60_000 });
    const info = await registerHook(s.appId, ctx, s.t.config, address, hookToken(s.appId, s.wf.id)).catch(asHttp);
    const now = await db.getConnectionSecret<Secret>(s.c.workspaceId, s.connId); // the Asana handshake may have stored its secret meanwhile
    const saved = now?.secret?.hooks?.[s.wf.id] ?? {};
    await saveHook(s.c.workspaceId, s.connId, s.wf.id, { ...saved, ...info, pendingUntil: undefined, addedAt: new Date().toISOString() });
    await db.audit(s.c.workspaceId, s.c.actor, 'webhook.added', s.wf.id, { app: s.appId });
    return { app: s.appId, address, added: true, automatic: true, detail: `${CONNECTORS[s.appId].name} will now tell EstraFlow about new events. The workflow must be live to run.` };
  });

  app.delete<{ Params: { workflowId: string } }>('/api/connectors-b/hooks/:workflowId', async req => {
    const s = await setup(req);
    const info = s.row.secret?.hooks?.[s.wf.id];
    if (info?.id) await unregisterHook(s.appId, await buildContext(s.c.workspaceId, connOf(s.row)), info).catch(asHttp);
    await saveHook(s.c.workspaceId, s.connId, s.wf.id, null);
    return { app: s.appId, removed: !!info?.id };
  });
}
