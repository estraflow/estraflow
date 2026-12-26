/** Shared helpers for connector group A. Address rules match packages/backend/src/connectors-extra/group-a.ts. */
import { StepError } from '../../../errors.js';
import { phone } from '../../whatsapp.js';
import type { ConnCtx } from '../../http.js';

export { phone };
export const basic = (user: string, pass: string) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');

/** A required value from the connection, with a plain message when it is missing. */
export function secretOf(ctx: ConnCtx, key: string, label: string): string {
  const v = String(ctx.secret?.[key] ?? '').trim();
  if (!v) throw new StepError(`The ${ctx.name} connection has no ${label}. Update it in Your apps.`);
  return v;
}
/** A required step field. */
export function need(c: Record<string, string>, key: string, label: string): string {
  const v = String(c[key] ?? '').trim();
  if (!v) throw new StepError(`Fill in “${label}”.`);
  return v;
}
export function email(v: string, label = 'Email'): string {
  const s = String(v ?? '').trim();
  if (!s) throw new StepError(`Fill in “${label}”.`);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new StepError(`“${s}” is not an email address.`);
  return s;
}
/** A JSON object field (empty -> {}). */
export function jsonObject(v: string | undefined, label: string): Record<string, unknown> {
  const s = String(v ?? '').trim();
  if (!s) return {};
  try { const o = JSON.parse(s); if (o && typeof o === 'object' && !Array.isArray(o)) return o; } catch { /* below */ }
  throw new StepError(`“${label}” must be JSON like {"name": "Priya"}.`);
}
export const splitTags = (s: string | undefined) => String(s ?? '').split(',').map(x => x.trim()).filter(Boolean);
/** Plain text as simple HTML (escaped, line breaks kept). */
export const textToHtml = (s: string) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)).replace(/\r?\n/g, '<br>');
/** Drops empty values. */
export const compact = <T extends Record<string, unknown>>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')) as Partial<T>;

export function deskHost(v: string, suffix: string, name: string): string {
  const s = String(v ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!s || !/^[a-z0-9.-]+$/.test(s)) throw new StepError(`The ${name} connection has no valid address. Update it in Your apps.`);
  return s.includes('.') ? s : `${s}.${suffix}`;
}
export function freshsalesBase(v: string): string {
  const h = deskHost(v, 'myfreshworks.com', 'Freshsales');
  return h.endsWith('.freshsales.io') ? `https://${h}/api` : `https://${h}/crm/sales/api`;
}
export function mailchimpDc(key: string): string {
  const m = String(key ?? '').trim().match(/-([a-z]+\d+)$/);
  if (!m) throw new StepError('The Mailchimp API key looks incomplete (it should end with something like -us21). Update it in Your apps.');
  return m[1];
}
const LSQ: Record<string, string> = { singapore: 'api.leadsquared.com', us: 'api-us11.leadsquared.com', 'india-mumbai': 'api-in21.leadsquared.com', 'india-hyderabad': 'api-in22.leadsquared.com', 'middle-east': 'api-me61.leadsquared.com', ireland: 'api-ir31.leadsquared.com', canada: 'api-ca12.leadsquared.com' };
export function leadsquaredHost(v: string | undefined): string {
  const s = String(v ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!s) return LSQ.singapore;
  if (/^api(-[a-z]+\d+)?\.leadsquared\.com$/.test(s)) return s;
  const k = Object.keys(LSQ).find(k => k === s.replace(/\s+/g, '-') || k.startsWith(s.replace(/\s+/g, '-')));
  if (!k) throw new StepError('The LeadSquared connection has an unknown API host. Update it in Your apps.');
  return LSQ[k];
}
const ZOHO: Record<string, string> = { com: 'accounts.zoho.com', in: 'accounts.zoho.in', eu: 'accounts.zoho.eu', 'com.au': 'accounts.zoho.com.au', jp: 'accounts.zoho.jp', ca: 'accounts.zohocloud.ca', sa: 'accounts.zoho.sa', 'com.cn': 'accounts.zoho.com.cn' };
export function zohoAccounts(v: string | undefined): string {
  const s = String(v ?? '').trim().toLowerCase();
  const words: Record<string, string> = { india: 'in', us: 'com', usa: 'com', europe: 'eu', australia: 'com.au', japan: 'jp', canada: 'ca', saudi: 'sa', china: 'com.cn' };
  const k = !s ? 'com' : words[s] ?? (ZOHO[s] ? s : s.match(/zoho(?:cloud|apis)?\.(com\.au|com\.cn|com|in|eu|jp|ca|sa)\b/)?.[1]);
  if (!k || !ZOHO[k]) throw new StepError('The Bigin connection has an unknown data centre. Update it in Your apps.');
  return ZOHO[k];
}
export function exotelHost(v: string | undefined): string {
  const s = String(v ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^@/, '').replace(/\/.*$/, '');
  if (!s || /mumbai|india|^in$/.test(s)) return 'api.in.exotel.com';
  if (/singapore|^sg$/.test(s) || s === 'api.exotel.com') return 'api.exotel.com';
  if (s === 'api.in.exotel.com') return s;
  throw new StepError('The Exotel connection has an unknown region. Update it in Your apps.');
}
export function intercomBase(v: string | undefined): string {
  const s = String(v ?? '').trim().toLowerCase();
  if (/^(eu|europe)$/.test(s)) return 'https://api.eu.intercom.io';
  if (/^(au|australia)$/.test(s)) return 'https://api.au.intercom.io';
  return 'https://api.intercom.io';
}
