/** HubSpot: create or update a contact by email. */
import { StepError } from '../errors.js';
import { call, type ConnCtx } from './http.js';

const API = 'https://api.hubapi.com/crm/v3/objects/contacts';
const errorText = (b: any) => b?.message;

const LEAD_STATUS: Record<string, string> = {
  new: 'NEW', open: 'OPEN', 'in progress': 'IN_PROGRESS', 'open deal': 'OPEN_DEAL', unqualified: 'UNQUALIFIED',
  'attempted to contact': 'ATTEMPTED_TO_CONTACT', connected: 'CONNECTED', 'bad timing': 'BAD_TIMING',
};
export function leadStatus(v: string): string | undefined {
  const s = (v || '').trim(); if (!s) return undefined;
  return LEAD_STATUS[s.toLowerCase()] ?? s.toUpperCase().replace(/[\s-]+/g, '_');
}
export function splitName(full: string): { first: string; last: string } {
  const parts = (full || '').trim().split(/\s+/).filter(Boolean);
  return { first: parts.slice(0, -1).join(' ') || parts[0] || '', last: parts.length > 1 ? parts[parts.length - 1] : '' };
}

async function search(ctx: ConnCtx, email: string): Promise<string | null> {
  const r = await call(ctx, `${API}/search`, { method: 'POST', errorText, json: {
    filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: email }] }], properties: ['email'], limit: 1,
  } });
  return r.body.results?.[0]?.id ?? null;
}

export async function hubspotUpsert(ctx: ConnCtx, c: Record<string, string>) {
  const email = (c.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new StepError(`“${c.email}” is not an email address.`);
  const { first, last } = splitName(c.name);
  const props: Record<string, string> = { email };
  if (first) props.firstname = first;
  if (last) props.lastname = last;
  if (c.company?.trim()) props.company = c.company.trim();
  const st = leadStatus(c.stage); if (st) props.hs_lead_status = st;
  const mapError = (s: number, b: any) => s === 400 && /hs_lead_status/.test(JSON.stringify(b ?? '')) ? `“${c.stage}” is not a HubSpot lead status. Use New, Open, In progress, Open deal, Unqualified, Attempted to contact, Connected or Bad timing.` : undefined;

  let id = await search(ctx, email), created = false;
  if (!id) {
    const r = await call(ctx, API, { method: 'POST', errorText, mapError, json: { properties: props }, okStatuses: [409] });
    if (r.status === 409) id = (String(r.body?.message ?? '').match(/Existing ID:\s*(\d+)/)?.[1]) ?? await search(ctx, email); // created meanwhile
    else { id = r.body.id; created = true; }
  }
  if (!created) {
    if (!id) throw new StepError('HubSpot reported a duplicate contact but did not say which one.');
    await call(ctx, `${API}/${id}`, { method: 'PATCH', errorText, mapError, json: { properties: props } });
  }
  return { contactId: String(id), created, email, name: c.name, company: c.company, leadStatus: st ?? null };
}
