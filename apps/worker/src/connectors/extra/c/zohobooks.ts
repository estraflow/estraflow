/** Zoho Books API: customers, invoices and payments, in the organisation found at sign-in (data-centre aware). */
import { StepError } from '../../../errors.js';
import { call, type CallOpts, type ConnCtx } from '../../http.js';
import { apiDomain } from '../../zoho.js';
import { splitName } from '../../hubspot.js';
import { amountOf, dateOf, needEmail, today } from './shared.js';

const errorText = (b: any) => b?.message;
export async function books<T = any>(ctx: ConnCtx, path: string, o: CallOpts = {}) {
  const org = String(ctx.meta?.organizationId || '');
  if (!org) throw new StepError('This Zoho Books connection does not know which organisation to use. Reconnect Zoho Books in Connections.');
  const r = await call<T>(ctx, `${apiDomain(ctx)}/books/v3${path}`, { errorText, auth: t => ({ authorization: `Zoho-oauthtoken ${t}` }), ...o,
    query: { organization_id: org, ...(o.query ?? {}) },
    mapError: (s, b) => (b?.code === 57 || s === 401 ? `Zoho Books refused access for ${ctx.account}. Reconnect Zoho Books in Connections.` : undefined) });
  const b: any = r.body;
  if (b && typeof b.code === 'number' && b.code !== 0) throw new StepError(`Zoho Books said: ${b.message ?? 'the request failed'}.`);
  return r;
}

const custOut = (x: any, created: boolean) => ({ customerId: x.contact_id, created, name: x.contact_name, email: x.email ?? '', company: x.company_name ?? '' });

export async function findCustomer(ctx: ConnCtx, who: string): Promise<any | null> {
  const v = who.trim(); if (!v) return null;
  const r = await books(ctx, '/contacts', { query: v.includes('@') ? { email: v.toLowerCase(), contact_type: 'customer' } : { contact_name: v, contact_type: 'customer' } });
  return (r.body as any).contacts?.[0] ?? null;
}

export async function zohobooksCustomer(ctx: ConnCtx, c: Record<string, string>) {
  const name = (c.name || '').trim();
  if (!name) throw new StepError('Give the customer a name.');
  const email = c.email?.trim() ? needEmail(c.email) : '';
  const existing = (email && await findCustomer(ctx, email)) || await findCustomer(ctx, name);
  if (existing) return custOut(existing, false);
  const { first, last } = splitName(name);
  const person: any = { first_name: first || name, is_primary_contact: true };
  if (last) person.last_name = last;
  if (email) person.email = email;
  if (c.phone?.trim()) person.phone = c.phone.trim();
  const r = await books(ctx, '/contacts', { method: 'POST', json: { contact_name: name, contact_type: 'customer', ...(c.company?.trim() ? { company_name: c.company.trim() } : {}), contact_persons: [person] } });
  return custOut({ email, ...(r.body as any).contact }, true);
}

export async function zohobooksInvoice(ctx: ConnCtx, c: Record<string, string>) {
  const amount = amountOf(c.amount);
  const description = (c.description || '').trim();
  if (!description) throw new StepError('Say what the invoice is for.');
  const cust = await findCustomer(ctx, c.customer || '');
  if (!cust) throw new StepError(`No Zoho Books customer “${c.customer}”. Add a “Zoho Books: create customer” step before this one.`);
  const due = dateOf(c.due, 'Due date');
  const body: any = { customer_id: cust.contact_id, date: today(ctx.timezone), line_items: [{ name: description.slice(0, 100), description, rate: amount, quantity: 1 }] };
  if (due) body.due_date = due;
  if (c.reference?.trim()) body.reference_number = c.reference.trim();
  const inv = (await books(ctx, '/invoices', { method: 'POST', json: body })).body.invoice;
  return { invoiceId: inv.invoice_id, number: inv.invoice_number, status: inv.status, total: inv.total ?? amount, customer: cust.contact_name, url: inv.invoice_url ?? '' };
}

const MODES: Record<string, string> = { 'bank transfer': 'banktransfer', cash: 'cash', cheque: 'check', check: 'check', 'credit card': 'creditcard', upi: 'others', other: 'others' };
export async function zohobooksPayment(ctx: ConnCtx, c: Record<string, string>) {
  const amount = amountOf(c.amount, 'Amount received');
  const number = (c.invoice || '').trim();
  if (!number) throw new StepError('Give the invoice number, like INV-000042.');
  const inv = ((await books(ctx, '/invoices', { query: { invoice_number: number } })).body as any).invoices?.find((x: any) => String(x.invoice_number).toLowerCase() === number.toLowerCase());
  if (!inv) throw new StepError(`No Zoho Books invoice numbered “${number}”.`);
  const date = dateOf(c.date, 'Date') ?? today(ctx.timezone);
  const r = await books(ctx, '/customerpayments', { method: 'POST', json: {
    customer_id: inv.customer_id, payment_mode: MODES[(c.mode || 'bank transfer').toLowerCase()] ?? 'others', amount, date,
    invoices: [{ invoice_id: inv.invoice_id, amount_applied: amount }],
  } });
  const p = (r.body as any).payment;
  return { paymentId: p.payment_id, invoice: number, amount, date, customer: inv.customer_name ?? '', balanceBefore: inv.balance ?? null };
}
