/** Webhook signature checks for Razorpay, Stripe, Typeform, Calendly and Meta. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyRazorpay, verifyStripe, verifyTypeform, verifyCalendly, verifyMeta } from '../../../../packages/backend/src/oauth.js';

const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', amount: 249900 } } } });
const hex = (k: string, d: string) => createHmac('sha256', k).update(d).digest('hex');

test('Razorpay: hex HMAC of the raw body', () => {
  assert.ok(verifyRazorpay(raw, hex('rzp-secret', raw), 'rzp-secret'));
  assert.ok(!verifyRazorpay(raw, hex('other', raw), 'rzp-secret'));
  assert.ok(!verifyRazorpay(raw + ' ', hex('rzp-secret', raw), 'rzp-secret'));
  assert.ok(!verifyRazorpay(raw, undefined, 'rzp-secret'));
});
test('Stripe: t=…,v1=… over `${t}.${raw}` with a 5-minute tolerance', () => {
  const now = Date.parse('2026-12-26T10:00:00Z'), t = Math.floor(now / 1000);
  const header = `t=${t},v1=${hex('whsec_x', `${t}.${raw}`)},v0=ignored`;
  assert.ok(verifyStripe(raw, header, 'whsec_x', 300, now));
  assert.ok(!verifyStripe(raw, header, 'whsec_x', 300, now + 301_000), 'too old');
  assert.ok(!verifyStripe(raw, header, 'whsec_y', 300, now));
  assert.ok(!verifyStripe(raw, `t=${t}`, 'whsec_x', 300, now));
  assert.ok(verifyStripe(raw, `t=${t},v1=deadbeef,v1=${hex('whsec_x', `${t}.${raw}`)}`, 'whsec_x', 300, now), 'any v1 may match (secret rotation)');
});
test('Calendly: same timestamped scheme', () => {
  const now = Date.now(), t = Math.floor(now / 1000);
  assert.ok(verifyCalendly(raw, `t=${t},v1=${hex('cal', `${t}.${raw}`)}`, 'cal', 180, now));
  assert.ok(!verifyCalendly(raw, `t=${t},v1=${hex('cal', raw)}`, 'cal', 180, now));
});
test('Typeform: sha256= base64 HMAC', () => {
  const sig = 'sha256=' + createHmac('sha256', 'tf').update(raw).digest('base64');
  assert.ok(verifyTypeform(raw, sig, 'tf'));
  assert.ok(!verifyTypeform(raw, sig.replace('sha256=', ''), 'tf'));
});
test('Meta: X-Hub-Signature-256 sha256= hex HMAC', () => {
  assert.ok(verifyMeta(raw, 'sha256=' + hex('app-secret', raw), 'app-secret'));
  assert.ok(!verifyMeta(raw, 'sha1=' + hex('app-secret', raw), 'app-secret'));
});
