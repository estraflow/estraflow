/**
 * Group-B triggers: signature checks, turning app events into trigger outputs, and adding/removing the webhook in the app.
 * Pure helpers (signatures, mapping) are shared with the API routes in apps/api/src/routes/connectors-b.ts.
 *
 * How each app proves a notification is real:
 *   Trello      X-Trello-Webhook  = base64 HMAC-SHA1(API secret, body + callback URL)
 *   Asana       X-Hook-Signature  = hex HMAC-SHA256(secret from the X-Hook-Secret handshake, body)
 *   ClickUp     X-Signature       = hex HMAC-SHA256(webhook secret returned on creation, body)
 *   GitHub      X-Hub-Signature-256 = "sha256=" + hex HMAC-SHA256(secret EstraFlow sets, body)
 *   Shopify     X-Shopify-Hmac-Sha256 = base64 HMAC-SHA256(app API secret key, body)
 *   WooCommerce X-WC-Webhook-Signature = base64 HMAC-SHA256(secret EstraFlow sets, body)
 *   Cashfree    x-webhook-signature = base64 HMAC-SHA256(secret key, x-webhook-timestamp + body)
 *   PayPal      PayPal's verify-webhook-signature API with the webhook ID
 *   monday.com, Jira: no body signature for token-created webhooks, so the address carries a secret token (?t=…).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '@estraflow/backend';
import { StepError } from '../../../errors.js';
import { call, type ConnCtx } from '../../http.js';
import { asanaGid, basic, clickupList, customerBase, githubRepo, mondayBoard, str, trelloId } from './util.js';
import { trelloAuth, clickupAuth, monday, github } from './work.js';
import { shopify, paypal } from './shop.js';

// ---------------------------------------------------------------- signatures
export function safeEqual(a: string | undefined | null, b: string): boolean {
  if (!a) return false;
  const x = Buffer.from(String(a)), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const hmac = (alg: 'sha1' | 'sha256', key: string, data: string, enc: 'hex' | 'base64') => createHmac(alg, key).update(data, 'utf8').digest(enc);

export const verifyTrello = (raw: string, callbackUrl: string, sig: string | undefined, apiSecret: string) => safeEqual(sig, hmac('sha1', apiSecret, raw + callbackUrl, 'base64'));
export const verifyAsana = (raw: string, sig: string | undefined, secret: string) => safeEqual(sig, hmac('sha256', secret, raw, 'hex'));
export const verifyClickup = (raw: string, sig: string | undefined, secret: string) => safeEqual(sig, hmac('sha256', secret, raw, 'hex'));
export const verifyGithub = (raw: string, sig: string | undefined, secret: string) => safeEqual(sig, 'sha256=' + hmac('sha256', secret, raw, 'hex'));
export const verifyShopify = (raw: string, sig: string | undefined, secret: string) => safeEqual(sig, hmac('sha256', secret, raw, 'base64'));
export const verifyWoo = (raw: string, sig: string | undefined, secret: string) => safeEqual(sig, hmac('sha256', secret, raw, 'base64'));
export const verifyCashfree = (raw: string, timestamp: string | undefined, sig: string | undefined, secret: string) => !!timestamp && safeEqual(sig, hmac('sha256', secret, timestamp + raw, 'base64'));

/** A per-workflow secret derived from the server key: used as the GitHub/WooCommerce webhook secret and the monday/Jira address token. */
export const hookToken = (app: string, workflowId: string) => createHmac('sha256', config.secretKey).update(`estraflow-hook:${app}:${workflowId}`).digest('hex').slice(0, 40);

/** PayPal checks its own signature (certificate chain) through its verify API. */
export async function verifyPaypal(ctx: ConnCtx, headers: Record<string, string | undefined>, raw: string, webhookId: string): Promise<boolean> {
  let event: unknown; try { event = JSON.parse(raw); } catch { return false; }
  const need = ['paypal-auth-algo', 'paypal-cert-url', 'paypal-transmission-id', 'paypal-transmission-sig', 'paypal-transmission-time'];
  if (need.some(h => !headers[h])) return false;
  const r = await paypal(ctx, '/v1/notifications/verify-webhook-signature', { method: 'POST', json: {
    auth_algo: headers['paypal-auth-algo'], cert_url: headers['paypal-cert-url'], transmission_id: headers['paypal-transmission-id'],
    transmission_sig: headers['paypal-transmission-sig'], transmission_time: headers['paypal-transmission-time'], webhook_id: webhookId, webhook_event: event,
  } });
  return r.body?.verification_status === 'SUCCESS';
}

// ---------------------------------------------------------------- events -> trigger outputs (null = not for this workflow)
const now = () => new Date().toISOString();
type Cfg = Record<string, string | undefined>;

export function trelloEvent(body: any, cfg: Cfg) {
  const a = body?.action; if (!a) return null;
  const d = a.data ?? {};
  const moved = a.type === 'updateCard' && d.listAfter && d.listBefore;
  const created = a.type === 'createCard' || a.type === 'copyCard' || a.type === 'convertToCardFromCheckItem';
  const want = str(cfg.event).toLowerCase();
  if (!(moved || created)) return null;
  if (want.includes('moved') && !want.includes('created') && !moved) return null;
  if (want.includes('created') && !want.includes('moved') && !created) return null;
  const toList = moved ? d.listAfter?.name : d.list?.name;
  if (str(cfg.list) && String(toList ?? '').toLowerCase() !== str(cfg.list).toLowerCase()) return null;
  return {
    event: moved ? 'card moved' : 'card created', eventId: a.id, cardId: d.card?.id, cardName: d.card?.name, cardUrl: d.card?.shortLink ? `https://trello.com/c/${d.card.shortLink}` : null,
    boardId: d.board?.id, boardName: d.board?.name, fromList: moved ? d.listBefore?.name : null, toList: toList ?? null, by: a.memberCreator?.fullName ?? null, at: a.date ?? now(),
  };
}
export function asanaEvents(body: any): { taskId: string; projectId?: string; at?: string }[] {
  return (body?.events ?? []).filter((e: any) => e.action === 'added' && e.resource?.resource_type === 'task' && (!e.parent || e.parent.resource_type === 'project'))
    .map((e: any) => ({ taskId: String(e.resource.gid), projectId: e.parent?.gid, at: e.created_at }));
}
export const asanaTaskOut = (t: any, e: { taskId: string; projectId?: string; at?: string }) => ({
  event: 'task added', taskId: e.taskId, name: t?.name ?? null, notes: t?.notes ?? null, assignee: t?.assignee?.name ?? null, dueOn: t?.due_on ?? null,
  projectId: e.projectId ?? null, url: t?.permalink_url ?? null, at: e.at ?? now(),
});
export function clickupEvent(body: any, cfg: Cfg) {
  const ev = String(body?.event ?? ''), want = str(cfg.event).toLowerCase();
  if (ev !== 'taskCreated' && ev !== 'taskUpdated') return null;
  if (want.includes('created') && !want.includes('updated') && ev !== 'taskCreated') return null;
  if (want.includes('updated') && !want.includes('created') && ev !== 'taskUpdated') return null;
  const h = body.history_items?.[0];
  return { event: ev, taskId: String(body.task_id ?? ''), eventId: h?.id ?? null, by: h?.user?.username ?? null, change: h?.field ?? null, before: h?.before ?? null, after: h?.after ?? null, at: h?.date ? new Date(Number(h.date)).toISOString() : now() };
}
export const clickupTaskOut = (t: any) => (t ? { name: t.name ?? null, status: t.status?.status ?? null, listId: t.list?.id ?? null, url: t.url ?? null, description: t.description ?? null } : {});
export function mondayEvent(body: any) {
  const e = body?.event; if (!e || (e.type !== 'create_pulse' && e.type !== 'create_item')) return null;
  return { event: 'create_item', eventId: e.triggerUuid ?? null, itemId: String(e.pulseId ?? ''), itemName: e.pulseName ?? null, boardId: String(e.boardId ?? ''), groupName: e.groupName ?? null, columnValues: e.columnValues ?? {}, at: e.triggerTime ?? now() };
}
export function jiraEvent(body: any, cfg: Cfg) {
  if (body?.webhookEvent !== 'jira:issue_created') return null;
  const i = body.issue ?? {}, f = i.fields ?? {};
  if (str(cfg.project) && String(f.project?.key ?? '').toUpperCase() !== str(cfg.project).toUpperCase()) return null;
  const site = typeof i.self === 'string' ? i.self.replace(/\/rest\/.*$/, '') : '';
  return {
    event: 'jira:issue_created', issueId: i.id ?? null, key: i.key ?? null, summary: f.summary ?? null, description: typeof f.description === 'string' ? f.description : adfText(f.description),
    issueType: f.issuetype?.name ?? null, status: f.status?.name ?? null, priority: f.priority?.name ?? null, project: f.project?.key ?? null,
    reporter: f.reporter?.displayName ?? body.user?.displayName ?? null, url: site && i.key ? `${site}/browse/${i.key}` : null, at: body.timestamp ? new Date(Number(body.timestamp)).toISOString() : now(),
  };
}
function adfText(n: any): string | null {
  if (!n) return null;
  const out: string[] = [];
  const walk = (x: any) => { if (x?.text) out.push(x.text); for (const c of x?.content ?? []) walk(c); if (x?.type === 'paragraph') out.push('\n'); };
  walk(n); return out.join('').trim() || null;
}
export function githubEvent(event: string | undefined, body: any, cfg: Cfg) {
  const want = str(cfg.event).toLowerCase(), repo = body?.repository?.full_name ?? null;
  if (want.includes('issue') && event === 'issues' && body.action === 'opened') {
    const i = body.issue ?? {};
    return { event: 'issues', action: 'opened', repo, number: i.number, title: i.title, body: i.body ?? '', user: i.user?.login ?? null, labels: (i.labels ?? []).map((l: any) => l.name), url: i.html_url, at: i.created_at ?? now() };
  }
  if (want.includes('pull') && event === 'pull_request' && body.action === 'opened') {
    const p = body.pull_request ?? {};
    return { event: 'pull_request', action: 'opened', repo, number: p.number, title: p.title, body: p.body ?? '', user: p.user?.login ?? null, from: p.head?.ref ?? null, into: p.base?.ref ?? null, url: p.html_url, at: p.created_at ?? now() };
  }
  if (want.includes('push') && event === 'push') {
    const branch = String(body.ref ?? '').replace(/^refs\/heads\//, '');
    if (str(cfg.branch) && branch !== str(cfg.branch)) return null;
    if (!String(body.ref ?? '').startsWith('refs/heads/')) return null;
    return { event: 'push', repo, branch, pusher: body.pusher?.name ?? null, commits: (body.commits ?? []).slice(0, 20).map((c: any) => ({ id: String(c.id).slice(0, 7), message: c.message, author: c.author?.name })),
      count: (body.commits ?? []).length, compareUrl: body.compare ?? null, at: body.head_commit?.timestamp ?? now() };
  }
  return null;
}
export const shopifyOrderEvent = (o: any) => ({
  orderId: o.admin_graphql_api_id ?? (o.id ? `gid://shopify/Order/${o.id}` : null), orderNumber: o.name ?? null, email: o.email ?? o.contact_email ?? null, phone: o.phone ?? o.shipping_address?.phone ?? null,
  customerName: [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(' ') || o.shipping_address?.name || null,
  total: o.total_price ?? null, currency: o.currency ?? null, financialStatus: o.financial_status ?? null,
  items: (o.line_items ?? []).map((i: any) => ({ title: i.title, quantity: i.quantity, price: i.price, sku: i.sku ?? null })),
  shippingCity: o.shipping_address?.city ?? null, shippingAddress: o.shipping_address ?? null, note: o.note ?? '', tags: o.tags ?? '', createdAt: o.created_at ?? now(),
});
export const wooOrderEvent = (o: any) => ({
  orderId: o.id, number: String(o.number ?? o.id ?? ''), status: o.status ?? null, total: o.total ?? null, currency: o.currency ?? null,
  email: o.billing?.email ?? null, customerName: [o.billing?.first_name, o.billing?.last_name].filter(Boolean).join(' ') || null, phone: o.billing?.phone ?? null,
  items: (o.line_items ?? []).map((i: any) => ({ name: i.name, quantity: i.quantity, total: i.total, sku: i.sku ?? null })),
  city: o.shipping?.city || o.billing?.city || null, address: o.shipping ?? o.billing ?? null, paymentMethod: o.payment_method_title ?? null, createdAt: o.date_created ?? now(),
});
export function cashfreeEvent(body: any) {
  if (body?.type !== 'PAYMENT_SUCCESS_WEBHOOK') return null;
  const d = body.data ?? {}, p = d.payment ?? {}, c = d.customer_details ?? {};
  return { event: body.type, orderId: d.order?.order_id ?? null, paymentId: p.cf_payment_id != null ? String(p.cf_payment_id) : null, amount: p.payment_amount ?? d.order?.order_amount ?? null,
    currency: p.payment_currency ?? d.order?.order_currency ?? null, method: p.payment_group ?? null, status: p.payment_status ?? null,
    customerName: c.customer_name ?? null, customerEmail: c.customer_email ?? null, customerPhone: c.customer_phone ?? null, paidAt: p.payment_time ?? body.event_time ?? now(),
    linkId: d.order?.order_tags?.link_id ?? null };
}
export function paypalEvent(body: any) {
  if (body?.event_type !== 'PAYMENT.CAPTURE.COMPLETED') return null;
  const r = body.resource ?? {};
  return { event: body.event_type, eventId: body.id ?? null, captureId: r.id ?? null, amount: r.amount?.value ?? null, currency: r.amount?.currency_code ?? null, status: r.status ?? null,
    invoiceId: r.invoice_id ?? null, customId: r.custom_id ?? null, orderId: r.supplementary_data?.related_ids?.order_id ?? null, payerEmail: r.payer?.email_address ?? null, at: r.create_time ?? body.create_time ?? now() };
}

// ---------------------------------------------------------------- adding and removing the webhook in the app
export interface HookInfo { id?: string; secret?: string; pendingUntil?: number; [k: string]: unknown }
/** Apps where a person adds the webhook by hand (EstraFlow shows the address and what to choose). */
export const MANUAL_HOOKS: Record<string, string> = {
  jira: 'A Jira admin opens Jira settings › System › Webhooks › Create a WebHook, pastes this address, ticks Issue › created (optionally limit with JQL, like project = OPS) and saves.',
  cashfree: 'In the Cashfree dashboard open Developers › Webhooks › Add webhook endpoint, paste this address, choose the payment events (Payment success) and save.',
};

/** Adds the webhook in the app. `url` is the public address the app will call. */
export async function registerHook(app: string, ctx: ConnCtx, cfg: Cfg, url: string, secret: string): Promise<HookInfo> {
  switch (app) {
    case 'trello': {
      if (!str(ctx.secret.apiSecret)) throw new StepError('Add the Trello API secret to the connection first. EstraFlow needs it to check that notifications really come from Trello.');
      const short = trelloId(cfg.board, 'b', 'Board');
      const b = await call(ctx, `https://api.trello.com/1/boards/${encodeURIComponent(short)}`, { auth: trelloAuth(ctx), query: { fields: 'id,name' }, mapError: s => (s === 404 || s === 400 ? 'Could not find that Trello board.' : undefined) });
      const r = await call(ctx, 'https://api.trello.com/1/webhooks', { method: 'POST', auth: trelloAuth(ctx), query: { callbackURL: url, idModel: b.body.id, description: `EstraFlow: ${b.body.name}` },
        errorText: x => (typeof x === 'string' ? x : x?.message) });
      return { id: r.body?.id, boardId: b.body.id };
    }
    case 'asana': {
      const project = asanaGid(cfg.project, 'project', 'Project');
      const r = await call(ctx, 'https://app.asana.com/api/1.0/webhooks', { method: 'POST', json: { data: { resource: project, target: url, filters: [{ resource_type: 'task', action: 'added' }] } },
        errorText: x => x?.errors?.map((e: any) => e.message).join('; ') });
      return { id: r.body?.data?.gid };
    }
    case 'clickup': {
      const { listId, teamId: fromLink } = clickupList(cfg.list);
      const teamId = fromLink ?? (await call(ctx, 'https://api.clickup.com/api/v2/team', { auth: clickupAuth(ctx) })).body?.teams?.[0]?.id;
      if (!teamId) throw new StepError('Could not find your ClickUp workspace. Paste the full list link.');
      const ev = str(cfg.event).toLowerCase();
      const events = ev.includes('created') && ev.includes('updated') ? ['taskCreated', 'taskUpdated'] : ev.includes('updated') ? ['taskUpdated'] : ['taskCreated'];
      const r = await call(ctx, `https://api.clickup.com/api/v2/team/${teamId}/webhook`, { method: 'POST', auth: clickupAuth(ctx), json: { endpoint: url, events, list_id: Number(listId) }, errorText: x => x?.err });
      return { id: r.body?.id ?? r.body?.webhook?.id, secret: r.body?.webhook?.secret, teamId: String(teamId) };
    }
    case 'monday': {
      const d = await monday(ctx, 'mutation ($b: ID!, $u: String!) { create_webhook(board_id: $b, url: $u, event: create_item) { id board_id } }', { b: mondayBoard(cfg.board), u: url });
      return { id: d.create_webhook?.id };
    }
    case 'github': {
      const { owner, repo } = githubRepo(cfg.repo);
      const ev = str(cfg.event).toLowerCase();
      const events = ev.includes('pull') ? ['pull_request'] : ev.includes('push') ? ['push'] : ['issues'];
      const r = await github(ctx, `/repos/${owner}/${repo}/hooks`, { method: 'POST', json: { name: 'web', active: true, events, config: { url, content_type: 'json', secret, insecure_ssl: '0' } },
        mapError: (s, b) => (s === 404 || s === 403 ? 'The GitHub token cannot add webhooks to this repository. Give it Webhooks: read and write.' : s === 422 && /exists/i.test(JSON.stringify(b)) ? 'This repository already sends these events to EstraFlow.' : undefined) });
      return { id: String(r.body?.id), repo: `${owner}/${repo}` };
    }
    case 'shopify': {
      if (!str(ctx.secret.apiSecret)) throw new StepError('Add the Shopify API secret key to the connection first. EstraFlow needs it to check that notifications really come from Shopify.');
      const d = await shopify(ctx, 'mutation ($t: WebhookSubscriptionTopic!, $w: WebhookSubscriptionInput!) { webhookSubscriptionCreate(topic: $t, webhookSubscription: $w) { webhookSubscription { id } userErrors { field message } } }',
        { t: 'ORDERS_CREATE', w: { uri: url } });
      const errs = d.webhookSubscriptionCreate?.userErrors;
      if (errs?.length) throw new StepError(`Shopify said: ${errs.map((e: any) => e.message).join('; ')}`);
      return { id: d.webhookSubscriptionCreate?.webhookSubscription?.id };
    }
    case 'woocommerce': {
      const base = await customerBase(ctx.secret.url, 'store');
      const r = await call(ctx, `${base}/wp-json/wc/v3/webhooks`, { method: 'POST', auth: () => ({ authorization: basic(str(ctx.secret.consumerKey), str(ctx.secret.consumerSecret)) }),
        json: { name: 'EstraFlow: new order', topic: 'order.created', delivery_url: url, secret, status: 'active' }, errorText: x => x?.message });
      return { id: String(r.body?.id) };
    }
    case 'paypal': {
      const r = await paypal(ctx, '/v1/notifications/webhooks', { method: 'POST', json: { url, event_types: [{ name: 'PAYMENT.CAPTURE.COMPLETED' }] },
        mapError: (s, b) => (s === 400 && /WEBHOOK_URL_ALREADY_EXISTS|already exists/i.test(JSON.stringify(b)) ? 'PayPal already sends to this address. Paste its Webhook ID in the connection instead.' : undefined) });
      return { id: r.body?.id };
    }
  }
  throw new StepError(MANUAL_HOOKS[app] ?? 'This app does not support adding the webhook automatically.');
}

/** Removes a webhook EstraFlow added. Missing hooks count as removed. */
export async function unregisterHook(app: string, ctx: ConnCtx, info: HookInfo): Promise<void> {
  const id = str(info.id); if (!id) return;
  const ok = { okStatuses: [404, 410] };
  switch (app) {
    case 'trello': await call(ctx, `https://api.trello.com/1/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE', auth: trelloAuth(ctx), ...ok }); return;
    case 'asana': await call(ctx, `https://app.asana.com/api/1.0/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE', ...ok }); return;
    case 'clickup': await call(ctx, `https://api.clickup.com/api/v2/webhook/${encodeURIComponent(id)}`, { method: 'DELETE', auth: clickupAuth(ctx), ...ok }); return;
    case 'monday': await monday(ctx, 'mutation ($id: ID!) { delete_webhook(id: $id) { id } }', { id }); return;
    case 'github': await github(ctx, `/repos/${str(info.repo)}/hooks/${encodeURIComponent(id)}`, { method: 'DELETE', ...ok }); return;
    case 'shopify': await shopify(ctx, 'mutation ($id: ID!) { webhookSubscriptionDelete(id: $id) { deletedWebhookSubscriptionId userErrors { message } } }', { id }); return;
    case 'woocommerce': {
      await call(ctx, `${await customerBase(ctx.secret.url, 'store')}/wp-json/wc/v3/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE', query: { force: true },
        auth: () => ({ authorization: basic(str(ctx.secret.consumerKey), str(ctx.secret.consumerSecret)) }), ...ok });
      return;
    }
    case 'paypal': await paypal(ctx, `/v1/notifications/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE', ...ok }); return;
  }
}
