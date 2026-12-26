/**
 * Platform routes (platform workstream): usage, billing, audit log, workflow versions,
 * workspace run history, data tables, file downloads, and the hourly retention job.
 */
import type { FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import * as db from '@estraflow/backend';
import { PLANS, type PlanId, type DataRow } from '@estraflow/core';
import { need, parseBody, HttpError } from '../context.js';
import { audit } from './_shared.js';
import { usageFor } from '../platform/limits.js';
import {
  PROVIDERS, providerConfigured, simulateEnabled, planCatalog, PRICES_NOTE, getSubscription, checkout, cancel,
  verifyRazorpaySignature, verifyStripeSignature, parseRazorpayEvent, parseStripeEvent, applyBillingEvent, type Provider,
} from '../platform/billing.js';
import { searchRuns, listAudit, listVersions, getVersion, csvLine } from '../platform/queries.js';
import { startRetention } from '../platform/retention.js';

const notFound = (what: string) => new HttpError(404, `${what} not found`);
const CheckoutBody = z.object({ plan: z.enum(Object.keys(PLANS) as [PlanId, ...PlanId[]]), provider: z.enum(['razorpay', 'stripe']) });
const TableBody = z.object({ name: z.string().trim().min(1).max(80), columns: z.array(z.string().trim().min(1).max(80)).max(100).optional() });
const RowBody = z.object({ data: z.record(z.string().min(1).max(80), z.unknown()) });
const rowId = (s: string) => { const n = Number(s); if (!Number.isInteger(n) || n <= 0) throw notFound('Row'); return n; };

/** attachment; filename="safe ascii"; filename*=UTF-8''encoded */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export default async function routes(app: FastifyInstance) {
  // ---------- usage ----------
  app.get('/api/usage', async req => usageFor(need(req).workspaceId));

  // ---------- billing ----------
  app.get('/api/billing', async req => {
    const c = need(req); const w = await db.getWorkspace(c.workspaceId);
    return {
      plan: w?.plan ?? 'free', subscription: await getSubscription(c.workspaceId),
      providers: { razorpay: providerConfigured('razorpay'), stripe: providerConfigured('stripe') },
      simulate: simulateEnabled(), plans: planCatalog(), pricesAreHypotheses: true, note: PRICES_NOTE,
    };
  });
  app.post('/api/billing/checkout', async req => {
    const c = need(req, 'admin'); const b = parseBody(CheckoutBody, req.body);
    return checkout(c.workspaceId, b.plan, b.provider, c.actor);
  });
  app.post('/api/billing/cancel', async req => { const c = need(req, 'admin'); return cancel(c.workspaceId, c.actor); });

  // Webhooks need the exact bytes the provider signed, so this child context keeps the body raw.
  await app.register(async raw => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    raw.post<{ Params: { provider: string } }>('/billing/webhook/:provider', async (req, reply) => {
      const provider = req.params.provider as Provider;
      if (!PROVIDERS.includes(provider)) return reply.code(404).send({ error: 'Unknown payment provider' });
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const secret = provider === 'razorpay' ? process.env.RAZORPAY_WEBHOOK_SECRET : process.env.STRIPE_WEBHOOK_SECRET;
      if (!secret) return reply.code(503).send({ error: `${provider} webhooks are not set up on this server` });
      const ok = provider === 'razorpay'
        ? verifyRazorpaySignature(body, req.headers['x-razorpay-signature'] as string | undefined, secret)
        : verifyStripeSignature(body, req.headers['stripe-signature'] as string | undefined, secret);
      if (!ok) { req.log.warn({ provider }, 'Billing webhook with a bad signature'); return reply.code(400).send({ error: 'Invalid signature' }); }
      let event;
      try { event = provider === 'razorpay' ? parseRazorpayEvent(body, req.headers['x-razorpay-event-id'] as string | undefined) : parseStripeEvent(body); }
      catch { return reply.code(400).send({ error: 'The body is not valid JSON' }); }
      const result = await applyBillingEvent(event);
      req.log.info({ provider, type: event.type, ...result }, 'Billing webhook');
      return { ok: true, ...result };
    });
  });

  // ---------- audit log ----------
  app.get<{ Querystring: { limit?: string; before?: string } }>('/api/audit', async req => listAudit(need(req, 'admin').workspaceId, req.query.limit, req.query.before));

  // ---------- workflow versions ----------
  app.get<{ Params: { id: string } }>('/api/workflows/:id/versions', async req =>
    (await listVersions(need(req).workspaceId, req.params.id)) ?? Promise.reject(notFound('Workflow')));
  app.get<{ Params: { id: string; v: string } }>('/api/workflows/:id/versions/:v', async req => {
    const v = await getVersion(need(req).workspaceId, req.params.id, Number(req.params.v) || 0); if (!v) throw notFound('Version');
    return v;
  });
  app.post<{ Params: { id: string; v: string } }>('/api/workflows/:id/versions/:v/restore', async req => {
    const c = need(req, 'editor');
    const v = await getVersion(c.workspaceId, req.params.id, Number(req.params.v) || 0); if (!v) throw notFound('Version');
    // updateWorkflow marks a live workflow as changed when the draft differs from what is live.
    const wf = await db.updateWorkflow(c.workspaceId, req.params.id, { doc: v.doc }); if (!wf) throw notFound('Workflow');
    await audit(c, 'workflow.version_restored', wf.id, { version: v.version });
    return wf;
  });

  // ---------- workspace run history ----------
  app.get<{ Querystring: { status?: string; workflowId?: string; q?: string; mode?: string; limit?: string; before?: string } }>('/api/runs', async req =>
    searchRuns(need(req).workspaceId, req.query));

  // ---------- data tables ----------
  app.get('/api/tables', async req => db.listTables(need(req).workspaceId));
  app.post('/api/tables', async (req, reply) => {
    const c = need(req, 'editor'); const b = parseBody(TableBody, req.body);
    if ((await db.listTables(c.workspaceId)).some(t => t.name.toLowerCase() === b.name.toLowerCase())) throw new HttpError(409, `A table called "${b.name}" already exists.`);
    const t = await db.createTable(c.workspaceId, b.name, [...new Set(b.columns ?? [])]);
    await audit(c, 'table.created', t.id, { name: t.name });
    return reply.code(201).send(t);
  });
  app.delete<{ Params: { id: string } }>('/api/tables/:id', async req => {
    const c = need(req, 'editor'); const t = await db.getTable(c.workspaceId, req.params.id); if (!t) throw notFound('Table');
    await db.deleteTable(c.workspaceId, t.id); await audit(c, 'table.deleted', t.id, { name: t.name }); return { ok: true };
  });
  app.get<{ Params: { id: string }; Querystring: { limit?: string; before?: string } }>('/api/tables/:id/rows', async req => {
    const ws = need(req).workspaceId; if (!(await db.getTable(ws, req.params.id))) throw notFound('Table');
    const limit = Math.min(Math.max(Math.floor(Number(req.query.limit)) || 200, 1), 1000);
    const before = Math.floor(Number(req.query.before)); return db.listRows(ws, req.params.id, limit, before > 0 ? before : undefined);
  });
  app.post<{ Params: { id: string } }>('/api/tables/:id/rows', async (req, reply) => {
    const c = need(req, 'editor'); const b = parseBody(RowBody, req.body);
    const t = await db.getTable(c.workspaceId, req.params.id); if (!t) throw notFound('Table');
    return reply.code(201).send(await db.insertRow(c.workspaceId, t.name, b.data));
  });
  app.patch<{ Params: { id: string; rowId: string } }>('/api/tables/:id/rows/:rowId', async req => {
    const c = need(req, 'editor'); const b = parseBody(RowBody, req.body); const id = rowId(req.params.rowId);
    if (!(await db.getTable(c.workspaceId, req.params.id))) throw notFound('Table');
    // Check the row first: patchRow adds new columns to the table before it updates the row.
    if (!(await db.q(`select 1 from data_rows where table_id=$1 and id=$2`, [req.params.id, id])).rowCount) throw notFound('Row');
    return (await db.patchRow(c.workspaceId, req.params.id, id, b.data)) ?? Promise.reject(notFound('Row'));
  });
  app.delete<{ Params: { id: string; rowId: string } }>('/api/tables/:id/rows/:rowId', async req => {
    const c = need(req, 'editor'); if (!(await db.getTable(c.workspaceId, req.params.id))) throw notFound('Table');
    await db.deleteRow(c.workspaceId, req.params.id, rowId(req.params.rowId)); return { ok: true };
  });
  app.get<{ Params: { id: string } }>('/api/tables/:id/export.csv', async (req, reply) => {
    const ws = need(req).workspaceId; const t = await db.getTable(ws, req.params.id); if (!t) throw notFound('Table');
    const rows: DataRow[] = [];
    for (let before: number | undefined; ;) {
      const page = await db.listRows(ws, t.id, 1000, before); rows.push(...page);
      if (page.length < 1000) break; before = page[page.length - 1].id;
    }
    rows.reverse(); // oldest first
    const cols = [...t.columns, ...new Set(rows.flatMap(r => Object.keys(r.data)).filter(k => !t.columns.includes(k)))];
    let out = csvLine(['id', ...cols, 'created_at', 'updated_at']);
    for (const r of rows) out += csvLine([r.id, ...cols.map(k => r.data[k]), r.createdAt, r.updatedAt]);
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', contentDisposition(`${t.name}.csv`));
    return '\uFEFF' + out; // BOM so spreadsheet apps read UTF-8
  });

  // ---------- files ----------
  const sendFile = (reply: any, f: { name: string; mime: string; data: Buffer }) =>
    reply.header('content-type', f.mime || 'application/octet-stream').header('content-disposition', contentDisposition(f.name))
      .header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=0').send(f.data);
  app.get<{ Params: { id: string } }>('/api/files/:id', async (req, reply) => {
    const f = await db.getFile(need(req).workspaceId, req.params.id); if (!f) throw notFound('File');
    return sendFile(reply, f);
  });
  app.get<{ Params: { id: string; sig: string } }>('/files/public/:id/:sig', async (req, reply) => {
    const want = Buffer.from(db.fileSignature(req.params.id)), got = Buffer.from(req.params.sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return reply.code(404).send({ error: 'This link is not valid' });
    const f = await db.getFile(null, req.params.id); if (!f) return reply.code(404).send({ error: 'This file is no longer available' });
    return sendFile(reply, f);
  });

  // ---------- retention ----------
  const stop = startRetention(app.log);
  app.addHook('onClose', async () => stop());
}
