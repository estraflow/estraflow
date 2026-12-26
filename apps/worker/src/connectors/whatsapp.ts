/** WhatsApp Cloud API: send a text message from the business phone number (API-key app: phoneNumberId + accessToken). */
import { StepError } from '../errors.js';
import { call, type ConnCtx } from './http.js';

const API = 'https://graph.facebook.com/v21.0';

/** Digits with country code, as the Cloud API expects. */
export function phone(v: string): string {
  const d = String(v ?? '').replace(/[^\d]/g, '').replace(/^00/, '');
  if (d.length < 10 || d.length > 15) throw new StepError(`“${v}” is not a phone number. Use the full number with country code, like +91 98765 43210.`);
  if (d.length === 10 && !String(v).trim().startsWith('+')) throw new StepError(`Add the country code to “${v}”, like +91.`);
  return d;
}

const META_ERRORS: Record<number, string> = {
  131047: 'WhatsApp only allows free-form messages within 24 hours of the customer\'s last message. Send an approved template instead.',
  131026: 'This number cannot receive WhatsApp messages (it may not use WhatsApp).',
  131030: 'This number is not on the allowed list of your test business account. Add it in Meta for Developers, or use a live number.',
  131031: 'Your WhatsApp Business account is locked. Check Meta Business Suite.',
  190: 'The WhatsApp access token is no longer valid. Create a new system user token and update the connection.',
  100: 'WhatsApp rejected the request. Check the phone number ID in the connection.',
};

export async function whatsappSend(ctx: ConnCtx, c: Record<string, string>) {
  const to = phone(c.to);
  const text = c.message ?? '';
  if (!text.trim()) throw new StepError('The message is empty.');
  if (text.length > 4096) throw new StepError('WhatsApp messages can be 4,096 characters at most.');
  const id = String(ctx.secret.phoneNumberId ?? '');
  if (!id) throw new StepError('The WhatsApp connection has no phone number ID. Update it in Connections.');
  const r = await call(ctx, `${API}/${encodeURIComponent(id)}/messages`, {
    method: 'POST', json: { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: text } },
    errorText: b => b?.error?.error_data?.details || b?.error?.message,
    mapError: (_s, b) => { const code = b?.error?.code; return code && META_ERRORS[code] ? META_ERRORS[code] : undefined; },
  });
  return { status: 'sent', to: `+${to}`, messageId: r.body.messages?.[0]?.id, waId: r.body.contacts?.[0]?.wa_id };
}
