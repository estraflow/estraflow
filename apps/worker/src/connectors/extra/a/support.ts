/** Freshdesk (API v2), Zendesk (Support API v2), Intercom (REST API 2.13) and Cal.com (API v2). */
import { StepError } from '../../../errors.js';
import { call, paginate, type ConnCtx } from '../../http.js';
import { dayRange } from '../../time.js';
import { basic, deskHost, email, intercomBase, need, secretOf, textToHtml, compact } from './util.js';

const ticketNo = (v: string) => {
  const s = String(v ?? '').trim().replace(/^#/, '');
  if (!/^\d{1,15}$/.test(s)) throw new StepError(`“${v}” is not a ticket number.`);
  return s;
};

// ---------------------------------------------------------------- Freshdesk
const FD_PRIORITY: Record<string, number> = { low: 1, medium: 2, high: 3, urgent: 4 };
const fdErrorText = (b: any) => (Array.isArray(b?.errors) && b.errors.length ? b.errors.map((e: any) => [e.field, e.message].filter(Boolean).join(': ')).join('; ') : b?.description ?? b?.message);
function freshdesk(ctx: ConnCtx) {
  const host = deskHost(secretOf(ctx, 'domain', 'address'), 'freshdesk.com', 'Freshdesk');
  const key = secretOf(ctx, 'apiKey', 'API key');
  const opts = { auth: () => ({ authorization: basic(key, 'X') }), errorText: fdErrorText,
    mapError: (s: number) => (s === 401 ? 'Freshdesk refused the API key. Update the connection in Your apps.' : undefined) };
  return { host, opts };
}

export async function freshdeskTicket(ctx: ConnCtx, c: Record<string, string>) {
  const { host, opts } = freshdesk(ctx);
  const mail = email(c.email, 'Customer email');
  const subject = need(c, 'subject', 'Subject'), description = need(c, 'description', 'Description');
  const priority = FD_PRIORITY[String(c.priority || 'Medium').toLowerCase()] ?? 2;
  const r = await call(ctx, `https://${host}/api/v2/tickets`, { ...opts, method: 'POST', json: { email: mail, subject, description: textToHtml(description), priority, status: 2 } });
  const id = r.body?.id;
  return { ticketId: id ?? null, subject, priority: c.priority || 'Medium', status: 'Open', requesterEmail: mail, url: id ? `https://${host}/a/tickets/${id}` : null };
}

export async function freshdeskNote(ctx: ConnCtx, c: Record<string, string>) {
  const { host, opts } = freshdesk(ctx);
  const id = ticketNo(need(c, 'ticketId', 'Ticket number'));
  const isPrivate = !/customer/i.test(c.visibility ?? '');
  const r = await call(ctx, `https://${host}/api/v2/tickets/${id}/notes`, { ...opts, method: 'POST', json: { body: textToHtml(need(c, 'note', 'Note')), private: isPrivate },
    mapError: s => opts.mapError(s) ?? (s === 404 ? `Freshdesk has no ticket number ${id}.` : undefined) });
  return { noteId: r.body?.id ?? null, ticketId: Number(id), private: isPrivate, url: `https://${host}/a/tickets/${id}` };
}

// ---------------------------------------------------------------- Zendesk
const ZD_PRIORITY: Record<string, string> = { low: 'low', medium: 'normal', high: 'high', urgent: 'urgent' };
const zdErrorText = (b: any) => {
  const d = b?.details && typeof b.details === 'object' ? Object.values(b.details).flat().map((x: any) => x?.description).filter(Boolean).join('; ') : '';
  return d || b?.description || (typeof b?.error === 'string' ? b.error : b?.error?.message);
};
function zendesk(ctx: ConnCtx) {
  const host = deskHost(secretOf(ctx, 'subdomain', 'address'), 'zendesk.com', 'Zendesk');
  const user = secretOf(ctx, 'email', 'sign-in email'), tok = secretOf(ctx, 'apiToken', 'API token');
  return { host, opts: { auth: () => ({ authorization: basic(`${user}/token`, tok) }), errorText: zdErrorText,
    mapError: (s: number) => (s === 401 ? 'Zendesk refused the email or API token. Update the connection in Your apps.' : undefined) } };
}

export async function zendeskTicket(ctx: ConnCtx, c: Record<string, string>) {
  const { host, opts } = zendesk(ctx);
  const mail = email(c.email, 'Customer email');
  const subject = need(c, 'subject', 'Subject'), body = need(c, 'description', 'Description');
  const requester = compact({ email: mail, name: c.name?.trim() || mail.split('@')[0] });
  const r = await call(ctx, `https://${host}/api/v2/tickets.json`, { ...opts, method: 'POST',
    json: { ticket: { subject, comment: { body }, requester, priority: ZD_PRIORITY[String(c.priority || 'Medium').toLowerCase()] ?? 'normal' } } });
  const t = r.body?.ticket ?? {};
  return { ticketId: t.id ?? null, subject, status: t.status ?? 'new', priority: t.priority ?? null, requesterEmail: mail, url: t.id ? `https://${host}/agent/tickets/${t.id}` : null };
}

export async function zendeskComment(ctx: ConnCtx, c: Record<string, string>) {
  const { host, opts } = zendesk(ctx);
  const id = ticketNo(need(c, 'ticketId', 'Ticket number'));
  const isPublic = /public|customer/i.test(c.visibility ?? '') && !/internal|only agents/i.test(c.visibility ?? '');
  const r = await call(ctx, `https://${host}/api/v2/tickets/${id}.json`, { ...opts, method: 'PUT', json: { ticket: { comment: { body: need(c, 'comment', 'Comment'), public: isPublic } } },
    mapError: s => opts.mapError(s) ?? (s === 404 ? `Zendesk has no ticket number ${id}.` : s === 422 ? `Zendesk could not update ticket ${id}. Closed tickets cannot get new comments.` : undefined) });
  return { ticketId: Number(id), public: isPublic, status: r.body?.ticket?.status ?? null, url: `https://${host}/agent/tickets/${id}` };
}

// ---------------------------------------------------------------- Intercom
const IC_VERSION = '2.13';
const icErrorText = (b: any) => b?.errors?.[0]?.message ?? b?.message;
function intercom(ctx: ConnCtx) {
  const base = intercomBase(ctx.secret?.region);
  return { base, opts: { headers: { 'Intercom-Version': IC_VERSION }, errorText: icErrorText,
    mapError: (s: number) => (s === 401 ? 'Intercom refused the access token. Update the connection in Your apps.' : undefined) } };
}
async function findContact(ctx: ConnCtx, mail: string) {
  const { base, opts } = intercom(ctx);
  const r = await call(ctx, `${base}/contacts/search`, { ...opts, method: 'POST', json: { query: { field: 'email', operator: '=', value: mail }, pagination: { per_page: 5 } } });
  return (r.body?.data ?? [])[0] ?? null;
}
const iso = (t: unknown) => (typeof t === 'number' && t > 0 ? new Date(t * 1000).toISOString() : null);

export async function intercomFind(ctx: ConnCtx, c: Record<string, string>) {
  const mail = email(c.email);
  const k = await findContact(ctx, mail);
  if (!k) return { found: false, email: mail };
  return { found: true, contactId: k.id, email: k.email ?? mail, name: k.name ?? null, phone: k.phone ?? null, role: k.role ?? null, externalId: k.external_id ?? null,
    createdAt: iso(k.created_at), lastSeenAt: iso(k.last_seen_at), city: k.location?.city ?? null, country: k.location?.country ?? null, customAttributes: k.custom_attributes ?? {} };
}
const admins = new Map<string, string>();
async function adminId(ctx: ConnCtx): Promise<string> {
  const hit = admins.get(ctx.connectionId); if (hit) return hit;
  const { base, opts } = intercom(ctx);
  const r = await call(ctx, `${base}/me`, opts);
  const id = r.body?.id; if (!id) throw new StepError('Intercom did not say which teammate owns this token. Make the token from a teammate account.');
  admins.set(ctx.connectionId, String(id)); return String(id);
}
async function contactOrFail(ctx: ConnCtx, mail: string) {
  const k = await findContact(ctx, mail);
  if (!k) throw new StepError(`Intercom has no contact with the email ${mail}.`);
  return k;
}

export async function intercomNote(ctx: ConnCtx, c: Record<string, string>) {
  const mail = email(c.email, 'Contact email');
  const note = need(c, 'note', 'Note');
  const k = await contactOrFail(ctx, mail);
  const { base, opts } = intercom(ctx);
  const r = await call(ctx, `${base}/contacts/${encodeURIComponent(k.id)}/notes`, { ...opts, method: 'POST', json: { body: `<p>${textToHtml(note)}</p>`, admin_id: await adminId(ctx) } });
  return { noteId: r.body?.id ?? null, contactId: k.id, email: mail };
}

export async function intercomMessage(ctx: ConnCtx, c: Record<string, string>) {
  const mail = email(c.email, 'Contact email');
  const message = need(c, 'message', 'Message');
  const inapp = /in-app|inapp/i.test(c.channel ?? '');
  if (!inapp && !String(c.subject ?? '').trim()) throw new StepError('Emails need a subject. Fill in “Subject”.');
  const k = await contactOrFail(ctx, mail);
  const { base, opts } = intercom(ctx);
  const r = await call(ctx, `${base}/messages`, { ...opts, method: 'POST',
    json: { message_type: inapp ? 'inapp' : 'email', ...(inapp ? {} : { subject: c.subject.trim(), template: 'plain' }), body: textToHtml(message), from: { type: 'admin', id: Number(await adminId(ctx)) }, to: { type: k.role === 'lead' ? 'lead' : 'user', id: k.id } } });
  return { messageId: r.body?.id ?? null, channel: inapp ? 'in-app' : 'email', contactId: k.id, email: mail };
}

// ---------------------------------------------------------------- Cal.com (API v2)
export async function calcomDay(ctx: ConnCtx, c: Record<string, string>) {
  const key = secretOf(ctx, 'apiKey', 'API key');
  const { start, end, tz } = dayRange(c.day || 'Today', ctx.timezone);
  const all = await paginate<any>(async cursor => {
    const skip = Number(cursor ?? 0);
    const r = await call(ctx, 'https://api.cal.com/v2/bookings', {
      auth: () => ({ authorization: `Bearer ${key}`, 'cal-api-version': '2024-08-13' }), query: { afterStart: start.toISOString(), beforeEnd: end.toISOString(), take: 100, skip, sortStart: 'asc' },
      errorText: b => b?.error?.message ?? b?.message, mapError: s => (s === 401 ? 'Cal.com refused the API key. Update the connection in Your apps.' : undefined),
    });
    const items = Array.isArray(r.body?.data) ? r.body.data : [];
    return { items, next: r.body?.pagination?.hasNextPage && items.length ? String(skip + items.length) : undefined };
  }, 10);
  const bookings = all.filter(b => !/cancel|reject/i.test(String(b.status ?? ''))).map(b => ({
    id: b.id, uid: b.uid, title: b.title, start: b.start ?? b.startTime, end: b.end ?? b.endTime, status: b.status,
    attendees: (b.attendees ?? []).map((a: any) => ({ name: a.name, email: a.email })), attendeeNames: (b.attendees ?? []).map((a: any) => a.name).filter(Boolean).join(', '),
    location: b.location ?? null, meetingUrl: b.meetingUrl ?? null,
  }));
  return { day: c.day || 'Today', date: new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(start), timezone: tz, count: bookings.length, bookings };
}
