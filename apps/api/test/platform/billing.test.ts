import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import * as db from '@estraflow/backend';
import { seedWorkspace, cleanup, buildApp } from './helpers.js';
import {
  verifyRazorpaySignature, verifyStripeSignature, checkout, cancel, simulateEnabled, planCatalog, applyBillingEvent, parseRazorpayEvent, parseStripeEvent,
} from '../../src/platform/billing.js';

const BILLING_ENV = ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAY_PLAN_STARTER', 'RAZORPAY_PLAN_TEAM',
  'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_STARTER', 'STRIPE_PRICE_TEAM', 'BILLING_SIMULATE', 'NODE_ENV', 'PLAN_STARTER_INR', 'PLAN_STARTER_USD'];
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
beforeEach(() => { for (const k of BILLING_ENV) { saved[k] = process.env[k]; delete process.env[k]; } });
afterEach(() => { for (const k of BILLING_ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } globalThis.fetch = realFetch; });
after(async () => { await cleanup(); await db.pool.end(); });

/** Replace fetch and record calls. */
function mockFetch(reply: (url: string, init: RequestInit) => { status?: number; body: unknown }) {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init }); const r = reply(String(url), init);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

// ---------- signatures (vectors computed with: printf '<payload>' | openssl dgst -sha256 -hmac '<secret>' -hex) ----------
test('Razorpay signature: known vector, tampering, wrong secret', () => {
  const body = Buffer.from('{"event":"subscription.activated"}');
  const sig = 'f801d2e3b2922f362dde8683b9fa9b213d0621226cf4ee4f6444f7cb4108411d';
  assert.equal(verifyRazorpaySignature(body, sig, 'rzp_test_webhook_secret'), true);
  assert.equal(verifyRazorpaySignature(Buffer.from('{"event":"subscription.activated" }'), sig, 'rzp_test_webhook_secret'), false);
  assert.equal(verifyRazorpaySignature(body, sig, 'another_secret'), false);
  assert.equal(verifyRazorpaySignature(body, undefined, 'rzp_test_webhook_secret'), false);
  assert.equal(verifyRazorpaySignature(body, 'abc', 'rzp_test_webhook_secret'), false);
});

test('Stripe signature: known vector, tolerance of 5 minutes, several v1 values', () => {
  const body = Buffer.from('{"id":"evt_1","type":"ping"}'), t = 1767225600;
  const v1 = 'ba16994fb8a72dbc6df45b1b545359e2b21f555ba71a5043e3c33a6c494c6ce3';
  const secret = 'whsec_test_secret';
  assert.equal(verifyStripeSignature(body, `t=${t},v1=${v1}`, secret, 300, t + 10), true);
  assert.equal(verifyStripeSignature(body, `t=${t},v1=${'0'.repeat(64)},v1=${v1}`, secret, 300, t), true, 'any matching v1 is enough');
  assert.equal(verifyStripeSignature(body, `t=${t},v1=${v1}`, secret, 300, t + 301), false, 'too old');
  assert.equal(verifyStripeSignature(body, `t=${t},v1=${v1}`, secret, 300, t - 301), false, 'too far in the future');
  assert.equal(verifyStripeSignature(body, `t=${t + 1},v1=${v1}`, secret, 300, t), false, 'timestamp is signed');
  assert.equal(verifyStripeSignature(body, `t=${t},v0=${v1}`, secret, 300, t), false, 'only v1 counts');
  assert.equal(verifyStripeSignature(Buffer.from('{"id":"evt_2","type":"ping"}'), `t=${t},v1=${v1}`, secret, 300, t), false);
  assert.equal(verifyStripeSignature(body, 'garbage', secret, 300, t), false);
});

// ---------- checkout ----------
test('Razorpay checkout sends a subscription request and returns the short_url', async () => {
  const s = await seedWorkspace();
  Object.assign(process.env, { RAZORPAY_KEY_ID: 'rzp_test_key', RAZORPAY_KEY_SECRET: 'rzp_test_secret', RAZORPAY_PLAN_STARTER: 'plan_test_starter' });
  const calls = mockFetch(() => ({ body: { id: 'sub_test_1', short_url: 'https://rzp.example/i/abc', status: 'created' } }));
  const r = await checkout(s.ws, 'starter', 'razorpay', s.email);
  assert.deepEqual(r, { url: 'https://rzp.example/i/abc' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.razorpay.com/v1/subscriptions');
  assert.equal(calls[0].init.method, 'POST');
  const h = calls[0].init.headers as Record<string, string>;
  assert.equal(h.authorization, 'Basic ' + Buffer.from('rzp_test_key:rzp_test_secret').toString('base64'));
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.plan_id, 'plan_test_starter');
  assert.equal(body.total_count, 120);
  assert.deepEqual({ ws: body.notes.workspace_id, plan: body.notes.plan }, { ws: s.ws, plan: 'starter' });
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'free', 'the plan changes only when the webhook arrives');
});

test('Stripe checkout creates a Checkout Session (form encoded) and returns its url', async () => {
  const s = await seedWorkspace();
  Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_PRICE_TEAM: 'price_test_team' });
  const calls = mockFetch(() => ({ body: { id: 'cs_test_1', url: 'https://checkout.stripe.example/c/cs_test_1' } }));
  const r = await checkout(s.ws, 'team', 'stripe', s.email);
  assert.deepEqual(r, { url: 'https://checkout.stripe.example/c/cs_test_1' });
  assert.equal(calls[0].url, 'https://api.stripe.com/v1/checkout/sessions');
  const h = calls[0].init.headers as Record<string, string>;
  assert.equal(h.authorization, 'Bearer sk_test_fake');
  assert.equal(h['content-type'], 'application/x-www-form-urlencoded');
  assert.ok(h['idempotency-key']);
  const f = new URLSearchParams(String(calls[0].init.body));
  assert.equal(f.get('mode'), 'subscription');
  assert.equal(f.get('line_items[0][price]'), 'price_test_team');
  assert.equal(f.get('line_items[0][quantity]'), '1');
  assert.equal(f.get('client_reference_id'), s.ws);
  assert.equal(f.get('subscription_data[metadata][workspace_id]'), s.ws);
  assert.equal(f.get('subscription_data[metadata][plan]'), 'team');
  assert.match(f.get('success_url')!, /#\/billing\?checkout=success$/);
});

test('provider errors become a 502 with the provider reason; a missing plan id is a 400', async () => {
  const s = await seedWorkspace();
  Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_PRICE_STARTER: 'price_x' });
  mockFetch(() => ({ status: 400, body: { error: { message: 'No such price' } } }));
  await assert.rejects(checkout(s.ws, 'starter', 'stripe', s.email), (e: any) => e.statusCode === 502 && /No such price/.test(e.message));
  await assert.rejects(checkout(s.ws, 'business', 'stripe', s.email), (e: any) => e.statusCode === 400 && /STRIPE_PRICE_BUSINESS/.test(e.message));
  await assert.rejects(checkout(s.ws, 'free', 'stripe', s.email), (e: any) => e.statusCode === 400);
});

test('simulated checkout switches the plan only when simulation is on', async () => {
  const s = await seedWorkspace();
  assert.equal(simulateEnabled(), true, 'on by default in development with no provider keys');
  process.env.BILLING_SIMULATE = '0';
  await assert.rejects(checkout(s.ws, 'team', 'razorpay', s.email), (e: any) => e.statusCode === 400);
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'free');
  process.env.BILLING_SIMULATE = '1';
  assert.deepEqual(await checkout(s.ws, 'team', 'razorpay', s.email), { simulated: true, plan: 'team' });
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'team');
  // simulated cancel goes straight back to Free
  assert.deepEqual(await cancel(s.ws, s.email), { ok: true, status: 'cancelled' });
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'free');
  await assert.rejects(cancel(s.ws, s.email), (e: any) => e.statusCode === 409);
  // off by default in production, and whenever any provider has keys
  delete process.env.BILLING_SIMULATE; process.env.NODE_ENV = 'production'; assert.equal(simulateEnabled(), false);
  delete process.env.NODE_ENV; process.env.STRIPE_SECRET_KEY = 'sk_test_fake'; assert.equal(simulateEnabled(), false);
});

test('prices come from env and are null until decided', () => {
  process.env.PLAN_STARTER_INR = '499'; process.env.PLAN_STARTER_USD = 'abc';
  const starter = planCatalog().find(p => p.id === 'starter')!;
  assert.equal(starter.priceInr, 499); assert.equal(starter.priceUsd, null);
  assert.equal(planCatalog().find(p => p.id === 'team')!.priceInr, null);
  assert.equal(planCatalog().find(p => p.id === 'free')!.priceInr, 0);
});

// ---------- webhooks ----------
const rzpEvent = (event: string, ws: string, sub = 'sub_test_9', plan = 'plan_test_team') =>
  JSON.stringify({ entity: 'event', event, payload: { subscription: { entity: { id: sub, plan_id: plan, status: 'active', current_end: 1769904000, notes: { workspace_id: ws, plan: 'team' } } } } });

test('Razorpay webhook route: verifies the raw body, activates, de-duplicates, downgrades on cancel', async () => {
  const s = await seedWorkspace();
  Object.assign(process.env, { RAZORPAY_WEBHOOK_SECRET: 'rzp_test_webhook_secret', RAZORPAY_PLAN_TEAM: 'plan_test_team' });
  const app = await buildApp(() => null);
  const send = (body: string, sig: string, id: string) => app.inject({ method: 'POST', url: '/billing/webhook/razorpay', payload: body,
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig, 'x-razorpay-event-id': id } });
  const sign = (b: string) => createHmac('sha256', 'rzp_test_webhook_secret').update(b).digest('hex');

  // spacing must be preserved: re-serialising the JSON would break the signature
  const activated = rzpEvent('subscription.activated', s.ws).replace('{"entity"', '{ "entity"');
  assert.equal((await send(activated, sign(activated) + '00', 'evt_a')).statusCode, 400);
  const r1 = await send(activated, sign(activated), 'evt_a');
  assert.equal(r1.statusCode, 200, r1.body);
  assert.equal(r1.json().applied, true);
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'team');
  const sub = (await db.q(`select * from subscriptions where workspace_id=$1`, [s.ws])).rows[0];
  assert.deepEqual([sub.provider, sub.plan, sub.status, sub.external_id], ['razorpay', 'team', 'active', 'sub_test_9']);
  assert.equal(sub.current_period_end.toISOString(), new Date(1769904000 * 1000).toISOString());

  assert.equal((await send(activated, sign(activated), 'evt_a')).json().reason, 'duplicate');

  const pending = rzpEvent('subscription.pending', s.ws);
  await send(pending, sign(pending), 'evt_b');
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'team', 'past due keeps the plan while the payment is retried');
  assert.equal((await db.q(`select status from subscriptions where workspace_id=$1`, [s.ws])).rows[0].status, 'past_due');

  const oldSub = rzpEvent('subscription.cancelled', s.ws, 'sub_test_old');
  assert.equal((await send(oldSub, sign(oldSub), 'evt_c')).json().reason, 'older subscription');
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'team');

  const cancelled = rzpEvent('subscription.cancelled', s.ws);
  await send(cancelled, sign(cancelled), 'evt_d');
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'free');
  const actions = (await db.q(`select action from audit_log where workspace_id=$1 order by id`, [s.ws])).rows.map(r => r.action);
  assert.deepEqual(actions, ['billing.active', 'billing.past_due', 'billing.cancelled']);

  assert.equal((await app.inject({ method: 'POST', url: '/billing/webhook/paypal', payload: '{}', headers: { 'content-type': 'application/json' } })).statusCode, 404);
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
  assert.equal((await send(activated, sign(activated), 'evt_e')).statusCode, 503);
  await app.close();
});

test('Stripe webhook route: checkout completed, invoice failed, subscription deleted', async () => {
  const s = await seedWorkspace();
  const secret = 'whsec_test_secret'; Object.assign(process.env, { STRIPE_WEBHOOK_SECRET: secret, STRIPE_PRICE_STARTER: 'price_test_starter' });
  const app = await buildApp(() => null);
  const send = (obj: unknown, sigOverride?: string) => {
    const body = JSON.stringify(obj), t = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
    return app.inject({ method: 'POST', url: '/billing/webhook/stripe', payload: body, headers: { 'content-type': 'application/json; charset=utf-8', 'stripe-signature': sigOverride ?? `t=${t},v1=${sig}` } });
  };
  const r0 = await send({ id: 'evt_s0', type: 'checkout.session.completed', data: { object: {} } }, 't=1,v1=00');
  assert.equal(r0.statusCode, 400);

  const r1 = await send({ id: 'evt_s1', type: 'checkout.session.completed', data: { object: { mode: 'subscription', payment_status: 'paid', client_reference_id: s.ws, subscription: 'sub_stripe_1', metadata: { workspace_id: s.ws, plan: 'starter' } } } });
  assert.equal(r1.statusCode, 200, r1.body);
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'starter');

  // no workspace id in the event: found through the stored subscription id
  await send({ id: 'evt_s2', type: 'invoice.payment_failed', data: { object: { subscription: 'sub_stripe_1' } } });
  assert.equal((await db.q(`select status from subscriptions where workspace_id=$1`, [s.ws])).rows[0].status, 'past_due');
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'starter');

  await send({ id: 'evt_s3', type: 'customer.subscription.updated', data: { object: { id: 'sub_stripe_1', status: 'active', current_period_end: 1769904000, metadata: {}, items: { data: [{ price: { id: 'price_test_starter' } }] } } } });
  assert.equal((await db.q(`select status from subscriptions where workspace_id=$1`, [s.ws])).rows[0].status, 'active');

  await send({ id: 'evt_s4', type: 'customer.subscription.deleted', data: { object: { id: 'sub_stripe_1', status: 'canceled', metadata: { workspace_id: s.ws } } } });
  assert.equal((await db.getWorkspace(s.ws))!.plan, 'free');
  const ignored = await send({ id: 'evt_s5', type: 'customer.created', data: { object: {} } });
  assert.equal(ignored.json().applied, false);
  await app.close();
});

test('event parsing maps provider plan ids back to our plans', () => {
  process.env.RAZORPAY_PLAN_STARTER = 'plan_s';
  const e = parseRazorpayEvent(Buffer.from(JSON.stringify({ event: 'subscription.charged', payload: { subscription: { entity: { id: 'sub_1', plan_id: 'plan_s', notes: {} } } } })));
  assert.deepEqual([e.kind, e.plan, e.externalId], ['active', 'starter', 'sub_1']);
  assert.match(e.eventId, /^sha256:/);
  const st = parseStripeEvent(Buffer.from(JSON.stringify({ id: 'evt', type: 'customer.subscription.updated', data: { object: { id: 'sub', status: 'unpaid', metadata: {} } } })));
  assert.equal(st.kind, 'halted');
});

test('billing routes: owner/admin only for writes; GET shows plans and providers', async () => {
  const s = await seedWorkspace();
  let role: any = 'editor';
  const app = await buildApp(() => s.ctx(role));
  assert.equal((await app.inject({ method: 'POST', url: '/api/billing/checkout', payload: { plan: 'team', provider: 'stripe' } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/api/billing/cancel' })).statusCode, 403);
  const g = (await app.inject({ method: 'GET', url: '/api/billing' })).json();
  assert.equal(g.plan, 'free'); assert.equal(g.subscription, null);
  assert.deepEqual(g.providers, { razorpay: false, stripe: false });
  assert.equal(g.plans.length, 4); assert.equal(g.pricesAreHypotheses, true);
  role = 'admin'; process.env.BILLING_SIMULATE = '1';
  assert.equal((await app.inject({ method: 'POST', url: '/api/billing/checkout', payload: { plan: 'gold', provider: 'stripe' } })).statusCode, 400);
  const r = await app.inject({ method: 'POST', url: '/api/billing/checkout', payload: { plan: 'business', provider: 'stripe' } });
  assert.deepEqual(r.json(), { simulated: true, plan: 'business' });
  assert.equal((await app.inject({ method: 'GET', url: '/api/billing' })).json().subscription.provider, 'simulated');
  await app.close();
});

test('applyBillingEvent ignores events for unknown workspaces', async () => {
  const eventId = `evt_unknown_${Date.now()}`;
  const r = await applyBillingEvent({ provider: 'stripe', eventId, type: 'invoice.paid', kind: 'active', externalId: 'sub_nobody' });
  assert.deepEqual(r, { applied: false, reason: 'no matching workspace' });
  await db.q(`delete from billing_events where id=$1`, [`stripe:${eventId}`]);
});
