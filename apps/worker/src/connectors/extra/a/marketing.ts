/** Mailchimp (Marketing API 3.0) and Brevo (API v3). */
import { createHash } from 'node:crypto';
import { StepError } from '../../../errors.js';
import { call, paginate, type ConnCtx } from '../../http.js';
import { basic, compact, email, mailchimpDc, need, secretOf, splitTags, textToHtml } from './util.js';

// ---------------------------------------------------------------- Mailchimp
const mcErrorText = (b: any) => b?.detail ?? b?.title;
const mcAuth = (key: string) => () => ({ authorization: basic('estraflow', key) });
export const subscriberHash = (mail: string) => createHash('md5').update(mail.trim().toLowerCase()).digest('hex');

/** Audience ID (10 hex-ish chars) or audience name -> {id, name}. */
async function audience(ctx: ConnCtx, api: string, key: string, ref: string): Promise<{ id: string; name: string }> {
  const v = ref.trim();
  const lists = await paginate<{ id: string; name: string }>(async cursor => {
    const offset = Number(cursor ?? 0);
    const r = await call(ctx, `${api}/lists`, { auth: mcAuth(key), errorText: mcErrorText, query: { count: 100, offset, fields: 'lists.id,lists.name,total_items' } });
    const items = r.body?.lists ?? [];
    return { items, next: offset + items.length < Number(r.body?.total_items ?? 0) && items.length ? String(offset + items.length) : undefined };
  }, 10);
  const hit = lists.find(l => l.id === v) ?? lists.find(l => l.name.toLowerCase() === v.toLowerCase());
  if (!hit) throw new StepError(`Mailchimp has no audience called “${v}”.${lists.length ? ` Audiences: ${lists.slice(0, 5).map(l => l.name).join(', ')}.` : ''}`);
  return hit;
}
const mcMap = (mail: string) => (_s: number, b: any) => {
  const t = String(b?.title ?? '');
  if (/compliance state|forgotten/i.test(t)) return `${mail} unsubscribed or asked to be removed, so Mailchimp does not allow adding them back automatically. They can sign up again through your Mailchimp form.`;
  if (_s === 401) return 'Mailchimp refused the API key. Update the connection in Your apps.';
  return undefined;
};

export async function mailchimpSubscribe(ctx: ConnCtx, c: Record<string, string>) {
  const key = secretOf(ctx, 'apiKey', 'API key');
  const api = `https://${mailchimpDc(key)}.api.mailchimp.com/3.0`;
  const mail = email(c.email);
  const aud = await audience(ctx, api, key, need(c, 'audience', 'Audience'));
  const h = subscriberHash(mail);
  const merge = compact({ FNAME: c.firstName?.trim(), LNAME: c.lastName?.trim() });
  const r = await call(ctx, `${api}/lists/${aud.id}/members/${h}`, {
    method: 'PUT', auth: mcAuth(key), errorText: mcErrorText, mapError: mcMap(mail),
    json: { email_address: mail, status_if_new: /pending/i.test(c.status ?? '') ? 'pending' : 'subscribed', ...(Object.keys(merge).length ? { merge_fields: merge } : {}) },
  });
  const tags = splitTags(c.tags);
  if (tags.length) await call(ctx, `${api}/lists/${aud.id}/members/${h}/tags`, { method: 'POST', auth: mcAuth(key), errorText: mcErrorText, json: { tags: tags.map(name => ({ name, status: 'active' })) } });
  return { subscriberId: r.body?.id ?? h, email: mail, status: r.body?.status ?? null, audience: aud.name, audienceId: aud.id, tags };
}

export async function mailchimpTag(ctx: ConnCtx, c: Record<string, string>) {
  const key = secretOf(ctx, 'apiKey', 'API key');
  const api = `https://${mailchimpDc(key)}.api.mailchimp.com/3.0`;
  const mail = email(c.email);
  const tags = splitTags(c.tags);
  if (!tags.length) throw new StepError('Fill in “Tags”.');
  const aud = await audience(ctx, api, key, need(c, 'audience', 'Audience'));
  const remove = /remove/i.test(c.action ?? '');
  await call(ctx, `${api}/lists/${aud.id}/members/${subscriberHash(mail)}/tags`, {
    method: 'POST', auth: mcAuth(key), errorText: mcErrorText,
    mapError: s => (s === 404 ? `${mail} is not in the “${aud.name}” audience. Add them first with “Mailchimp: add or update subscriber”.` : mcMap(mail)(s, null)),
    json: { tags: tags.map(name => ({ name, status: remove ? 'inactive' : 'active' })) },
  });
  return { email: mail, audience: aud.name, tags, action: remove ? 'removed' : 'added' };
}

// ---------------------------------------------------------------- Brevo
const BREVO = 'https://api.brevo.com/v3';
const brevoAuth = (key: string) => () => ({ 'api-key': key });
const brevoMap = (s: number, b: any) => {
  if (s === 401) return 'Brevo refused the API key. Update the connection in Your apps.';
  if (b?.code === 'unauthorized' && /ip/i.test(String(b?.message))) return 'Brevo blocked this request because of its IP address list. In Brevo › Security › Authorised IPs, allow EstraFlow’s server or turn the check off.';
  return undefined;
};

export async function brevoContact(ctx: ConnCtx, c: Record<string, string>) {
  const key = secretOf(ctx, 'apiKey', 'API key');
  const mail = email(c.email);
  const listId = Number(need(c, 'listId', 'List ID'));
  if (!Number.isInteger(listId) || listId <= 0) throw new StepError('“List ID” is a number. Find it in Brevo › Contacts › Lists.');
  const attributes = compact({ FIRSTNAME: c.firstName?.trim(), LASTNAME: c.lastName?.trim() });
  const r = await call(ctx, `${BREVO}/contacts`, {
    method: 'POST', auth: brevoAuth(key), errorText: b => b?.message,
    mapError: (s, b) => brevoMap(s, b) ?? (s === 404 || /list/i.test(String(b?.message)) && s === 400 ? `Brevo has no list with ID ${listId}.` : undefined),
    json: { email: mail, listIds: [listId], updateEnabled: true, ...(Object.keys(attributes).length ? { attributes } : {}) },
  });
  return { contactId: r.body?.id ?? null, created: r.status === 201, email: mail, listId };
}

export async function brevoEmail(ctx: ConnCtx, c: Record<string, string>) {
  const key = secretOf(ctx, 'apiKey', 'API key');
  const to = email(c.to, 'To');
  const subject = need(c, 'subject', 'Subject'), body = need(c, 'body', 'Message');
  const from = String(c.from ?? '').trim() || String(ctx.secret?.senderEmail ?? '').trim();
  if (!from) throw new StepError('Choose who the email is from: fill in “From”, or add a sender email to the Brevo connection in Your apps.');
  const sender = compact({ email: email(from, 'From'), name: String(ctx.secret?.senderName ?? '').trim() });
  const r = await call(ctx, `${BREVO}/smtp/email`, {
    method: 'POST', auth: brevoAuth(key), errorText: b => b?.message,
    mapError: (s, b) => brevoMap(s, b) ?? (/sender/i.test(String(b?.message)) ? `Brevo does not know the sender ${sender.email}. Add and verify it in Brevo › Senders, Domains & Dedicated IPs.` : undefined),
    json: { sender, to: [compact({ email: to, name: c.toName?.trim() })], subject, textContent: body, htmlContent: `<p>${textToHtml(body)}</p>` },
  });
  return { status: 'sent', messageId: r.body?.messageId ?? null, to, from: sender.email };
}
