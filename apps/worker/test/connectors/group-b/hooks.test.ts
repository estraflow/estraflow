/** Group B triggers: each app's signature check, event mapping and filtering, and adding/removing the webhook (mocked fetch). */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { FetchMock, fakeCtx } from '../helpers.js';
import { StepError } from '../../../src/errors.js';
import {
  verifyTrello, verifyAsana, verifyClickup, verifyGithub, verifyShopify, verifyWoo, verifyCashfree, verifyPaypal, hookToken,
  trelloEvent, asanaEvents, clickupEvent, mondayEvent, jiraEvent, githubEvent, shopifyOrderEvent, wooOrderEvent, cashfreeEvent, paypalEvent, registerHook, unregisterHook,
} from '../../../src/connectors/extra/b/hooks.js';

let m: FetchMock;
afterEach(() => m?.restore());
const mock = () => { m?.restore(); return (m = new FetchMock().install()); };
const raw = JSON.stringify({ hello: 'wörld', n: 1 });
const h = (alg: string, k: string, d: string, enc: 'hex' | 'base64') => createHmac(alg, k).update(d, 'utf8').digest(enc);

test('signatures: each app’s scheme, and a changed body or key fails', () => {
  const cb = 'https://flows.example.com/hooks/trello/wf_1';
  assert.ok(verifyTrello(raw, cb, h('sha1', 'tsec', raw + cb, 'base64'), 'tsec'));
  assert.ok(!verifyTrello(raw, cb + 'x', h('sha1', 'tsec', raw + cb, 'base64'), 'tsec'), 'address is part of the signature');
  assert.ok(verifyAsana(raw, h('sha256', 'as', raw, 'hex'), 'as'));
  assert.ok(!verifyAsana(raw + ' ', h('sha256', 'as', raw, 'hex'), 'as'));
  assert.ok(verifyClickup(raw, h('sha256', 'cu', raw, 'hex'), 'cu'));
  assert.ok(!verifyClickup(raw, h('sha256', 'other', raw, 'hex'), 'cu'));
  assert.ok(verifyGithub(raw, 'sha256=' + h('sha256', 'gh', raw, 'hex'), 'gh'));
  assert.ok(!verifyGithub(raw, h('sha256', 'gh', raw, 'hex'), 'gh'), 'needs the sha256= prefix');
  assert.ok(verifyShopify(raw, h('sha256', 'shp', raw, 'base64'), 'shp'));
  assert.ok(!verifyShopify(raw, h('sha256', 'shp', raw, 'hex'), 'shp'));
  assert.ok(verifyWoo(raw, h('sha256', 'wc', raw, 'base64'), 'wc'));
  assert.ok(verifyCashfree(raw, '1766740000000', h('sha256', 'cf', '1766740000000' + raw, 'base64'), 'cf'));
  assert.ok(!verifyCashfree(raw, '1766740000001', h('sha256', 'cf', '1766740000000' + raw, 'base64'), 'cf'), 'timestamp is signed');
  assert.ok(!verifyCashfree(raw, undefined, h('sha256', 'cf', raw, 'base64'), 'cf'));
  for (const f of [verifyAsana, verifyClickup, verifyGithub, verifyShopify, verifyWoo]) assert.ok(!f(raw, undefined, 'k'));
});
test('address tokens are per app and per workflow', () => {
  assert.equal(hookToken('jira', 'wf_1'), hookToken('jira', 'wf_1'));
  assert.notEqual(hookToken('jira', 'wf_1'), hookToken('jira', 'wf_2'));
  assert.notEqual(hookToken('jira', 'wf_1'), hookToken('monday', 'wf_1'));
  assert.equal(hookToken('jira', 'wf_1').length, 40);
});

test('PayPal: checked through PayPal’s verify API with the webhook ID', async () => {
  mock().on('POST', /oauth2\/token/, { body: { access_token: 'A', expires_in: 3000 } })
    .on('POST', /verify-webhook-signature/, req => ({ body: { verification_status: req.body.webhook_id === 'WH-1' ? 'SUCCESS' : 'FAILURE' } }));
  const ctx = fakeCtx({ app: 'paypal', name: 'PayPal', connectionId: `pp_${Date.now()}`, secret: { clientId: 'c', clientSecret: 's' }, refresh: undefined });
  const hdr = { 'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT', 'paypal-transmission-id': 't1', 'paypal-transmission-sig': 'sig', 'paypal-transmission-time': '2026-12-26T10:00:00Z' };
  const body = JSON.stringify({ id: 'WH-EVT-1', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP1' } });
  assert.equal(await verifyPaypal(ctx, hdr, body, 'WH-1'), true);
  assert.deepEqual(m.last().body.webhook_event, JSON.parse(body));
  assert.equal(await verifyPaypal(ctx, hdr, body, 'WH-2'), false);
  assert.equal(await verifyPaypal(ctx, { ...hdr, 'paypal-transmission-sig': undefined }, body, 'WH-1'), false, 'missing headers fail without a call');
});

test('events: Trello created/moved and list filter', () => {
  const moved = { action: { id: 'a1', type: 'updateCard', date: '2026-12-20T10:00:00Z', memberCreator: { fullName: 'Asha Menon' }, data: { card: { id: 'c1', name: 'Call', shortLink: 'Ab12' }, board: { id: 'b1', name: 'Sales' }, listBefore: { name: 'To do' }, listAfter: { name: 'Won' } } } };
  const created = { action: { id: 'a2', type: 'createCard', data: { card: { id: 'c2', name: 'New' }, list: { name: 'To do' }, board: { id: 'b1' } } } };
  const renamed = { action: { id: 'a3', type: 'updateCard', data: { card: { id: 'c1' }, old: { name: 'x' } } } };
  assert.deepEqual([trelloEvent(moved, { event: 'A card is moved' })?.toList, trelloEvent(moved, { event: 'A card is moved' })?.cardUrl], ['Won', 'https://trello.com/c/Ab12']);
  assert.equal(trelloEvent(created, { event: 'A card is moved' }), null);
  assert.equal(trelloEvent(moved, { event: 'A card is created' }), null);
  assert.equal(trelloEvent(created, { event: 'A card is created or moved' })?.event, 'card created');
  assert.equal(trelloEvent(renamed, { event: 'A card is created or moved' }), null);
  assert.equal(trelloEvent(moved, { event: 'A card is moved', list: 'Lost' }), null);
  assert.ok(trelloEvent(moved, { event: 'A card is moved', list: 'won' }));
});
test('events: Asana, ClickUp, monday.com, Jira', () => {
  assert.deepEqual(asanaEvents({ events: [{ action: 'added', resource: { gid: '1', resource_type: 'task' }, parent: { gid: '9', resource_type: 'project' } }, { action: 'changed', resource: { gid: '2', resource_type: 'task' } }, { action: 'added', resource: { gid: '3', resource_type: 'story' } }] }),
    [{ taskId: '1', projectId: '9', at: undefined }]);
  assert.equal(clickupEvent({ event: 'taskUpdated', task_id: 't' }, { event: 'A task is created' }), null);
  assert.equal(clickupEvent({ event: 'taskCreated', task_id: 't', history_items: [{ id: 'h1', date: '1766740000000', user: { username: 'meera' } }] }, { event: 'A task is created' })?.eventId, 'h1');
  assert.ok(clickupEvent({ event: 'taskUpdated', task_id: 't' }, { event: 'A task is created or updated' }));
  assert.equal(mondayEvent({ event: { type: 'create_pulse', pulseId: 55, pulseName: 'New supplier', boardId: 9, triggerUuid: 'u1' } })?.itemId, '55');
  assert.equal(mondayEvent({ event: { type: 'update_column_value' } }), null);
  const j = { webhookEvent: 'jira:issue_created', timestamp: 1766740000000, issue: { id: '10001', key: 'OPS-42', self: 'https://yourteam.atlassian.net/rest/api/3/issue/10001',
    fields: { summary: 'Upload fails', issuetype: { name: 'Bug' }, project: { key: 'OPS' }, status: { name: 'To Do' }, description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Steps' }] }] } } } };
  const out = jiraEvent(j, {});
  assert.deepEqual([out?.key, out?.url, out?.description], ['OPS-42', 'https://yourteam.atlassian.net/browse/OPS-42', 'Steps']);
  assert.equal(jiraEvent(j, { project: 'HR' }), null);
  assert.equal(jiraEvent({ ...j, webhookEvent: 'jira:issue_updated' }, {}), null);
});
test('events: GitHub issue, pull request and push with branch filter', () => {
  const repo = { full_name: 'lotus-retail/storefront' };
  assert.equal(githubEvent('issues', { action: 'opened', issue: { number: 87, title: 'Bug', user: { login: 'rohan-das' }, labels: [{ name: 'bug' }] }, repository: repo }, { event: 'A new issue is opened' })?.number, 87);
  assert.equal(githubEvent('issues', { action: 'closed', issue: {}, repository: repo }, { event: 'A new issue is opened' }), null);
  assert.equal(githubEvent('pull_request', { action: 'opened', pull_request: { number: 5, head: { ref: 'fix' }, base: { ref: 'main' } }, repository: repo }, { event: 'A new pull request is opened' })?.into, 'main');
  const push = { ref: 'refs/heads/main', commits: [{ id: 'abcdef123', message: 'Fix', author: { name: 'Asha' } }], repository: repo, pusher: { name: 'asha' } };
  assert.equal(githubEvent('push', push, { event: 'Code is pushed', branch: 'main' })?.commits[0].id, 'abcdef1');
  assert.equal(githubEvent('push', push, { event: 'Code is pushed', branch: 'dev' }), null);
  assert.equal(githubEvent('push', { ...push, ref: 'refs/tags/v1' }, { event: 'Code is pushed' }), null);
  assert.equal(githubEvent('issues', { action: 'opened', issue: {} }, { event: 'Code is pushed' }), null);
});
test('events: Shopify and WooCommerce orders, Cashfree and PayPal payments', () => {
  const s = shopifyOrderEvent({ id: 5550000000001, admin_graphql_api_id: 'gid://shopify/Order/5550000000001', name: '#1001', email: 'priya@kaverifoods.example', total_price: '2499.00', currency: 'INR', financial_status: 'paid', customer: { first_name: 'Priya', last_name: 'Nair' }, line_items: [{ title: 'Coffee', quantity: 2, price: '1249.50' }], shipping_address: { city: 'Pune' } });
  assert.deepEqual([s.orderNumber, s.customerName, s.shippingCity, s.items.length], ['#1001', 'Priya Nair', 'Pune', 1]);
  const w = wooOrderEvent({ id: 4021, number: '4021', status: 'processing', total: '1899.00', currency: 'INR', billing: { first_name: 'Meera', last_name: 'Iyer', email: 'meera@example.com', city: 'Kochi' }, line_items: [{ name: 'Saree', quantity: 1, total: '1899.00' }] });
  assert.deepEqual([w.orderId, w.customerName, w.city], [4021, 'Meera Iyer', 'Kochi']);
  const cf = cashfreeEvent({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'order_1001', order_amount: 1499 }, payment: { cf_payment_id: 5114910000001, payment_amount: 1499, payment_currency: 'INR', payment_group: 'upi', payment_status: 'SUCCESS' }, customer_details: { customer_name: 'Rohan Das' } } });
  assert.deepEqual([cf?.paymentId, cf?.amount, cf?.method], ['5114910000001', 1499, 'upi']);
  assert.equal(cashfreeEvent({ type: 'PAYMENT_FAILED_WEBHOOK', data: {} }), null);
  const pp = paypalEvent({ id: 'WH-1', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP1', amount: { value: '120.00', currency_code: 'USD' }, status: 'COMPLETED', invoice_id: 'INV2-1' } });
  assert.deepEqual([pp?.captureId, pp?.amount, pp?.invoiceId], ['CAP1', '120.00', 'INV2-1']);
  assert.equal(paypalEvent({ event_type: 'PAYMENT.CAPTURE.DENIED' }), null);
});

test('adding webhooks: each app gets the right call, secrets are kept', async () => {
  const url = 'https://flows.example.com/hooks/x/wf_1';
  mock()
    .on('GET', /api\.trello\.com\/1\/boards\/AbCd1234/, { body: { id: 'b'.repeat(24), name: 'Sales' } })
    .on('POST', /api\.trello\.com\/1\/webhooks/, { body: { id: 'twh1' } })
    .on('POST', /app\.asana\.com\/api\/1\.0\/webhooks/, { status: 201, body: { data: { gid: 'awh1' } } })
    .on('POST', /api\.clickup\.com\/api\/v2\/team\/9012345\/webhook/, { body: { id: 'cwh1', webhook: { id: 'cwh1', secret: 'cu-secret' } } })
    .on('POST', /api\.monday\.com/, { body: { data: { create_webhook: { id: 'mwh1', board_id: 9876543210 } } } })
    .on('POST', /api\.github\.com\/repos\/lotus-retail\/storefront\/hooks/, { status: 201, body: { id: 4242 } })
    .on('POST', /myshopify\.com\/admin\/api\/2026-10\/graphql/, { body: { data: { webhookSubscriptionCreate: { webhookSubscription: { id: 'gid://shopify/WebhookSubscription/1' }, userErrors: [] } } } })
    .on('POST', /shop\.example\.com\/wp-json\/wc\/v3\/webhooks/, { status: 201, body: { id: 31 } })
    .on('POST', /oauth2\/token/, { body: { access_token: 'A', expires_in: 3000 } })
    .on('POST', /v1\/notifications\/webhooks/, { status: 201, body: { id: 'WH-9' } });
  process.env.CONNECTORS_MOCK_URL = 'http://mock.invalid';
  try {
    const t = await registerHook('trello', fakeCtx({ app: 'trello', name: 'Trello', secret: { apiKey: 'k', token: 't', apiSecret: 's' } }), { board: 'https://trello.com/b/AbCd1234/sales' }, url, 'x');
    assert.equal(t.id, 'twh1'); assert.equal(m.last().url.searchParams.get('idModel'), 'b'.repeat(24)); assert.equal(m.last().url.searchParams.get('callbackURL'), url);
    await assert.rejects(registerHook('trello', fakeCtx({ app: 'trello', name: 'Trello', secret: { apiKey: 'k', token: 't' } }), { board: 'AbCd1234' }, url, 'x'), (e: any) => e instanceof StepError && /API secret/.test(e.message));
    const a = await registerHook('asana', fakeCtx({ app: 'asana', name: 'Asana', secret: { token: 'p' } }), { project: '1209000000000100' }, url, 'x');
    assert.equal(a.id, 'awh1'); assert.deepEqual(m.last().body.data.filters, [{ resource_type: 'task', action: 'added' }]);
    const c = await registerHook('clickup', fakeCtx({ app: 'clickup', name: 'ClickUp', secret: { token: 'pk' } }), { list: 'https://app.clickup.com/9012345/v/li/901200000001', event: 'A task is created or updated' }, url, 'x');
    assert.deepEqual([c.id, c.secret], ['cwh1', 'cu-secret']); assert.deepEqual(m.last().body, { endpoint: url, events: ['taskCreated', 'taskUpdated'], list_id: 901200000001 });
    assert.equal((await registerHook('monday', fakeCtx({ app: 'monday', name: 'monday.com', secret: { token: 'm' } }), { board: '9876543210' }, url, 'x')).id, 'mwh1');
    const g = await registerHook('github', fakeCtx({ app: 'github', name: 'GitHub', secret: { token: 'g' } }), { repo: 'lotus-retail/storefront', event: 'Code is pushed' }, url, 'gh-secret');
    assert.equal(g.id, '4242'); assert.deepEqual(m.last().body.events, ['push']); assert.equal(m.last().body.config.secret, 'gh-secret');
    const s = await registerHook('shopify', fakeCtx({ app: 'shopify', name: 'Shopify', secret: { shop: 'kaveri-foods', token: 't', apiSecret: 'k' } }), {}, url, 'x');
    assert.equal(s.id, 'gid://shopify/WebhookSubscription/1'); assert.deepEqual(m.last().body.variables, { t: 'ORDERS_CREATE', w: { uri: url } });
    const w = await registerHook('woocommerce', fakeCtx({ app: 'woocommerce', name: 'WooCommerce', secret: { url: 'https://shop.example.com', consumerKey: 'ck', consumerSecret: 'cs' } }), {}, url, 'wc-secret');
    assert.equal(w.id, '31'); assert.deepEqual([m.last().body.topic, m.last().body.secret, m.last().body.delivery_url], ['order.created', 'wc-secret', url]);
    const p = await registerHook('paypal', fakeCtx({ app: 'paypal', name: 'PayPal', connectionId: `pp2_${Date.now()}`, secret: { clientId: 'c', clientSecret: 's' }, refresh: undefined }), {}, url, 'x');
    assert.equal(p.id, 'WH-9'); assert.deepEqual(m.last().body.event_types, [{ name: 'PAYMENT.CAPTURE.COMPLETED' }]);
    await assert.rejects(registerHook('jira', fakeCtx({ app: 'jira', name: 'Jira' }), {}, url, 'x'), /Jira admin/);
  } finally { delete process.env.CONNECTORS_MOCK_URL; }
});
test('removing webhooks: a webhook that is already gone counts as removed', async () => {
  mock().on('DELETE', /api\.github\.com\/repos\/lotus-retail\/storefront\/hooks\/4242/, { status: 404, body: { message: 'Not Found' } })
    .on('DELETE', /api\.trello\.com\/1\/webhooks\/twh1/, { body: {} });
  await unregisterHook('github', fakeCtx({ app: 'github', name: 'GitHub' }), { id: '4242', repo: 'lotus-retail/storefront' });
  await unregisterHook('trello', fakeCtx({ app: 'trello', name: 'Trello', secret: { apiKey: 'k', token: 't' } }), { id: 'twh1' });
  await unregisterHook('asana', fakeCtx({ app: 'asana', name: 'Asana' }), {});
  assert.equal(m.seen.length, 2);
});
