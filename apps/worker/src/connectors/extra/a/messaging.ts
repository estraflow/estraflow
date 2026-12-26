/** Telegram, Discord, Twilio (SMS and WhatsApp), MSG91 and Exotel. */
import { StepError } from '../../../errors.js';
import { call, type ConnCtx } from '../../http.js';
import { basic, exotelHost, need, phone, secretOf } from './util.js';

// ---------------------------------------------------------------- Telegram (Bot API)
const TG = 'https://api.telegram.org';

/** "@channel", "-100123…" or "12345" */
export function telegramChat(v: string): string {
  const s = String(v ?? '').trim().replace(/^https?:\/\/t\.me\//i, '@');
  if (!s) throw new StepError('Fill in “Send to”.');
  if (/^-?\d{3,20}$/.test(s)) return s;
  if (/^@[A-Za-z][A-Za-z0-9_]{3,}$/.test(s)) return s;
  throw new StepError(`“${s}” is not a Telegram chat. Use a chat ID (a number) or a channel name that starts with @.`);
}

export async function telegramSend(ctx: ConnCtx, c: Record<string, string>) {
  const token = secretOf(ctx, 'botToken', 'bot token');
  const chat = telegramChat(c.chat);
  const text = need(c, 'message', 'Message');
  if (text.length > 4096) throw new StepError('Telegram messages can be 4,096 characters at most.');
  const html = /bold|html/i.test(c.format ?? '');
  const r = await call(ctx, `${TG}/bot${token}/sendMessage`, {
    method: 'POST', auth: 'none', json: { chat_id: chat, text, ...(html ? { parse_mode: 'HTML' } : {}), link_preview_options: { is_disabled: true } },
    errorText: b => b?.description,
    mapError: (s, b) => {
      const d = String(b?.description ?? '').toLowerCase();
      if (s === 401 || s === 404) return 'Telegram refused the bot token. Copy it again from @BotFather and update the connection in Your apps.';
      if (d.includes('chat not found')) return `Telegram could not find the chat “${c.chat}”. A person must message your bot first; for a channel or group, add your bot to it.`;
      if (d.includes('blocked by the user')) return 'This person blocked your bot, so Telegram will not deliver the message.';
      if (d.includes('not a member') || d.includes('kicked') || d.includes('not enough rights')) return 'Your bot is not allowed to post there. Add it to the group, or make it an admin of the channel.';
      if (d.includes("can't parse entities")) return 'Telegram could not read the formatting. Check that every <b>, <i> and <a> tag is closed, or choose “Plain text”.';
      return undefined;
    },
  });
  const m = r.body?.result ?? {};
  return { status: 'sent', messageId: m.message_id, chatId: m.chat?.id ?? chat, chatTitle: m.chat?.title ?? m.chat?.username ?? null, sentAt: m.date ? new Date(m.date * 1000).toISOString() : new Date().toISOString() };
}

// ---------------------------------------------------------------- Discord (channel webhook)
export async function discordPost(ctx: ConnCtx, c: Record<string, string>) {
  const url = secretOf(ctx, 'webhookUrl', 'webhook link');
  const content = need(c, 'message', 'Message');
  if (content.length > 2000) throw new StepError('Discord messages can be 2,000 characters at most.');
  const u = new URL(url); u.searchParams.set('wait', 'true');
  const r = await call(ctx, u.toString(), {
    method: 'POST', auth: 'none', json: { content, ...(c.username?.trim() ? { username: c.username.trim().slice(0, 80) } : {}), allowed_mentions: { parse: [] } },
    errorText: b => b?.message,
    mapError: s => (s === 401 || s === 404 ? 'This Discord webhook no longer works (it may have been deleted). Make a new one and update the connection in Your apps.' : undefined),
  });
  return { status: 'posted', messageId: r.body?.id ?? null, channelId: r.body?.channel_id ?? null, postedAt: r.body?.timestamp ?? new Date().toISOString() };
}

// ---------------------------------------------------------------- Twilio (Messages API)
const TWILIO_ERRORS: Record<number, string> = {
  20003: 'Twilio refused the Account SID or auth token. Update the connection in Your apps.',
  21211: 'Twilio says the “To” number is not valid. Use the full number with country code.',
  21408: 'Your Twilio account is not allowed to text this country. Turn it on in Twilio › Messaging › Settings › Geo permissions.',
  21606: 'The “From” number cannot send this kind of message. Check the number in the connection.',
  21608: 'Twilio trial accounts can only text numbers you verified. Verify the number in Twilio, or upgrade the account.',
  21610: 'This person replied STOP, so Twilio will not message them.',
  21612: 'Twilio cannot send between these two numbers.',
  21614: 'The “To” number cannot receive text messages (it may be a landline).',
  63007: 'Twilio does not know your WhatsApp sender. Check the WhatsApp sender number in the connection.',
  63015: 'This number has not joined your Twilio WhatsApp sandbox. They must first send the join code to the sandbox number.',
  63016: 'WhatsApp only allows free-form messages within 24 hours of the customer’s last message. Use an approved template instead.',
};

async function twilioSend(ctx: ConnCtx, to: string, from: string, body: string) {
  const sid = secretOf(ctx, 'accountSid', 'Account SID'), tok = secretOf(ctx, 'authToken', 'auth token');
  const form = new URLSearchParams({ To: to, From: from, Body: body });
  const r = await call(ctx, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST', auth: () => ({ authorization: basic(sid, tok) }), headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(),
    errorText: b => b?.message, mapError: (_s, b) => TWILIO_ERRORS[Number(b?.code)],
  });
  return { status: r.body?.status ?? 'queued', messageSid: r.body?.sid, to: r.body?.to ?? to, from: r.body?.from ?? from };
}
export async function twilioSms(ctx: ConnCtx, c: Record<string, string>) {
  const to = '+' + phone(need(c, 'to', 'To'));
  const msg = need(c, 'message', 'Message');
  if (msg.length > 1600) throw new StepError('Text messages can be 1,600 characters at most.');
  return twilioSend(ctx, to, '+' + phone(secretOf(ctx, 'fromNumber', 'Twilio phone number')), msg);
}
export async function twilioWhatsapp(ctx: ConnCtx, c: Record<string, string>) {
  const to = 'whatsapp:+' + phone(need(c, 'to', 'To'));
  const msg = need(c, 'message', 'Message');
  if (msg.length > 1600) throw new StepError('WhatsApp messages through Twilio can be 1,600 characters at most.');
  const from = String(ctx.secret?.whatsappFrom ?? '').trim();
  if (!from) throw new StepError('Add your WhatsApp sender number to the Twilio connection in Your apps.');
  return twilioSend(ctx, to, 'whatsapp:+' + phone(from.replace(/^whatsapp:/i, '')), msg);
}

// ---------------------------------------------------------------- MSG91 (Flow API v5)
export async function msg91Sms(ctx: ConnCtx, c: Record<string, string>) {
  const key = secretOf(ctx, 'authKey', 'auth key');
  const mobiles = phone(need(c, 'to', 'To'));
  const templateId = need(c, 'templateId', 'Template ID');
  let values: Record<string, unknown> = {};
  const raw = String(c.values ?? '').trim();
  if (raw) {
    try { values = JSON.parse(raw); } catch { throw new StepError('“Template values” must be JSON like {"var1": "Priya"}.'); }
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new StepError('“Template values” must be JSON like {"var1": "Priya"}.');
  }
  const recipient: Record<string, string> = { mobiles };
  for (const [k, v] of Object.entries(values)) if (k !== 'mobiles') recipient[k] = String(v ?? '');
  const r = await call(ctx, 'https://control.msg91.com/api/v5/flow', {
    method: 'POST', auth: () => ({ authkey: key }), json: { template_id: templateId, short_url: '0', recipients: [recipient] },
    errorText: b => b?.message, mapError: s => (s === 401 ? 'MSG91 refused the auth key. Check it, and its IP security setting, in Your apps.' : undefined),
  });
  if (r.body?.type === 'error') {
    const m = String(r.body?.message ?? '');
    if (/auth|ip/i.test(m)) throw new StepError('MSG91 refused the auth key. Check it, and its IP security setting, in Your apps.');
    if (/template/i.test(m)) throw new StepError(`MSG91 could not use template “${templateId}”. Check the ID and that it is approved. MSG91 said: ${m}`);
    throw new StepError(`MSG91 did not send the SMS. MSG91 said: ${m || 'unknown error'}`);
  }
  return { status: 'sent', requestId: r.body?.message ?? null, to: '+' + mobiles, templateId };
}

// ---------------------------------------------------------------- Exotel (SMS v1)
export async function exotelSms(ctx: ConnCtx, c: Record<string, string>) {
  const sid = secretOf(ctx, 'accountSid', 'Account SID'), key = secretOf(ctx, 'apiKey', 'API key'), tok = secretOf(ctx, 'apiToken', 'API token');
  const from = secretOf(ctx, 'senderId', 'sender ID');
  const to = '+' + phone(need(c, 'to', 'To'));
  const body = need(c, 'message', 'Message');
  const entity = String(ctx.secret?.dltEntityId ?? '').trim(), template = String(c.templateId ?? '').trim();
  if (to.startsWith('+91') && !entity) throw new StepError('Texting numbers in India needs your DLT entity ID. Add it to the Exotel connection in Your apps.');
  const form = new URLSearchParams({ From: from, To: to, Body: body });
  if (entity) form.set('DltEntityId', entity);
  if (template) form.set('DltTemplateId', template);
  const host = exotelHost(ctx.secret?.region);
  const r = await call(ctx, `https://${host}/v1/Accounts/${encodeURIComponent(sid)}/Sms/send.json`, {
    method: 'POST', auth: () => ({ authorization: basic(key, tok) }), headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(),
    errorText: b => b?.RestException?.Message ?? b?.message,
    mapError: s => (s === 401 ? 'Exotel refused the API key or token. Update the connection in Your apps.' : undefined),
  });
  const m = r.body?.SMSMessage ?? {};
  return { status: m.Status ?? 'queued', smsSid: m.Sid ?? null, to: m.To ?? to, from: m.From ?? from };
}
