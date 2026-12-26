/** Shops and payments: Shopify, WooCommerce, Shiprocket, Cashfree and PayPal (keys pasted in Connections). */
import { createHash, randomUUID } from 'node:crypto';
import { StepError } from '../../../errors.js';
import { call, toError, type ConnCtx, type CallOpts } from '../../http.js';
import { basic, cashfreeBase, customerBase, jsonArray, need, num, paypalBase, shopHost, splitComma, str, yes } from './util.js';

// ---------------------------------------------------------------- Shopify (GraphQL Admin API)
export const SHOPIFY_API_VERSION = '2026-10';
export async function shopify(ctx: ConnCtx, query: string, variables: Record<string, unknown> = {}) {
  const host = shopHost(ctx.secret.shop);
  const r = await call(ctx, `https://${host}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, { method: 'POST', json: { query, variables },
    auth: () => ({ 'x-shopify-access-token': str(ctx.secret.token) }), errorText: b => (typeof b?.errors === 'string' ? b.errors : b?.errors?.[0]?.message),
    mapError: s => (s === 401 ? 'Shopify refused the access token. Reveal it again in your custom app and update the connection.' : s === 404 ? `No Shopify shop at ${host}.` : undefined) });
  const errs = r.body?.errors;
  if (errs) {
    const msg = typeof errs === 'string' ? errs : errs.map((e: any) => e.message).join('; ');
    if (/access denied|ACCESS_DENIED|required access/i.test(msg)) throw new StepError(`The Shopify app is missing a permission for this step. In your custom app allow read_orders, write_orders and write_discounts, then reinstall it. Shopify said: ${msg.slice(0, 200)}`);
    if (/throttled/i.test(msg)) throw new Error('Shopify is limiting requests right now. The step will try again.');
    throw new StepError(`Shopify said: ${msg.slice(0, 300)}`);
  }
  return r.body?.data ?? {};
}
function userErrors(list: any[] | undefined) {
  if (list?.length) throw new StepError(`Shopify said: ${list.map(e => e.message).join('; ').slice(0, 300)}`);
}
const ORDER_FIELDS = `id name email phone createdAt displayFinancialStatus displayFulfillmentStatus note tags
  totalPriceSet { shopMoney { amount currencyCode } }
  customer { displayName }
  shippingAddress { name address1 address2 city province zip country phone }
  lineItems(first: 50) { nodes { title quantity sku originalUnitPriceSet { shopMoney { amount } } } }`;
/** "#1001", "1001", a numeric order id or a gid. */
export function orderRef(v: unknown): { id?: string; name?: string } {
  const s = need(v, 'Order number or ID');
  if (s.startsWith('gid://shopify/Order/')) return { id: s };
  const digits = s.replace(/^#/, '');
  if (/^\d{9,}$/.test(digits)) return { id: `gid://shopify/Order/${digits}` };
  return { name: s.startsWith('#') ? s : `#${s}` };
}
async function findOrder(ctx: ConnCtx, ref: unknown): Promise<any> {
  const r = orderRef(ref);
  const d = r.id ? await shopify(ctx, `query ($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`, { id: r.id })
    : await shopify(ctx, `query ($q: String!) { orders(first: 1, query: $q) { nodes { ${ORDER_FIELDS} } } }`, { q: `name:${JSON.stringify(r.name)}` });
  const o = r.id ? d.order : d.orders?.nodes?.[0];
  if (!o) throw new StepError(`Could not find the Shopify order ${r.name ?? r.id}. Shopify shows orders from the last 60 days unless the app may read all orders.`);
  return o;
}
export const orderOut = (o: any) => ({
  orderId: o.id, orderNumber: o.name, email: o.email ?? null, phone: o.phone ?? o.shippingAddress?.phone ?? null, customerName: o.customer?.displayName ?? o.shippingAddress?.name ?? null,
  total: o.totalPriceSet?.shopMoney?.amount ?? null, currency: o.totalPriceSet?.shopMoney?.currencyCode ?? null,
  financialStatus: String(o.displayFinancialStatus ?? '').toLowerCase() || null, fulfillmentStatus: String(o.displayFulfillmentStatus ?? '').toLowerCase() || null,
  note: o.note ?? '', tags: o.tags ?? [], shippingAddress: o.shippingAddress ?? null,
  items: (o.lineItems?.nodes ?? []).map((i: any) => ({ title: i.title, quantity: i.quantity, sku: i.sku ?? null, price: i.originalUnitPriceSet?.shopMoney?.amount ?? null })),
  createdAt: o.createdAt,
});
export async function shopifyOrder(ctx: ConnCtx, c: Record<string, string>) { return orderOut(await findOrder(ctx, c.order)); }

export async function shopifyNote(ctx: ConnCtx, c: Record<string, string>) {
  const note = str(c.note), tags = splitComma(c.tags);
  if (!note && !tags.length) throw new StepError('Add a note or at least one tag.');
  const o = await findOrder(ctx, c.order);
  let newNote = o.note ?? '';
  if (note) {
    newNote = newNote ? `${newNote}\n${note}` : note;
    const d = await shopify(ctx, 'mutation ($input: OrderInput!) { orderUpdate(input: $input) { order { id note } userErrors { field message } } }', { input: { id: o.id, note: newNote } });
    userErrors(d.orderUpdate?.userErrors);
  }
  if (tags.length) {
    const d = await shopify(ctx, 'mutation ($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { node { id } userErrors { field message } } }', { id: o.id, tags });
    userErrors(d.tagsAdd?.userErrors);
  }
  return { orderId: o.id, orderNumber: o.name, note: newNote, tags: [...new Set([...(o.tags ?? []), ...tags])], addedTags: tags };
}

export async function shopifyDiscount(ctx: ConnCtx, c: Record<string, string>) {
  const code = need(c.code, 'Code');
  if (!/^[\w-]{3,255}$/.test(code)) throw new StepError('A discount code may use letters, numbers, - and _ (at least 3 characters).');
  const v = num(c.value, 'Value');
  const amountOff = /amount/i.test(str(c.kind));
  if (v <= 0 || (!amountOff && v > 100)) throw new StepError(amountOff ? '“Value” must be more than 0.' : 'Percent off must be between 1 and 100.');
  const days = Number(c.days), limit = Number(c.limit);
  const startsAt = new Date().toISOString();
  const endsAt = Number.isFinite(days) && days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
  const input: Record<string, unknown> = {
    title: code, code, startsAt, endsAt, context: { all: 'ALL' },
    customerGets: { value: amountOff ? { discountAmount: { amount: v.toFixed(2), appliesOnEachItem: false } } : { percentage: Math.round(v * 100) / 10_000 }, items: { all: true } },
    appliesOncePerCustomer: c.once === undefined ? true : yes(c.once),
    ...(Number.isFinite(limit) && limit > 0 ? { usageLimit: Math.floor(limit) } : {}),
  };
  const d = await shopify(ctx, 'mutation ($d: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $d) { codeDiscountNode { id } userErrors { field message } } }', { d: input });
  userErrors(d.discountCodeBasicCreate?.userErrors);
  return { discountId: d.discountCodeBasicCreate?.codeDiscountNode?.id, code, kind: amountOff ? 'amount' : 'percent', value: v, startsAt, endsAt, usageLimit: input.usageLimit ?? null };
}

// ---------------------------------------------------------------- WooCommerce (REST v3)
async function woo(ctx: ConnCtx, path: string, o: CallOpts = {}) {
  const base = await customerBase(ctx.secret.url, 'store');
  return call(ctx, `${base}/wp-json/wc/v3${path}`, { ...o, auth: () => ({ authorization: basic(str(ctx.secret.consumerKey), str(ctx.secret.consumerSecret)) }),
    errorText: b => b?.message, mapError: (s, b) => o.mapError?.(s, b) ?? (s === 401 ? 'WooCommerce refused the keys. Create a new Read/Write key and update the connection.' : undefined) });
}
export async function wooStatus(ctx: ConnCtx, c: Record<string, string>) {
  const id = need(c.order, 'Order number').replace(/^#/, '');
  if (!/^\d+$/.test(id)) throw new StepError('“Order number” should be a number, like 4021.');
  const status = str(c.status) || 'completed';
  const notFound = (s: number, b: any) => (s === 404 || b?.code === 'woocommerce_rest_shop_order_invalid_id' ? `Could not find order #${id} in the store.` : s === 400 && /status/i.test(b?.message ?? '') ? `WooCommerce does not accept the status “${status}”.` : undefined);
  const r = await woo(ctx, `/orders/${id}`, { method: 'PUT', json: { status }, mapError: notFound });
  let noteId: number | null = null;
  if (str(c.note)) noteId = (await woo(ctx, `/orders/${id}/notes`, { method: 'POST', json: { note: str(c.note), customer_note: false }, mapError: notFound })).body?.id ?? null;
  return { orderId: r.body?.id ?? Number(id), status: r.body?.status ?? status, total: r.body?.total ?? null, currency: r.body?.currency ?? null, noteId };
}

// ---------------------------------------------------------------- Shiprocket
const SR = 'https://apiv2.shiprocket.in/v1/external';
/** Sign-in tokens last 10 days; kept in memory only, per connection and user. */
const srTokens = new Map<string, { token: string; until: number }>();
const srKey = (ctx: ConnCtx) => `${ctx.connectionId}:${createHash('sha256').update(`${str(ctx.secret.email)}:${str(ctx.secret.password)}`).digest('hex').slice(0, 16)}`;
async function srToken(ctx: ConnCtx, fresh = false): Promise<string> {
  const k = srKey(ctx), hit = srTokens.get(k);
  if (hit && !fresh && hit.until > Date.now()) return hit.token;
  const r = await call(ctx, `${SR}/auth/login`, { method: 'POST', auth: 'none', json: { email: str(ctx.secret.email), password: str(ctx.secret.password) },
    mapError: s => (s === 400 || s === 401 || s === 403 ? 'Shiprocket refused the API user email or password. Check them in Connections.' : undefined) });
  const token = r.body?.token;
  if (!token) throw new StepError('Shiprocket did not sign in the API user.');
  srTokens.set(k, { token, until: Date.now() + 9 * 86_400_000 });
  return token;
}
async function sr(ctx: ConnCtx, path: string, o: CallOpts = {}) {
  const opts = (t: string): CallOpts => ({ ...o, auth: () => ({ authorization: `Bearer ${t}` }), okStatuses: [401], errorText: b => b?.message ?? (b?.errors ? JSON.stringify(b.errors).slice(0, 300) : undefined) });
  let r = await call(ctx, SR + path, opts(await srToken(ctx)));
  if (r.status === 401) r = await call(ctx, SR + path, opts(await srToken(ctx, true)));
  if (r.status === 401) throw toError(ctx, 401, r.body, o);
  return r;
}
export function srPhone(v: unknown): string {
  const d = str(v).replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  if (!/^\d{10}$/.test(d)) throw new StepError('“Customer phone” must be a 10-digit Indian mobile number.');
  return d;
}
const istNow = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
export function shiprocketBody(c: Record<string, string>) {
  const items = jsonArray(c.items, 'Items', '[{"name": "Coffee", "sku": "FC-500", "units": 1, "price": 499}]').map((it: any, i) => {
    const units = Number(it.units ?? it.quantity ?? 1), price = Number(it.price ?? it.selling_price);
    if (!str(it.name) || !Number.isFinite(price) || !(units >= 1)) throw new StepError(`Item ${i + 1} needs a name, units (1 or more) and a price.`);
    return { name: str(it.name), sku: str(it.sku) || `SKU-${i + 1}`, units: Math.floor(units), selling_price: price };
  });
  if (!items.length) throw new StepError('Add at least one item.');
  const size = str(c.size).toLowerCase().split(/[x×*,\s]+/).map(Number).filter(n => Number.isFinite(n) && n > 0);
  if (size.length !== 3) throw new StepError('“Package size” should be three numbers in cm, like 20x15x10.');
  const weight = num(c.weight, 'Package weight');
  if (!(weight > 0)) throw new StepError('“Package weight” must be more than 0 kg.');
  const pin = str(c.pincode).replace(/\s/g, '');
  if (!/^\d{6}$/.test(pin)) throw new StepError('“PIN code” must be 6 digits.');
  const [first, ...rest] = need(c.name, 'Customer name').split(/\s+/);
  return {
    order_id: need(c.orderId, 'Your order number'), order_date: istNow(), pickup_location: need(c.pickup, 'Pickup location name'),
    billing_customer_name: first, billing_last_name: rest.join(' '), billing_address: need(c.address, 'Address'), billing_city: need(c.city, 'City'),
    billing_pincode: pin, billing_state: need(c.state, 'State'), billing_country: 'India', billing_email: need(c.email, 'Customer email'), billing_phone: srPhone(c.phone),
    shipping_is_billing: true, order_items: items, payment_method: /cod|cash/i.test(str(c.payment)) ? 'COD' : 'Prepaid',
    sub_total: Math.round(items.reduce((s, it) => s + it.units * it.selling_price, 0) * 100) / 100,
    length: size[0], breadth: size[1], height: size[2], weight,
  };
}
export async function shiprocketOrder(ctx: ConnCtx, c: Record<string, string>) {
  const body = shiprocketBody(c);
  const r = await sr(ctx, '/orders/create/adhoc', { method: 'POST', json: body,
    mapError: (s, b) => (s === 422 || s === 400 ? `Shiprocket did not accept the order: ${String(b?.message ?? '').slice(0, 200)}${b?.errors ? ' ' + Object.values(b.errors).flat().join(' ').slice(0, 200) : ''}` : undefined) });
  return { shiprocketOrderId: r.body?.order_id, shipmentId: r.body?.shipment_id, status: r.body?.status ?? null, awb: r.body?.awb_code || null, courier: r.body?.courier_name || null, orderId: body.order_id, total: body.sub_total };
}
export async function shiprocketTrack(ctx: ConnCtx, c: Record<string, string>) {
  const ref = need(c.awb, 'Tracking number (AWB) or shipment ID');
  const byShipment = /shipment/i.test(str(c.by));
  const r = await sr(ctx, byShipment ? `/courier/track/shipment/${encodeURIComponent(ref)}` : `/courier/track/awb/${encodeURIComponent(ref)}`,
    { mapError: s => (s === 404 ? `Shiprocket has no shipment ${ref}.` : undefined) });
  const b = r.body;
  const td = b?.tracking_data ?? (Array.isArray(b) ? b[0]?.tracking_data : undefined) ?? (b && typeof b === 'object' ? (Object.values(b)[0] as any)?.tracking_data : undefined) ?? {};
  const t = td.shipment_track?.[0] ?? {};
  const acts = (td.shipment_track_activities ?? []).slice(0, 10).map((a: any) => ({ at: a.date, what: a.activity, where: a.location }));
  return {
    found: Number(td.track_status) === 1, status: t.current_status || null, awb: t.awb_code || (byShipment ? null : ref), courier: t.courier_name || null,
    expectedDelivery: t.edd || td.etd || null, deliveredAt: t.delivered_date || null, trackUrl: td.track_url || null, updates: acts, message: td.error || null,
  };
}

// ---------------------------------------------------------------- Cashfree
export const CASHFREE_API_VERSION = '2026-01-01';
export async function cashfreeLink(ctx: ConnCtx, c: Record<string, string>) {
  const amount = num(c.amount, 'Amount');
  if (!(amount > 0)) throw new StepError('“Amount” must be more than 0.');
  const phone = str(c.phone).replace(/[^\d+]/g, '');
  if (phone.replace(/\D/g, '').length < 10) throw new StepError('“Customer phone” needs at least 10 digits.');
  const linkId = `ef_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const notify = yes(c.notify);
  const r = await call(ctx, `${cashfreeBase(ctx.secret.mode)}/links`, { method: 'POST',
    auth: () => ({ 'x-client-id': str(ctx.secret.appId), 'x-client-secret': str(ctx.secret.secretKey), 'x-api-version': CASHFREE_API_VERSION, 'x-idempotency-key': randomUUID() }),
    json: { link_id: linkId, link_amount: Math.round(amount * 100) / 100, link_currency: (str(c.currency) || 'INR').toUpperCase(), link_purpose: need(c.purpose, 'What it is for').slice(0, 500),
      customer_details: { customer_phone: phone, ...(str(c.name) ? { customer_name: str(c.name) } : {}), ...(str(c.email) ? { customer_email: str(c.email) } : {}) },
      link_notify: { send_sms: notify, send_email: notify && !!str(c.email) } },
    errorText: b => b?.message, mapError: s => (s === 401 ? 'Cashfree refused the App ID or secret key. Check test or live mode in Connections.' : undefined) });
  const b = r.body ?? {};
  return { linkUrl: b.link_url, linkId: b.link_id ?? linkId, cashfreeLinkId: b.cf_link_id ?? null, status: b.link_status ?? null, amount: b.link_amount ?? amount, currency: b.link_currency ?? (str(c.currency) || 'INR'), expiresAt: b.link_expiry_time ?? null };
}

// ---------------------------------------------------------------- PayPal
const ppTokens = new Map<string, { token: string; until: number }>();
export async function paypalToken(ctx: ConnCtx, fresh = false): Promise<string> {
  const k = `${ctx.connectionId}:${createHash('sha256').update(`${str(ctx.secret.clientId)}:${str(ctx.secret.clientSecret)}:${str(ctx.secret.mode)}`).digest('hex').slice(0, 16)}`;
  const hit = ppTokens.get(k);
  if (hit && !fresh && hit.until > Date.now()) return hit.token;
  const r = await call(ctx, `${paypalBase(ctx.secret.mode)}/v1/oauth2/token`, { method: 'POST', body: 'grant_type=client_credentials',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, auth: () => ({ authorization: basic(str(ctx.secret.clientId), str(ctx.secret.clientSecret)) }),
    errorText: b => b?.error_description, mapError: s => (s === 401 || s === 400 ? 'PayPal refused the client ID or secret. Check sandbox or live in Connections.' : undefined) });
  const token = r.body?.access_token;
  if (!token) throw new StepError('PayPal did not give EstraFlow access.');
  ppTokens.set(k, { token, until: Date.now() + Math.max(60, Number(r.body?.expires_in ?? 3000) - 120) * 1000 });
  return token;
}
export async function paypal(ctx: ConnCtx, path: string, o: CallOpts = {}) {
  const opts = (t: string): CallOpts => ({ ...o, auth: () => ({ authorization: `Bearer ${t}` }), okStatuses: [401],
    errorText: b => [b?.message, ...(b?.details ?? []).map((d: any) => d.description ?? d.issue)].filter(Boolean).join(' ') || undefined });
  let r = await call(ctx, paypalBase(ctx.secret.mode) + path, opts(await paypalToken(ctx)));
  if (r.status === 401) r = await call(ctx, paypalBase(ctx.secret.mode) + path, opts(await paypalToken(ctx, true)));
  if (r.status === 401) throw toError(ctx, 401, r.body, o);
  return r;
}
export async function paypalInvoice(ctx: ConnCtx, c: Record<string, string>) {
  const amount = num(c.amount, 'Amount');
  if (!(amount > 0)) throw new StepError('“Amount” must be more than 0.');
  const currency = (str(c.currency) || 'USD').toUpperCase();
  const email = need(c.email, 'Customer email');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new StepError(`“${email}” is not an email address.`);
  const created = await paypal(ctx, '/v2/invoicing/invoices', { method: 'POST', headers: { prefer: 'return=representation' }, json: {
    detail: { currency_code: currency, ...(str(c.note) ? { note: str(c.note).slice(0, 4000) } : {}) },
    primary_recipients: [{ billing_info: { email_address: email } }],
    items: [{ name: need(c.item, 'What it is for').slice(0, 200), quantity: '1', unit_amount: { currency_code: currency, value: amount.toFixed(2) } }],
  } });
  const id = created.body?.id ?? String(created.body?.href ?? '').split('/').pop();
  if (!id) throw new StepError('PayPal did not return the new invoice.');
  const send = !/^no/i.test(str(c.send));
  if (send) await paypal(ctx, `/v2/invoicing/invoices/${encodeURIComponent(id)}/send`, { method: 'POST', json: { send_to_recipient: true, send_to_invoicer: false } });
  const inv = send ? (await paypal(ctx, `/v2/invoicing/invoices/${encodeURIComponent(id)}`)).body : created.body;
  return { invoiceId: id, number: inv?.detail?.invoice_number ?? null, status: inv?.status ?? (send ? 'SENT' : 'DRAFT'), payLink: inv?.detail?.metadata?.recipient_view_url ?? null, amount: amount.toFixed(2), currency, email, sent: send };
}
