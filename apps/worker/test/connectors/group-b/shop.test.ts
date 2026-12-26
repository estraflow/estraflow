/** Group B shops and payments against a mocked fetch: Shopify, WooCommerce, Shiprocket, Cashfree, PayPal. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FetchMock, fakeCtx } from '../helpers.js';
import { StepError } from '../../../src/errors.js';
import { shopifyOrder, shopifyNote, shopifyDiscount, orderRef, wooStatus, shiprocketOrder, shiprocketTrack, shiprocketBody, srPhone, cashfreeLink, paypalInvoice } from '../../../src/connectors/extra/b/shop.js';

let m: FetchMock;
afterEach(() => m?.restore());
const mock = () => { m?.restore(); return (m = new FetchMock().install()); };
const isStepErr = (re: RegExp) => (e: any) => e instanceof StepError && re.test(e.message);
let n = 0; const uniq = () => `conn_${Date.now()}_${n++}`; // tokens are cached per connection

const ORDER = { id: 'gid://shopify/Order/5550000000001', name: '#1001', email: 'priya@kaverifoods.example', phone: null, createdAt: '2026-12-20T10:15:00Z', displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED',
  note: 'Gift wrap', tags: ['repeat'], totalPriceSet: { shopMoney: { amount: '2499.0', currencyCode: 'INR' } }, customer: { displayName: 'Priya Nair' }, shippingAddress: { city: 'Pune', phone: '+91 98xxxxxx12' },
  lineItems: { nodes: [{ title: 'Filter coffee 500 g', quantity: 2, sku: 'FC-500', originalUnitPriceSet: { shopMoney: { amount: '1249.5' } } }] } };

test('Shopify: order numbers and ids', () => {
  assert.deepEqual(orderRef('#1001'), { name: '#1001' });
  assert.deepEqual(orderRef('1001'), { name: '#1001' });
  assert.deepEqual(orderRef('5550000000001'), { id: 'gid://shopify/Order/5550000000001' });
  assert.deepEqual(orderRef('gid://shopify/Order/9'), { id: 'gid://shopify/Order/9' });
});

test('Shopify: get an order by number (GraphQL Admin API 2026-10, access token header)', async () => {
  mock().on('POST', /kaveri-foods\.myshopify\.com\/admin\/api\/2026-10\/graphql\.json/, { body: { data: { orders: { nodes: [ORDER] } } } });
  const ctx = fakeCtx({ app: 'shopify', name: 'Shopify', secret: { shop: 'kaveri-foods', token: 'shpat_x' } });
  const o: any = await shopifyOrder(ctx, { order: '#1001' });
  assert.deepEqual([o.orderNumber, o.total, o.currency, o.financialStatus, o.customerName, o.items[0].price], ['#1001', '2499.0', 'INR', 'paid', 'Priya Nair', '1249.5']);
  assert.equal(m.last().headers['x-shopify-access-token'], 'shpat_x');
  assert.equal(m.last().body.variables.q, 'name:"#1001"');
  mock().on('POST', /graphql/, { body: { data: { orders: { nodes: [] } } } });
  await assert.rejects(shopifyOrder(ctx, { order: '1999' }), isStepErr(/Could not find the Shopify order #1999/));
  mock().on('POST', /graphql/, { body: { errors: [{ message: 'Access denied for orders field.' }] } });
  await assert.rejects(shopifyOrder(ctx, { order: '1' }), isStepErr(/missing a permission/));
  await assert.rejects(shopifyOrder(fakeCtx({ app: 'shopify', name: 'Shopify', secret: { shop: 'evil.example.com' } }), { order: '1' }), isStepErr(/myshopify\.com/));
});

test('Shopify: add a note (keeps the old one) and tags', async () => {
  mock().on('POST', /graphql/, req => {
    const q = req.body.query as string;
    if (q.includes('orders(')) return { body: { data: { orders: { nodes: [ORDER] } } } };
    if (q.includes('orderUpdate')) return { body: { data: { orderUpdate: { order: { id: ORDER.id }, userErrors: [] } } } };
    return { body: { data: { tagsAdd: { node: { id: ORDER.id }, userErrors: [] } } } };
  });
  const out: any = await shopifyNote(fakeCtx({ app: 'shopify', name: 'Shopify', secret: { shop: 'kaveri-foods.myshopify.com', token: 't' } }), { order: '1001', note: 'Called the customer', tags: 'VIP, priority' });
  assert.equal(out.note, 'Gift wrap\nCalled the customer');
  assert.deepEqual(out.tags, ['repeat', 'VIP', 'priority']);
  assert.deepEqual(m.seen[1].body.variables.input, { id: ORDER.id, note: 'Gift wrap\nCalled the customer' });
  assert.deepEqual(m.seen[2].body.variables.tags, ['VIP', 'priority']);
});

test('Shopify: create a discount code (percent and amount, user errors are plain)', async () => {
  mock().on('POST', /graphql/, { body: { data: { discountCodeBasicCreate: { codeDiscountNode: { id: 'gid://shopify/DiscountCodeNode/1' }, userErrors: [] } } } });
  const ctx = fakeCtx({ app: 'shopify', name: 'Shopify', secret: { shop: 'kaveri-foods', token: 't' } });
  const out: any = await shopifyDiscount(ctx, { code: 'THANKYOU10', kind: 'Percent off', value: '10', days: '30', limit: '1', once: 'Yes' });
  assert.equal(out.discountId, 'gid://shopify/DiscountCodeNode/1');
  const d = m.last().body.variables.d;
  assert.deepEqual(d.customerGets, { value: { percentage: 0.1 }, items: { all: true } });
  assert.deepEqual(d.context, { all: 'ALL' }); assert.equal(d.usageLimit, 1); assert.equal(d.appliesOncePerCustomer, true); assert.ok(d.endsAt);
  await shopifyDiscount(ctx, { code: 'FLAT200', kind: 'Amount off', value: '200', days: '', limit: '', once: 'No' });
  assert.deepEqual(m.last().body.variables.d.customerGets.value, { discountAmount: { amount: '200.00', appliesOnEachItem: false } });
  await assert.rejects(shopifyDiscount(ctx, { code: 'X1Y', kind: 'Percent off', value: '150' }), isStepErr(/between 1 and 100/));
  mock().on('POST', /graphql/, { body: { data: { discountCodeBasicCreate: { codeDiscountNode: null, userErrors: [{ field: ['code'], message: 'Code must be unique.' }] } } } });
  await assert.rejects(shopifyDiscount(ctx, { code: 'THANKYOU10', value: '10' }), isStepErr(/Code must be unique/));
});

test('WooCommerce: update order status and add a private note (basic auth over https)', async () => {
  mock().on('PUT', /shop\.example\.com\/wp-json\/wc\/v3\/orders\/4021$/, req => ({ body: { id: 4021, status: req.body.status, total: '1899.00', currency: 'INR' } }))
    .on('POST', /orders\/4021\/notes/, { status: 201, body: { id: 77 } });
  process.env.CONNECTORS_MOCK_URL = 'http://mock.invalid'; // skip the DNS check for the made-up store
  try {
    const ctx = fakeCtx({ app: 'woocommerce', name: 'WooCommerce', secret: { url: 'https://shop.example.com/', consumerKey: 'ck_1', consumerSecret: 'cs_1' } });
    const out: any = await wooStatus(ctx, { order: '#4021', status: 'completed', note: 'Delivered' });
    assert.deepEqual([out.status, out.noteId], ['completed', 77]);
    assert.equal(m.seen[0].headers.authorization, 'Basic ' + Buffer.from('ck_1:cs_1').toString('base64'));
    assert.deepEqual(m.seen[1].body, { note: 'Delivered', customer_note: false });
    await assert.rejects(wooStatus(fakeCtx({ app: 'woocommerce', name: 'WooCommerce', secret: { url: 'http://shop.example.com' } }), { order: '1', status: 'completed' }), isStepErr(/https/));
  } finally { delete process.env.CONNECTORS_MOCK_URL; }
});
test('WooCommerce: a private store address is refused', async () => {
  await assert.rejects(wooStatus(fakeCtx({ app: 'woocommerce', name: 'WooCommerce', secret: { url: 'https://127.0.0.1', consumerKey: 'a', consumerSecret: 'b' } }), { order: '1', status: 'completed' }), isStepErr(/private or internal/));
});

test('Shiprocket: order body (Indian phone, PIN, size, items, totals)', () => {
  const b: any = shiprocketBody({ orderId: 'KF-1001', name: 'Priya Nair', phone: '+91 98765 43210', email: 'priya@kaverifoods.example', address: '12 MG Road', city: 'Pune', state: 'Maharashtra', pincode: '411 001',
    items: '[{"name":"Coffee","sku":"FC-500","units":2,"price":499}]', payment: 'COD', weight: '0.5', size: '20x15x10', pickup: 'Primary' });
  assert.deepEqual([b.billing_customer_name, b.billing_last_name, b.billing_phone, b.billing_pincode, b.payment_method, b.sub_total, b.length, b.breadth, b.height], ['Priya', 'Nair', '9876543210', '411001', 'COD', 998, 20, 15, 10]);
  assert.equal(b.shipping_is_billing, true);
  assert.equal(srPhone('09876543210'), '9876543210');
  assert.throws(() => srPhone('12345'), StepError);
  assert.throws(() => shiprocketBody({ orderId: '1', name: 'A', phone: '9876543210', email: 'a@b.c', address: 'x', city: 'y', state: 'z', pincode: '1234', items: '[{"name":"x","price":1}]', weight: '1', size: '1x1x1', pickup: 'P' }), /PIN code/);
});

test('Shiprocket: signs in once, creates the order, signs in again after a 401, tracks by AWB', async () => {
  let logins = 0;
  mock().on('POST', /auth\/login/, () => ({ body: { token: `jwt-${++logins}` } }))
    .on('POST', /orders\/create\/adhoc/, { status: 401, body: { message: 'Token expired' } }, 1)
    .on('POST', /orders\/create\/adhoc/, { body: { order_id: 900001, shipment_id: 800001, status: 'NEW', awb_code: '' } })
    .on('GET', /courier\/track\/awb\/AWB123/, { body: { tracking_data: { track_status: 1, shipment_track: [{ current_status: 'In Transit', awb_code: 'AWB123', courier_name: 'Delhivery', edd: '2027-01-02' }], shipment_track_activities: [{ date: '2026-12-26 10:00', activity: 'Picked up', location: 'Bengaluru' }], track_url: 'https://shiprocket.co/tracking/AWB123' } } });
  const ctx = fakeCtx({ app: 'shiprocket', name: 'Shiprocket', connectionId: uniq(), secret: { email: 'api@kaverifoods.example', password: 'pw' }, refresh: undefined }); // key apps have no refresh
  const o: any = await shiprocketOrder(ctx, { orderId: 'KF-1', name: 'Priya Nair', phone: '9876543210', email: 'p@k.example', address: 'a', city: 'Pune', state: 'MH', pincode: '411001', items: '[{"name":"x","units":1,"price":10}]', weight: '0.5', size: '10x10x10', pickup: 'Primary' });
  assert.deepEqual([o.shiprocketOrderId, o.shipmentId, o.awb], [900001, 800001, null]);
  assert.equal(logins, 2, 'signed in again after the 401');
  assert.equal(m.seen.find(s => /adhoc/.test(s.url.pathname) && s.headers.authorization === 'Bearer jwt-2') !== undefined, true);
  const t: any = await shiprocketTrack(ctx, { awb: 'AWB123', by: 'Tracking number (AWB)' });
  assert.deepEqual([t.found, t.status, t.courier, t.updates[0].where], [true, 'In Transit', 'Delhivery', 'Bengaluru']);
  assert.equal(logins, 2, 'token reused');
  mock().on('POST', /auth\/login/, { status: 403, body: { message: 'bad' } });
  await assert.rejects(shiprocketTrack(fakeCtx({ app: 'shiprocket', name: 'Shiprocket', connectionId: uniq(), secret: { email: 'x', password: 'y' } }), { awb: '1' }), isStepErr(/refused the API user/));
});

test('Cashfree: create a payment link (test mode, API version, idempotency)', async () => {
  mock().on('POST', /sandbox\.cashfree\.com\/pg\/links/, req => ({ body: { link_url: 'https://payments-test.cashfree.com/links/abc', link_id: req.body.link_id, cf_link_id: 123, link_status: 'ACTIVE', link_amount: req.body.link_amount, link_currency: 'INR' } }));
  const out: any = await cashfreeLink(fakeCtx({ app: 'cashfree', name: 'Cashfree', secret: { appId: 'app1', secretKey: 'sec1', mode: 'test' } }), { amount: '1,499', currency: 'inr', purpose: 'Workshop seat', phone: '+91 99999 99999', name: 'Rohan Das', email: 'rohan@lotusretail.example', notify: 'Yes' });
  assert.equal(out.linkUrl, 'https://payments-test.cashfree.com/links/abc');
  const r = m.last();
  assert.deepEqual([r.headers['x-client-id'], r.headers['x-client-secret'], r.headers['x-api-version']], ['app1', 'sec1', '2026-01-01']);
  assert.ok(r.headers['x-idempotency-key']);
  assert.deepEqual([r.body.link_amount, r.body.link_currency, r.body.customer_details.customer_phone, r.body.link_notify], [1499, 'INR', '+919999999999', { send_sms: true, send_email: true }]);
  mock().on('POST', /api\.cashfree\.com\/pg\/links/, { body: { link_url: 'u' } });
  await cashfreeLink(fakeCtx({ app: 'cashfree', name: 'Cashfree', secret: { appId: 'a', secretKey: 's', mode: 'live' } }), { amount: '10', purpose: 'x', phone: '9999999999' });
  assert.equal(m.last().url.host, 'api.cashfree.com');
});

test('PayPal: gets a token, creates and sends an invoice (sandbox)', async () => {
  mock().on('POST', /api-m\.sandbox\.paypal\.com\/v1\/oauth2\/token/, { body: { access_token: 'A21', expires_in: 32000 } })
    .on('POST', /v2\/invoicing\/invoices$/, { status: 201, body: { id: 'INV2-AAAA-BBBB', status: 'DRAFT', detail: { invoice_number: '0001' } } })
    .on('POST', /INV2-AAAA-BBBB\/send/, { body: { href: 'https://www.sandbox.paypal.com/invoice/p/#X' } })
    .on('GET', /INV2-AAAA-BBBB$/, { body: { id: 'INV2-AAAA-BBBB', status: 'SENT', detail: { invoice_number: '0001', metadata: { recipient_view_url: 'https://www.sandbox.paypal.com/invoice/p/#X' } } } });
  const ctx = fakeCtx({ app: 'paypal', name: 'PayPal', connectionId: uniq(), secret: { clientId: 'cid', clientSecret: 'cs', mode: 'sandbox' } });
  const out: any = await paypalInvoice(ctx, { email: 'buyer@example.com', item: 'Consulting call', amount: '120', currency: 'usd', note: 'Thanks', send: 'Yes' });
  assert.deepEqual([out.invoiceId, out.status, out.payLink, out.amount], ['INV2-AAAA-BBBB', 'SENT', 'https://www.sandbox.paypal.com/invoice/p/#X', '120.00']);
  assert.equal(m.seen[0].headers.authorization, 'Basic ' + Buffer.from('cid:cs').toString('base64'));
  const inv = m.seen[1].body;
  assert.deepEqual(inv.items[0].unit_amount, { currency_code: 'USD', value: '120.00' });
  assert.equal(inv.primary_recipients[0].billing_info.email_address, 'buyer@example.com');
  assert.equal(m.seen[1].headers.authorization, 'Bearer A21');
  const draft: any = await paypalInvoice(ctx, { email: 'buyer@example.com', item: 'x', amount: '5', send: 'No, keep it as a draft' });
  assert.equal(draft.status, 'DRAFT'); assert.equal(draft.sent, false);
  assert.equal(m.seen.filter(s => /oauth2/.test(s.url.pathname)).length, 1, 'token reused');
  await assert.rejects(paypalInvoice(ctx, { email: 'not-an-email', item: 'x', amount: '5' }), isStepErr(/not an email/));
});
