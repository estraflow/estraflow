/** QuickBooks Online Accounting API: customers and invoices. The company (realmId) is saved on the connection at sign-in. */
import { StepError } from '../../../errors.js';
import { call, type CallOpts, type ConnCtx } from '../../http.js';
import { amountOf, dateOf, needEmail } from './shared.js';

export const QBO_MINOR = '75';
const errorText = (b: any) => b?.Fault?.Error?.[0]?.Detail || b?.Fault?.Error?.[0]?.Message || b?.fault?.error?.[0]?.detail;
/** Text literal in a QuickBooks query. */
const lit = (v: string) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export function qboBase(meta: Record<string, any>): string {
  if (!meta?.realmId || !/^\d+$/.test(String(meta.realmId))) throw new StepError('This QuickBooks connection does not know which company to use. Reconnect QuickBooks in Connections.');
  return `${meta.sandbox ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com'}/v3/company/${meta.realmId}`;
}
export const qboAppUrl = (meta: Record<string, any>, path: string) => `${meta.sandbox ? 'https://app.sandbox.qbo.intuit.com' : 'https://app.qbo.intuit.com'}/app/${path}`;
export const qbo = <T = any>(ctx: ConnCtx, path: string, o: CallOpts = {}) =>
  call<T>(ctx, `${qboBase(ctx.meta)}${path}${path.includes('?') ? '&' : '?'}minorversion=${QBO_MINOR}`, { errorText, ...o });

async function select(ctx: ConnCtx, text: string, okBad = false): Promise<any[]> {
  const r = await qbo(ctx, `/query?query=${encodeURIComponent(text)}`, okBad ? { okStatuses: [400] } : {});
  if (r.status === 400) return [];
  const qr = r.body?.QueryResponse ?? {};
  const k = Object.keys(qr).find(x => Array.isArray(qr[x]));
  return k ? qr[k] : [];
}
const custOut = (ctx: ConnCtx, x: any, created: boolean) => ({ customerId: x.Id, created, name: x.DisplayName, email: x.PrimaryEmailAddr?.Address ?? '', url: qboAppUrl(ctx.meta, `customerdetail?nameId=${x.Id}`) });

/** A customer by email (when the text is an email) or by display name. */
export async function findCustomer(ctx: ConnCtx, who: string): Promise<any | null> {
  const v = who.trim(); if (!v) return null;
  if (v.includes('@')) {
    const hit = (await select(ctx, `select * from Customer where PrimaryEmailAddr = ${lit(v.toLowerCase())}`, true))[0];
    if (hit) return hit;
  }
  return (await select(ctx, `select * from Customer where DisplayName = ${lit(v)}`))[0] ?? null;
}

export async function quickbooksCustomer(ctx: ConnCtx, c: Record<string, string>) {
  const name = (c.name || '').trim();
  if (!name) throw new StepError('Give the customer a name.');
  const email = c.email?.trim() ? needEmail(c.email) : '';
  const existing = (email && await findCustomer(ctx, email)) || await findCustomer(ctx, name);
  if (existing) return custOut(ctx, existing, false);
  const body: any = { DisplayName: name };
  if (email) body.PrimaryEmailAddr = { Address: email };
  if (c.company?.trim()) body.CompanyName = c.company.trim();
  if (c.phone?.trim()) body.PrimaryPhone = { FreeFormNumber: c.phone.trim() };
  const r = await qbo(ctx, '/customer', { method: 'POST', json: body });
  return custOut(ctx, r.body.Customer, true);
}

export async function quickbooksInvoice(ctx: ConnCtx, c: Record<string, string>) {
  const amount = amountOf(c.amount);
  const description = (c.description || '').trim();
  if (!description) throw new StepError('Say what the invoice is for.');
  const cust = await findCustomer(ctx, c.customer || '');
  if (!cust) throw new StepError(`No QuickBooks customer “${c.customer}”. Add a “QuickBooks: create customer” step before this one.`);
  const itemName = (c.item || '').trim();
  const item = itemName
    ? (await select(ctx, `select * from Item where Name = ${lit(itemName)}`))[0]
    : (await select(ctx, `select * from Item where Type = 'Service' maxresults 1`))[0] ?? (await select(ctx, `select * from Item maxresults 1`))[0];
  if (!item) throw new StepError(itemName ? `No product or service called “${itemName}” in QuickBooks.` : 'QuickBooks has no products or services yet. Add one (for example “Services”) in QuickBooks first.');
  const due = dateOf(c.due, 'Due date');
  const body: any = {
    CustomerRef: { value: cust.Id },
    Line: [{ DetailType: 'SalesItemLineDetail', Amount: amount, Description: description, SalesItemLineDetail: { ItemRef: { value: item.Id, name: item.Name }, Qty: 1, UnitPrice: amount } }],
    ...(due ? { DueDate: due } : {}),
  };
  if (cust.PrimaryEmailAddr?.Address) body.BillEmail = { Address: cust.PrimaryEmailAddr.Address };
  const inv = (await qbo(ctx, '/invoice', { method: 'POST', json: body })).body.Invoice;
  return { invoiceId: inv.Id, number: inv.DocNumber ?? '', total: inv.TotalAmt ?? amount, balance: inv.Balance ?? amount, dueDate: inv.DueDate ?? due ?? null, customer: cust.DisplayName, url: qboAppUrl(ctx.meta, `invoice?txnId=${inv.Id}`) };
}
