/**
 * Billing: Razorpay Subscriptions and Stripe Checkout over plain REST, webhook signature checks,
 * and applying subscription events to the workspace plan.
 *
 * Prices shown in the app come from env (PLAN_<PLAN>_INR / PLAN_<PLAN>_USD). They are hypotheses
 * and can be changed without a code change. The amount actually charged is set on the provider's
 * plan/price (RAZORPAY_PLAN_<PLAN>, STRIPE_PRICE_<PLAN>).
 *
 * Simulated billing (BILLING_SIMULATE=1): when the chosen provider has no keys, checkout switches the
 * plan directly. It is on by default outside production when no provider keys are set at all.
 */
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { q, setPlan, audit, webUrl } from '@estraflow/backend';
import { PLANS, type PlanId } from '@estraflow/core';
import { HttpError } from '../context.js';

export type Provider = 'razorpay' | 'stripe';
export const PROVIDERS: Provider[] = ['razorpay', 'stripe'];
export const PAID_PLANS = (Object.keys(PLANS) as PlanId[]).filter(p => p !== 'free');
const env = () => process.env;
const up = (p: string) => p.toUpperCase();

// ---------- configuration ----------
export const providerConfigured = (p: Provider): boolean =>
  p === 'razorpay' ? !!(env().RAZORPAY_KEY_ID && env().RAZORPAY_KEY_SECRET) : !!env().STRIPE_SECRET_KEY;

/** BILLING_SIMULATE=1 forces simulation on, =0 forces it off. Unset: on outside production when no provider has keys. */
export function simulateEnabled(): boolean {
  const v = env().BILLING_SIMULATE;
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return env().NODE_ENV !== 'production' && !PROVIDERS.some(providerConfigured);
}

const price = (name: string): number | null => {
  const v = env()[name]; if (v === undefined || v.trim() === '') return null;
  const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null;
};
export function planCatalog() {
  return (Object.keys(PLANS) as PlanId[]).map(id => ({
    id, name: PLANS[id].name, limits: PLANS[id].limits,
    priceInr: id === 'free' ? 0 : price(`PLAN_${up(id)}_INR`),
    priceUsd: id === 'free' ? 0 : price(`PLAN_${up(id)}_USD`),
  }));
}
export const PRICES_NOTE = 'Prices are hypotheses set in the server configuration (PLAN_<PLAN>_INR / _USD). A missing price means it is not decided yet.';

export interface Subscription { provider: string; plan: PlanId; status: string; externalId: string | null; currentPeriodEnd: string | null; updatedAt: string }
export async function getSubscription(ws: string): Promise<Subscription | null> {
  const r = (await q(`select * from subscriptions where workspace_id=$1`, [ws])).rows[0];
  return r ? { provider: r.provider, plan: r.plan, status: r.status, externalId: r.external_id, currentPeriodEnd: r.current_period_end?.toISOString() ?? null, updatedAt: r.updated_at.toISOString() } : null;
}
async function upsertSubscription(ws: string, s: { provider: string; plan: PlanId; status: string; externalId: string | null; periodEnd?: Date | null }) {
  await q(`insert into subscriptions (workspace_id, provider, plan, status, external_id, current_period_end, updated_at) values ($1,$2,$3,$4,$5,$6, now())
    on conflict (workspace_id) do update set provider=excluded.provider, plan=excluded.plan, status=excluded.status,
      external_id=coalesce(excluded.external_id, subscriptions.external_id), current_period_end=coalesce(excluded.current_period_end, subscriptions.current_period_end), updated_at=now()`,
    [ws, s.provider, s.plan, s.status, s.externalId, s.periodEnd ?? null]);
}

// ---------- signatures ----------
const safeEqualHex = (a: string, b: string) => {
  const x = Buffer.from(a, 'utf8'), y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
};
/** Razorpay: X-Razorpay-Signature = hex(HMAC-SHA256(raw body, webhook secret)). */
export function verifyRazorpaySignature(raw: Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature || !secret) return false;
  return safeEqualHex(createHmac('sha256', secret).update(raw).digest('hex'), signature.trim());
}
/** Stripe: Stripe-Signature "t=<unix>,v1=<hex>[,v1=…]" where v1 = hex(HMAC-SHA256("<t>.<raw body>", secret)). */
export function verifyStripeSignature(raw: Buffer, header: string | undefined, secret: string, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!header || !secret) return false;
  let t: number | null = null; const sigs: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('='); if (i < 0) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === 't') t = Number(v); else if (k === 'v1') sigs.push(v);
  }
  if (t === null || !Number.isFinite(t) || !sigs.length) return false;
  if (Math.abs(nowSec - t) > toleranceSec) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex');
  return sigs.some(s => safeEqualHex(expected, s));
}

// ---------- checkout ----------
async function callProvider(provider: Provider, url: string, init: RequestInit): Promise<any> {
  let res: Response;
  try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) }); }
  catch (e: any) { throw new HttpError(502, `Could not reach ${provider === 'razorpay' ? 'Razorpay' : 'Stripe'}. Try again in a minute.`); }
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const why = body?.error?.description || body?.error?.message || `status ${res.status}`;
    throw new HttpError(502, `${provider === 'razorpay' ? 'Razorpay' : 'Stripe'} refused the request: ${why}`);
  }
  return body;
}
const razorpayAuth = () => 'Basic ' + Buffer.from(`${env().RAZORPAY_KEY_ID}:${env().RAZORPAY_KEY_SECRET}`).toString('base64');

export async function razorpayCheckout(ws: string, plan: PlanId, actor: string): Promise<{ url: string; subscriptionId: string }> {
  const planId = env()[`RAZORPAY_PLAN_${up(plan)}`];
  if (!planId) throw new HttpError(400, `The ${PLANS[plan].name} plan is not set up for Razorpay yet (RAZORPAY_PLAN_${up(plan)}).`);
  const body = await callProvider('razorpay', 'https://api.razorpay.com/v1/subscriptions', {
    method: 'POST',
    headers: { authorization: razorpayAuth(), 'content-type': 'application/json' },
    // total_count is required by Razorpay: 120 monthly cycles = up to 10 years, until cancelled.
    body: JSON.stringify({ plan_id: planId, total_count: Number(env().RAZORPAY_TOTAL_COUNT || 120), quantity: 1, customer_notify: 1, notes: { workspace_id: ws, plan, requested_by: actor } }),
  });
  if (!body?.short_url || !body?.id) throw new HttpError(502, 'Razorpay did not return a payment link.');
  return { url: body.short_url, subscriptionId: body.id };
}

export async function stripeCheckout(ws: string, plan: PlanId, actor: string): Promise<{ url: string; sessionId: string }> {
  const priceId = env()[`STRIPE_PRICE_${up(plan)}`];
  if (!priceId) throw new HttpError(400, `The ${PLANS[plan].name} plan is not set up for Stripe yet (STRIPE_PRICE_${up(plan)}).`);
  const back = `${webUrl().replace(/\/$/, '')}/#/billing`;
  const form = new URLSearchParams({
    mode: 'subscription',
    'line_items[0][price]': priceId, 'line_items[0][quantity]': '1',
    success_url: `${back}?checkout=success`, cancel_url: `${back}?checkout=cancelled`,
    client_reference_id: ws,
    'metadata[workspace_id]': ws, 'metadata[plan]': plan,
    'subscription_data[metadata][workspace_id]': ws, 'subscription_data[metadata][plan]': plan,
  });
  const body = await callProvider('stripe', 'https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { authorization: `Bearer ${env().STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded',
      'idempotency-key': createHash('sha256').update(`${ws}:${plan}:${actor}:${Math.floor(Date.now() / 60000)}`).digest('hex') },
    body: form.toString(),
  });
  if (!body?.url || !body?.id) throw new HttpError(502, 'Stripe did not return a checkout page.');
  return { url: body.url, sessionId: body.id };
}

export type CheckoutResult = { url: string } | { simulated: true; plan: PlanId };
export async function checkout(ws: string, plan: PlanId, provider: Provider, actor: string): Promise<CheckoutResult> {
  if (plan === 'free') throw new HttpError(400, 'To move to the Free plan, cancel the subscription.');
  if (!providerConfigured(provider)) {
    if (!simulateEnabled()) throw new HttpError(400, `Payments with ${provider === 'razorpay' ? 'Razorpay' : 'Stripe'} are not set up on this server.`);
    await upsertSubscription(ws, { provider: 'simulated', plan, status: 'active', externalId: null, periodEnd: new Date(Date.now() + 30 * 86400_000) });
    await setPlan(ws, plan);
    await audit(ws, actor, 'billing.simulated_upgrade', null, { plan, provider });
    return { simulated: true, plan };
  }
  const r = provider === 'razorpay' ? await razorpayCheckout(ws, plan, actor) : await stripeCheckout(ws, plan, actor);
  await audit(ws, actor, 'billing.checkout_started', null, { plan, provider });
  return { url: r.url };
}

/** Cancel at the end of the paid period (provider) or right away (simulated). */
export async function cancel(ws: string, actor: string): Promise<{ ok: true; status: string }> {
  const sub = await getSubscription(ws);
  if (!sub || ['cancelled', 'halted'].includes(sub.status)) throw new HttpError(409, 'There is no active subscription to cancel.');
  if (sub.provider === 'simulated' || !sub.externalId) {
    await upsertSubscription(ws, { provider: sub.provider, plan: sub.plan, status: 'cancelled', externalId: sub.externalId });
    await setPlan(ws, 'free');
    await audit(ws, actor, 'billing.cancelled', null, { provider: sub.provider, immediate: true });
    return { ok: true, status: 'cancelled' };
  }
  const provider = sub.provider as Provider;
  if (!providerConfigured(provider)) throw new HttpError(400, `Payments with ${provider} are not set up on this server, so the subscription cannot be cancelled here.`);
  if (provider === 'razorpay') {
    await callProvider('razorpay', `https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(sub.externalId)}/cancel`, {
      method: 'POST', headers: { authorization: razorpayAuth(), 'content-type': 'application/json' }, body: JSON.stringify({ cancel_at_cycle_end: 1 }),
    });
  } else {
    await callProvider('stripe', `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(sub.externalId)}`, {
      method: 'POST', headers: { authorization: `Bearer ${env().STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ cancel_at_period_end: 'true' }).toString(),
    });
  }
  await upsertSubscription(ws, { provider, plan: sub.plan, status: 'cancelling', externalId: sub.externalId });
  await audit(ws, actor, 'billing.cancel_requested', null, { provider });
  return { ok: true, status: 'cancelling' };
}

// ---------- webhooks ----------
/** What a provider event means for us. */
export interface BillingEvent {
  provider: Provider; eventId: string; type: string;
  kind: 'active' | 'past_due' | 'halted' | 'cancelled' | 'ignored';
  workspaceId?: string; plan?: PlanId; externalId?: string; periodEnd?: Date;
}
const isPlan = (p: unknown): p is PlanId => typeof p === 'string' && p in PLANS;
/** Map a provider plan/price id back to our plan, using the env ids we created checkouts with. */
const planFromEnvId = (prefix: string, id: unknown): PlanId | undefined =>
  typeof id === 'string' && id ? PAID_PLANS.find(p => env()[`${prefix}${up(p)}`] === id) : undefined;
const fromUnix = (s: unknown) => (typeof s === 'number' && s > 0 ? new Date(s * 1000) : undefined);

export function parseRazorpayEvent(raw: Buffer, eventIdHeader?: string): BillingEvent {
  const e = JSON.parse(raw.toString('utf8'));
  const sub = e?.payload?.subscription?.entity ?? {};
  const kinds: Record<string, BillingEvent['kind']> = {
    'subscription.activated': 'active', 'subscription.charged': 'active', 'subscription.resumed': 'active',
    'subscription.pending': 'past_due', 'subscription.halted': 'halted', 'subscription.paused': 'halted',
    'subscription.cancelled': 'cancelled', 'subscription.completed': 'cancelled',
  };
  return {
    provider: 'razorpay', type: String(e?.event ?? ''),
    eventId: eventIdHeader || `sha256:${createHash('sha256').update(raw).digest('hex')}`,
    kind: kinds[e?.event] ?? 'ignored',
    workspaceId: typeof sub.notes?.workspace_id === 'string' ? sub.notes.workspace_id : undefined,
    plan: planFromEnvId('RAZORPAY_PLAN_', sub.plan_id) ?? (isPlan(sub.notes?.plan) ? sub.notes.plan : undefined),
    externalId: typeof sub.id === 'string' ? sub.id : undefined,
    periodEnd: fromUnix(sub.current_end),
  };
}

export function parseStripeEvent(raw: Buffer): BillingEvent {
  const e = JSON.parse(raw.toString('utf8'));
  const o = e?.data?.object ?? {}, type = String(e?.type ?? '');
  const base = { provider: 'stripe' as const, eventId: String(e?.id ?? `sha256:${createHash('sha256').update(raw).digest('hex')}`), type };
  const meta = o.metadata ?? {};
  switch (type) {
    case 'checkout.session.completed': {
      const paid = o.mode === 'subscription' && ['paid', 'no_payment_required'].includes(o.payment_status);
      return { ...base, kind: paid ? 'active' : 'ignored', workspaceId: o.client_reference_id || meta.workspace_id,
        plan: isPlan(meta.plan) ? meta.plan : undefined, externalId: typeof o.subscription === 'string' ? o.subscription : o.subscription?.id };
    }
    case 'customer.subscription.created': case 'customer.subscription.updated': case 'customer.subscription.deleted': {
      const st = String(o.status ?? '');
      const kind: BillingEvent['kind'] = type.endsWith('.deleted') ? 'cancelled'
        : ['active', 'trialing'].includes(st) ? 'active' : st === 'past_due' ? 'past_due' : st === 'unpaid' || st === 'paused' ? 'halted'
        : ['canceled', 'incomplete_expired'].includes(st) ? 'cancelled' : 'ignored';
      const item = o.items?.data?.[0];
      return { ...base, kind, workspaceId: meta.workspace_id, externalId: o.id,
        plan: planFromEnvId('STRIPE_PRICE_', item?.price?.id) ?? (isPlan(meta.plan) ? meta.plan : undefined),
        periodEnd: fromUnix(o.current_period_end ?? item?.current_period_end) };
    }
    case 'invoice.paid': case 'invoice.payment_succeeded': case 'invoice.payment_failed': {
      const subId = o.subscription ?? o.parent?.subscription_details?.subscription;
      const subMeta = o.subscription_details?.metadata ?? o.parent?.subscription_details?.metadata ?? {};
      return { ...base, kind: type === 'invoice.payment_failed' ? 'past_due' : 'active', workspaceId: subMeta.workspace_id,
        plan: isPlan(subMeta.plan) ? subMeta.plan : undefined, externalId: typeof subId === 'string' ? subId : undefined };
    }
    default: return { ...base, kind: 'ignored' };
  }
}

let eventsTable: Promise<unknown> | null = null;
/** Processed webhook ids, so a provider retry does not apply an event twice. (Lead: move into db.ts migrate().) */
export const ensureBillingEventsTable = () => (eventsTable ??= q(`create table if not exists billing_events (id text primary key, provider text not null,
  type text not null, workspace_id text, received_at timestamptz not null default now())`).catch(e => { eventsTable = null; throw e; }));

/** Apply a verified event. Returns what happened, for logs and tests. */
export async function applyBillingEvent(e: BillingEvent): Promise<{ applied: boolean; reason?: string; workspaceId?: string; plan?: PlanId }> {
  await ensureBillingEventsTable();
  const key = `${e.provider}:${e.eventId}`;
  if ((await q(`select 1 from billing_events where id=$1`, [key])).rowCount) return { applied: false, reason: 'duplicate' };
  const done = async (r: { applied: boolean; reason?: string; workspaceId?: string; plan?: PlanId }) => {
    await q(`insert into billing_events (id, provider, type, workspace_id) values ($1,$2,$3,$4) on conflict do nothing`, [key, e.provider, e.type, r.workspaceId ?? null]);
    return r;
  };
  if (e.kind === 'ignored') return done({ applied: false, reason: 'event type not used' });

  let ws = e.workspaceId;
  if (ws && !(await q(`select 1 from workspaces where id=$1`, [ws])).rowCount) ws = undefined;
  if (!ws && e.externalId) ws = (await q(`select workspace_id from subscriptions where provider=$1 and external_id=$2`, [e.provider, e.externalId])).rows[0]?.workspace_id;
  if (!ws) return done({ applied: false, reason: 'no matching workspace' });

  const cur = await getSubscription(ws);
  const plan = e.plan ?? (cur && cur.provider === e.provider ? cur.plan : undefined);
  // An event about an older subscription (for example the one replaced by an upgrade) must not touch the current one.
  const stale = !!(cur && cur.externalId && e.externalId && cur.provider === e.provider && cur.externalId !== e.externalId);
  const actor = `billing:${e.provider}`;

  switch (e.kind) {
    case 'active': {
      if (!plan) return done({ applied: false, reason: 'unknown plan', workspaceId: ws });
      if (stale && e.type !== 'checkout.session.completed' && e.type !== 'subscription.activated') return done({ applied: false, reason: 'older subscription', workspaceId: ws });
      await upsertSubscription(ws, { provider: e.provider, plan, status: 'active', externalId: e.externalId ?? null, periodEnd: e.periodEnd });
      await setPlan(ws, plan);
      break;
    }
    case 'past_due': {
      if (stale || !cur) return done({ applied: false, reason: 'older subscription', workspaceId: ws });
      // Keep the plan while the provider retries the payment.
      await upsertSubscription(ws, { provider: e.provider, plan: cur.plan, status: 'past_due', externalId: e.externalId ?? null, periodEnd: e.periodEnd });
      break;
    }
    case 'halted': case 'cancelled': {
      if (stale) return done({ applied: false, reason: 'older subscription', workspaceId: ws });
      await upsertSubscription(ws, { provider: e.provider, plan: plan ?? cur?.plan ?? 'free', status: e.kind, externalId: e.externalId ?? null, periodEnd: e.periodEnd });
      await setPlan(ws, 'free');
      break;
    }
  }
  await audit(ws, actor, `billing.${e.kind}`, null, { event: e.type, plan: e.kind === 'active' ? plan : 'free', eventId: e.eventId });
  return done({ applied: true, workspaceId: ws, plan: e.kind === 'active' ? plan : e.kind === 'past_due' ? cur?.plan : 'free' });
}
