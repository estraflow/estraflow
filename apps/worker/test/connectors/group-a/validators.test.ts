/** Group A key checks, through the real validateToken (one cheap call per app; 401/403 -> plain errors). Uses the built backend. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FetchMock } from '../helpers.js';
import { validateToken, TOKEN_FIELDS, ConnectorAuthError } from '@estraflow/backend';
import { CONNECTORS } from '@estraflow/core';

let m: FetchMock;
afterEach(() => m?.restore());
const mock = () => { m?.restore(); return (m = new FetchMock().install()); };
const refused = (re: RegExp) => (e: any) => e instanceof ConnectorAuthError && re.test(e.message);
const b64 = (s: string) => Buffer.from(s).toString('base64');
const APPS = ['telegram', 'discord', 'twilio', 'msg91', 'exotel', 'freshsales', 'bigin', 'apollo', 'leadsquared', 'mailchimp', 'brevo', 'jotform', 'tally', 'calcom', 'freshdesk', 'zendesk', 'intercom'];

test('every group-A app is a token connector with friendly fields, hints and secret flags', () => {
  for (const a of APPS) {
    assert.equal(CONNECTORS[a]?.auth, 'token', a);
    const f = TOKEN_FIELDS[a]; assert.ok(f?.length, `fields for ${a}`);
    for (const x of f) { assert.ok(x.label && !/_/.test(x.label), `${a}.${x.k} label`); assert.ok(x.hint, `${a}.${x.k} hint`); }
    assert.ok(f.some(x => x.secret), `${a} marks its secret`);
  }
});

test('telegram: getMe, account is the bot username; bad format and refused token are plain errors', async () => {
  const tok = '123456789:AAFakeTokenForTestsOnly_abcdefghijk';
  mock().on('GET', /api\.telegram\.org\/bot.+\/getMe/, { body: { ok: true, result: { username: 'kaveri_bot' } } }, 1).on('GET', /telegram/, { status: 401, body: { ok: false } });
  assert.deepEqual(await validateToken('telegram', { botToken: tok }), { ok: true, detail: 'The bot token works.', account: '@kaveri_bot' });
  await assert.rejects(validateToken('telegram', { botToken: 'nope' }), refused(/does not look like a bot token/));
  await assert.rejects(validateToken('telegram', { botToken: tok }), refused(/refused this key/));
});
test('discord: link format, GET the webhook, deleted webhook', async () => {
  const url = 'https://discord.com/api/webhooks/1180000000000000001/fAkEtOkEn';
  mock().on('GET', /discord\.com\/api\/webhooks/, { body: { name: 'Sales bot', channel_id: '1' } }, 1).on('GET', /discord/, { status: 404, body: { code: 10015 } });
  assert.equal((await validateToken('discord', { webhookUrl: url })).account, 'Sales bot (Discord)');
  await assert.rejects(validateToken('discord', { webhookUrl: 'https://example.com/hook' }), refused(/not a Discord webhook link/));
  await assert.rejects(validateToken('discord', { webhookUrl: url }), refused(/no longer works/));
});
test('twilio: account fetch with Basic SID:token', async () => {
  const sid = 'AC' + 'b'.repeat(32);
  mock().on('GET', /api\.twilio\.com\/2010-04-01\/Accounts\/AC.+\.json/, { body: { friendly_name: 'Kaveri Foods' } }, 1).on('GET', /twilio/, { status: 401, body: { code: 20003 } });
  assert.equal((await validateToken('twilio', { accountSid: sid, authToken: 't', fromNumber: '+14155550100' })).account, 'Kaveri Foods');
  assert.equal(m.last().headers.authorization, 'Basic ' + b64(`${sid}:t`));
  await assert.rejects(validateToken('twilio', { accountSid: sid, authToken: 'bad', fromNumber: '+1' }), refused(/refused this key/));
  await assert.rejects(validateToken('twilio', { accountSid: 'XY1', authToken: 't', fromNumber: '+1' }), refused(/starts with AC/));
});
test('msg91: balance call; auth failure in the body is refused', async () => {
  mock().on('GET', /control\.msg91\.com\/api\/balance\.php/, { body: 1250 }, 1).on('GET', /msg91/, { body: { msg: 'Authentication failure', msgType: 'error' } });
  assert.equal((await validateToken('msg91', { authKey: 'k' })).ok, true);
  assert.equal(m.last().headers.authkey, 'k');
  await assert.rejects(validateToken('msg91', { authKey: 'bad' }), refused(/refused this auth key/));
});
test('exotel: Balance.json on the right region; unknown region refused', async () => {
  mock().on('GET', /api\.exotel\.com\/v1\/Accounts\/acme1\/Balance\.json/, { body: { Account: { AccountSid: 'acme1' } } });
  assert.equal((await validateToken('exotel', { accountSid: 'acme1', apiKey: 'k', apiToken: 't', region: 'Singapore', senderId: 'ACME' })).ok, true);
  assert.equal(m.last().headers.authorization, 'Basic ' + b64('k:t'));
  await assert.rejects(validateToken('exotel', { accountSid: 'a', apiKey: 'k', apiToken: 't', region: 'mars', senderId: 'X' }), refused(/Mumbai/));
});
test('freshsales, freshdesk, zendesk: address forms and auth headers', async () => {
  mock().on('GET', /yourco\.myfreshworks\.com\/crm\/sales\/api\/settings\/contacts\/fields/, { body: { fields: [] } })
    .on('GET', /yourco\.freshdesk\.com\/api\/v2\/agents\/me/, { body: { contact: { email: 'agent@yourco.example' } } })
    .on('GET', /yourco\.zendesk\.com\/api\/v2\/users\/me\.json/, r => (r.headers.authorization === 'Basic ' + b64('a@yourco.example/token:good') ? { body: { user: { id: 7, email: 'a@yourco.example' } } } : { body: { user: { id: null } } }));
  assert.equal((await validateToken('freshsales', { domain: 'https://yourco.myfreshworks.com/crm/sales', apiKey: 'k' })).ok, true);
  assert.equal(m.last().headers.authorization, 'Token token=k');
  assert.equal((await validateToken('freshdesk', { domain: 'yourco', apiKey: 'fk' })).account, 'agent@yourco.example');
  assert.equal(m.last().headers.authorization, 'Basic ' + b64('fk:X'));
  assert.equal((await validateToken('zendesk', { subdomain: 'yourco.zendesk.com', email: 'a@yourco.example', apiToken: 'good' })).account, 'a@yourco.example');
  await assert.rejects(validateToken('zendesk', { subdomain: 'yourco', email: 'a@yourco.example', apiToken: 'bad' }), refused(/did not accept this email and token/));
  await assert.rejects(validateToken('freshdesk', { domain: 'bad domain!', apiKey: 'k' }), refused(/not a valid address/));
});
test('bigin: swaps a one-time code for a refresh token and stores it; falls back to a pasted refresh token', async () => {
  mock().on('POST', u => u.host === 'accounts.zoho.in' && u.pathname === '/oauth/v2/token', r => {
    const p = new URLSearchParams(r.rawBody);
    if (p.get('grant_type') === 'authorization_code') return p.get('code') === '1000.code' ? { body: { access_token: 'a1', refresh_token: '1000.lasting', api_domain: 'https://www.zohoapis.in' } } : { body: { error: 'invalid_code' } };
    return p.get('refresh_token') === '1000.lasting' ? { body: { access_token: 'a2', api_domain: 'https://www.zohoapis.in' } } : { body: { error: 'invalid_code' } };
  }).on('GET', /www\.zohoapis\.in\/bigin\/v2\/users/, { body: { users: [{ email: 'owner@kaverifoods.example' }] } });
  const s = { clientId: '1000.C', clientSecret: 's', refreshToken: '1000.code', dataCenter: 'India' };
  assert.equal((await validateToken('bigin', s)).account, 'owner@kaverifoods.example');
  assert.equal(s.refreshToken, '1000.lasting', 'the saved secret holds the lasting token, not the one-time code');
  assert.equal(m.last().headers.authorization, 'Zoho-oauthtoken a1');
  assert.equal((await validateToken('bigin', { ...s })).ok, true);
  await assert.rejects(validateToken('bigin', { ...s, refreshToken: 'expired' }), refused(/did not accept the refresh token/));
  await assert.rejects(validateToken('bigin', { ...s, dataCenter: 'moon' }), refused(/not a Zoho data centre/));
});
test('apollo, mailchimp, brevo, intercom, leadsquared, jotform, calcom, tally', async () => {
  mock().on('GET', /api\.apollo\.io\/v1\/auth\/health/, r => ({ body: { is_logged_in: r.headers['x-api-key'] === 'good' } }))
    .on('GET', /us21\.api\.mailchimp\.com\/3\.0\/$/, { body: { account_name: 'Kaveri Foods' } })
    .on('GET', /api\.brevo\.com\/v3\/account/, r => (r.headers['api-key'] === 'good' ? { body: { companyName: 'Saffron Labs' } } : { status: 401, body: { code: 'unauthorized' } }))
    .on('GET', /api\.au\.intercom\.io\/me/, { body: { email: 'x@example.com', app: { name: 'Lotus Retail' } } })
    .on('GET', /api-in22\.leadsquared\.com\/v2\/LeadManagement\.svc\/LeadsMetaData\.Get/, { body: [] })
    .on('GET', /eu-api\.jotform\.com\/user/, r => (r.headers.apikey === 'good' ? { body: { responseCode: 200, content: { username: 'kaveri' } } } : { body: { responseCode: 401, message: 'You\'re not authorized' } }))
    .on('GET', /api\.cal\.com\/v2\/me/, { body: { status: 'success', data: { email: 'asha@example.com' } } });
  assert.equal((await validateToken('apollo', { apiKey: 'good' })).ok, true);
  await assert.rejects(validateToken('apollo', { apiKey: 'bad' }), refused(/Apollo refused this API key/));
  assert.equal((await validateToken('mailchimp', { apiKey: 'abc-us21' })).account, 'Kaveri Foods');
  await assert.rejects(validateToken('mailchimp', { apiKey: 'abc' }), refused(/ends with a dash/));
  assert.equal((await validateToken('brevo', { apiKey: 'good' })).account, 'Saffron Labs');
  await assert.rejects(validateToken('brevo', { apiKey: 'bad' }), refused(/refused this key/));
  assert.equal((await validateToken('intercom', { accessToken: 't', region: 'Australia' })).account, 'Lotus Retail (Intercom)');
  assert.equal(m.last().headers['intercom-version'], '2.13');
  assert.equal((await validateToken('leadsquared', { accessKey: 'a', secretKey: 's', host: 'india hyderabad' })).account, 'api-in22.leadsquared.com');
  assert.equal(m.last().headers['x-lsq-accesskey'], 'a');
  assert.equal((await validateToken('jotform', { apiKey: 'good', region: 'EU' })).account, 'kaveri');
  await assert.rejects(validateToken('jotform', { apiKey: 'bad', region: 'EU' }), refused(/Jotform refused/));
  assert.equal((await validateToken('calcom', { apiKey: 'cal_x' })).account, 'asha@example.com');
  assert.match((await validateToken('calcom', { webhookSecret: 'w' })).detail, /first booking/);
  await assert.rejects(validateToken('calcom', {}), refused(/API key, a webhook secret, or both/));
  assert.match((await validateToken('tally', { signingSecret: 's' })).detail, /first response/);
});
test('an app that cannot be reached is saved but not marked checked', async () => {
  mock().on('GET', /api\.brevo\.com/, { status: 503, body: {} });
  assert.deepEqual(await validateToken('brevo', { apiKey: 'k' }), { ok: false, detail: 'Saved, but Brevo could not be reached to check the key.' });
});
