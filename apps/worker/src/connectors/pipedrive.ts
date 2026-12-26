/** Pipedrive: create a person (skips duplicates by email) and create a deal (API token). */
import { StepError } from '../errors.js';
import { call, type ConnCtx, type CallOpts } from './http.js';

export function base(ctx: ConnCtx): string {
  const d = String(ctx.secret.companyDomain ?? '').replace(/[^a-z0-9-]/gi, '');
  return d ? `https://${d}.pipedrive.com/api/v1` : 'https://api.pipedrive.com/v1';
}
/** The token goes in the api_token query parameter (Pipedrive's API-token auth); it is never logged or returned. */
const p = (ctx: ConnCtx, path: string, o: CallOpts = {}) => call(ctx, base(ctx) + path, {
  ...o, auth: 'none', query: { ...(o.query ?? {}), api_token: String(ctx.secret.apiToken ?? '') },
  errorText: b => b?.error || b?.error_info,
  mapError: s => (s === 401 ? 'Pipedrive refused the API token. Copy it again from Pipedrive (Personal preferences › API) and update the connection.' : undefined),
});

async function findPerson(ctx: ConnCtx, term: string, field: 'email' | 'name'): Promise<{ id: number; name: string } | null> {
  if (term.trim().length < 2) return null;
  const r = await p(ctx, '/persons/search', { query: { term: term.trim(), fields: field, exact_match: true, limit: 1 } });
  const it = r.body?.data?.items?.[0]?.item; return it ? { id: it.id, name: it.name } : null;
}
async function orgId(ctx: ConnCtx, name: string): Promise<number | undefined> {
  const n = name.trim(); if (!n) return undefined;
  const r = await p(ctx, '/organizations/search', { query: { term: n, fields: 'name', exact_match: true, limit: 1 } });
  const hit = r.body?.data?.items?.[0]?.item; if (hit) return hit.id;
  return (await p(ctx, '/organizations', { method: 'POST', json: { name: n } })).body?.data?.id;
}

export async function pipedrivePerson(ctx: ConnCtx, c: Record<string, string>) {
  const name = (c.name || '').trim();
  if (!name) throw new StepError('Give the person a name.');
  const email = (c.email || '').trim().toLowerCase();
  if (email) {
    const existing = await findPerson(ctx, email, 'email');
    if (existing) return { personId: existing.id, created: false, name: existing.name, email };
  }
  const org = await orgId(ctx, c.organization ?? '');
  const r = await p(ctx, '/persons', { method: 'POST', json: {
    name, ...(email ? { email: [{ value: email, primary: true, label: 'work' }] } : {}),
    ...(c.phone?.trim() ? { phone: [{ value: c.phone.trim(), primary: true, label: 'work' }] } : {}), ...(org ? { org_id: org } : {}),
  } });
  return { personId: r.body?.data?.id, created: true, name, email: email || null, organizationId: org ?? null };
}

export async function pipedriveDeal(ctx: ConnCtx, c: Record<string, string>) {
  const title = (c.title || '').trim();
  if (!title) throw new StepError('Give the deal a title.');
  const value = c.value?.trim() ? Number(c.value.replace(/[,\s₹$]/g, '')) : undefined;
  if (value !== undefined && !Number.isFinite(value)) throw new StepError(`“${c.value}” is not a number.`);
  let personId: number | undefined;
  if (c.person?.trim()) {
    const ref = c.person.trim();
    const hit = await findPerson(ctx, ref, ref.includes('@') ? 'email' : 'name');
    if (!hit) throw new StepError(`No Pipedrive person matches “${ref}”. Add a “create person” step first.`);
    personId = hit.id;
  }
  const r = await p(ctx, '/deals', { method: 'POST', json: {
    title, ...(value !== undefined ? { value, currency: (c.currency || 'INR').trim().toUpperCase() } : {}), ...(personId ? { person_id: personId } : {}),
  } });
  return { dealId: r.body?.data?.id, title, value: value ?? null, currency: value !== undefined ? (c.currency || 'INR').toUpperCase() : null, personId: personId ?? null };
}
