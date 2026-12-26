/**
 * Group C webhooks: every signature check and handshake, payload parsing, and the routes end to end
 * (signed request -> matching live workflow -> one run, retried delivery -> no second run). Runs are captured, not started.
 * Fictional data in a throwaway workspace.
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';

Object.assign(process.env, { QUICKBOOKS_WEBHOOK_VERIFIER: 'qb-verifier', XERO_WEBHOOK_KEY: 'xero-key', DROPBOX_CLIENT_SECRET: 'db-secret', ZOOM_WEBHOOK_SECRET_TOKEN: 'zoom-secret', LOG_LEVEL: 'silent' });
import * as db from '@estraflow/backend';
import { FetchMock, fakeCtx } from '../helpers.js';
import { verifyQuickbooks, verifyXero, verifyDropbox, verifyZoom, zoomValidation, qboEvents, qboMatches, xeroMatches, zoomMatches, zoomOutput } from '../../../src/connectors/extra/c/webhooks.js';
import routes, { hookDeps, saveQuickbooksCompany } from '../../../../api/src/routes/connectors-c.js';

const b64 = (k: string, d: string) => createHmac('sha256', k).update(d).digest('base64');
const hex = (k: string, d: string) => createHmac('sha256', k).update(d).digest('hex');

// ---------------------------------------------------------------- signatures and parsing (pure)
test('QuickBooks: intuit-signature is base64 HMAC of the raw body with the verifier token', () => {
  const raw = '[{"type":"qbo.invoice.created.v1"}]';
  assert.ok(verifyQuickbooks(raw, b64('qb-verifier', raw), 'qb-verifier'));
  assert.ok(!verifyQuickbooks(raw, b64('other', raw), 'qb-verifier'));
  assert.ok(!verifyQuickbooks(raw + ' ', b64('qb-verifier', raw), 'qb-verifier'));
  assert.ok(!verifyQuickbooks(raw, undefined, 'qb-verifier'));
  assert.ok(!verifyQuickbooks(raw, b64('', raw), ''), 'no verifier configured never matches');
});
test('Xero: x-xero-signature is base64 HMAC with the webhook key (intent to receive uses the same check)', () => {
  const raw = '{"events":[],"firstEventSequence":0,"lastEventSequence":0,"entropy":"ABC"}';
  assert.ok(verifyXero(raw, b64('xero-key', raw), 'xero-key'));
  assert.ok(!verifyXero(raw, hex('xero-key', raw), 'xero-key'));
});
test('Dropbox: X-Dropbox-Signature is hex HMAC with the app secret', () => {
  const raw = '{"list_folder":{"accounts":["dbid:A"]}}';
  assert.ok(verifyDropbox(raw, hex('db-secret', raw), 'db-secret'));
  assert.ok(verifyDropbox(raw, hex('db-secret', raw).toUpperCase(), 'db-secret'));
  assert.ok(!verifyDropbox(raw, b64('db-secret', raw), 'db-secret'));
});
test('Zoom: v0 signature over "v0:{timestamp}:{body}" with a 5-minute window; URL validation token', () => {
  const raw = '{"event":"meeting.ended"}', now = Date.parse('2026-12-26T10:00:00Z'), ts = String(Math.floor(now / 1000));
  const sig = 'v0=' + hex('zoom-secret', `v0:${ts}:${raw}`);
  assert.ok(verifyZoom(raw, sig, ts, 'zoom-secret', 300, now));
  assert.ok(!verifyZoom(raw, sig, ts, 'zoom-secret', 300, now + 301_000), 'too old');
  assert.ok(!verifyZoom(raw, sig, ts, 'wrong', 300, now));
  assert.ok(!verifyZoom(raw, sig, undefined, 'zoom-secret', 300, now));
  assert.deepEqual(zoomValidation('qgg8vlvZRS6UYooatFL8Aw', 'zoom-secret'), { plainToken: 'qgg8vlvZRS6UYooatFL8Aw', encryptedToken: hex('zoom-secret', 'qgg8vlvZRS6UYooatFL8Aw') });
});
test('QuickBooks payloads: CloudEvents and the older format both parse; "Start when" matching', () => {
  const ce = qboEvents([{ specversion: '1.0', id: 'e1', type: 'qbo.invoice.created.v1', intuitaccountid: '913', intuitentityid: '130', time: '2026-12-21T10:00:00Z' },
    { id: 'e2', type: 'qbo.payment.updated.v1', intuitaccountid: '913', intuitentityid: '7' }, { type: 'nonsense' }]);
  assert.deepEqual(ce.map(e => [e.realmId, e.entity, e.id, e.operation, e.eventId]), [['913', 'Invoice', '130', 'Create', 'e1'], ['913', 'Payment', '7', 'Update', 'e2']]);
  const legacy = qboEvents({ eventNotifications: [{ realmId: '913', dataChangeEvent: { entities: [{ name: 'Payment', id: '9', operation: 'Create', lastUpdated: '2026-12-21T10:00:00.000Z' }] } }] });
  assert.deepEqual(legacy.map(e => [e.entity, e.operation]), [['Payment', 'Create']]);
  assert.ok(qboMatches('A new invoice is created', { entity: 'Invoice', operation: 'Create' }));
  assert.ok(!qboMatches('A new invoice is created', { entity: 'Payment', operation: 'Create' }));
  assert.ok(qboMatches('A new payment is received', { entity: 'Payment', operation: 'Create' }));
  assert.ok(qboMatches('Either of these', { entity: 'Payment', operation: 'Create' }));
  assert.ok(!qboMatches('Either of these', { entity: 'Invoice', operation: 'Update' }));
  assert.ok(xeroMatches('An invoice changes', { eventCategory: 'INVOICE', eventType: 'Update' }));
  assert.ok(!xeroMatches('A new invoice is created', { eventCategory: 'CONTACT', eventType: 'CREATE' }));
  assert.ok(xeroMatches('Any invoice or contact change', { eventCategory: 'CONTACT', eventType: 'UPDATE' }));
  assert.ok(zoomMatches('A meeting ends', 'meeting.ended') && zoomMatches('A recording is ready', 'recording.completed') && !zoomMatches('A recording is ready', 'meeting.ended'));
  const z = zoomOutput({ event: 'recording.completed', download_token: 'secret-token', payload: { account_id: 'za1', object: { id: 812, uuid: 'u==', topic: 'Weekly sales review', host_id: 'zu1', share_url: 'https://zoom.us/rec/share/x', recording_files: [{ file_type: 'MP4', play_url: 'https://zoom.us/rec/play/x', recording_end: '2026-12-21T06:05:00Z' }] } } });
  assert.equal(z.meetingId, '812'); assert.equal(z.endTime, '2026-12-21T06:05:00Z');
  assert.ok(!JSON.stringify(z).includes('secret-token'), 'the download token is never passed on');
});

// ---------------------------------------------------------------- routes end to end
const WS = `ws_connc_hooks_${randomUUID().slice(0, 8)}`;
let app: FastifyInstance;
let m: FetchMock | undefined;
const started: { ws: string; workflowId: string; source: string; triggerOutput: any }[] = [];
let pending: Promise<unknown>[] = [];
const settle = async () => { const p = pending; pending = []; await Promise.all(p); };
const conn: Record<string, string> = {};
const wf: Record<string, string> = {};
afterEach(() => { m?.restore(); m = undefined; });

async function liveWorkflow(name: string, trigger: string, config: Record<string, string>): Promise<string> {
  const id = `wf_connc_${randomUUID().slice(0, 8)}`;
  const doc = { nodes: [{ id: 'n1', type: trigger, key: 'start', x: 0, y: 0, config }, { id: 'n2', type: 'delay', key: 'wait', x: 300, y: 0, config: { seconds: '1' } }], edges: [{ id: 'e1', from: 'n1', to: 'n2' }] };
  await db.q(`insert into workflows (id, workspace_id, name, status, version, live_version, ai, doc) values ($1,$2,$3,'live',1,1,'{}',$4)`, [id, WS, name, JSON.stringify(doc)]);
  await db.q(`insert into workflow_versions (workflow_id, version, doc) values ($1,1,$2)`, [id, JSON.stringify(doc)]);
  return id;
}

before(async () => {
  await db.migrate();
  await db.q(`insert into workspaces (id, name) values ($1, 'Group C webhooks test (fictional)')`, [WS]);
  const mk = async (a: string, meta: Record<string, unknown>) => (conn[a] = (await db.createConnection(WS, a, `${a}@kaverifoods.example`, ['x'], { secret: { accessToken: 'tok' }, meta, real: true })).id);
  await mk('quickbooks', { realmId: '9130350000000001', sandbox: true });
  await mk('xero', { tenantId: 'tenant-1' });
  await mk('dropbox', { accountId: 'dbid:AAfictional' });
  await mk('zoom', { zoomAccountId: 'za1', zoomUserId: 'zu1' });
  wf.qbo = await liveWorkflow('QB invoices', 'trigger.quickbooks', { event: 'A new invoice is created', connection: conn.quickbooks });
  wf.qboPay = await liveWorkflow('QB payments', 'trigger.quickbooks', { event: 'A new payment is received', connection: conn.quickbooks });
  wf.xero = await liveWorkflow('Xero invoices', 'trigger.xero', { event: 'A new invoice is created', connection: conn.xero });
  wf.dropbox = await liveWorkflow('Dropbox orders', 'trigger.dropbox', { folder: '/Orders', connection: conn.dropbox });
  wf.zoom = await liveWorkflow('Zoom recordings', 'trigger.zoom', { event: 'A recording is ready', connection: conn.zoom });
  hookDeps.startRun = async (ws, p) => { started.push({ ws, workflowId: p.workflowId, source: p.source, triggerOutput: p.triggerOutput }); return { id: `run_${started.length}` }; };
  hookDeps.context = async (ws, c) => fakeCtx({ app: c.app, name: c.app, ws, connectionId: c.id, meta: c.meta });
  hookDeps.defer = p => { pending.push(p); };
  app = Fastify({ logger: false });
  await app.register(routes);
  await app.ready();
});
after(async () => {
  await app.close();
  await db.q(`delete from webhook_events where key like any($1)`, [Object.values(wf).map(id => `%${id}%`)]);
  await db.q(`delete from workspaces where id=$1`, [WS]);
  await db.pool.end();
});
const post = (url: string, body: unknown, headers: Record<string, string>, ct = 'application/json') =>
  app.inject({ method: 'POST', url, payload: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': ct, ...headers } });

test('/hooks/quickbooks: bad signature 401; a signed CloudEvent starts the invoice workflow once, with the invoice', async () => {
  const body = JSON.stringify([{ specversion: '1.0', id: `ev-${randomUUID()}`, type: 'qbo.invoice.created.v1', intuitaccountid: '9130350000000001', intuitentityid: '130', time: '2026-12-21T10:00:00Z' }]);
  assert.equal((await post('/hooks/quickbooks', body, { 'intuit-signature': b64('wrong', body) })).statusCode, 401);
  m = new FetchMock().install().on('GET', /sandbox-quickbooks\.api\.intuit\.com\/v3\/company\/9130350000000001\/invoice\/130/, { body: { Invoice: { Id: '130', DocNumber: '1037', TotalAmt: 25000 } } });
  const r = await post('/hooks/quickbooks', body, { 'intuit-signature': b64('qb-verifier', body) }, 'application/cloudevents-batch+json');
  assert.equal(r.statusCode, 200);
  await settle();
  assert.equal(started.length, 1);
  assert.deepEqual([started[0].workflowId, started[0].source, started[0].triggerOutput.event, started[0].triggerOutput.invoice.DocNumber], [wf.qbo, 'QuickBooks', 'Invoice created', '1037']);
  await post('/hooks/quickbooks', body, { 'intuit-signature': b64('qb-verifier', body) }, 'application/cloudevents-batch+json');
  await settle();
  assert.equal(started.length, 1, 'a retried delivery starts nothing');
  // another company: nothing
  const other = JSON.stringify({ eventNotifications: [{ realmId: '1', dataChangeEvent: { entities: [{ name: 'Invoice', id: '1', operation: 'Create', lastUpdated: 'x' }] } }] });
  await post('/hooks/quickbooks', other, { 'intuit-signature': b64('qb-verifier', other) });
  await settle();
  assert.equal(started.length, 1);
  started.length = 0;
});

test('/hooks/xero: intent to receive (401 empty for bad, 200 empty for good) and a signed invoice event', async () => {
  const itr = JSON.stringify({ events: [], firstEventSequence: 0, lastEventSequence: 0, entropy: 'XYZ' });
  const bad = await post('/hooks/xero', itr, { 'x-xero-signature': b64('nope', itr) });
  assert.deepEqual([bad.statusCode, bad.body], [401, '']);
  const good = await post('/hooks/xero', itr, { 'x-xero-signature': b64('xero-key', itr) });
  assert.deepEqual([good.statusCode, good.body], [200, '']);
  const ev = JSON.stringify({ events: [{ resourceUrl: 'https://api.xero.com/api.xro/2.0/Invoices/i-1', resourceId: 'i-1', eventDateUtc: `2026-12-21T10:00:${randomUUID().slice(0, 2)}`, eventType: 'CREATE', eventCategory: 'INVOICE', tenantId: 'tenant-1', tenantType: 'ORGANISATION' }], firstEventSequence: 1, lastEventSequence: 1, entropy: 'Q' });
  m = new FetchMock().install().on('GET', /api\.xero\.com\/api\.xro\/2\.0\/Invoices\/i-1/, r => ({ body: { Invoices: [{ InvoiceID: 'i-1', InvoiceNumber: 'INV-0042', tenant: r.headers['xero-tenant-id'] }] } }));
  assert.equal((await post('/hooks/xero', ev, { 'x-xero-signature': b64('xero-key', ev) })).statusCode, 200);
  await settle();
  assert.equal(started.length, 1);
  assert.deepEqual([started[0].workflowId, started[0].triggerOutput.event, started[0].triggerOutput.invoice.InvoiceNumber, started[0].triggerOutput.invoice.tenant], [wf.xero, 'Invoice created', 'INV-0042', 'tenant-1']);
  started.length = 0;
});

test('/hooks/dropbox: challenge echo; signed notification lists new files in the folder and remembers the cursor', async () => {
  const ch = await app.inject({ method: 'GET', url: '/hooks/dropbox?challenge=abc123' });
  assert.deepEqual([ch.statusCode, ch.body, ch.headers['content-type'], ch.headers['x-content-type-options']], [200, 'abc123', 'text/plain', 'nosniff']);
  const body = JSON.stringify({ list_folder: { accounts: ['dbid:AAfictional'] }, delta: { users: [1] } });
  assert.equal((await post('/hooks/dropbox', body, { 'x-dropbox-signature': hex('wrong', body) })).statusCode, 403);
  m = new FetchMock().install()
    .on('POST', /\/2\/files\/list_folder$/, r => ({ body: { entries: [{ '.tag': 'file', name: 'po-118.pdf', path_display: '/Orders/po-118.pdf', id: `id:${randomUUID()}`, size: 100, server_modified: new Date().toISOString() }], cursor: `cur-1-${r.body.path}`, has_more: false } }))
    .on('POST', /list_folder\/continue/, r => ({ body: { entries: [], cursor: r.body.cursor + '-2', has_more: false } }));
  assert.equal((await post('/hooks/dropbox', body, { 'x-dropbox-signature': hex('db-secret', body) })).statusCode, 200);
  await settle();
  assert.equal(started.length, 1);
  assert.deepEqual([started[0].workflowId, started[0].triggerOutput.name, started[0].triggerOutput.folder], [wf.dropbox, 'po-118.pdf', '/Orders']);
  await post('/hooks/dropbox', body, { 'x-dropbox-signature': hex('db-secret', body) });
  await settle();
  assert.deepEqual(m.last().body, { cursor: 'cur-1-/Orders' }, 'the second notification continues from the saved cursor');
  assert.equal(started.length, 1);
  started.length = 0;
});

test('/hooks/zoom: URL validation, signature check, recording ready starts the workflow once', async () => {
  const ts = () => String(Math.floor(Date.now() / 1000));
  const sign = (raw: string, t = ts()) => ({ 'x-zm-request-timestamp': t, 'x-zm-signature': 'v0=' + hex('zoom-secret', `v0:${t}:${raw}`) });
  const val = JSON.stringify({ event: 'endpoint.url_validation', payload: { plainToken: 'qgg8vlvZRS6UYooatFL8Aw' }, event_ts: Date.now() });
  const v = await post('/hooks/zoom', val, sign(val));
  assert.deepEqual(v.json(), zoomValidation('qgg8vlvZRS6UYooatFL8Aw', 'zoom-secret'));
  const ev = JSON.stringify({ event: 'recording.completed', event_ts: Date.now(), download_token: 'dl-secret', payload: { account_id: 'za1', object: { id: 81234567890, uuid: `u-${randomUUID()}`, host_id: 'zu1', topic: 'Weekly sales review', share_url: 'https://zoom.us/rec/share/x', recording_files: [] } } });
  assert.equal((await post('/hooks/zoom', ev, { ...sign(ev), 'x-zm-signature': 'v0=bad' })).statusCode, 401);
  assert.equal((await post('/hooks/zoom', ev, sign(ev))).statusCode, 200);
  await post('/hooks/zoom', ev, sign(ev));
  const ended = JSON.stringify({ event: 'meeting.ended', payload: { account_id: 'za1', object: { id: '1', uuid: 'x', host_id: 'zu1' } } });
  await post('/hooks/zoom', ended, sign(ended)); // the workflow waits for recordings, not meeting ends
  await settle();
  assert.equal(started.length, 1);
  assert.deepEqual([started[0].workflowId, started[0].triggerOutput.topic, started[0].triggerOutput.recordingLink], [wf.zoom, 'Weekly sales review', 'https://zoom.us/rec/share/x']);
  assert.ok(!JSON.stringify(started[0].triggerOutput).includes('dl-secret'));
  started.length = 0;
});

test('webhooks are refused plainly when the server has no secret for them', async () => {
  const saved = process.env.XERO_WEBHOOK_KEY; delete process.env.XERO_WEBHOOK_KEY;
  const r = await post('/hooks/xero', '{}', {});
  process.env.XERO_WEBHOOK_KEY = saved;
  assert.equal(r.statusCode, 503);
  assert.match(r.json().error, /not set up on this server/);
});

test('QuickBooks sign-in: the company id on the callback URL is saved on the new connection (named after the company)', async () => {
  const c = await db.createConnection(WS, 'quickbooks', 'books@kaverifoods.example', ['accounting'], { secret: { accessToken: 'tok' }, meta: { sandbox: true }, real: true });
  // A stand-in for the shared callback route: same page shape, served by a real HTTP server so the listener sees it.
  const srv = Fastify({ logger: false });
  srv.get('/oauth/callback/quickbooks', async (_req, reply) => reply.type('text/html').send(`<script>var m={"type":"estraflow:connected","connectionId":"${c.id}"};</script>`));
  await srv.register(routes);
  await srv.listen({ port: 0, host: '127.0.0.1' });
  m = new FetchMock().install().on('GET', /\/companyinfo\/9130350000000777/, { body: { CompanyInfo: { CompanyName: 'Kaveri Foods (sandbox)' } } });
  const port = (srv.server.address() as AddressInfo).port;
  await new Promise<void>((res, rej) => http.get(`http://127.0.0.1:${port}/oauth/callback/quickbooks?code=x&state=y&realmId=9130350000000777`, r => { r.resume(); r.on('end', () => res()); }).on('error', rej));
  await settle();
  const row = (await db.q(`select account, meta from connections where id=$1`, [c.id])).rows[0];
  assert.equal(row.meta.realmId, '9130350000000777');
  assert.equal(row.account, 'Kaveri Foods (sandbox)');
  await srv.close();
  await saveQuickbooksCompany('conn_missing', '1'); // unknown connection: no error
});
