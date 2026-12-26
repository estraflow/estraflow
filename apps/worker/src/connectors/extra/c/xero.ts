/** Xero Accounting API: contacts and draft invoices, in the organisation chosen at sign-in. */
import { StepError } from '../../../errors.js';
import { call, type CallOpts, type ConnCtx } from '../../http.js';
import { amountOf, dateOf, needEmail, today } from './shared.js';

const API = 'https://api.xero.com/api.xro/2.0';
const errorText = (b: any) => b?.Elements?.[0]?.ValidationErrors?.map((e: any) => e.Message).join(' ') || b?.Message || b?.Detail || b?.title;
export function xero<T = any>(ctx: ConnCtx, path: string, o: CallOpts = {}) {
  const tenant = String(ctx.meta?.tenantId || '');
  if (!tenant) throw new StepError('This Xero connection does not know which organisation to use. Reconnect Xero in Connections.');
  return call<T>(ctx, API + path, { errorText, ...o, headers: { 'xero-tenant-id': tenant, ...(o.headers ?? {}) } });
}
/** Value inside a Xero where filter. */
const q = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const contactOut = (x: any, created: boolean) => ({ contactId: x.ContactID, created, name: x.Name, email: x.EmailAddress ?? '', url: `https://go.xero.com/Contacts/View/${x.ContactID}` });

export async function findContact(ctx: ConnCtx, who: string): Promise<any | null> {
  const v = who.trim(); if (!v) return null;
  const where = v.includes('@') ? `EmailAddress==${q(v.toLowerCase())}` : `Name==${q(v)}`;
  const r = await xero(ctx, `/Contacts?where=${encodeURIComponent(where)}`);
  return r.body?.Contacts?.[0] ?? null;
}

export async function xeroContact(ctx: ConnCtx, c: Record<string, string>) {
  const name = (c.name || '').trim();
  if (!name) throw new StepError('Give the contact a name.');
  const email = c.email?.trim() ? needEmail(c.email) : '';
  const existing = (email && await findContact(ctx, email)) || await findContact(ctx, name);
  if (existing) return contactOut(existing, false);
  const contact: any = { Name: name };
  if (email) contact.EmailAddress = email;
  if (c.phone?.trim()) contact.Phones = [{ PhoneType: 'DEFAULT', PhoneNumber: c.phone.trim() }];
  const r = await xero(ctx, '/Contacts', { method: 'POST', json: { Contacts: [contact] } });
  return contactOut(r.body.Contacts[0], true);
}

export async function xeroInvoice(ctx: ConnCtx, c: Record<string, string>) {
  const amount = amountOf(c.amount);
  const description = (c.description || '').trim();
  if (!description) throw new StepError('Say what the invoice is for.');
  const contact = await findContact(ctx, c.contact || '');
  if (!contact) throw new StepError(`No Xero contact “${c.contact}”. Add a “Xero: create contact” step before this one.`);
  const due = dateOf(c.due, 'Due date');
  const line: any = { Description: description, Quantity: 1, UnitAmount: amount };
  if (c.account?.trim()) line.AccountCode = c.account.trim();
  const inv: any = { Type: 'ACCREC', Status: 'DRAFT', Contact: { ContactID: contact.ContactID }, Date: today(ctx.timezone), LineItems: [line], LineAmountTypes: 'Exclusive' };
  if (due) inv.DueDate = due;
  if (c.reference?.trim()) inv.Reference = c.reference.trim();
  const r = await xero(ctx, '/Invoices', { method: 'POST', json: { Invoices: [inv] } });
  const x = r.body.Invoices[0];
  return { invoiceId: x.InvoiceID, number: x.InvoiceNumber ?? '', status: x.Status, total: x.Total ?? amount, contact: contact.Name, url: `https://go.xero.com/AccountsReceivable/Edit.aspx?InvoiceID=${x.InvoiceID}` };
}
