/**
 * Connector group A: API-key fields, key checks and OAuth providers. Owned by the group-a connectors engineer.
 * Every validator makes one cheap read-only call to check the key, and turns refusals into plain-English errors.
 * Secrets are never logged or put in error messages.
 */
import type { BackendGroup, TokenField, ValidatorKit } from './types.js';
import { ConnectorAuthError } from '../oauth.js';

type Result = { ok: boolean; detail: string; account?: string };
const basic = (user: string, pass: string) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
const fail = (msg: string): never => { throw new ConnectorAuthError(msg); };
const unreachable = (name: string): Result => ({ ok: false, detail: `Saved, but ${name} could not be reached to check the key.` });

// ---------------------------------------------------------------- address helpers (same rules as the worker)

/** "yourco", "yourco.freshdesk.com" or "https://yourco.freshdesk.com/" -> "yourco.freshdesk.com". Custom domains are kept. */
export function deskHost(v: string, suffix: string): string {
  const s = String(v ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!s) return fail('Add your account address.');
  if (!/^[a-z0-9.-]+$/.test(s)) return fail(`“${v}” is not a valid address. Use something like yourco.${suffix}.`);
  return s.includes('.') ? s : `${s}.${suffix}`;
}
/** Freshsales API base: new Freshworks accounts (…myfreshworks.com/crm/sales/api) or older ones (…freshsales.io/api). */
export function freshsalesBase(v: string): string {
  const h = deskHost(v, 'myfreshworks.com');
  return h.endsWith('.freshsales.io') ? `https://${h}/api` : `https://${h}/crm/sales/api`;
}
/** Mailchimp data centre from the key suffix ("…-us21" -> "us21"). */
export function mailchimpDc(key: string): string {
  const m = String(key ?? '').trim().match(/-([a-z]+\d+)$/);
  return m ? m[1] : fail('A Mailchimp API key ends with a dash and letters and numbers, like -us21. Copy the whole key.');
}
export const LEADSQUARED_HOSTS: Record<string, string> = {
  singapore: 'api.leadsquared.com', us: 'api-us11.leadsquared.com', 'india-mumbai': 'api-in21.leadsquared.com', 'india-hyderabad': 'api-in22.leadsquared.com',
  'middle-east': 'api-me61.leadsquared.com', ireland: 'api-ir31.leadsquared.com', canada: 'api-ca12.leadsquared.com',
};
/** LeadSquared API host from a region word or a pasted host/URL. */
export function leadsquaredHost(v: string | undefined): string {
  const s = String(v ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!s) return LEADSQUARED_HOSTS.singapore;
  if (/^api(-[a-z]+\d+)?\.leadsquared\.com$/.test(s)) return s;
  const k = Object.keys(LEADSQUARED_HOSTS).find(k => k === s.replace(/\s+/g, '-') || k.startsWith(s.replace(/\s+/g, '-')));
  return k ? LEADSQUARED_HOSTS[k] : fail(`“${v}” is not a LeadSquared API host. Copy it from Settings › API and Webhooks, like api-in21.leadsquared.com.`);
}
export const ZOHO_DC: Record<string, { accounts: string; api: string }> = {
  com: { accounts: 'accounts.zoho.com', api: 'www.zohoapis.com' }, in: { accounts: 'accounts.zoho.in', api: 'www.zohoapis.in' }, eu: { accounts: 'accounts.zoho.eu', api: 'www.zohoapis.eu' },
  'com.au': { accounts: 'accounts.zoho.com.au', api: 'www.zohoapis.com.au' }, jp: { accounts: 'accounts.zoho.jp', api: 'www.zohoapis.jp' },
  ca: { accounts: 'accounts.zohocloud.ca', api: 'www.zohoapis.ca' }, sa: { accounts: 'accounts.zoho.sa', api: 'www.zohoapis.sa' }, 'com.cn': { accounts: 'accounts.zoho.com.cn', api: 'www.zohoapis.com.cn' },
};
/** Zoho data centre from "in", "India", "zoho.in", "https://bigin.zoho.in/…". Default: com (US). */
export function zohoDc(v: string | undefined): { accounts: string; api: string } {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return ZOHO_DC.com;
  const words: Record<string, string> = { india: 'in', us: 'com', usa: 'com', europe: 'eu', australia: 'com.au', japan: 'jp', canada: 'ca', saudi: 'sa', china: 'com.cn' };
  if (words[s]) return ZOHO_DC[words[s]];
  if (ZOHO_DC[s]) return ZOHO_DC[s];
  const m = s.match(/zoho(?:cloud|apis)?\.(com\.au|com\.cn|com|in|eu|jp|ca|sa)\b/);
  return m ? ZOHO_DC[m[1]] : fail(`“${v}” is not a Zoho data centre. Use in, com, eu, com.au, jp, ca or sa.`);
}
export const EXOTEL_HOSTS = ['api.exotel.com', 'api.in.exotel.com'];
export function exotelHost(v: string | undefined): string {
  const s = String(v ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^@/, '').replace(/\/.*$/, '');
  if (!s || /mumbai|india|^in$/.test(s)) return 'api.in.exotel.com';
  if (/singapore|^sg$/.test(s)) return 'api.exotel.com';
  return EXOTEL_HOSTS.includes(s) ? s : fail('Exotel region must be api.in.exotel.com (Mumbai) or api.exotel.com (Singapore).');
}
export function intercomBase(v: string | undefined): string {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s || /^(us|usa)$/.test(s)) return 'https://api.intercom.io';
  if (/^(eu|europe)$/.test(s)) return 'https://api.eu.intercom.io';
  if (/^(au|australia)$/.test(s)) return 'https://api.au.intercom.io';
  return fail('Intercom region must be US, EU or Australia.');
}
export function jotformBase(v: string | undefined): string {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s || /^(us|usa|standard|global)$/.test(s)) return 'https://api.jotform.com';
  if (/^(eu|europe)$/.test(s)) return 'https://eu-api.jotform.com';
  if (/^hipaa$/.test(s)) return 'https://hipaa-api.jotform.com';
  return fail('Jotform region must be Standard, EU or HIPAA.');
}
export const DISCORD_WEBHOOK = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/[\w-]+\/?$/;
export const TELEGRAM_TOKEN = /^\d{5,}:[\w-]{30,}$/;

// ---------------------------------------------------------------- fields

const W = 'Where do I find this? ';
export const tokenFields: Record<string, TokenField[]> = {
  telegram: [{ k: 'botToken', label: 'Bot token', required: true, secret: true, hint: W + 'In Telegram, open @BotFather, send /newbot (or /mybots to pick an existing bot) and copy the token it shows, like 123456:ABC-DEF….' }],
  discord: [{ k: 'webhookUrl', label: 'Channel webhook link', required: true, secret: true, hint: W + 'In Discord, open the channel settings › Integrations › Webhooks › New Webhook, then “Copy Webhook URL”.' }],
  twilio: [
    { k: 'accountSid', label: 'Account SID', required: true, hint: W + 'On your Twilio Console home page, under “Account Info”. It starts with AC.' },
    { k: 'authToken', label: 'Auth token', required: true, secret: true, hint: W + 'Next to the Account SID on the Twilio Console home page. Click “Show” and copy it.' },
    { k: 'fromNumber', label: 'Your Twilio phone number (for SMS)', required: true, hint: W + 'Twilio Console › Phone Numbers › Active numbers. Use the full number with +, like +1 415 555 0100.' },
    { k: 'whatsappFrom', label: 'Your WhatsApp sender number (optional)', required: false, hint: W + 'Twilio Console › Messaging › Senders › WhatsApp senders. For testing, use the sandbox number shown under “Try WhatsApp”.' },
  ],
  msg91: [{ k: 'authKey', label: 'Auth key', required: true, secret: true, hint: W + 'In MSG91, click your name (top right) › Authkey. If the key has IP security on, allow EstraFlow’s server address or turn it off.' }],
  exotel: [
    { k: 'accountSid', label: 'Account SID', required: true, hint: W + 'Exotel dashboard › Settings › API Settings.' },
    { k: 'apiKey', label: 'API key', required: true, hint: W + 'Same page: Exotel dashboard › Settings › API Settings.' },
    { k: 'apiToken', label: 'API token', required: true, secret: true, hint: W + 'Same page as the API key. Copy the token next to it.' },
    { k: 'region', label: 'Region (Mumbai or Singapore)', required: false, hint: W + 'API Settings shows a subdomain: api.in.exotel.com means Mumbai, api.exotel.com means Singapore. Leave empty for Mumbai.' },
    { k: 'senderId', label: 'Sender ID or ExoPhone', required: true, hint: W + 'Exotel dashboard › SMS › Sender IDs (approved on DLT), or your ExoPhone number.' },
    { k: 'dltEntityId', label: 'DLT entity ID (India)', required: false, hint: W + 'Your Principal Entity ID from the DLT portal where you registered your templates. Needed to text numbers in India.' },
  ],
  freshsales: [
    { k: 'domain', label: 'Your Freshsales address', required: true, hint: W + 'The address you open Freshsales at, like yourco.myfreshworks.com.' },
    { k: 'apiKey', label: 'API key', required: true, secret: true, hint: W + 'In Freshsales, click your profile picture › Settings › API Settings, and copy “Your API key”.' },
  ],
  bigin: [
    { k: 'clientId', label: 'Client ID', required: true, hint: W + 'Go to api-console.zoho.com (use api-console.zoho.in for India), add a “Self Client”, and copy its Client ID.' },
    { k: 'clientSecret', label: 'Client secret', required: true, secret: true, hint: W + 'Shown next to the Client ID of your Self Client.' },
    { k: 'refreshToken', label: 'Code (or refresh token)', required: true, secret: true, hint: W + 'In the Self Client, open “Generate Code”, paste ZohoBigin.modules.ALL,ZohoBigin.users.READ as the scope, choose 10 minutes, and copy the code. Paste it here within 10 minutes. EstraFlow swaps it for a lasting token.' },
    { k: 'dataCenter', label: 'Data centre (in, com, eu…)', required: false, hint: W + 'Look at the address you open Bigin at: bigin.zoho.in is “in”, bigin.zoho.com is “com”, bigin.zoho.eu is “eu”.' },
  ],
  apollo: [{ k: 'apiKey', label: 'API key', required: true, secret: true, hint: W + 'In Apollo: Settings › Integrations › API › Create new key. Give it access to “people/match”, or make it a master key.' }],
  leadsquared: [
    { k: 'accessKey', label: 'Access key', required: true, hint: W + 'In LeadSquared: My Account › Settings › API and Webhooks. Use an admin user’s keys.' },
    { k: 'secretKey', label: 'Secret key', required: true, secret: true, hint: W + 'Same page as the access key. Click “Show” to see it.' },
    { k: 'host', label: 'API host', required: false, hint: W + 'Shown on the same page, like api-in21.leadsquared.com. Leave empty for api.leadsquared.com.' },
  ],
  mailchimp: [{ k: 'apiKey', label: 'API key', required: true, secret: true, hint: W + 'In Mailchimp: profile icon › Profile › Extras › API keys › Create a key. It ends with something like -us21.' }],
  brevo: [
    { k: 'apiKey', label: 'API key', required: true, secret: true, hint: W + 'In Brevo: your name (top right) › SMTP & API › API keys › Generate a new API key. It starts with xkeysib-.' },
    { k: 'senderEmail', label: 'Send emails from (optional)', required: false, hint: W + 'A sender you added and verified in Brevo › Senders, Domains & Dedicated IPs. Needed for “Brevo: send email”.' },
    { k: 'senderName', label: 'Sender name (optional)', required: false, hint: 'The name people see, like “Kaveri Foods”.' },
  ],
  jotform: [
    { k: 'apiKey', label: 'API key', required: true, secret: true, hint: W + 'In Jotform: your avatar › Settings › API › Create New Key. Set its permission to “Full Access” so EstraFlow can add the webhook.' },
    { k: 'region', label: 'Region (optional: EU or HIPAA)', required: false, hint: 'Leave empty unless your Jotform address is eu.jotform.com (type EU) or hipaa.jotform.com (type HIPAA).' },
  ],
  tally: [{ k: 'signingSecret', label: 'Signing secret', required: true, secret: true, hint: W + 'In Tally, open your form › Integrations › Webhooks › Connect. Type any long secret in “Signing secret” and paste the same one here.' }],
  calcom: [
    { k: 'apiKey', label: 'API key (for listing bookings)', required: false, secret: true, hint: W + 'In Cal.com: Settings › Developer › API keys › Add. It starts with cal_.' },
    { k: 'webhookSecret', label: 'Webhook secret (for “Booking on Cal.com”)', required: false, secret: true, hint: W + 'In Cal.com: Settings › Developer › Webhooks › New. Type any long secret in “Secret” and paste the same one here.' },
  ],
  freshdesk: [
    { k: 'domain', label: 'Your Freshdesk address', required: true, hint: W + 'The address you open Freshdesk at, like yourco.freshdesk.com.' },
    { k: 'apiKey', label: 'API key', required: true, secret: true, hint: W + 'In Freshdesk, click your profile picture › Profile settings › “View API key”.' },
  ],
  zendesk: [
    { k: 'subdomain', label: 'Your Zendesk address', required: true, hint: W + 'The address you open Zendesk at, like yourco.zendesk.com.' },
    { k: 'email', label: 'Your Zendesk sign-in email', required: true, hint: 'The email of the agent or admin who made the API token.' },
    { k: 'apiToken', label: 'API token', required: true, secret: true, hint: W + 'Admin Center › Apps and integrations › APIs › Zendesk API. Turn on “Token access”, click “Add API token” and copy it.' },
  ],
  intercom: [
    { k: 'accessToken', label: 'Access token', required: true, secret: true, hint: W + 'In Intercom: Settings › Integrations › Developer Hub › New app (any name) › Authentication. Copy the access token.' },
    { k: 'region', label: 'Region (optional: EU or Australia)', required: false, hint: 'Leave empty if your Intercom data is hosted in the US.' },
  ],
};

// ---------------------------------------------------------------- key checks

export const validators: Record<string, (s: Record<string, string>, kit: ValidatorKit) => Promise<Result>> = {
  async telegram(s, { probe, check }) {
    if (!TELEGRAM_TOKEN.test(s.botToken)) fail('That does not look like a bot token. It looks like 123456789:ABCdef… Copy it again from @BotFather.');
    const r = await probe(`https://api.telegram.org/bot${s.botToken}/getMe`, {});
    if (r.status === 404) fail('Telegram does not know this bot token. Copy it again from @BotFather.');
    return check(r, 'The bot token works.', r.body?.result?.username ? '@' + r.body.result.username : undefined);
  },
  async discord(s, { probe, check }) {
    if (!DISCORD_WEBHOOK.test(s.webhookUrl)) fail('That is not a Discord webhook link. It looks like https://discord.com/api/webhooks/123…/abc…');
    const r = await probe(s.webhookUrl, {});
    if (r.status === 404 || r.status === 401) fail('This Discord webhook no longer works. It may have been deleted. Make a new one in the channel settings.');
    return check(r, 'The webhook works.', r.body?.name ? `${r.body.name} (Discord)` : undefined);
  },
  async twilio(s, { probe, check }) {
    if (!/^AC[0-9a-f]{32}$/i.test(s.accountSid)) fail('A Twilio Account SID starts with AC and has 34 characters.');
    const r = await probe(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(s.accountSid)}.json`, { headers: { authorization: basic(s.accountSid, s.authToken) } });
    if (r.status === 404) fail('Twilio did not find this Account SID. Check it on the Console home page.');
    return check(r, 'The Twilio account works.', r.body?.friendly_name);
  },
  async msg91(s, { probe }) {
    const r = await probe(`https://control.msg91.com/api/balance.php?authkey=${encodeURIComponent(s.authKey)}&type=4`, { headers: { authkey: s.authKey } });
    const err = r.body && typeof r.body === 'object' && (r.body.msgType === 'error' || r.body.type === 'error') ? String(r.body.msg ?? r.body.message ?? '') : '';
    if (r.status === 401 || r.status === 403 || /auth|invalid|ip/i.test(err)) fail('MSG91 refused this auth key. Copy it again, and check its IP security setting.');
    if (r.status === 0 || r.status >= 500) return unreachable('MSG91');
    return { ok: true, detail: 'The auth key works.' };
  },
  async exotel(s, { probe, check }) {
    const host = exotelHost(s.region);
    const r = await probe(`https://${host}/v1/Accounts/${encodeURIComponent(s.accountSid)}/Balance.json`, { headers: { authorization: basic(s.apiKey, s.apiToken) } });
    if (r.status === 404) fail(`Exotel did not find this Account SID on ${host}. Check the SID and the region.`);
    return check(r, 'The Exotel keys work.', s.senderId);
  },
  async freshsales(s, { probe, check }) {
    const r = await probe(`${freshsalesBase(s.domain)}/settings/contacts/fields`, { headers: { authorization: `Token token=${s.apiKey}` } });
    if (r.status === 404) fail('Freshsales was not found at that address. Use the address you open Freshsales at, like yourco.myfreshworks.com.');
    return check(r, 'The API key works.', deskHost(s.domain, 'myfreshworks.com'));
  },
  async bigin(s, { probe, check }) {
    const dc = zohoDc(s.dataCenter);
    const tokenUrl = `https://${dc.accounts}/oauth/v2/token`;
    const form = (p: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(p).toString() });
    // A fresh "Generate Code" code is swapped once for a lasting refresh token. The secret object is the one that gets saved,
    // so the refresh token replaces the one-time code. A pasted refresh token simply fails this swap and is used as is.
    const g = await probe(tokenUrl, form({ code: s.refreshToken, client_id: s.clientId, client_secret: s.clientSecret, grant_type: 'authorization_code' }));
    if (g.status === 0 || g.status >= 500) return unreachable('Zoho');
    if (g.body?.error === 'invalid_client') fail('Zoho did not accept the client ID or secret. Check the data centre too.');
    if (g.body?.refresh_token) s.refreshToken = String(g.body.refresh_token);
    const t = g.body?.access_token ? g : await probe(tokenUrl, form({ refresh_token: s.refreshToken, client_id: s.clientId, client_secret: s.clientSecret, grant_type: 'refresh_token' }));
    if (t.status === 0 || t.status >= 500) return unreachable('Zoho');
    if (!t.body?.access_token) fail(t.body?.error === 'invalid_client' ? 'Zoho did not accept the client ID or secret. Check the data centre too.' : 'Zoho did not accept the refresh token. Make a new one (see the hint) and check the data centre.');
    const api = String(t.body.api_domain || `https://${dc.api}`).replace(/\/+$/, '');
    const r = await probe(`${api}/bigin/v2/users?type=CurrentUser`, { headers: { authorization: `Zoho-oauthtoken ${t.body.access_token}` } });
    return check(r, 'Bigin is connected.', r.body?.users?.[0]?.email);
  },
  async apollo(s, { probe, check }) {
    const r = await probe('https://api.apollo.io/v1/auth/health', { headers: { 'x-api-key': s.apiKey, 'cache-control': 'no-cache' } });
    if (r.status === 200 && r.body && r.body.is_logged_in === false) fail('Apollo refused this API key. Copy it again from Settings › Integrations › API.');
    return check(r, 'The API key works.');
  },
  async leadsquared(s, { probe, check }) {
    const host = leadsquaredHost(s.host);
    const r = await probe(`https://${host}/v2/LeadManagement.svc/LeadsMetaData.Get`, { headers: { 'x-LSQ-AccessKey': s.accessKey, 'x-LSQ-SecretKey': s.secretKey } });
    if (r.status === 404) fail(`LeadSquared was not found at ${host}. Check the API host on Settings › API and Webhooks.`);
    return check(r, 'The keys work.', host);
  },
  async mailchimp(s, { probe, check }) {
    const dc = mailchimpDc(s.apiKey);
    const r = await probe(`https://${dc}.api.mailchimp.com/3.0/`, { headers: { authorization: basic('estraflow', s.apiKey) } });
    return check(r, 'The API key works.', r.body?.account_name);
  },
  async brevo(s, { probe, check }) {
    const r = await probe('https://api.brevo.com/v3/account', { headers: { 'api-key': s.apiKey, accept: 'application/json' } });
    return check(r, 'The API key works.', r.body?.companyName || r.body?.email);
  },
  async jotform(s, { probe, check }) {
    const r = await probe(`${jotformBase(s.region)}/user`, { headers: { APIKEY: s.apiKey } });
    if (r.body?.responseCode === 401) fail('Jotform refused this API key. Copy it again from Settings › API.');
    return check(r, 'The API key works.', r.body?.content?.username);
  },
  async tally() {
    return { ok: true, detail: 'Saved. Tally checks the signing secret on the first response.' };
  },
  async calcom(s, { probe, check }) {
    if (!s.apiKey && !s.webhookSecret) fail('Add an API key, a webhook secret, or both.');
    if (!s.apiKey) return { ok: true, detail: 'Saved. Cal.com checks the webhook secret on the first booking.' };
    const r = await probe('https://api.cal.com/v2/me', { headers: { authorization: `Bearer ${s.apiKey}` } });
    return check(r, 'The API key works.', r.body?.data?.email);
  },
  async freshdesk(s, { probe, check }) {
    const host = deskHost(s.domain, 'freshdesk.com');
    const r = await probe(`https://${host}/api/v2/agents/me`, { headers: { authorization: basic(s.apiKey, 'X') } });
    if (r.status === 404) fail(`Freshdesk was not found at ${host}. Use the address you open Freshdesk at.`);
    return check(r, 'The API key works.', r.body?.contact?.email ?? host);
  },
  async zendesk(s, { probe, check }) {
    const host = deskHost(s.subdomain, 'zendesk.com');
    const r = await probe(`https://${host}/api/v2/users/me.json`, { headers: { authorization: basic(`${s.email}/token`, s.apiToken) } });
    if (r.status === 404) fail(`Zendesk was not found at ${host}. Use the address you open Zendesk at.`);
    if (r.status === 200 && !r.body?.user?.id) fail('Zendesk did not accept this email and token. Check the email belongs to the person who made the token, and that token access is on.');
    return check(r, 'The API token works.', r.body?.user?.email);
  },
  async intercom(s, { probe, check }) {
    const r = await probe(`${intercomBase(s.region)}/me`, { headers: { authorization: `Bearer ${s.accessToken}`, 'Intercom-Version': '2.13', accept: 'application/json' } });
    return check(r, 'The access token works.', r.body?.app?.name ? `${r.body.app.name} (Intercom)` : r.body?.email);
  },
};

export const BACKEND_A: BackendGroup = { tokenFields, validators, providers: {} };
