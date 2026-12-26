/**
 * Connector group C: public webhook routes (signature-checked). Owned by the group-c connectors engineer.
 *
 * These apps send ONE webhook address per developer app (not one per workflow), so each route finds the live workflows
 * whose trigger uses a connection for the company / organisation / account in the event, and starts one run each.
 * Every route answers quickly and does the work in the background (QuickBooks and Zoom wait only ~3 seconds).
 *
 *  POST     /hooks/quickbooks   intuit-signature (QUICKBOOKS_WEBHOOK_VERIFIER); CloudEvents and the older format
 *  POST     /hooks/xero         x-xero-signature (XERO_WEBHOOK_KEY); "intent to receive" = 200 signed / 401 unsigned
 *  GET|POST /hooks/dropbox      ?challenge= echo; X-Dropbox-Signature (DROPBOX_CLIENT_SECRET); then list_folder/continue
 *  POST     /hooks/zoom         endpoint.url_validation; x-zm-signature (ZOOM_WEBHOOK_SECRET_TOKEN)
 *
 * QuickBooks sends the company id (realmId) on the sign-in callback URL; the shared callback does not keep it,
 * so a listener here adds it to the new connection (see rememberQuickbooksCompany).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as db from '@estraflow/backend';
import { triggerOf, type WorkflowDoc } from '@estraflow/core';
import { startRun } from '../runs.js';
import { buildContext } from '../../../worker/src/connectors/index.js';
import type { ConnCtx } from '../../../worker/src/connectors/http.js';
import { verifyQuickbooks, verifyXero, verifyDropbox, verifyZoom, zoomValidation, qboEvents, qboMatches, xeroMatches, zoomMatches, zoomOutput } from '../../../worker/src/connectors/extra/c/webhooks.js';
import { qbo } from '../../../worker/src/connectors/extra/c/quickbooks.js';
import { xero } from '../../../worker/src/connectors/extra/c/xero.js';
import { dropboxNewFiles } from '../../../worker/src/connectors/extra/c/dropbox.js';
import { bookmarkAt } from '../../../worker/src/connectors/extra/c/shared.js';

/** Swappable in tests: how runs start, how a connection becomes a context, and how background work is run. */
export const hookDeps = {
  startRun: startRun as (ws: string, p: { workflowId: string; version: number; doc: WorkflowDoc; mode: 'live'; source: string; triggerOutput: unknown }) => Promise<{ id: string }>,
  context: (ws: string, c: Conn): Promise<ConnCtx> => buildContext(ws, { id: c.id, app: c.app, account: c.account, scopes: c.scopes, real: true }),
  defer: (p: Promise<unknown>) => { void p.catch(e => console.error('[connectors-c] webhook work failed:', e?.message ?? e)); },
};

interface Conn { id: string; ws: string; app: string; account: string; scopes: string[]; meta: Record<string, any> }
interface Target { ws: string; workflowId: string; version: number; doc: WorkflowDoc; config: Record<string, string>; conn: Conn }

/** Active real connections of `app` whose meta[key] equals `value`. */
async function connectionsBy(app: string, key: string, value: string): Promise<Conn[]> {
  if (!value) return [];
  const r = await db.q(`select id, workspace_id, app, account, scopes, meta from connections where app=$1 and status='active' and real=true and meta->>$2 = $3`, [app, key, value]);
  return r.rows.map((x: any) => ({ id: x.id, ws: x.workspace_id, app: x.app, account: x.account, scopes: x.scopes ?? [], meta: x.meta ?? {} }));
}
/** Live workflows that start with `trigger` on one of these connections. */
async function liveTargets(trigger: string, conns: Conn[]): Promise<Target[]> {
  if (!conns.length) return [];
  const byId = new Map(conns.map(c => [c.id, c]));
  const r = await db.q(`select w.id, w.workspace_id, v.version, v.doc from workflows w join workflow_versions v on v.workflow_id=w.id and v.version=w.live_version
    where w.status='live' and w.workspace_id = any($1) and v.doc->'nodes' @> $2::jsonb`, [[...new Set(conns.map(c => c.ws))], JSON.stringify([{ type: trigger }])]);
  const out: Target[] = [];
  for (const row of r.rows) {
    const t = triggerOf(row.doc);
    const conn = t?.type === trigger ? byId.get(String(t.config?.connection ?? '')) : undefined;
    if (t && conn && conn.ws === row.workspace_id) out.push({ ws: row.workspace_id, workflowId: row.id, version: row.version, doc: row.doc, config: t.config ?? {}, conn });
  }
  return out;
}
async function fire(t: Target, source: string, key: string, triggerOutput: unknown): Promise<string | null> {
  if (!(await db.claimWebhookEvent(key))) return null; // a retried delivery
  return (await hookDeps.startRun(t.ws, { workflowId: t.workflowId, version: t.version, doc: t.doc, mode: 'live', source, triggerOutput })).id;
}

const header = (req: FastifyRequest, h: string) => { const v = req.headers[h]; return Array.isArray(v) ? v[0] : v; };
const rawOf = (req: FastifyRequest) => (req as any).rawBody as string ?? '';
const notSetUp = (reply: FastifyReply, what: string) => reply.code(503).send({ error: `${what} webhooks are not set up on this server yet (see docs/connectors-setup.md, Group C).` });

// ---------------------------------------------------------------- QuickBooks

export async function handleQuickbooks(body: unknown): Promise<string[]> {
  const runs: string[] = [];
  for (const e of qboEvents(body)) {
    const targets = await liveTargets('trigger.quickbooks', await connectionsBy('quickbooks', 'realmId', e.realmId));
    for (const t of targets.filter(x => qboMatches(x.config.event, e))) {
      let details: Record<string, unknown> = {};
      try {
        const ctx = await hookDeps.context(t.ws, t.conn);
        const r = await qbo(ctx, `/${e.entity.toLowerCase()}/${encodeURIComponent(e.id)}`);
        details = { [e.entity.toLowerCase()]: r.body?.[e.entity] ?? null };
      } catch (err: any) { details = { fetchError: `Could not read the ${e.entity.toLowerCase()} from QuickBooks: ${err?.message ?? 'unknown error'}` }; }
      const out = { event: `${e.entity} ${e.operation === 'Create' ? 'created' : e.operation.toLowerCase()}`, entity: e.entity, id: e.id, operation: e.operation, realmId: e.realmId, changedAt: e.time, ...details, receivedAt: new Date().toISOString() };
      const id = await fire(t, 'QuickBooks', `quickbooks:${t.workflowId}:${e.eventId}`, out);
      if (id) runs.push(id);
    }
  }
  return runs;
}

/** Adds the company id from the callback URL to a new QuickBooks connection, and names it after the company. */
export async function saveQuickbooksCompany(connectionId: string, realmId: string): Promise<void> {
  const row = (await db.q(`update connections set meta = coalesce(meta,'{}'::jsonb) || jsonb_build_object('realmId', $2::text) where id=$1 and app='quickbooks' returning id, workspace_id, account, scopes, meta`, [connectionId, realmId])).rows[0];
  if (!row) return;
  try {
    const ctx = await hookDeps.context(row.workspace_id, { id: row.id, ws: row.workspace_id, app: 'quickbooks', account: row.account, scopes: row.scopes ?? [], meta: row.meta });
    const name = (await qbo(ctx, `/companyinfo/${realmId}`)).body?.CompanyInfo?.CompanyName;
    if (name) await db.q(`update connections set account=$2, meta = meta || jsonb_build_object('companyName', $2::text, 'signedInAs', $3::text) where id=$1`, [connectionId, name, row.account]);
  } catch { /* the label stays the email; runs still work */ }
}
function rememberQuickbooksCompany(req: IncomingMessage, res: ServerResponse): void {
  if (!req.url?.startsWith('/oauth/callback/quickbooks')) return;
  const realm = new URL(req.url, 'http://local').searchParams.get('realmId');
  if (!realm || !/^\d{1,30}$/.test(realm)) return;
  const end = res.end.bind(res) as (...a: any[]) => ServerResponse;
  (res as any).end = (chunk?: any, ...rest: any[]) => {
    // The callback page carries the new connection's id; only a completed sign-in has one.
    const m = String(chunk ?? '').match(/"connectionId":"([A-Za-z0-9_-]{4,80})"/);
    if (m && res.statusCode < 400) hookDeps.defer(saveQuickbooksCompany(m[1], realm));
    return end(chunk, ...rest);
  };
}

// ---------------------------------------------------------------- Xero

export async function handleXero(body: any): Promise<string[]> {
  const runs: string[] = [];
  for (const e of body?.events ?? []) {
    const targets = await liveTargets('trigger.xero', await connectionsBy('xero', 'tenantId', String(e.tenantId ?? '')));
    for (const t of targets.filter(x => xeroMatches(x.config.event, e))) {
      const cat = String(e.eventCategory).toUpperCase(), kind = cat === 'CONTACT' ? 'contact' : 'invoice';
      let details: Record<string, unknown> = {};
      try {
        const ctx = await hookDeps.context(t.ws, t.conn);
        const r = await xero(ctx, `/${kind === 'contact' ? 'Contacts' : 'Invoices'}/${encodeURIComponent(e.resourceId)}`);
        details = { [kind]: (kind === 'contact' ? r.body?.Contacts : r.body?.Invoices)?.[0] ?? null };
      } catch (err: any) { details = { fetchError: `Could not read the ${kind} from Xero: ${err?.message ?? 'unknown error'}` }; }
      const type = String(e.eventType).toUpperCase();
      const out = { event: `${kind === 'contact' ? 'Contact' : 'Invoice'} ${type === 'CREATE' ? 'created' : 'changed'}`, category: cat, type, resourceId: e.resourceId, tenantId: e.tenantId, changedAt: e.eventDateUtc ?? null, ...details, receivedAt: new Date().toISOString() };
      const id = await fire(t, 'Xero', `xero:${t.workflowId}:${e.resourceId}:${type}:${e.eventDateUtc}`, out);
      if (id) runs.push(id);
    }
  }
  return runs;
}

// ---------------------------------------------------------------- Dropbox

export async function handleDropbox(body: any): Promise<string[]> {
  const runs: string[] = [];
  for (const account of new Set<string>((body?.list_folder?.accounts ?? []).map(String))) {
    for (const t of await liveTargets('trigger.dropbox', await connectionsBy('dropbox', 'accountId', account))) {
      const folder = t.config.folder || '/';
      const mark = await bookmarkAt(t.ws, `${t.workflowId}|dropbox:${folder.toLowerCase()}`);
      const ctx = await hookDeps.context(t.ws, t.conn);
      const { files, cursor } = await dropboxNewFiles(ctx, folder, mark.value);
      await mark.save(cursor);
      for (const f of files) {
        const id = await fire(t, 'Dropbox', `dropbox:${t.workflowId}:${f.id}:${f.modifiedAt}`, { ...f, folder, receivedAt: new Date().toISOString() });
        if (id) runs.push(id);
      }
    }
  }
  return runs;
}

// ---------------------------------------------------------------- Zoom

export async function handleZoom(body: any): Promise<string[]> {
  const event = String(body?.event ?? '');
  if (event !== 'meeting.ended' && event !== 'recording.completed') return [];
  const o = body?.payload?.object ?? {};
  const host = String(o.host_id ?? '');
  const conns = (await connectionsBy('zoom', 'zoomAccountId', String(body?.payload?.account_id ?? o.account_id ?? ''))).filter(c => !host || !c.meta.zoomUserId || c.meta.zoomUserId === host);
  const runs: string[] = [];
  for (const t of (await liveTargets('trigger.zoom', conns)).filter(x => zoomMatches(x.config.event, event))) {
    const id = await fire(t, 'Zoom', `zoom:${t.workflowId}:${event}:${o.uuid ?? o.id}`, { ...zoomOutput(body), receivedAt: new Date().toISOString() });
    if (id) runs.push(id);
  }
  return runs;
}

// ---------------------------------------------------------------- routes

export default async function routes(app: FastifyInstance) {
  // Signatures are computed over the exact bytes received (this plugin's routes only).
  app.removeContentTypeParser('application/json');
  const parse = (req: FastifyRequest, body: string | Buffer, done: (e: Error | null, v?: unknown) => void) => {
    const raw = String(body ?? '');
    (req as any).rawBody = raw;
    if (!raw.trim()) return done(null, {});
    try { done(null, JSON.parse(raw)); } catch { const e: any = new Error('The request body is not valid JSON'); e.statusCode = 400; done(e); }
  };
  app.addContentTypeParser('application/json', { parseAs: 'string' }, parse);
  app.addContentTypeParser(/^application\/[a-z.+-]*\+json$/, { parseAs: 'string' }, parse); // QuickBooks CloudEvents

  if (app.server && typeof app.server.prependListener === 'function') app.server.prependListener('request', rememberQuickbooksCompany);

  app.post('/hooks/quickbooks', async (req, reply) => {
    const verifier = process.env.QUICKBOOKS_WEBHOOK_VERIFIER;
    if (!verifier) return notSetUp(reply, 'QuickBooks');
    if (!verifyQuickbooks(rawOf(req), header(req, 'intuit-signature'), verifier)) return reply.code(401).send({ error: 'The signature does not match' });
    hookDeps.defer(handleQuickbooks(req.body));
    return reply.code(200).send({ accepted: true });
  });

  app.post('/hooks/xero', async (req, reply) => {
    const key = process.env.XERO_WEBHOOK_KEY;
    if (!key) return notSetUp(reply, 'Xero');
    // Intent to receive: Xero sends signed and wrongly signed payloads and expects 200 / 401 with an empty body.
    if (!verifyXero(rawOf(req), header(req, 'x-xero-signature'), key)) return reply.code(401).send();
    if ((req.body as any)?.events?.length) hookDeps.defer(handleXero(req.body));
    return reply.code(200).send();
  });

  app.get<{ Querystring: { challenge?: string } }>('/hooks/dropbox', async (req, reply) => {
    const c = String(req.query?.challenge ?? '');
    if (!c || c.length > 500) return reply.code(400).send({ error: 'Missing challenge' });
    return reply.type('text/plain').header('x-content-type-options', 'nosniff').send(c);
  });
  app.post('/hooks/dropbox', async (req, reply) => {
    const secret = process.env.DROPBOX_CLIENT_SECRET;
    if (!secret) return notSetUp(reply, 'Dropbox');
    if (!verifyDropbox(rawOf(req), header(req, 'x-dropbox-signature'), secret)) return reply.code(403).send({ error: 'The signature does not match' });
    hookDeps.defer(handleDropbox(req.body));
    return reply.code(200).send({ accepted: true });
  });

  app.post('/hooks/zoom', async (req, reply) => {
    const secret = process.env.ZOOM_WEBHOOK_SECRET_TOKEN;
    if (!secret) return notSetUp(reply, 'Zoom');
    const body = (req.body ?? {}) as any;
    if (!verifyZoom(rawOf(req), header(req, 'x-zm-signature'), header(req, 'x-zm-request-timestamp'), secret)) return reply.code(401).send({ error: 'The signature does not match' });
    if (body.event === 'endpoint.url_validation') {
      const plain = String(body.payload?.plainToken ?? '');
      if (!plain) return reply.code(400).send({ error: 'Missing plainToken' });
      return reply.code(200).send(zoomValidation(plain, secret));
    }
    hookDeps.defer(handleZoom(body));
    return reply.code(200).send({ accepted: true });
  });
}
