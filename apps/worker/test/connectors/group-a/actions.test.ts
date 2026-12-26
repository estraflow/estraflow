/** Group A connector actions against a mocked fetch: request URL, method, headers, body shape and plain-English errors. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { FetchMock, fakeCtx } from '../helpers.js';
import { StepError } from '../../../src/errors.js';
import { telegramSend, telegramChat, discordPost, twilioSms, twilioWhatsapp, msg91Sms, exotelSms } from '../../../src/connectors/extra/a/messaging.js';
import { freshsalesContact, biginContact, biginDeal, apolloPerson, leadsquaredLead } from '../../../src/connectors/extra/a/crm.js';
import { mailchimpSubscribe, mailchimpTag, brevoContact, brevoEmail, subscriberHash } from '../../../src/connectors/extra/a/marketing.js';
import { freshdeskTicket, freshdeskNote, zendeskTicket, zendeskComment, intercomFind, intercomNote, intercomMessage, calcomDay } from '../../../src/connectors/extra/a/support.js';
import { WORKER_A } from '../../../src/connectors/extra/group-a.js';
import { STEPS } from '@estraflow/core';

let m: FetchMock;
afterEach(() => m?.restore());
const mock = () => { m?.restore(); return (m = new FetchMock().install()); };
const ctx = (app: string, name: string, secret: Record<string, string>) => fakeCtx({ app, name, secret, account: `${name} test`, connectionId: `conn_${app}_${Math.random()}` });
const step = (re: RegExp) => (e: any) => e instanceof StepError && re.test(e.message);
const b64 = (s: string) => Buffer.from(s).toString('base64');
const TG_TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijk';

// ---------------------------------------------------------------- catalogue
test('every group-A action has a real implementation and a demo output', () => {
  for (const [t, def] of Object.entries(STEPS)) {
    if (!def.conn || def.trigger) continue;
    if (!(t in WORKER_A.implementations) && !['telegram', 'discord', 'twilio', 'msg91', 'exotel', 'freshsales', 'bigin', 'apollo', 'leadsquared', 'mailchimp', 'brevo', 'calcom', 'freshdesk', 'zendesk', 'intercom'].includes(def.conn)) continue;
    assert.ok(WORKER_A.implementations[t], `implementation for ${t}`);
    const out = WORKER_A.demo[t]?.(Object.fromEntries(def.fields.map(f => [f.k, f.d ?? ''])));
    assert.ok(out && typeof out === 'object', `demo for ${t}`);
  }
});

// ---------------------------------------------------------------- Telegram
test('telegram.send: posts to sendMessage with chat id and HTML mode; token only in the path', async () => {
  mock().on('POST', /api\.telegram\.org\/bot.+\/sendMessage$/, { body: { ok: true, result: { message_id: 77, date: 1766000000, chat: { id: -1001, title: 'Shop orders' } } } });
  const out: any = await telegramSend(ctx('telegram', 'Telegram', { botToken: TG_TOKEN }), { chat: '@shop_orders', message: '<b>New order</b>', format: 'Bold, italics and links' });
  const r = m.last();
  assert.equal(r.url.pathname, `/bot${TG_TOKEN}/sendMessage`);
  assert.equal(r.headers.authorization, undefined);
  assert.deepEqual({ chat_id: r.body.chat_id, text: r.body.text, parse_mode: r.body.parse_mode }, { chat_id: '@shop_orders', text: '<b>New order</b>', parse_mode: 'HTML' });
  assert.equal(out.messageId, 77); assert.equal(out.chatTitle, 'Shop orders');
});
test('telegram.send: plain errors for unknown chat, blocked bot and bad token; never leaks the token', async () => {
  mock().on('POST', /sendMessage/, { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } }, 1)
    .on('POST', /sendMessage/, { status: 403, body: { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } }, 1)
    .on('POST', /sendMessage/, { status: 401, body: { ok: false, error_code: 401, description: 'Unauthorized' } }, 1);
  const c = ctx('telegram', 'Telegram', { botToken: TG_TOKEN });
  await assert.rejects(telegramSend(c, { chat: '12345', message: 'hi' }), step(/must message your bot first/));
  await assert.rejects(telegramSend(c, { chat: '12345', message: 'hi' }), step(/blocked your bot/));
  await assert.rejects(telegramSend(c, { chat: '12345', message: 'hi' }), (e: any) => e instanceof StepError && /refused the bot token/.test(e.message) && !e.message.includes(TG_TOKEN));
  assert.throws(() => telegramChat('not a chat!'), step(/not a Telegram chat/));
  assert.equal(telegramChat('https://t.me/shop_orders'), '@shop_orders');
});

// ---------------------------------------------------------------- Discord
test('discord.post: posts to the webhook with wait=true and no pings; 404 says the webhook is gone', async () => {
  const url = 'https://discord.com/api/webhooks/1180000000000000001/fAkEtOkEn';
  mock().on('POST', /discord\.com\/api\/webhooks/, { body: { id: '99', channel_id: '1180', timestamp: '2026-12-26T10:00:00Z' } }, 1)
    .on('POST', /discord\.com/, { status: 404, body: { message: 'Unknown Webhook', code: 10015 } });
  const out: any = await discordPost(ctx('discord', 'Discord', { webhookUrl: url }), { message: 'Deal won: Kaveri Foods', username: 'EstraFlow' });
  const r = m.last();
  assert.equal(r.url.searchParams.get('wait'), 'true');
  assert.deepEqual(r.body, { content: 'Deal won: Kaveri Foods', username: 'EstraFlow', allowed_mentions: { parse: [] } });
  assert.equal(out.messageId, '99');
  await assert.rejects(discordPost(ctx('discord', 'Discord', { webhookUrl: url }), { message: 'x' }), step(/no longer works/));
  await assert.rejects(discordPost(ctx('discord', 'Discord', { webhookUrl: url }), { message: 'x'.repeat(2001) }), step(/2,000/));
});

// ---------------------------------------------------------------- Twilio
const TW = { accountSid: 'AC' + 'a'.repeat(32), authToken: 'tw-secret', fromNumber: '+1 415 555 0100', whatsappFrom: '+14155238886' };
test('twilio.sms: form-encoded To/From/Body with Basic auth', async () => {
  mock().on('POST', /api\.twilio\.com/, { status: 201, body: { sid: 'SM1', status: 'queued', to: '+919876543210', from: '+14155550100' } });
  const out: any = await twilioSms(ctx('twilio', 'Twilio', TW), { to: '+91 98765 43210', message: 'Table confirmed' });
  const r = m.last();
  assert.equal(r.url.pathname, `/2010-04-01/Accounts/${TW.accountSid}/Messages.json`);
  assert.equal(r.headers.authorization, 'Basic ' + b64(`${TW.accountSid}:tw-secret`));
  assert.equal(r.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(r.rawBody)), { To: '+919876543210', From: '+14155550100', Body: 'Table confirmed' });
  assert.equal(out.messageSid, 'SM1');
});
test('twilio.whatsapp: whatsapp: prefixes; error codes become plain English', async () => {
  mock().on('POST', /api\.twilio\.com/, { status: 201, body: { sid: 'SM2', status: 'queued' } }, 1)
    .on('POST', /api\.twilio\.com/, { status: 400, body: { code: 21608, message: 'unverified', status: 400 } }, 1);
  await twilioWhatsapp(ctx('twilio', 'Twilio', TW), { to: '+919876543210', message: 'Hi' });
  const f = Object.fromEntries(new URLSearchParams(m.last().rawBody));
  assert.equal(f.To, 'whatsapp:+919876543210'); assert.equal(f.From, 'whatsapp:+14155238886');
  await assert.rejects(twilioSms(ctx('twilio', 'Twilio', TW), { to: '+919876543210', message: 'Hi' }), step(/trial accounts/));
  await assert.rejects(twilioWhatsapp(ctx('twilio', 'Twilio', { ...TW, whatsappFrom: '' }), { to: '+919876543210', message: 'Hi' }), step(/WhatsApp sender number/));
});

// ---------------------------------------------------------------- MSG91
test('msg91.sms: flow API with authkey header, template id and variables; type=error is a StepError', async () => {
  mock().on('POST', /control\.msg91\.com\/api\/v5\/flow/, { body: { type: 'success', message: '3463706b6c6d343233333532' } }, 1)
    .on('POST', /control\.msg91\.com/, { body: { type: 'error', message: 'Template ID Missing or Invalid Template' } });
  const out: any = await msg91Sms(ctx('msg91', 'MSG91', { authKey: 'msg-key' }), { to: '+91 98765 43210', templateId: '64f0c0ffee', values: '{"var1": "Priya", "var2": "5 pm"}' });
  const r = m.last();
  assert.equal(r.headers.authkey, 'msg-key');
  assert.deepEqual(r.body, { template_id: '64f0c0ffee', short_url: '0', recipients: [{ mobiles: '919876543210', var1: 'Priya', var2: '5 pm' }] });
  assert.equal(out.requestId, '3463706b6c6d343233333532');
  await assert.rejects(msg91Sms(ctx('msg91', 'MSG91', { authKey: 'k' }), { to: '+919876543210', templateId: 'x', values: '' }), step(/could not use template/));
  await assert.rejects(msg91Sms(ctx('msg91', 'MSG91', { authKey: 'k' }), { to: '+919876543210', templateId: 'x', values: '[1]' }), step(/must be JSON/));
});

// ---------------------------------------------------------------- Exotel
const EXO = { accountSid: 'kaverifoods1', apiKey: 'exo-key', apiToken: 'exo-token', senderId: 'KAVERI', dltEntityId: '1101000000000000001', region: '' };
test('exotel.sms: Mumbai host by default, Basic key:token, DLT ids', async () => {
  mock().on('POST', /api\.in\.exotel\.com/, { body: { SMSMessage: { Sid: 'abc123', Status: 'queued', To: '+919876543210', From: 'KAVERI' } } }, 1)
    .on('POST', /api\.exotel\.com/, { status: 401, body: { RestException: { Status: 401, Message: 'Authentication is required' } } });
  const out: any = await exotelSms(ctx('exotel', 'Exotel', EXO), { to: '+91 98765 43210', message: 'Your OTP is 1234', templateId: '1107000000000000002' });
  const r = m.last();
  assert.equal(r.url.host, 'api.in.exotel.com');
  assert.equal(r.url.pathname, '/v1/Accounts/kaverifoods1/Sms/send.json');
  assert.equal(r.headers.authorization, 'Basic ' + b64('exo-key:exo-token'));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(r.rawBody)), { From: 'KAVERI', To: '+919876543210', Body: 'Your OTP is 1234', DltEntityId: EXO.dltEntityId, DltTemplateId: '1107000000000000002' });
  assert.equal(out.smsSid, 'abc123');
  await assert.rejects(exotelSms(ctx('exotel', 'Exotel', { ...EXO, region: 'singapore' }), { to: '+6591234567', message: 'x' }), step(/refused the API key/));
  await assert.rejects(exotelSms(ctx('exotel', 'Exotel', { ...EXO, dltEntityId: '' }), { to: '+919876543210', message: 'x' }), step(/DLT entity ID/));
});

// ---------------------------------------------------------------- Freshsales
test('freshsales.contact: upsert by email with Token auth on the myfreshworks address', async () => {
  mock().on('POST', /yourco\.myfreshworks\.com\/crm\/sales\/api\/contacts\/upsert/, { body: { contact: { id: 16000000042, first_name: 'Priya', last_name: 'Nair' } } }, 1)
    .on('POST', /freshsales/, { status: 401, body: { login: 'failed', message: 'Incorrect or expired API key' } });
  const out: any = await freshsalesContact(ctx('freshsales', 'Freshsales', { domain: 'yourco', apiKey: 'fs-key' }), { email: 'priya@kaverifoods.example', firstName: 'Priya', lastName: 'Nair', company: 'Kaveri Foods' });
  const r = m.last();
  assert.equal(r.headers.authorization, 'Token token=fs-key');
  assert.deepEqual(r.body.unique_identifier, { emails: 'priya@kaverifoods.example' });
  assert.deepEqual(r.body.contact, { first_name: 'Priya', last_name: 'Nair', email: 'priya@kaverifoods.example', sales_account: { name: 'Kaveri Foods' } });
  assert.equal(out.contactId, 16000000042);
  await assert.rejects(freshsalesContact(ctx('freshsales', 'Freshsales', { domain: 'old.freshsales.io', apiKey: 'k' }), { email: 'a@b.example' }), step(/refused the API key/));
  assert.equal(m.last().url.toString(), 'https://old.freshsales.io/api/contacts/upsert');
  await assert.rejects(freshsalesContact(ctx('freshsales', 'Freshsales', { domain: 'yourco', apiKey: 'k' }), { email: 'not-an-email' }), step(/not an email/));
});

// ---------------------------------------------------------------- Zoho Bigin
const BG = { clientId: '1000.CLIENT', clientSecret: 'bg-secret', refreshToken: '1000.refresh', dataCenter: 'in' };
test('bigin.contact: refreshes a token at the India data centre, then upserts by email', async () => {
  mock().on('POST', /accounts\.zoho\.in\/oauth\/v2\/token/, { body: { access_token: 'zat-1', api_domain: 'https://www.zohoapis.in', expires_in: 3600 } })
    .on('POST', /www\.zohoapis\.in\/bigin\/v2\/Contacts\/upsert/, { body: { data: [{ code: 'SUCCESS', status: 'success', action: 'insert', details: { id: '5550001' } }] } });
  const out: any = await biginContact(ctx('bigin', 'Zoho Bigin', BG), { lastName: 'Rao', firstName: 'Arjun', email: 'arjun@tealbay.example', phone: '+91 98450 00012' });
  const tok = Object.fromEntries(new URLSearchParams(m.seen[0].rawBody));
  assert.deepEqual(tok, { refresh_token: '1000.refresh', client_id: '1000.CLIENT', client_secret: 'bg-secret', grant_type: 'refresh_token' });
  const r = m.last();
  assert.equal(r.headers.authorization, 'Zoho-oauthtoken zat-1');
  assert.deepEqual(r.body, { data: [{ Last_Name: 'Rao', First_Name: 'Arjun', Email: 'arjun@tealbay.example', Mobile: '+91 98450 00012' }], duplicate_check_fields: ['Email'] });
  assert.deepEqual(out, { contactId: '5550001', created: true, email: 'arjun@tealbay.example', name: 'Arjun Rao' });
});
test('bigin.deal: links the contact found by email; invalid stage is explained; revoked token asks to reconnect', async () => {
  mock().on('POST', /accounts\.zoho\.com\/oauth/, { body: { access_token: 'zat-2', api_domain: 'https://www.zohoapis.com' } }, 1)
    .on('GET', /Contacts\/search/, { body: { data: [{ id: '777' }] } })
    .on('POST', /bigin\/v2\/Pipelines/, { body: { data: [{ code: 'SUCCESS', status: 'success', details: { id: '9001' } }] } }, 1)
    .on('POST', /bigin\/v2\/Pipelines/, { status: 400, body: { data: [{ code: 'INVALID_DATA', status: 'error', message: 'invalid data', details: { api_name: 'Stage' } }] } }, 1)
    .on('POST', /accounts\.zoho\.com\/oauth/, { body: { error: 'invalid_code' } });
  const c = ctx('bigin', 'Zoho Bigin', { ...BG, dataCenter: '' });
  const out: any = await biginDeal(c, { title: 'Kaveri Foods – annual', pipeline: 'Sales Pipeline Standard', stage: 'Qualification', amount: '120000', closingDate: '2027-01-31', contactEmail: 'priya@kaverifoods.example' });
  assert.equal(m.seen.find(s => /search/.test(s.url.pathname))!.url.searchParams.get('email'), 'priya@kaverifoods.example');
  assert.deepEqual(m.last().body.data[0], { Deal_Name: 'Kaveri Foods – annual', Sub_Pipeline: 'Sales Pipeline Standard', Stage: 'Qualification', Amount: 120000, Closing_Date: '2027-01-31', Contact_Name: { id: '777' } });
  assert.equal(out.dealId, '9001');
  await assert.rejects(biginDeal(c, { title: 'x', pipeline: 'p', stage: 'Nope' }), step(/value for Stage/));
  await assert.rejects(biginDeal(ctx('bigin', 'Zoho Bigin', BG.dataCenter ? { ...BG, dataCenter: 'com' } : BG), { title: 'x', pipeline: 'p', stage: 's' }), step(/Connect Bigin again/));
  await assert.rejects(biginDeal(c, { title: 'x', pipeline: 'p', stage: 's', closingDate: '31/01/2027' }), step(/YYYY-MM-DD/));
});

// ---------------------------------------------------------------- Apollo
test('apollo.person: people/match with x-api-key; maps the person; missing person is found=false; 403 explains key access', async () => {
  mock().on('POST', /api\.apollo\.io\/api\/v1\/people\/match/, { body: { person: { first_name: 'Ritika', last_name: 'Sen', name: 'Ritika Sen', title: 'Head of Ops', linkedin_url: 'https://linkedin.example/r', organization: { name: 'Lotus Retail', website_url: 'https://lotusretail.example', estimated_num_employees: 240 } } } }, 1)
    .on('POST', /apollo/, { body: { person: null } }, 1)
    .on('POST', /apollo/, { status: 403, body: { error: 'api/v1/people/match is not accessible with this api_key' } });
  const c = ctx('apollo', 'Apollo', { apiKey: 'ap-key' });
  const out: any = await apolloPerson(c, { email: 'ritika@lotusretail.example' });
  assert.equal(m.last().headers['x-api-key'], 'ap-key');
  assert.deepEqual(m.last().body, { email: 'ritika@lotusretail.example', reveal_personal_emails: false });
  assert.equal(out.title, 'Head of Ops'); assert.equal(out.company.employees, 240);
  assert.deepEqual(await apolloPerson(c, { email: 'nobody@example.com' }), { found: false, email: 'nobody@example.com' });
  await assert.rejects(apolloPerson(c, { email: 'x@example.com' }), step(/cannot look up people/));
});

// ---------------------------------------------------------------- LeadSquared
test('leadsquared.lead: Lead.Capture on the chosen host with key headers and attribute list', async () => {
  mock().on('POST', /api-in21\.leadsquared\.com\/v2\/LeadManagement\.svc\/Lead\.Capture/, { body: { Status: 'Success', Message: { Id: 'lead-1', IsCreated: true } } }, 1)
    .on('POST', /leadsquared/, { status: 500, body: { Status: 'Error', ExceptionMessage: 'boom' } }, 1)
    .on('POST', /leadsquared/, { body: { Status: 'Error', ExceptionType: 'MXDuplicateEntryException', ExceptionMessage: 'Duplicate phone' } });
  const c = ctx('leadsquared', 'LeadSquared', { accessKey: 'u$ak', secretKey: 'sk', host: 'api-in21.leadsquared.com' });
  const out: any = await leadsquaredLead(c, { email: 'meera@example.com', firstName: 'Meera', phone: '+91 98000 00045', source: 'Website', extra: '{"mx_City": "Pune"}' });
  const r = m.last();
  assert.equal(r.headers['x-lsq-accesskey'], 'u$ak'); assert.equal(r.headers['x-lsq-secretkey'], 'sk');
  assert.deepEqual(r.body, [{ Attribute: 'EmailAddress', Value: 'meera@example.com' }, { Attribute: 'FirstName', Value: 'Meera' }, { Attribute: 'Phone', Value: '+91 98000 00045' }, { Attribute: 'Source', Value: 'Website' }, { Attribute: 'mx_City', Value: 'Pune' }, { Attribute: 'SearchBy', Value: 'EmailAddress' }]);
  assert.deepEqual(out, { leadId: 'lead-1', created: true, email: 'meera@example.com' });
  await assert.rejects(leadsquaredLead(c, { email: 'a@b.example' }), (e: any) => !(e instanceof StepError) && /had a problem \(500\)/.test(e.message));
  await assert.rejects(leadsquaredLead(c, { email: 'a@b.example' }), step(/Duplicate phone/));
  await assert.rejects(leadsquaredLead(c, { email: 'a@b.example', extra: 'nope' }), step(/must be JSON/));
});

// ---------------------------------------------------------------- Mailchimp
test('mailchimp.subscribe: finds the audience by name (paginated), PUTs the member by MD5 hash, then adds tags', async () => {
  const hash = createHash('md5').update('priya@kaverifoods.example').digest('hex');
  mock().on('GET', u => u.pathname === '/3.0/lists' && u.searchParams.get('offset') === '0', { body: { lists: [{ id: 'aaa1111111', name: 'Customers' }], total_items: 2 } })
    .on('GET', u => u.pathname === '/3.0/lists' && u.searchParams.get('offset') === '1', { body: { lists: [{ id: 'bbb2222222', name: 'Monthly newsletter' }], total_items: 2 } })
    .on('PUT', /us21\.api\.mailchimp\.com\/3\.0\/lists\/bbb2222222\/members\//, { body: { id: hash, status: 'subscribed' } })
    .on('POST', /\/tags$/, { status: 200, body: {} }); // (the shared FetchMock cannot build 204 responses)
  const out: any = await mailchimpSubscribe(ctx('mailchimp', 'Mailchimp', { apiKey: 'abc123-us21' }), { audience: 'monthly newsletter', email: 'Priya@KaveriFoods.example', firstName: 'Priya', status: 'Subscribed', tags: 'Customer, Diwali' });
  const put = m.seen.find(s => s.method === 'PUT')!;
  assert.equal(put.url.pathname, `/3.0/lists/bbb2222222/members/${hash}`);
  assert.equal(put.headers.authorization, 'Basic ' + b64('estraflow:abc123-us21'));
  assert.deepEqual(put.body, { email_address: 'Priya@KaveriFoods.example', status_if_new: 'subscribed', merge_fields: { FNAME: 'Priya' } });
  assert.deepEqual(m.last().body, { tags: [{ name: 'Customer', status: 'active' }, { name: 'Diwali', status: 'active' }] });
  assert.equal(out.audience, 'Monthly newsletter'); assert.equal(subscriberHash(' PRIYA@kaverifoods.example '), hash);
});
test('mailchimp: compliance state, unknown audience, missing member, bad key', async () => {
  mock().on('GET', /\/3\.0\/lists/, { body: { lists: [{ id: 'aaa1111111', name: 'Customers' }], total_items: 1 } })
    .on('PUT', /members/, { status: 400, body: { title: 'Member In Compliance State', status: 400, detail: 'x' } })
    .on('POST', /tags/, { status: 404, body: { title: 'Resource Not Found', status: 404 } });
  const c = ctx('mailchimp', 'Mailchimp', { apiKey: 'abc-us5' });
  await assert.rejects(mailchimpSubscribe(c, { audience: 'Customers', email: 'gone@example.com' }), step(/unsubscribed or asked to be removed/));
  await assert.rejects(mailchimpSubscribe(c, { audience: 'Nope', email: 'a@example.com' }), step(/no audience called “Nope”. Audiences: Customers/));
  await assert.rejects(mailchimpTag(c, { audience: 'aaa1111111', email: 'a@example.com', tags: 'VIP', action: 'Remove' }), step(/is not in the “Customers” audience/));
  assert.deepEqual(m.last().body, { tags: [{ name: 'VIP', status: 'inactive' }] });
  await assert.rejects(mailchimpTag(ctx('mailchimp', 'Mailchimp', { apiKey: 'no-suffix' }), { audience: 'x', email: 'a@example.com', tags: 'x' }), step(/looks incomplete/));
});

// ---------------------------------------------------------------- Brevo
test('brevo.contact and brevo.email: api-key header, list ids, sender from the connection', async () => {
  mock().on('POST', /api\.brevo\.com\/v3\/contacts$/, { status: 201, body: { id: 42 } })
    .on('POST', /api\.brevo\.com\/v3\/smtp\/email/, { status: 201, body: { messageId: '<m1@smtp-relay.mailin.fr>' } }, 1)
    .on('POST', /smtp\/email/, { status: 400, body: { code: 'invalid_parameter', message: 'Sender is invalid / inactive' } });
  const c = ctx('brevo', 'Brevo', { apiKey: 'xkeysib-test', senderEmail: 'hello@kaverifoods.example', senderName: 'Kaveri Foods' });
  const out: any = await brevoContact(c, { email: 'nisha@saffronlabs.example', listId: '7', firstName: 'Nisha' });
  assert.equal(m.last().headers['api-key'], 'xkeysib-test');
  assert.deepEqual(m.last().body, { email: 'nisha@saffronlabs.example', listIds: [7], updateEnabled: true, attributes: { FIRSTNAME: 'Nisha' } });
  assert.equal(out.created, true);
  const sent: any = await brevoEmail(c, { to: 'nisha@saffronlabs.example', subject: 'Brochure', body: 'Hi <Nisha>\nHere it is' });
  assert.deepEqual(m.last().body.sender, { email: 'hello@kaverifoods.example', name: 'Kaveri Foods' });
  assert.equal(m.last().body.htmlContent, '<p>Hi &lt;Nisha&gt;<br>Here it is</p>');
  assert.equal(sent.messageId, '<m1@smtp-relay.mailin.fr>');
  await assert.rejects(brevoEmail(c, { to: 'a@example.com', subject: 's', body: 'b' }), step(/does not know the sender/));
  await assert.rejects(brevoEmail(ctx('brevo', 'Brevo', { apiKey: 'k' }), { to: 'a@example.com', subject: 's', body: 'b' }), step(/who the email is from/));
  await assert.rejects(brevoContact(c, { email: 'a@example.com', listId: 'Webinar' }), step(/List ID” is a number/));
});

// ---------------------------------------------------------------- Cal.com
test('calcom.today: v2 bookings for the local day with version header, paginated, cancelled removed', async () => {
  mock().on('GET', u => u.host === 'api.cal.com' && u.searchParams.get('skip') === '0', { body: { status: 'success', data: [{ id: 1, uid: 'u1', title: 'Intro', start: '2026-12-26T05:30:00Z', end: '2026-12-26T06:00:00Z', status: 'accepted', attendees: [{ name: 'Vikram Shah', email: 'v@example.com' }] }], pagination: { hasNextPage: true } } })
    .on('GET', u => u.host === 'api.cal.com' && u.searchParams.get('skip') === '1', { body: { status: 'success', data: [{ id: 2, uid: 'u2', title: 'Old', status: 'cancelled', attendees: [] }], pagination: { hasNextPage: false } } });
  const c = fakeCtx({ app: 'calcom', name: 'Cal.com', secret: { apiKey: 'cal_live_test' }, timezone: 'Asia/Kolkata' });
  const out: any = await calcomDay(c, { day: 'Today' });
  const r = m.seen[0];
  assert.equal(r.headers.authorization, 'Bearer cal_live_test'); assert.equal(r.headers['cal-api-version'], '2024-08-13');
  const start = new Date(r.url.searchParams.get('afterStart')!), end = new Date(r.url.searchParams.get('beforeEnd')!);
  assert.equal(end.getTime() - start.getTime(), 24 * 3600e3);
  assert.equal(start.getUTCHours() * 60 + start.getUTCMinutes(), 18 * 60 + 30); // midnight IST
  assert.equal(out.count, 1); assert.equal(out.bookings[0].attendeeNames, 'Vikram Shah');
  await assert.rejects(calcomDay(fakeCtx({ app: 'calcom', name: 'Cal.com', secret: {} }), { day: 'Today' }), step(/no API key/));
});

// ---------------------------------------------------------------- Freshdesk
test('freshdesk.ticket and freshdesk.note: Basic key:X, priority numbers, private notes, field errors', async () => {
  mock().on('POST', /yourco\.freshdesk\.com\/api\/v2\/tickets$/, { status: 201, body: { id: 1042 } }, 1)
    .on('POST', /\/api\/v2\/tickets\/1042\/notes/, { status: 201, body: { id: 555 } }, 1)
    .on('POST', /\/tickets$/, { status: 400, body: { description: 'Validation failed', errors: [{ field: 'email', message: 'It should be in the valid email format', code: 'invalid_value' }] } }, 1)
    .on('POST', /\/notes/, { status: 404, body: null });
  const c = ctx('freshdesk', 'Freshdesk', { domain: 'https://yourco.freshdesk.com/', apiKey: 'fd-key' });
  const t: any = await freshdeskTicket(c, { email: 'farah@example.com', subject: 'Refund', description: 'Line 1\nLine 2', priority: 'Urgent' });
  assert.equal(m.last().headers.authorization, 'Basic ' + b64('fd-key:X'));
  assert.deepEqual(m.last().body, { email: 'farah@example.com', subject: 'Refund', description: 'Line 1<br>Line 2', priority: 4, status: 2 });
  assert.equal(t.url, 'https://yourco.freshdesk.com/a/tickets/1042');
  const n: any = await freshdeskNote(c, { ticketId: '#1042', note: 'Checked', visibility: 'Only agents' });
  assert.deepEqual(m.last().body, { body: 'Checked', private: true }); assert.equal(n.noteId, 555);
  await assert.rejects(freshdeskTicket(c, { email: 'farah@example.com', subject: 's', description: 'd' }), step(/email: It should be in the valid email format/));
  await assert.rejects(freshdeskNote(c, { ticketId: '9', note: 'x' }), step(/no ticket number 9/));
  await assert.rejects(freshdeskNote(c, { ticketId: 'abc', note: 'x' }), step(/not a ticket number/));
});

// ---------------------------------------------------------------- Zendesk
test('zendesk.ticket and zendesk.comment: email/token auth, priority mapping, public vs internal', async () => {
  mock().on('POST', /yourco\.zendesk\.com\/api\/v2\/tickets\.json/, { status: 201, body: { ticket: { id: 101, status: 'new', priority: 'normal' } } })
    .on('PUT', /\/api\/v2\/tickets\/101\.json/, { body: { ticket: { id: 101, status: 'open' } } }, 1)
    .on('PUT', /tickets/, { status: 422, body: { error: 'RecordInvalid', description: 'Record validation errors', details: { status: [{ description: 'Status: closed prevents ticket update' }] } } });
  const c = ctx('zendesk', 'Zendesk', { subdomain: 'yourco', email: 'agent@yourco.example', apiToken: 'zd-tok' });
  const t: any = await zendeskTicket(c, { email: 'farah@example.com', subject: 'Bad review', description: 'Two stars', priority: 'Medium' });
  assert.equal(m.last().headers.authorization, 'Basic ' + b64('agent@yourco.example/token:zd-tok'));
  assert.deepEqual(m.last().body, { ticket: { subject: 'Bad review', comment: { body: 'Two stars' }, requester: { email: 'farah@example.com', name: 'farah' }, priority: 'normal' } });
  assert.equal(t.url, 'https://yourco.zendesk.com/agent/tickets/101');
  const cm: any = await zendeskComment(c, { ticketId: '101', comment: 'Refund approved', visibility: 'Only agents (internal note)' });
  assert.deepEqual(m.last().body, { ticket: { comment: { body: 'Refund approved', public: false } } }); assert.equal(cm.status, 'open');
  await assert.rejects(zendeskComment(c, { ticketId: '101', comment: 'x', visibility: 'The customer (public reply)' }), step(/Closed tickets cannot get new comments/));
  assert.equal(m.last().body.ticket.comment.public, true);
});

// ---------------------------------------------------------------- Intercom
test('intercom: search by email, note as the token owner, email and in-app messages, not-found errors', async () => {
  mock().on('POST', /api\.eu\.intercom\.io\/contacts\/search/, r => ({ body: { data: r.body.query.value === 'ananya@example.com' ? [{ id: 'c1', email: 'ananya@example.com', name: 'Ananya Pillai', role: 'lead', created_at: 1755165600, custom_attributes: { plan: 'Growth' } }] : [] } }))
    .on('GET', /api\.eu\.intercom\.io\/me$/, { body: { type: 'admin', id: '991', email: 'team@yourco.example' } })
    .on('POST', /\/contacts\/c1\/notes/, { body: { id: 'n1' } })
    .on('POST', /\/messages$/, { body: { id: 'm1' } });
  const c = fakeCtx({ app: 'intercom', name: 'Intercom', secret: { accessToken: 'ic-tok', region: 'EU' }, token: async () => 'ic-tok', connectionId: 'conn_ic' });
  const f: any = await intercomFind(c, { email: 'ananya@example.com' });
  assert.equal(m.last().headers.authorization, 'Bearer ic-tok'); assert.equal(m.last().headers['intercom-version'], '2.13');
  assert.deepEqual(m.last().body.query, { field: 'email', operator: '=', value: 'ananya@example.com' });
  assert.equal(f.found, true); assert.equal(f.createdAt, '2025-08-14T10:00:00.000Z');
  assert.deepEqual(await intercomFind(c, { email: 'nobody@example.com' }), { found: false, email: 'nobody@example.com' });
  await intercomNote(c, { email: 'ananya@example.com', note: 'Asked about annual plan' });
  assert.deepEqual(m.last().body, { body: '<p>Asked about annual plan</p>', admin_id: '991' });
  await intercomMessage(c, { email: 'ananya@example.com', channel: 'Email', subject: 'Welcome', message: 'Hello' });
  assert.deepEqual(m.last().body, { message_type: 'email', subject: 'Welcome', template: 'plain', body: 'Hello', from: { type: 'admin', id: 991 }, to: { type: 'lead', id: 'c1' } });
  await intercomMessage(c, { email: 'ananya@example.com', channel: 'In-app message', message: 'Hi' });
  assert.equal(m.last().body.message_type, 'inapp'); assert.equal(m.last().body.subject, undefined);
  await assert.rejects(intercomNote(c, { email: 'nobody@example.com', note: 'x' }), step(/no contact with the email/));
  await assert.rejects(intercomMessage(c, { email: 'ananya@example.com', channel: 'Email', message: 'x' }), step(/need a subject/));
});
