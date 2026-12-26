/** Freshsales, Zoho Bigin, Apollo and LeadSquared. */
import { StepError } from '../../../errors.js';
import { connectorUrl } from '../../backend.js';
import { call, type ConnCtx } from '../../http.js';
import { compact, email, freshsalesBase, jsonObject, leadsquaredHost, need, secretOf, zohoAccounts } from './util.js';

// ---------------------------------------------------------------- Freshsales
export async function freshsalesContact(ctx: ConnCtx, c: Record<string, string>) {
  const key = secretOf(ctx, 'apiKey', 'API key');
  const base = freshsalesBase(secretOf(ctx, 'domain', 'address'));
  const mail = email(c.email);
  const contact = compact({ first_name: c.firstName?.trim(), last_name: c.lastName?.trim(), mobile_number: c.phone?.trim(), job_title: c.jobTitle?.trim(), email: mail,
    sales_account: c.company?.trim() ? { name: c.company.trim() } : undefined });
  const r = await call(ctx, `${base}/contacts/upsert`, {
    method: 'POST', auth: () => ({ authorization: `Token token=${key}` }), json: { unique_identifier: { emails: mail }, contact },
    errorText: b => b?.errors?.message?.join?.(' ') ?? b?.errors?.message ?? b?.message,
    mapError: s => (s === 401 ? 'Freshsales refused the API key. Update the connection in Your apps.' : s === 404 ? 'Freshsales was not found at the address in the connection.' : undefined),
  });
  const ct = r.body?.contact ?? {};
  return { contactId: ct.id ?? null, email: mail, name: [ct.first_name ?? contact.first_name, ct.last_name ?? contact.last_name].filter(Boolean).join(' '), url: ct.id ? `${base.replace(/\/api$/, '')}/contacts/${ct.id}` : null };
}

// ---------------------------------------------------------------- Zoho Bigin (self client: client id + secret + refresh token)
const biginTokens = new Map<string, { token: string; api: string; until: number }>();
async function biginToken(ctx: ConnCtx, fresh = false): Promise<{ token: string; api: string }> {
  const hit = biginTokens.get(ctx.connectionId);
  if (hit && !fresh && hit.until > Date.now()) return hit;
  const accounts = zohoAccounts(ctx.secret?.dataCenter);
  const form = new URLSearchParams({ refresh_token: secretOf(ctx, 'refreshToken', 'refresh token'), client_id: secretOf(ctx, 'clientId', 'client ID'), client_secret: secretOf(ctx, 'clientSecret', 'client secret'), grant_type: 'refresh_token' });
  let res: Response;
  try { res = await fetch(connectorUrl(`https://${accounts}/oauth/v2/token`), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(), signal: AbortSignal.timeout(15_000) }); }
  catch { throw new Error('Could not reach Zoho to sign in to Bigin. The step will try again.'); }
  const b: any = await res.json().catch(() => null);
  if (res.status >= 500) throw new Error('Zoho had a problem signing in to Bigin. The step will try again.');
  if (!b?.access_token) throw new StepError('Zoho no longer accepts the Bigin connection (the token was revoked or the client was deleted). Connect Bigin again in Your apps.');
  const v = { token: String(b.access_token), api: String(b.api_domain || `https://${accounts.replace(/^accounts\.zoho(cloud)?/, 'www.zohoapis')}`).replace(/\/+$/, ''), until: Date.now() + Math.max(60, Number(b.expires_in || 3600) - 300) * 1000 };
  biginTokens.set(ctx.connectionId, v);
  return v;
}
/** Calls Bigin with a fresh token; gets a new token once if Zoho says the old one expired. */
async function bigin(ctx: ConnCtx, path: string, o: Parameters<typeof call>[2] = {}) {
  let t = await biginToken(ctx);
  const run = () => call(ctx, `${t.api}/bigin/v2${path}`, { ...o, auth: () => ({ authorization: `Zoho-oauthtoken ${t.token}` }), okStatuses: [...(o.okStatuses ?? []), 401],
    errorText: b => b?.data?.[0]?.message ?? b?.message, mapError: (s, b) => biginError(s, b) });
  let r = await run();
  if (r.status === 401) { t = await biginToken(ctx, true); r = await run(); if (r.status === 401) throw new StepError('Bigin refused access. Connect Bigin again in Your apps.'); }
  return r;
}
function biginError(_s: number, b: any): string | undefined {
  const d = b?.data?.[0] ?? b;
  const field = d?.details?.api_name;
  if (d?.code === 'INVALID_DATA' && field) return `Bigin did not accept the value for ${String(field).replace(/_/g, ' ')}. Check it matches a choice that exists in Bigin.`;
  if (d?.code === 'MANDATORY_NOT_FOUND' && field) return `Bigin needs a value for ${String(field).replace(/_/g, ' ')}.`;
  if (d?.code === 'OAUTH_SCOPE_MISMATCH') return 'The Bigin connection is missing a permission. Make a new code with scope ZohoBigin.modules.ALL,ZohoBigin.users.READ and connect again.';
  return undefined;
}
function biginRecord(r: { body: any }, what: string) {
  const d = r.body?.data?.[0];
  if (!d || d.status === 'error') throw new StepError(biginError(0, r.body) ?? `Bigin did not save the ${what}. Bigin said: ${d?.message ?? 'unknown error'}`);
  return d;
}

export async function biginContact(ctx: ConnCtx, c: Record<string, string>) {
  const lastName = need(c, 'lastName', 'Last name');
  const mail = c.email?.trim() ? email(c.email) : undefined;
  const rec = compact({ Last_Name: lastName, First_Name: c.firstName?.trim(), Email: mail, Mobile: c.phone?.trim(), Title: c.title?.trim() });
  const r = await bigin(ctx, '/Contacts/upsert', { method: 'POST', json: { data: [rec], duplicate_check_fields: mail ? ['Email'] : [] } });
  const d = biginRecord(r, 'contact');
  return { contactId: d.details?.id ?? null, created: d.action !== 'update', email: mail ?? null, name: [rec.First_Name, lastName].filter(Boolean).join(' ') };
}

export async function biginDeal(ctx: ConnCtx, c: Record<string, string>) {
  const title = need(c, 'title', 'Deal name');
  const pipeline = need(c, 'pipeline', 'Pipeline'), stage = need(c, 'stage', 'Stage');
  if (c.closingDate?.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(c.closingDate.trim())) throw new StepError('Write the closing date as YYYY-MM-DD, like 2027-01-31.');
  const amount = c.amount?.trim() ? Number(c.amount) : undefined;
  if (amount !== undefined && !Number.isFinite(amount)) throw new StepError(`“${c.amount}” is not an amount.`);
  let contact: { id: string } | undefined;
  if (c.contactEmail?.trim()) {
    const mail = email(c.contactEmail, 'Contact email');
    const s = await bigin(ctx, '/Contacts/search', { query: { email: mail }, okStatuses: [204] });
    const id = s.body?.data?.[0]?.id;
    if (!id) throw new StepError(`No Bigin contact has the email ${mail}. Add the contact first (use “Zoho Bigin: create or update contact”).`);
    contact = { id: String(id) };
  }
  const rec = compact({ Deal_Name: title, Sub_Pipeline: pipeline, Stage: stage, Amount: amount, Closing_Date: c.closingDate?.trim(), Contact_Name: contact });
  const r = await bigin(ctx, '/Pipelines', { method: 'POST', json: { data: [rec] } });
  const d = biginRecord(r, 'deal');
  return { dealId: d.details?.id ?? null, title, pipeline, stage, amount: amount ?? null, contactId: contact?.id ?? null };
}

// ---------------------------------------------------------------- Apollo (people enrichment)
export async function apolloPerson(ctx: ConnCtx, c: Record<string, string>) {
  const key = secretOf(ctx, 'apiKey', 'API key');
  const mail = email(c.email);
  const r = await call(ctx, 'https://api.apollo.io/api/v1/people/match', {
    method: 'POST', auth: () => ({ 'x-api-key': key, 'cache-control': 'no-cache' }), json: { email: mail, reveal_personal_emails: false },
    errorText: b => b?.error ?? b?.message,
    mapError: (s, b) => {
      const e = String(b?.error ?? b?.message ?? '');
      if (s === 401) return 'Apollo refused the API key. Update the connection in Your apps.';
      if (/credit/i.test(e)) return 'Your Apollo account is out of credits.';
      if (s === 403 || /master key|not accessible/i.test(e)) return 'This Apollo key cannot look up people. In Apollo, give the key access to people/match, or use a master key.';
      return undefined;
    },
  });
  const p = r.body?.person;
  if (!p) return { found: false, email: mail };
  const org = p.organization ?? {};
  return {
    found: true, email: mail, name: p.name ?? [p.first_name, p.last_name].filter(Boolean).join(' '), firstName: p.first_name ?? null, lastName: p.last_name ?? null,
    title: p.title ?? null, headline: p.headline ?? null, linkedinUrl: p.linkedin_url ?? null, city: p.city ?? null, country: p.country ?? null, seniority: p.seniority ?? null,
    company: { name: org.name ?? null, website: org.website_url ?? null, industry: org.industry ?? null, employees: org.estimated_num_employees ?? null, linkedinUrl: org.linkedin_url ?? null },
  };
}

// ---------------------------------------------------------------- LeadSquared (Lead.Capture: create or update by email)
export async function leadsquaredLead(ctx: ConnCtx, c: Record<string, string>) {
  const ak = secretOf(ctx, 'accessKey', 'access key'), sk = secretOf(ctx, 'secretKey', 'secret key');
  const host = leadsquaredHost(ctx.secret?.host);
  const mail = email(c.email);
  const extra = jsonObject(c.extra, 'Other fields');
  const attrs: Record<string, unknown> = compact({ EmailAddress: mail, FirstName: c.firstName?.trim(), LastName: c.lastName?.trim(), Phone: c.phone?.trim(), Source: c.source?.trim() });
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null) attrs[k] = typeof v === 'object' ? JSON.stringify(v) : v;
  const body = [...Object.entries(attrs).map(([Attribute, Value]) => ({ Attribute, Value: String(Value) })), { Attribute: 'SearchBy', Value: 'EmailAddress' }];
  const r = await call(ctx, `https://${host}/v2/LeadManagement.svc/Lead.Capture`, {
    method: 'POST', auth: () => ({ 'x-LSQ-AccessKey': ak, 'x-LSQ-SecretKey': sk }), json: body,
    errorText: b => b?.ExceptionMessage ?? b?.Message,
    mapError: s => (s === 401 ? 'LeadSquared refused the access key or secret key. Update the connection in Your apps.' : undefined),
  });
  if (r.body?.Status && r.body.Status !== 'Success') throw new StepError(`LeadSquared did not save the lead. LeadSquared said: ${r.body.ExceptionMessage ?? 'unknown error'}`);
  const m = r.body?.Message ?? {};
  return { leadId: m.Id ?? null, created: m.IsCreated ?? null, email: mail };
}
