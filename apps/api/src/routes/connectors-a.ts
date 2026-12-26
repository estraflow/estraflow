/**
 * Connector group A: public webhook routes (signature-checked) and trigger set-up. Owned by the group-a connectors engineer.
 *  POST /hooks/telegram/:workflowId   (PUBLIC) Telegram update; X-Telegram-Bot-Api-Secret-Token must match -> live run
 *  POST /hooks/jotform/:workflowId    (PUBLIC) Jotform submission (multipart); ?key= must match -> live run
 *  POST /hooks/tally/:workflowId      (PUBLIC) Tally response; Tally-Signature (base64 HMAC-SHA256) -> live run
 *  POST /hooks/calcom/:workflowId     (PUBLIC) Cal.com booking; X-Cal-Signature-256 (hex HMAC-SHA256) -> live run
 *  POST /hooks/freshdesk/:workflowId  (PUBLIC) Freshdesk automation webhook; ?key= must match -> live run
 *  POST /api/connectors-a/setup/:workflowId  (editor) registers the webhook with Telegram / Jotform, or returns the address and
 *                                            plain steps to paste it (Tally, Cal.com, Freshdesk). Safe to call again.
 * Every address needs PUBLIC_URL to be reachable from the internet.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import * as db from '@estraflow/backend';
import { config } from '@estraflow/backend';
import { CONNECTORS, triggerOf } from '@estraflow/core';
import { need, HttpError } from '../context.js';
import { startRun } from '../runs.js';
import { liveWithTrigger } from './triggers.js';
import { connectorUrl } from '../connectors/backend.js';

declare module 'fastify' { interface FastifyRequest { rawBody?: string } }

// ---------------------------------------------------------------- pure helpers (unit tested)

const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
/** A per-workflow secret derived from the server key: used as Telegram's secret token and the ?key= of Jotform and Freshdesk addresses. */
export function hookKey(app: string, workflowId: string, secretKey = config.secretKey): string {
  return createHmac('sha256', secretKey).update(`group-a:${app}:${workflowId}`).digest('base64url').slice(0, 40);
}
export function verifyKey(given: string | undefined, expected: string): boolean { return !!given && safeEq(given, expected); }
/** Tally: Tally-Signature = base64 HMAC-SHA256 of the JSON body with the signing secret. Tally signs JSON.stringify(payload), which matches the raw bytes; both are tried. */
export function verifyTally(raw: string, header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const sig = (s: string) => createHmac('sha256', secret).update(s).digest('base64');
  if (safeEq(sig(raw), header)) return true;
  try { return safeEq(sig(JSON.stringify(JSON.parse(raw))), header); } catch { return false; }
}
/** Cal.com: X-Cal-Signature-256 = hex HMAC-SHA256 of the raw body with the webhook secret. */
export function verifyCal(raw: string, header: string | undefined, secret: string): boolean {
  if (!header || !secret || header === 'no-secret-provided') return false;
  return safeEq(createHmac('sha256', secret).update(raw).digest('hex'), header.trim().toLowerCase());
}

/** Text fields of a multipart/form-data body (files are skipped). */
export function parseMultipart(raw: string, contentType: string): Record<string, string> {
  const b = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i); if (!b) return {};
  const boundary = '--' + (b[1] ?? b[2]).trim();
  const out: Record<string, string> = {};
  for (const part of raw.split(boundary)) {
    const i = part.indexOf('\r\n\r\n'); if (i < 0) continue;
    const head = part.slice(0, i), name = head.match(/name="([^"]*)"/i)?.[1];
    if (!name || /filename=/i.test(head)) continue;
    out[name] = part.slice(i + 4).replace(/\r\n$/, '');
  }
  return out;
}

const unix = (t: unknown) => (typeof t === 'number' ? new Date(t * 1000).toISOString() : null);
/** A Telegram update -> trigger output (null for updates that are not messages). */
export function telegramOutput(u: any) {
  const m = u?.message ?? u?.channel_post ?? u?.edited_message ?? u?.edited_channel_post;
  if (!m) return null;
  const f = m.from ?? {};
  return {
    updateId: u.update_id, messageId: m.message_id, chatId: m.chat?.id, chatType: m.chat?.type, chatTitle: m.chat?.title ?? null,
    from: { id: f.id ?? null, name: [f.first_name, f.last_name].filter(Boolean).join(' ') || (m.chat?.title ?? null), username: f.username ?? null },
    text: m.text ?? m.caption ?? '', edited: !!(u.edited_message || u.edited_channel_post), hasPhoto: !!m.photo, hasDocument: !!m.document, date: unix(m.date),
  };
}
/** Jotform "q3_fullName" -> "fullName"; name objects {first,last} -> "First Last". */
export function jotformOutput(f: Record<string, string>) {
  let raw: Record<string, unknown> = {};
  try { raw = JSON.parse(f.rawRequest || '{}'); } catch { raw = {}; }
  const answers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const m = k.match(/^q\d+_(.+)$/); if (!m) continue;
    const o = v as any;
    const val = o && typeof o === 'object' && !Array.isArray(o)
      ? ('first' in o || 'last' in o ? [o.first, o.middle, o.last].filter(Boolean).join(' ') : 'full' in o ? o.full : Object.values(o).filter(x => x !== '').join(' '))
      : v;
    answers[m[1]] = val;
  }
  return { formId: f.formID ?? null, formTitle: f.formTitle ?? null, submissionId: f.submissionID ?? null, answers, receivedAt: new Date().toISOString() };
}
/** Tally answers keyed by question label; choice ids become option text. */
export function tallyOutput(body: any) {
  const d = body?.data ?? {};
  const answers: Record<string, unknown> = {};
  for (const fl of d.fields ?? []) {
    if (fl.type === 'CHECKBOXES' && typeof fl.value === 'boolean') continue; // per-option booleans repeat the main field
    const opts: Record<string, string> = Object.fromEntries((fl.options ?? []).map((o: any) => [o.id, o.text]));
    let v = fl.value;
    if (Array.isArray(v) && fl.options) v = v.map((x: any) => opts[x] ?? x);
    if (Array.isArray(v) && v.length && typeof v[0] === 'object' && v[0]?.url) v = v.map((x: any) => x.url);
    if (Array.isArray(v) && fl.type !== 'CHECKBOXES' && fl.type !== 'MULTI_SELECT' && v.length === 1) v = v[0];
    answers[fl.label || fl.key] = v ?? null;
  }
  return { eventId: body?.eventId ?? null, formId: d.formId ?? null, formName: d.formName ?? null, responseId: d.responseId ?? null, submittedAt: d.createdAt ?? body?.createdAt ?? null, answers, receivedAt: new Date().toISOString() };
}
export const CAL_EVENTS: Record<string, string> = { created: 'BOOKING_CREATED', cancelled: 'BOOKING_CANCELLED', rescheduled: 'BOOKING_RESCHEDULED' };
const CAL_LABEL: Record<string, string> = { BOOKING_CREATED: 'Booking created', BOOKING_CANCELLED: 'Booking cancelled', BOOKING_RESCHEDULED: 'Booking rescheduled' };
export function calOutput(body: any) {
  const p = body?.payload ?? {};
  const a = (p.attendees ?? [])[0] ?? {};
  const answers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p.responses ?? {})) if (!['name', 'email'].includes(k)) answers[k] = (v as any)?.value ?? v;
  return {
    event: body?.triggerEvent ?? null, bookingId: p.bookingId ?? null, uid: p.uid ?? null, title: p.title ?? null, startTime: p.startTime ?? null, endTime: p.endTime ?? null,
    attendeeName: a.name ?? null, attendeeEmail: a.email ?? null, attendees: (p.attendees ?? []).map((x: any) => ({ name: x.name, email: x.email, timeZone: x.timeZone })),
    organizer: p.organizer?.name ?? null, organizerEmail: p.organizer?.email ?? null, location: p.location ?? null, cancellationReason: p.cancellationReason ?? null,
    rescheduledFrom: p.rescheduleUid ?? p.fromReschedule ?? null, answers, receivedAt: new Date().toISOString(),
  };
}
/** The JSON users paste into the Freshdesk automation webhook (placeholders filled by Freshdesk). */
export const FRESHDESK_BODY = '{"ticketId": "{{ticket.id}}", "subject": "{{ticket.subject}}", "description": "{{ticket.description_text}}", "status": "{{ticket.status}}", "priority": "{{ticket.priority}}", "requesterName": "{{ticket.requester.name}}", "requesterEmail": "{{ticket.requester.email}}", "url": "{{ticket.url}}"}';
export function freshdeskOutput(b: any) {
  if (typeof b?._unparsed === 'string') {
    const t = b._unparsed as string, pick = (k: string) => t.match(new RegExp(`"${k}"\\s*:\\s*"([^"]*)"`))?.[1] ?? null;
    b = { ticketId: pick('ticketId'), status: pick('status'), priority: pick('priority'), requesterName: pick('requesterName'), requesterEmail: pick('requesterEmail'), url: pick('url'),
      subject: t.match(/"subject"\s*:\s*"([\s\S]*?)",\s*"description"/)?.[1] ?? null, description: t.match(/"description"\s*:\s*"([\s\S]*?)",\s*"status"/)?.[1] ?? null };
  }
  const id = Number(b?.ticketId ?? b?.ticket_id ?? b?.id);
  return {
    ticketId: Number.isFinite(id) ? id : null, subject: b?.subject ?? null, description: b?.description ?? null, status: b?.status ?? null, priority: b?.priority ?? null,
    requesterName: b?.requesterName ?? null, requesterEmail: b?.requesterEmail ?? null, url: b?.url ?? null, receivedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------- routes

const baseUrl = () => config.publicUrl.replace(/\/+$/, '');
export const hookAddress = (app: string, workflowId: string, keyed: boolean) => `${baseUrl()}/hooks/${app}/${workflowId}${keyed ? `?key=${hookKey(app, workflowId)}` : ''}`;

export default async function routes(app: FastifyInstance) {
  // Signatures are computed over the exact bytes received, so keep the raw body (this plugin's routes only).
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = String(body ?? ''); req.rawBody = raw;
    if (!raw.trim()) return done(null, {});
    try { done(null, JSON.parse(raw)); } catch {
      // Freshdesk fills placeholders without escaping quotes, so a ticket with a quote can arrive as broken JSON. Keep it and read what we can.
      if (req.url.startsWith('/hooks/freshdesk/')) return done(null, { _unparsed: raw });
      const e: any = new Error('The request body is not valid JSON'); e.statusCode = 400; done(e, undefined);
    }
  });
  app.addContentTypeParser('multipart/form-data', { parseAs: 'string' }, (req, body, done) => {
    const raw = String(body ?? ''); req.rawBody = raw;
    done(null, parseMultipart(raw, String(req.headers['content-type'] ?? '')));
  });

  /** The live workflow, its trigger and the decrypted secret on the trigger's connection. */
  async function target(workflowId: string, trigger: string, appId: string) {
    const x = await liveWithTrigger(workflowId, [trigger]); if (!x) return null;
    const connId = x.t.config.connection;
    const s = connId ? await db.getConnectionSecret<Record<string, string>>(x.ws, connId) : null;
    const ok = !!s && s.conn.app === appId && s.conn.status === 'active' && !!s.secret;
    return { ...x, secret: ok ? s!.secret! : null };
  }
  type Target = NonNullable<Awaited<ReturnType<typeof target>>>;
  const notLive = (reply: FastifyReply) => reply.code(404).send({ error: 'No live workflow starts from this app at this address' });
  const noConn = (reply: FastifyReply, a: string) => reply.code(401).send({ error: `This workflow has no working ${CONNECTORS[a]?.name ?? a} connection. Choose one on its first step.` });
  const badSig = (reply: FastifyReply) => reply.code(401).send({ error: 'The signature does not match' });
  const header = (req: FastifyRequest, h: string) => { const v = req.headers[h]; return Array.isArray(v) ? v[0] : v; };
  const raw = (req: FastifyRequest) => req.rawBody ?? JSON.stringify(req.body ?? {});
  async function go(reply: FastifyReply, x: Target, source: string, triggerOutput: unknown, dedupe?: string) {
    if (dedupe && !(await db.claimWebhookEvent(dedupe))) return reply.code(200).send({ accepted: true, duplicate: true });
    const run = await startRun(x.ws, { workflowId: x.wf.id, version: x.live.version, doc: x.live.doc, mode: 'live', source, triggerOutput });
    return reply.code(202).send({ accepted: true, runId: run.id });
  }

  app.post<{ Params: { workflowId: string } }>('/hooks/telegram/:workflowId', async (req, reply) => {
    const id = req.params.workflowId;
    // Check the secret token first, so strangers learn nothing about the workflow.
    if (!verifyKey(header(req, 'x-telegram-bot-api-secret-token'), hookKey('telegram', id))) return badSig(reply);
    const x = await target(id, 'trigger.telegram', 'telegram'); if (!x) return notLive(reply);
    if (!x.secret) return noConn(reply, 'telegram');
    const out = telegramOutput(req.body);
    if (!out) return reply.code(200).send({ accepted: false, reason: 'Not a message' });
    return go(reply, x, 'Telegram', { ...out, receivedAt: new Date().toISOString() }, `telegram:${x.wf.id}:${out.updateId}`);
  });

  app.post<{ Params: { workflowId: string }; Querystring: { key?: string } }>('/hooks/jotform/:workflowId', async (req, reply) => {
    const id = req.params.workflowId;
    if (!verifyKey(req.query?.key, hookKey('jotform', id))) return badSig(reply);
    const x = await target(id, 'trigger.jotform', 'jotform'); if (!x) return notLive(reply);
    if (!x.secret) return noConn(reply, 'jotform');
    const out = jotformOutput((req.body ?? {}) as Record<string, string>);
    const want = String(x.t.config.formId ?? '').trim();
    if (want && out.formId && String(out.formId) !== want) return reply.code(200).send({ accepted: false, reason: `Ignored form ${out.formId}` });
    return go(reply, x, 'Jotform', out, out.submissionId ? `jotform:${x.wf.id}:${out.submissionId}` : undefined);
  });

  app.post<{ Params: { workflowId: string } }>('/hooks/tally/:workflowId', async (req, reply) => {
    const x = await target(req.params.workflowId, 'trigger.tally', 'tally'); if (!x) return notLive(reply);
    if (!x.secret?.signingSecret) return noConn(reply, 'tally');
    if (!verifyTally(raw(req), header(req, 'tally-signature'), x.secret.signingSecret)) return badSig(reply);
    const body = (req.body ?? {}) as any;
    if (body.eventType && body.eventType !== 'FORM_RESPONSE') return reply.code(200).send({ accepted: false, reason: `Ignored ${body.eventType}` });
    const out = tallyOutput(body);
    return go(reply, x, 'Tally', out, out.eventId ? `tally:${x.wf.id}:${out.eventId}` : undefined);
  });

  app.post<{ Params: { workflowId: string } }>('/hooks/calcom/:workflowId', async (req, reply) => {
    const x = await target(req.params.workflowId, 'trigger.calcom', 'calcom'); if (!x) return notLive(reply);
    if (!x.secret?.webhookSecret) return noConn(reply, 'calcom');
    if (!verifyCal(raw(req), header(req, 'x-cal-signature-256'), x.secret.webhookSecret)) return badSig(reply);
    const body = (req.body ?? {}) as any;
    if (body.triggerEvent === 'PING') return reply.code(200).send({ accepted: true, ping: true });
    const want = CAL_EVENTS[String(x.t.config.event || 'created')] ?? 'BOOKING_CREATED';
    if (body.triggerEvent !== want) return reply.code(200).send({ accepted: false, reason: `Ignored ${body.triggerEvent}; this workflow starts on ${want}` });
    const out = calOutput(body);
    return go(reply, x, 'Cal.com', out, out.uid ? `calcom:${x.wf.id}:${want}:${out.uid}:${body.createdAt ?? ''}` : undefined);
  });

  app.post<{ Params: { workflowId: string }; Querystring: { key?: string } }>('/hooks/freshdesk/:workflowId', async (req, reply) => {
    const id = req.params.workflowId;
    if (!verifyKey(req.query?.key ?? header(req, 'x-estraflow-key'), hookKey('freshdesk', id))) return badSig(reply);
    const x = await target(id, 'trigger.freshdesk', 'freshdesk'); if (!x) return notLive(reply);
    if (!x.secret) return noConn(reply, 'freshdesk');
    const out = freshdeskOutput(req.body ?? {});
    return go(reply, x, 'Freshdesk', out, out.ticketId ? `freshdesk:${x.wf.id}:${out.ticketId}` : undefined);
  });

  // ---------------------------------------------------------------- set-up (signed-in editors)
  app.post<{ Params: { workflowId: string } }>('/api/connectors-a/setup/:workflowId', async req => {
    const c = need(req, 'editor');
    const wf = await db.getWorkflow(c.workspaceId, req.params.workflowId);
    if (!wf) throw new HttpError(404, 'Workflow not found');
    const live = await db.getLiveDoc(c.workspaceId, wf.id);
    const t = triggerOf(live?.doc ?? wf.doc);
    const kind = t?.type.replace(/^trigger\./, '') ?? '';
    if (!t || !['telegram', 'jotform', 'tally', 'calcom', 'freshdesk'].includes(kind)) throw new HttpError(400, 'This workflow does not start from Telegram, Jotform, Tally, Cal.com or Freshdesk.');
    const s = t.config.connection ? await db.getConnectionSecret<Record<string, string>>(c.workspaceId, t.config.connection) : null;
    if (!s || s.conn.app !== kind || !s.secret) throw new HttpError(400, `Choose a ${CONNECTORS[kind]?.name} account on the first step, then try again.`);
    const local = /^http:\/\/(localhost|127\.|\[::1\])/.test(baseUrl());
    const warning = local ? 'EstraFlow is running on this computer only, so the app cannot reach it yet. Set PUBLIC_URL to an internet address first.' : null;
    const note = wf.status !== 'live' ? 'Remember to make the workflow live. Until then, nothing starts it.' : null;

    if (kind === 'telegram') {
      const address = hookAddress('telegram', wf.id, false);
      const r = await fetch(connectorUrl(`https://api.telegram.org/bot${s.secret.botToken}/setWebhook`), { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ url: address, secret_token: hookKey('telegram', wf.id), allowed_updates: ['message', 'channel_post'] }) }).catch(() => null);
      if (!r) throw new HttpError(502, 'Telegram could not be reached. Try again in a minute.');
      const b: any = await r.json().catch(() => null);
      if (!b?.ok) throw new HttpError(400, r.status === 401 || r.status === 404 ? 'Telegram refused the bot token. Update the connection in Your apps.' : `Telegram did not accept the address. Telegram said: ${b?.description ?? r.status}`);
      return { app: 'telegram', registered: true, address, steps: ['Done. Messages to your bot now start this workflow.', 'One bot can start only one workflow. Setting up another workflow with the same bot moves its messages there.'], warning, note };
    }
    if (kind === 'jotform') {
      const formId = String(t.config.formId ?? '').trim();
      if (!/^\d{5,20}$/.test(formId)) throw new HttpError(400, 'Add the Jotform form ID on the first step (the long number at the end of the form’s address).');
      const region = String(s.secret.region ?? '').toLowerCase();
      const api = /eu/.test(region) ? 'https://eu-api.jotform.com' : /hipaa/.test(region) ? 'https://hipaa-api.jotform.com' : 'https://api.jotform.com';
      const address = hookAddress('jotform', wf.id, true);
      const headers = { APIKEY: s.secret.apiKey };
      const cur: any = await fetch(connectorUrl(`${api}/form/${formId}/webhooks`), { headers, signal: AbortSignal.timeout(15_000) }).then(r => r.json()).catch(() => null);
      if (cur?.responseCode === 401) throw new HttpError(400, 'Jotform refused the API key, or the key cannot see this form. Use a key with Full Access.');
      if (cur?.responseCode === 404 || cur?.responseCode === 403) throw new HttpError(400, `Jotform has no form ${formId} for this account.`);
      const exists = cur?.content && Object.values(cur.content).includes(address);
      if (!exists) {
        const r = await fetch(connectorUrl(`${api}/form/${formId}/webhooks`), { method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ webhookURL: address }).toString(), signal: AbortSignal.timeout(15_000) }).catch(() => null);
        const b: any = await r?.json().catch(() => null);
        if (!r || b?.responseCode !== 200) throw new HttpError(400, `Jotform did not add the webhook. Jotform said: ${b?.message ?? r?.status ?? 'no answer'}`);
      }
      return { app: 'jotform', registered: true, address, steps: ['Done. New submissions of this form now start this workflow.'], warning, note };
    }
    if (kind === 'tally') {
      return { app: 'tally', registered: false, address: hookAddress('tally', wf.id, false), warning, note,
        steps: ['In Tally, open your form and go to Integrations › Webhooks › Connect.', 'Paste the address below as the “Endpoint URL”.', 'Turn on “Signing secret” and paste the same secret you saved in EstraFlow. Save.'] };
    }
    if (kind === 'calcom') {
      const ev = CAL_LABEL[CAL_EVENTS[String(t.config.event || 'created')] ?? 'BOOKING_CREATED'];
      return { app: 'calcom', registered: false, address: hookAddress('calcom', wf.id, false), warning, note,
        steps: ['In Cal.com, go to Settings › Developer › Webhooks › New.', 'Paste the address below as the “Subscriber URL”.', `Tick “${ev}”, paste the same secret you saved in EstraFlow, and save.`] };
    }
    return { app: 'freshdesk', registered: false, address: hookAddress('freshdesk', wf.id, true), body: FRESHDESK_BODY, warning, note,
      steps: ['In Freshdesk, go to Admin › Workflows › Automations › Ticket creation › New rule.', 'Name it “Send to EstraFlow”. Under “Perform these actions”, choose “Trigger webhook”.', 'Request type POST, paste the address below as the URL, choose JSON, choose “Advanced” content and paste the text below. Save.'] };
  });
}
