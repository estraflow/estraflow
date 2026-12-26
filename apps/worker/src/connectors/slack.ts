/** Slack: post a message as the EstraFlow app (bot token, scope chat:write; channels:read and groups:read to find channels by name). */
import { StepError } from '../errors.js';
import { call, paginate, type ConnCtx } from './http.js';

const API = 'https://slack.com/api';

const MESSAGES: Record<string, (ch: string) => string> = {
  not_in_channel: ch => `The EstraFlow app is not in ${ch}. In Slack, open ${ch} and type /invite @EstraFlow, then run again.`,
  channel_not_found: ch => `Slack has no channel ${ch} that EstraFlow can see. Check the name, and for a private channel invite @EstraFlow first.`,
  is_archived: ch => `${ch} is archived in Slack. Pick another channel.`,
  msg_too_long: () => 'The message is too long for Slack (40,000 characters at most).',
  no_text: () => 'The message is empty.',
  restricted_action: ch => `Slack does not allow apps to post in ${ch}. A Slack admin can change this.`,
  missing_scope: () => 'The Slack connection is missing a permission. Reconnect Slack to grant it.',
  account_inactive: () => 'The Slack app was removed from the workspace. Reconnect Slack.',
};

/** Slack answers HTTP 200 with { ok:false, error } for most problems. */
async function slack(ctx: ConnCtx, method: string, args: Record<string, unknown>, label = ''): Promise<any> {
  const get = method.endsWith('.list') || method.endsWith('.info');
  let r = await call(ctx, `${API}/${method}`, get ? { query: args as Record<string, string> } : { method: 'POST', json: args, headers: { 'content-type': 'application/json; charset=utf-8' } });
  if (r.body?.ok === false && ['invalid_auth', 'token_expired', 'token_revoked'].includes(r.body.error) && ctx.refresh) {
    await ctx.refresh(await ctx.token());
    r = await call(ctx, `${API}/${method}`, get ? { query: args as Record<string, string> } : { method: 'POST', json: args, headers: { 'content-type': 'application/json; charset=utf-8' } });
  }
  if (r.body?.ok === false) {
    const code = String(r.body.error);
    if (['invalid_auth', 'token_expired', 'token_revoked', 'not_authed'].includes(code)) throw new StepError(`Slack refused access for ${ctx.account}. Reconnect Slack in Connections.`);
    if (code === 'ratelimited') throw new Error('Slack is limiting requests right now. The step will try again.');
    if (code === 'internal_error' || code === 'fatal_error' || code === 'service_unavailable') throw new Error(`Slack had a problem (${code}). The step will try again.`);
    throw new StepError(MESSAGES[code]?.(label || 'that channel') ?? `Slack said: ${code}.`);
  }
  return r.body;
}

/** "#general" / "general" / "C0123ABC" -> channel id. */
export async function resolveChannel(ctx: ConnCtx, ref: string): Promise<{ id: string; name: string }> {
  const v = (ref || '').trim();
  if (!v) throw new StepError('Choose a Slack channel.');
  if (/^[CGD][A-Z0-9]{7,}$/.test(v)) return { id: v, name: v };
  const name = v.replace(/^#/, '').toLowerCase();
  let found: { id: string; name: string } | undefined;
  await paginate<any>(async cursor => {
    if (found) return { items: [] };
    const b = await slack(ctx, 'conversations.list', { types: 'public_channel,private_channel', exclude_archived: 'true', limit: '200', ...(cursor ? { cursor } : {}) });
    const hit = (b.channels ?? []).find((c: any) => c.name?.toLowerCase() === name || c.name_normalized?.toLowerCase() === name);
    if (hit) found = { id: hit.id, name: hit.name };
    return { items: [], next: found ? undefined : b.response_metadata?.next_cursor || undefined };
  }, 20);
  if (!found) throw new StepError(MESSAGES.channel_not_found(`#${name}`));
  return found;
}

export async function slackPost(ctx: ConnCtx, c: Record<string, string>) {
  const text = c.message ?? '';
  if (!text.trim()) throw new StepError('The message is empty.');
  const ch = await resolveChannel(ctx, c.channel);
  const label = ch.name.startsWith('C') && ch.name === ch.id ? 'that channel' : `#${ch.name}`;
  const b = await slack(ctx, 'chat.postMessage', { channel: ch.id, text, unfurl_links: false }, label);
  return { ok: true, channel: label, channelId: b.channel, ts: b.ts, text };
}
