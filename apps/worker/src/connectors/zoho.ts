/** Zoho CRM: create or update a lead by email (upsert). Uses the api_domain from the token response (data-centre aware). */
import { StepError } from '../errors.js';
import { call, type ConnCtx } from './http.js';
import { splitName } from './hubspot.js';

export function apiDomain(ctx: ConnCtx): string {
  const d = String(ctx.meta?.apiDomain || 'https://www.zohoapis.in');
  if (!/^https:\/\/(www\.)?zohoapis\.[a-z.]+$/.test(d) && !/^https:\/\/[a-z0-9.-]+\.zohoapis\.[a-z.]+$/.test(d)) throw new StepError('The Zoho connection has an unknown data centre. Reconnect Zoho.');
  return d;
}

export async function zohoUpsert(ctx: ConnCtx, c: Record<string, string>) {
  const email = (c.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new StepError(`“${c.email}” is not an email address.`);
  const { first, last } = splitName(c.name);
  const lead: Record<string, string> = {
    Email: email,
    Last_Name: last || first || email.split('@')[0], // required by Zoho
    Company: c.company?.trim() || 'Not given', // required by Zoho
  };
  if (last && first) lead.First_Name = first;
  if (c.status?.trim()) lead.Lead_Status = c.status.trim();
  const r = await call(ctx, `${apiDomain(ctx)}/crm/v6/Leads/upsert`, {
    method: 'POST', auth: t => ({ authorization: `Zoho-oauthtoken ${t}` }),
    json: { data: [lead], duplicate_check_fields: ['Email'], trigger: ['workflow'] },
    errorText: b => b?.message || b?.data?.[0]?.message,
    mapError: (s, b) => (b?.code === 'INVALID_TOKEN' || b?.code === 'AUTHENTICATION_FAILURE') ? `Zoho refused access for ${ctx.account}. Reconnect Zoho in Connections.` : undefined,
  });
  const row = r.body?.data?.[0];
  if (!row || row.code !== 'SUCCESS') {
    const field = row?.details?.api_name ? ` (field ${row.details.api_name})` : '';
    throw new StepError(`Zoho CRM did not save the lead: ${row?.message ?? 'unknown error'}${field}.`);
  }
  return { leadId: String(row.details?.id), created: row.action === 'insert', email, company: lead.Company, status: c.status || null };
}
