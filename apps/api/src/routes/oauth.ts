/**
 * Real connectors (owner: connectors workstream).
 *  GET  /api/oauth/apps                 which apps are set up on this server
 *  POST /api/oauth/:app/start           {scopes, reconnectId?, returnTo?} -> {url}
 *  GET  /oauth/callback/:app            (PUBLIC) provider redirect; stores encrypted tokens; tells the opener tab
 *  POST /api/connections/token          {app, account, secret} API-key apps
 *  POST /api/connections/:id/test       -> {ok, detail}
 *  POST /hooks/razorpay/:workflowId     (PUBLIC) signed Razorpay webhook -> live run
 *  POST /hooks/stripe/:workflowId       (PUBLIC) signed Stripe webhook -> live run
 *  POST /hooks/typeform/:workflowId     (PUBLIC) signed Typeform webhook -> live run
 *  POST /hooks/calendly/:workflowId     (PUBLIC) signed Calendly webhook -> live run
 *  GET|POST /hooks/meta/:workflowId     (PUBLIC) Meta Lead Ads verification and signed lead webhooks -> live run
 *
 * Redirect URI to register with each provider: `${PUBLIC_URL}/oauth/callback/<app>` (dev: http://localhost:8787/oauth/callback/<app>).
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import * as db from '@estraflow/backend';
import { CONNECTORS } from '@estraflow/core';
import { need, parseBody, HttpError } from '../context.js';
import { startRun } from '../runs.js';
import { liveWithTrigger } from './triggers.js';
import {
  ConnectorAuthError, oauthApps, startAuthorization, completeAuthorization, microsoftAdminConsentUrl, createTokenConnection, testConnection, callbackUrl, connectorUrl,
  TOKEN_FIELDS, verifyRazorpay, verifyStripe, verifyTypeform, verifyCalendly, verifyMeta,
} from '../connectors/backend.js';

declare module 'fastify' { interface FastifyRequest { rawBody?: string } }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const webOrigin = () => { try { return new URL(process.env.WEB_URL || 'http://localhost:5173').origin; } catch { return 'http://localhost:5173'; } };
const asHttp = (e: unknown): never => {
  if (e instanceof ConnectorAuthError) throw new HttpError(e.statusCode, e.message);
  throw e;
};

/** The small page shown in the sign-in tab after the provider redirects back. */
export function callbackPage(p: { ok: boolean; title: string; message: string; connectionId?: string; returnTo?: string | null }): string {
  const payload = p.ok ? { type: 'estraflow:connected', connectionId: p.connectionId } : { type: 'estraflow:connect-error', error: p.message };
  const back = p.returnTo ? (p.returnTo.startsWith('/') ? webOrigin() + p.returnTo : p.returnTo) : webOrigin() + '/connections';
  // JSON inside a <script>: escape "<" so the payload cannot close the tag.
  const js = JSON.stringify(payload).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(p.title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#0c111e;color:#e8ebf4;display:grid;place-items:center;min-height:100vh;margin:0}
.box{background:#151c2e;border:1px solid #2a3350;border-radius:16px;padding:28px;width:min(440px,92vw)}h1{font-size:20px;margin:0 0 10px}a{color:#a99cff}</style></head>
<body><div class="box"><h1>${esc(p.title)}</h1><p>${esc(p.message)}</p><p><a href="${esc(back)}">Back to EstraFlow</a></p></div>
<script>(function(){var m=${js};try{if(window.opener){window.opener.postMessage(m,${JSON.stringify(webOrigin())});${p.ok ? 'setTimeout(function(){window.close()},1500);' : ''}}}catch(e){}})();</script></body></html>`;
}

const StartBody = z.object({ scopes: z.array(z.string().max(200)).max(30).default([]), reconnectId: z.string().max(100).optional(), returnTo: z.string().max(500).optional() });
const TokenBody = z.object({ app: z.string().max(50), account: z.string().max(200).default(''), secret: z.record(z.string(), z.string().max(4000)) });

export default async function routes(app: FastifyInstance) {
  // Webhook signatures are computed over the exact bytes received, so keep the raw body (this plugin's routes only).
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = String(body ?? '');
    req.rawBody = raw;
    if (!raw.trim()) return done(null, {});
    try { done(null, JSON.parse(raw)); } catch { const e: any = new Error('The request body is not valid JSON'); e.statusCode = 400; done(e, undefined); }
  });

  // ---------------------------------------------------------------- OAuth
  app.get('/api/oauth/apps', async req => {
    need(req);
    return oauthApps().map(a => ({ ...a, ...(a.auth === 'oauth' ? { redirectUri: callbackUrl(a.app) } : { fields: TOKEN_FIELDS[a.app] ?? [] }) }));
  });

  app.post<{ Params: { app: string } }>('/api/oauth/:app/start', async req => {
    const c = need(req, 'editor');
    if (!c.userId) throw new HttpError(403, 'Connect apps from the EstraFlow web app, not with an API token.');
    const b = parseBody(StartBody, req.body);
    return startAuthorization(c.workspaceId, c.userId, req.params.app, b).catch(asHttp);
  });

  app.get<{ Params: { app: string }; Querystring: Record<string, string> }>('/oauth/callback/:app', async (req, reply) => {
    reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const name = CONNECTORS[req.params.app]?.name ?? 'the app';
    // Microsoft admin consent comes back here with state=admin-consent (no EstraFlow sign-in state).
    if (req.params.app === 'microsoft' && req.query?.state === 'admin-consent') {
      return req.query.admin_consent?.toLowerCase() === 'true'
        ? callbackPage({ ok: true, title: 'EstraFlow approved for your organisation', message: 'Done. Everyone in your organisation can now connect Microsoft 365 with one sign-in. You can close this tab.' })
        : reply.code(400).send(callbackPage({ ok: false, title: 'Approval not completed', message: `Microsoft said: ${req.query.error_description || req.query.error || 'the approval was not completed'}.` }));
    }
    try {
      const r = await completeAuthorization(req.params.app, req.query ?? {});
      return callbackPage({ ok: true, title: `${name} connected`, message: `Connected — you can close this tab. (Account: ${r.account})`, connectionId: r.connectionId, returnTo: r.returnTo });
    } catch (e: any) {
      const msg = e instanceof ConnectorAuthError ? e.message : 'Something went wrong while connecting. Try again from EstraFlow.';
      if (!(e instanceof ConnectorAuthError)) req.log.error({ err: { message: e?.message, name: e?.name } }, 'oauth callback failed');
      return reply.code(400).send(callbackPage({ ok: false, title: `Could not connect ${name}`, message: msg }));
    }
  });

  /** For the "Ask your IT admin" button: the one link an admin opens to approve EstraFlow for the whole organisation. */
  app.get('/api/oauth/microsoft/admin-link', async req => { need(req); return { url: microsoftAdminConsentUrl() }; });

  // ---------------------------------------------------------------- API-key apps and tests
  app.post('/api/connections/token', async req => {
    const c = need(req, 'editor'); const b = parseBody(TokenBody, req.body);
    return createTokenConnection(c.workspaceId, c.actor, b.app, b.account, b.secret).catch(asHttp);
  });
  app.post<{ Params: { id: string } }>('/api/connections/:id/test', async req => {
    const c = need(req, 'editor');
    return testConnection(c.workspaceId, req.params.id).catch(asHttp);
  });

  // ---------------------------------------------------------------- signed app webhooks -> live runs
  /** The live workflow, its trigger and the decrypted secret on the trigger's connection. */
  async function hookTarget(workflowId: string, trigger: string, app: string) {
    const x = await liveWithTrigger(workflowId, [trigger]);
    if (!x) return null;
    const connId = x.t.config.connection;
    const s = connId ? await db.getConnectionSecret<Record<string, string>>(x.ws, connId) : null;
    if (!s || s.conn.app !== app || s.conn.status !== 'active' || !s.secret) return { ...x, secret: null };
    return { ...x, secret: s.secret };
  }
  const notLive = (reply: FastifyReply) => reply.code(404).send({ error: 'No live workflow starts from this app at this address' });
  const noSecret = (reply: FastifyReply, app: string) => reply.code(401).send({ error: `This workflow's ${CONNECTORS[app]?.name ?? app} connection has no signing secret. Add one in Connections.` });
  const badSig = (reply: FastifyReply) => reply.code(401).send({ error: 'The signature does not match' });
  const raw = (req: FastifyRequest) => req.rawBody ?? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
  const header = (req: FastifyRequest, h: string) => { const v = req.headers[h]; return Array.isArray(v) ? v[0] : v; };
  const now = () => new Date().toISOString();

  app.post<{ Params: { workflowId: string } }>('/hooks/razorpay/:workflowId', async (req, reply) => {
    const x = await hookTarget(req.params.workflowId, 'trigger.razorpay', 'razorpay'); if (!x) return notLive(reply);
    if (!x.secret?.webhookSecret) return noSecret(reply, 'razorpay');
    if (!verifyRazorpay(raw(req), header(req, 'x-razorpay-signature'), x.secret.webhookSecret)) return badSig(reply);
    const body = (req.body ?? {}) as any;
    if (x.t.config.event && body.event && body.event !== x.t.config.event) return reply.code(200).send({ accepted: false, reason: `Ignored ${body.event}; this workflow starts on ${x.t.config.event}` });
    const entity = body.payload?.payment?.entity ?? body.payload?.subscription?.entity ?? body.payload?.refund?.entity ?? body.payload?.order?.entity ?? {};
    const triggerOutput = { event: body.event, ...entity, eventId: header(req, 'x-razorpay-event-id') ?? null, accountId: body.account_id ?? null, payload: body.payload, receivedAt: now() };
    if (triggerOutput.eventId && !(await db.claimWebhookEvent(`razorpay:${x.wf.id}:${triggerOutput.eventId}`))) return reply.code(200).send({ accepted: true, duplicate: true });
    const run = await startRun(x.ws, { workflowId: x.wf.id, version: x.live.version, doc: x.live.doc, mode: 'live', source: 'Razorpay', triggerOutput });
    return reply.code(202).send({ accepted: true, runId: run.id });
  });

  app.post<{ Params: { workflowId: string } }>('/hooks/stripe/:workflowId', async (req, reply) => {
    const x = await hookTarget(req.params.workflowId, 'trigger.stripe', 'stripe'); if (!x) return notLive(reply);
    if (!x.secret?.webhookSecret) return noSecret(reply, 'stripe');
    if (!verifyStripe(raw(req), header(req, 'stripe-signature'), x.secret.webhookSecret)) return badSig(reply);
    const body = (req.body ?? {}) as any;
    if (x.t.config.event && body.type && body.type !== x.t.config.event) return reply.code(200).send({ accepted: false, reason: `Ignored ${body.type}; this workflow starts on ${x.t.config.event}` });
    const triggerOutput = { event: body.type, ...(body.data?.object ?? {}), eventId: body.id ?? null, livemode: !!body.livemode, receivedAt: now() };
    if (triggerOutput.eventId && !(await db.claimWebhookEvent(`stripe:${x.wf.id}:${triggerOutput.eventId}`))) return reply.code(200).send({ accepted: true, duplicate: true });
    const run = await startRun(x.ws, { workflowId: x.wf.id, version: x.live.version, doc: x.live.doc, mode: 'live', source: 'Stripe', triggerOutput });
    return reply.code(202).send({ accepted: true, runId: run.id });
  });

  app.post<{ Params: { workflowId: string } }>('/hooks/typeform/:workflowId', async (req, reply) => {
    const x = await hookTarget(req.params.workflowId, 'trigger.typeform', 'typeform'); if (!x) return notLive(reply);
    if (!x.secret?.webhookSecret) return noSecret(reply, 'typeform');
    if (!verifyTypeform(raw(req), header(req, 'typeform-signature'), x.secret.webhookSecret)) return badSig(reply);
    const fr = ((req.body ?? {}) as any).form_response ?? {};
    const run = await startRun(x.ws, { workflowId: x.wf.id, version: x.live.version, doc: x.live.doc, mode: 'live', source: 'Typeform', triggerOutput: typeformOutput(fr) });
    return reply.code(202).send({ accepted: true, runId: run.id });
  });

  app.post<{ Params: { workflowId: string } }>('/hooks/calendly/:workflowId', async (req, reply) => {
    const x = await hookTarget(req.params.workflowId, 'trigger.calendly', 'calendly'); if (!x) return notLive(reply);
    if (!x.secret?.signingKey) return noSecret(reply, 'calendly');
    if (!verifyCalendly(raw(req), header(req, 'calendly-webhook-signature'), x.secret.signingKey)) return badSig(reply);
    const body = (req.body ?? {}) as any, p = body.payload ?? {};
    if (x.t.config.event && body.event && body.event !== x.t.config.event) return reply.code(200).send({ accepted: false, reason: `Ignored ${body.event}` });
    const triggerOutput = {
      event: body.event, name: p.name, email: p.email, eventType: p.scheduled_event?.name, startTime: p.scheduled_event?.start_time, endTime: p.scheduled_event?.end_time,
      timezone: p.timezone, cancelUrl: p.cancel_url, rescheduleUrl: p.reschedule_url, cancelReason: p.cancellation?.reason ?? null,
      answers: Object.fromEntries((p.questions_and_answers ?? []).map((qa: any) => [qa.question, qa.answer])), receivedAt: now(),
    };
    const run = await startRun(x.ws, { workflowId: x.wf.id, version: x.live.version, doc: x.live.doc, mode: 'live', source: 'Calendly', triggerOutput });
    return reply.code(202).send({ accepted: true, runId: run.id });
  });

  // Meta asks once to verify the address (GET), then posts signed lead notifications.
  app.get<{ Params: { workflowId: string }; Querystring: Record<string, string> }>('/hooks/meta/:workflowId', async (req, reply) => {
    const x = await hookTarget(req.params.workflowId, 'trigger.metaleads', 'metaleads'); if (!x) return notLive(reply);
    const qy = req.query ?? {};
    if (qy['hub.mode'] === 'subscribe' && x.secret?.verifyToken && qy['hub.verify_token'] === x.secret.verifyToken) return reply.type('text/plain').send(String(qy['hub.challenge'] ?? ''));
    return reply.code(403).send({ error: 'The verify token does not match' });
  });
  app.post<{ Params: { workflowId: string } }>('/hooks/meta/:workflowId', async (req, reply) => {
    const x = await hookTarget(req.params.workflowId, 'trigger.metaleads', 'metaleads'); if (!x) return notLive(reply);
    if (!x.secret?.appSecret) return noSecret(reply, 'metaleads');
    if (!verifyMeta(raw(req), header(req, 'x-hub-signature-256'), x.secret.appSecret)) return badSig(reply);
    const leads = ((req.body as any)?.entry ?? []).flatMap((e: any) => (e.changes ?? []).filter((c: any) => c.field === 'leadgen').map((c: any) => c.value ?? {}));
    const runs: string[] = [];
    for (const v of leads) {
      if (x.t.config.formId && String(v.form_id) !== x.t.config.formId.trim()) continue;
      const lead = await fetchMetaLead(String(v.leadgen_id ?? ''), x.secret.pageAccessToken);
      const triggerOutput = { leadId: v.leadgen_id, formId: v.form_id, pageId: v.page_id, adId: v.ad_id ?? null, createdTime: v.created_time ? new Date(Number(v.created_time) * 1000).toISOString() : null, ...lead, receivedAt: now() };
      runs.push((await startRun(x.ws, { workflowId: x.wf.id, version: x.live.version, doc: x.live.doc, mode: 'live', source: 'Meta Lead Ads', triggerOutput })).id);
    }
    return reply.code(runs.length ? 202 : 200).send({ accepted: runs.length > 0, runIds: runs });
  });
}

/** Typeform answers keyed by the question's ref (or title). */
export function typeformOutput(fr: any) {
  const titles: Record<string, string> = Object.fromEntries((fr.definition?.fields ?? []).map((f: any) => [f.id, f.title]));
  const answers: Record<string, unknown> = {};
  for (const a of fr.answers ?? []) {
    const key = a.field?.ref && !/^[0-9a-f-]{20,}$/i.test(a.field.ref) ? a.field.ref : titles[a.field?.id] ?? a.field?.id;
    answers[key] = a.text ?? a.email ?? a.number ?? a.boolean ?? a.date ?? a.url ?? a.phone_number ?? a.file_url ?? a.choice?.label ?? a.choices?.labels ?? a.payment ?? null;
  }
  return { formId: fr.form_id, formTitle: fr.definition?.title, submittedAt: fr.submitted_at, responseId: fr.token, answers, hidden: fr.hidden ?? {}, receivedAt: new Date().toISOString() };
}

/** Lead fields from the Graph API (needs leads_retrieval and a Page access token). */
async function fetchMetaLead(leadId: string, pageToken?: string): Promise<{ fields: Record<string, string>; fetchError?: string }> {
  if (!leadId || !pageToken) return { fields: {}, fetchError: 'No Page access token on the connection, so only the lead id is known.' };
  try {
    const u = `https://graph.facebook.com/v21.0/${encodeURIComponent(leadId)}?fields=field_data,created_time,form_id&access_token=${encodeURIComponent(pageToken)}`;
    const res = await fetch(connectorUrl(u), { signal: AbortSignal.timeout(10_000) });
    const b: any = await res.json().catch(() => null);
    if (!res.ok) return { fields: {}, fetchError: `Meta did not return the lead (${b?.error?.message ?? res.status}).` };
    return { fields: Object.fromEntries((b?.field_data ?? []).map((f: any) => [f.name, (f.values ?? []).join(', ')])) };
  } catch { return { fields: {}, fetchError: 'Meta could not be reached to read the lead.' }; }
}
