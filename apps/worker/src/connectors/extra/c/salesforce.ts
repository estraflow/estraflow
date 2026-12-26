/** Salesforce REST API: create or update leads and contacts by email, find records. Uses the instance URL from sign-in. */
import { StepError } from '../../../errors.js';
import { call, type CallOpts, type ConnCtx } from '../../http.js';
import { splitName } from '../../hubspot.js';
import { clampInt, needEmail } from './shared.js';

/** REST API version (Winter '27). */
export const SALESFORCE_API = 'v68.0';
const errorText = (b: any) => (Array.isArray(b) ? b[0]?.message : b?.message ?? b?.error_description);
/** SOQL string literal. */
export const soql = (v: string) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

function instance(ctx: ConnCtx): string {
  const u = String(ctx.meta?.instanceUrl || '');
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(u)) throw new StepError('This Salesforce connection does not know its org address. Reconnect Salesforce in Connections.');
  return u;
}
const sf = <T = any>(ctx: ConnCtx, path: string, o: CallOpts = {}) => call<T>(ctx, `${instance(ctx)}/services/data/${SALESFORCE_API}${path}`, { errorText, ...o,
  mapError: (st, b) => o.mapError?.(st, b) ?? (st === 400 && Array.isArray(b) ? `Salesforce did not accept this: ${b.map((e: any) => e.message).join(' ')}` : undefined) });

export async function query(ctx: ConnCtx, soqlText: string): Promise<any[]> {
  return (await sf(ctx, `/query?q=${encodeURIComponent(soqlText)}`)).body.records ?? [];
}
const recordUrl = (ctx: ConnCtx, object: string, id: string) => `${instance(ctx)}/lightning/r/${object}/${id}/view`;

async function upsert(ctx: ConnCtx, object: 'Lead' | 'Contact', email: string, create: Record<string, string>, update: Record<string, string>) {
  const where = object === 'Lead' ? ' AND IsConverted = false' : '';
  const hit = (await query(ctx, `SELECT Id FROM ${object} WHERE Email = ${soql(email)}${where} ORDER BY CreatedDate DESC LIMIT 1`))[0];
  if (hit) {
    if (Object.keys(update).length) await sf(ctx, `/sobjects/${object}/${hit.Id}`, { method: 'PATCH', json: update });
    return { id: hit.Id as string, created: false };
  }
  const r = await sf(ctx, `/sobjects/${object}/`, { method: 'POST', json: create });
  return { id: r.body.id as string, created: true };
}
const clean = (o: Record<string, string | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && String(v).trim() !== '').map(([k, v]) => [k, String(v).trim()])) as Record<string, string>;

export async function salesforceLead(ctx: ConnCtx, c: Record<string, string>) {
  const email = needEmail(c.email);
  const { first, last } = splitName(c.name);
  const named = clean({ FirstName: last ? first : undefined, LastName: last || first || undefined, Phone: c.phone, Status: c.status, Company: c.company });
  // LastName and Company are required on new leads.
  const create = { Email: email, LastName: named.LastName ?? email.split('@')[0], Company: named.Company ?? 'Not given', ...named };
  const r = await upsert(ctx, 'Lead', email, create, named);
  return { leadId: r.id, created: r.created, email, url: recordUrl(ctx, 'Lead', r.id) };
}

export async function salesforceContact(ctx: ConnCtx, c: Record<string, string>) {
  const email = needEmail(c.email);
  const { first, last } = splitName(c.name);
  const named = clean({ FirstName: last ? first : undefined, LastName: last || first || undefined, Phone: c.phone, Title: c.title });
  const create = { Email: email, LastName: named.LastName ?? email.split('@')[0], ...named };
  const r = await upsert(ctx, 'Contact', email, create, named);
  return { contactId: r.id, created: r.created, email, url: recordUrl(ctx, 'Contact', r.id) };
}

const OBJECTS = ['Lead', 'Contact', 'Account', 'Opportunity'];
export async function salesforceFind(ctx: ConnCtx, c: Record<string, string>) {
  const object = OBJECTS.find(o => o.toLowerCase() === (c.object || 'Contact').trim().toLowerCase());
  if (!object) throw new StepError(`Choose what to look in: ${OBJECTS.join(', ')}.`);
  const field = (c.field || 'Email').trim();
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field)) throw new StepError(`“${field}” is not a Salesforce field name. Use names like Email, Name or Phone.`);
  const max = clampInt(c.max, 10, 200);
  const records = (await query(ctx, `SELECT FIELDS(STANDARD) FROM ${object} WHERE ${field} = ${soql(c.value ?? '')} LIMIT ${max}`))
    .map(({ attributes: _a, ...r }: any) => ({ ...r, url: recordUrl(ctx, object, r.Id) }));
  return { records, count: records.length, found: records.length > 0, object, first: records[0] ?? null };
}
