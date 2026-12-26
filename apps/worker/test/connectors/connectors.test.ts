/** Real connector implementations against a mocked fetch: request shape, error mapping, pagination, 429 and 401 -> refresh -> retry. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FetchMock, fakeCtx } from './helpers.js';
import { StepError } from '../../src/errors.js';
import { call, retryAfterMs } from '../../src/connectors/http.js';
import { sheetsRead, sheetsAppend, gmailSend, calendarEvents, buildRfc2822, splitCsv, rowsToObjects } from '../../src/connectors/google.js';
import { outlookSend, outlookCalendar, excelRead, excelAppend, teamsPost, onedriveSave } from '../../src/connectors/microsoft.js';
import { slackPost } from '../../src/connectors/slack.js';
import { notionCreate, paragraphs } from '../../src/connectors/notion.js';
import { hubspotUpsert, leadStatus } from '../../src/connectors/hubspot.js';
import { zohoUpsert } from '../../src/connectors/zoho.js';
import { whatsappSend, phone } from '../../src/connectors/whatsapp.js';
import { airtableCreate, airtableFind, formulaString } from '../../src/connectors/airtable.js';
import { pipedrivePerson, pipedriveDeal } from '../../src/connectors/pipedrive.js';
import { dayRange } from '../../src/connectors/time.js';

let m: FetchMock;
afterEach(() => m?.restore());
const mock = () => { m?.restore(); return (m = new FetchMock().install()); };
const SHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';

// ---------------------------------------------------------------- shared client
test('http: 401 refreshes the token once and retries with the new one', async () => {
  mock().on('GET', /api\.example\.com/, { status: 401, body: { error: { message: 'expired' } } }, 1).on('GET', /api\.example\.com/, { body: { ok: 1 } });
  const ctx = fakeCtx({ app: 'google', name: 'Google' });
  const r = await call(ctx, 'https://api.example.com/x');
  assert.deepEqual(r.body, { ok: 1 });
  assert.equal(m.seen[0].headers.authorization, 'Bearer tok-1');
  assert.equal(m.seen[1].headers.authorization, 'Bearer tok-2');
  assert.deepEqual(ctx.refreshed, ['tok-1']);
});
test('http: a second 401 after refresh becomes a plain-English StepError', async () => {
  mock().on('GET', /api\.example\.com/, { status: 401, body: {} });
  await assert.rejects(call(fakeCtx({ app: 'google', name: 'Google' }), 'https://api.example.com/x'), (e: any) => e instanceof StepError && /Reconnect it in Connections/.test(e.message));
});
test('http: 429 waits for Retry-After and retries; 5xx is retryable (plain Error), 4xx is not', async () => {
  mock().on('GET', /a\.example/, { status: 429, headers: { 'retry-after': '0' }, body: {} }, 1).on('GET', /a\.example/, { body: { done: true } })
    .on('GET', /b\.example/, { status: 503, body: {} }).on('GET', /c\.example/, { status: 400, body: { error: { message: 'Bad field' } } });
  const ctx = fakeCtx({ app: 'x', name: 'X' });
  assert.deepEqual((await call(ctx, 'https://a.example/')).body, { done: true });
  await assert.rejects(call(ctx, 'https://b.example/'), (e: any) => !(e instanceof StepError) && /had a problem \(503\)/.test(e.message));
  await assert.rejects(call(ctx, 'https://c.example/'), (e: any) => e instanceof StepError && /X said: Bad field/.test(e.message));
  assert.equal(retryAfterMs('2', 0), 2000);
  assert.equal(retryAfterMs(null, 2), 4000);
  assert.equal(retryAfterMs('999', 0), 30000);
});
test('http: tokens never appear in error messages', async () => {
  mock().on('GET', /x\.example/, { status: 403, body: { error: { message: 'nope' } } });
  await assert.rejects(call(fakeCtx({ app: 'x', name: 'X' }), 'https://x.example/?api_token=SECRET123', { auth: 'none' }), (e: any) => !e.message.includes('SECRET123') && !e.message.includes('tok-1'));
});

// ---------------------------------------------------------------- Google
test('sheets.read: finds the spreadsheet by name in Drive (paginated) and maps rows by header', async () => {
  mock()
    .on('GET', u => u.host === 'www.googleapis.com' && !u.searchParams.get('pageToken'), { body: { files: [], nextPageToken: 'p2' } })
    .on('GET', u => u.host === 'www.googleapis.com' && u.searchParams.get('pageToken') === 'p2', { body: { files: [{ id: SHEET_ID, name: 'Sales tracker' }] } })
    .on('GET', /sheets\.googleapis\.com/, { body: { range: "'This week'!A1:C3", values: [['rep', 'region', 'revenue'], ['Aarav', 'West', 212000], ['Diya', 'North', 148000]] } });
  const out: any = await sheetsRead(fakeCtx({ app: 'google', name: 'Google' }), { spreadsheet: 'Sales tracker', range: 'This week' });
  assert.equal(out.count, 2);
  assert.deepEqual(out.rows[0], { rep: 'Aarav', region: 'West', revenue: 212000 });
  const drive = m.seen[0].url;
  assert.match(drive.searchParams.get('q')!, /name = 'Sales tracker' and mimeType = 'application\/vnd.google-apps.spreadsheet'/);
  const sheets = m.seen[2].url;
  assert.equal(sheets.pathname, `/v4/spreadsheets/${SHEET_ID}/values/This%20week`);
  assert.equal(sheets.searchParams.get('valueRenderOption'), 'UNFORMATTED_VALUE');
});
test('sheets.read: accepts a URL, and asks for the link when a name is not found', async () => {
  mock().on('GET', /sheets\.googleapis\.com/, { body: { values: [] } }).on('GET', /drive\/v3/, { body: { files: [] } });
  const ctx = fakeCtx({ app: 'google', name: 'Google' });
  const out: any = await sheetsRead(ctx, { spreadsheet: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`, range: '' });
  assert.equal(out.spreadsheetId, SHEET_ID);
  assert.equal(m.seen.length, 1);
  await assert.rejects(sheetsRead(ctx, { spreadsheet: 'Missing', range: '' }), /Paste the sheet’s link/);
});
test('sheets.append: posts one row with USER_ENTERED and quoted commas kept', async () => {
  mock().on('POST', /:append/, { body: { updates: { updatedRows: 1, updatedRange: 'Sheet1!A5:C5' } } });
  const out: any = await sheetsAppend(fakeCtx({ app: 'google', name: 'Google' }), { spreadsheet: SHEET_ID, values: 'INV-1, "Kaveri Foods, Mysuru", 68500' });
  const r = m.last();
  assert.equal(r.url.pathname, `/v4/spreadsheets/${SHEET_ID}/values/A1:append`);
  assert.equal(r.url.searchParams.get('valueInputOption'), 'USER_ENTERED');
  assert.deepEqual(r.body, { majorDimension: 'ROWS', values: [['INV-1', 'Kaveri Foods, Mysuru', '68500']] });
  assert.equal(out.updatedRange, 'Sheet1!A5:C5');
  assert.deepEqual(splitCsv('a,,b'), ['a', '', 'b']);
  assert.deepEqual(rowsToObjects([['a', ''], [1, 2], ['', '']]), [{ a: 1, 'Column 2': 2 }]);
});
test('gmail.send: RFC 2822 raw message, base64url, UTF-8 subject, no header injection', async () => {
  mock().on('POST', /gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\/send/, { body: { id: 'm1', threadId: 't1' } });
  const ctx = fakeCtx({ app: 'google', name: 'Google' });
  const out: any = await gmailSend(ctx, { to: 'priya@kaverifoods.example, ops@kaverifoods.example', subject: 'Invoice ₹68,500', body: 'Hello\nThanks' });
  assert.equal(out.messageId, 'm1');
  const raw = m.last().body.raw as string;
  assert.doesNotMatch(raw, /[+/=]/);
  const decoded = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  assert.match(decoded, /^To: priya@kaverifoods.example, ops@kaverifoods.example\r\n/);
  assert.match(decoded, /Subject: =\?UTF-8\?B\?/);
  assert.match(decoded, /Content-Transfer-Encoding: base64\r\n\r\n/);
  assert.equal(Buffer.from(decoded.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Hello\nThanks');
  await assert.rejects(gmailSend(ctx, { to: 'a@b.example', subject: 'x\r\nBcc: evil@x.example', body: '' }), /line breaks/);
  await assert.rejects(gmailSend(ctx, { to: 'not-an-email', subject: 's', body: '' }), /not an email address/);
  assert.match(buildRfc2822({ to: ['a@b.example'], subject: 'Hi', body: '' }), /Subject: Hi\r\n/);
});
test('calendar.events: resolves the calendar, uses the day range in the workspace time zone, paginates', async () => {
  mock()
    .on('GET', /calendarList/, { body: { items: [{ id: 'work@group.calendar.google.com', summary: 'Work' }] } })
    .on('GET', u => /\/events$/.test(u.pathname) && !u.searchParams.get('pageToken'), { body: { items: [{ summary: 'Intro call', start: { dateTime: '2026-12-26T05:30:00Z' }, end: { dateTime: '2026-12-26T06:00:00Z' }, attendees: [{ email: 'sam@example.com', self: true }, { email: 'ananya@kaverifoods.example', displayName: 'Ananya' }] }], nextPageToken: 'n2' } })
    .on('GET', u => /\/events$/.test(u.pathname) && u.searchParams.get('pageToken') === 'n2', { body: { items: [{ summary: 'Cancelled', status: 'cancelled', start: { date: '2026-12-26' } }, { summary: 'Holiday', start: { date: '2026-12-26' }, end: { date: '2026-12-27' } }] } });
  const out: any = await calendarEvents(fakeCtx({ app: 'google', name: 'Google', timezone: 'Asia/Kolkata' }), { calendar: 'Work', day: 'Today' });
  assert.equal(out.count, 2);
  assert.equal(out.events[0].time, '11:00');
  assert.deepEqual(out.events[0].attendees, ['Ananya <ananya@kaverifoods.example>']);
  assert.equal(out.events[1].time, 'All day');
  const ev = m.seen[1].url;
  assert.equal(ev.pathname, '/calendar/v3/calendars/work%40group.calendar.google.com/events');
  assert.equal(ev.searchParams.get('singleEvents'), 'true');
  assert.equal(new Date(ev.searchParams.get('timeMax')!).getTime() - new Date(ev.searchParams.get('timeMin')!).getTime(), 86_400_000);
});
test('dayRange: today/tomorrow/this week in a time zone', () => {
  const now = Date.parse('2026-12-26T20:00:00Z'); // Saturday 01:30 on the 27th in Kolkata
  const t = dayRange('Today', 'Asia/Kolkata', now);
  assert.equal(t.start.toISOString(), '2026-12-26T18:30:00.000Z');
  assert.equal(t.end.toISOString(), '2026-12-27T18:30:00.000Z');
  assert.equal(dayRange('Tomorrow', 'UTC', now).start.toISOString(), '2026-12-27T00:00:00.000Z');
  const w = dayRange('This week', 'UTC', now); // Saturday -> until Monday 00:00
  assert.equal(w.end.toISOString(), '2026-12-28T00:00:00.000Z');
  assert.equal(dayRange('Today', 'Not/AZone', now).tz, 'UTC');
});

// ---------------------------------------------------------------- Microsoft
const ms = () => fakeCtx({ app: 'microsoft', name: 'Microsoft 365' });
test('outlook.send: /me/sendMail with recipients and text body', async () => {
  mock().on('POST', /\/v1\.0\/me\/sendMail$/, { status: 202 });
  await outlookSend(ms(), { to: 'Neha <neha@lotusretail.example>; arjun@lotusretail.example', subject: 'Review', body: 'See you' });
  const b = m.last().body;
  assert.deepEqual(b.message.toRecipients, [{ emailAddress: { address: 'neha@lotusretail.example' } }, { emailAddress: { address: 'arjun@lotusretail.example' } }]);
  assert.deepEqual(b.message.body, { contentType: 'Text', content: 'See you' });
  assert.equal(b.saveToSentItems, true);
});
test('outlook.calendar: calendarView with nextLink pagination', async () => {
  mock()
    .on('GET', u => u.pathname === '/v1.0/me/calendarView' && !u.searchParams.get('$skip'), { body: { value: [{ subject: 'Quarterly review', start: { dateTime: '2026-12-26T04:30:00.0000000' }, end: { dateTime: '2026-12-26T05:30:00.0000000' }, attendees: [] }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=1' } })
    .on('GET', u => u.searchParams.get('$skip') === '1', { body: { value: [{ subject: 'Gone', isCancelled: true, start: {}, end: {} }] } });
  const out: any = await outlookCalendar(fakeCtx({ app: 'microsoft', name: 'Microsoft 365', timezone: 'Asia/Kolkata' }), { calendar: 'Calendar', day: 'Today' });
  assert.equal(out.count, 1);
  assert.equal(out.events[0].time, '10:00');
  assert.match(m.seen[0].headers.prefer, /outlook.timezone/);
});
test('excel.read: table rows with header; falls back to a worksheet; excel.append posts to the table', async () => {
  mock()
    .on('GET', /tables\/ThisWeek\/headerRowRange/, { body: { values: [['rep', 'revenue']] } })
    .on('GET', /tables\/ThisWeek\/rows/, { body: { value: [{ values: [['Kabir', 241000]] }] } })
    .on('GET', /tables\/Sheet2\/headerRowRange/, { status: 404, body: { error: { code: 'ItemNotFound' } } })
    .on('GET', /worksheets\/Sheet2\/usedRange/, { body: { address: 'Sheet2!A1:B2', values: [['a', 'b'], [1, 2]] } })
    .on('POST', /tables\/Invoices\/rows/, { status: 201, body: { index: 7 } });
  const ctx = ms();
  const t: any = await excelRead(ctx, { workbook: 'Reports/Sales tracker.xlsx', table: 'ThisWeek' });
  assert.deepEqual(t.rows, [{ rep: 'Kabir', revenue: 241000 }]);
  assert.equal(m.seen[0].url.pathname, '/v1.0/me/drive/root:/Reports/Sales%20tracker.xlsx:/workbook/tables/ThisWeek/headerRowRange');
  const s: any = await excelRead(ctx, { workbook: 'Book.xlsx', table: 'Sheet2' });
  assert.deepEqual(s.rows, [{ a: 1, b: 2 }]);
  const a: any = await excelAppend(ctx, { workbook: 'Invoice register.xlsx', table: 'Invoices', values: 'INV-9, 1200' });
  assert.deepEqual(m.last().body, { values: [['INV-9', '1200']] });
  assert.equal(a.index, 7);
});
test('teams.post: resolves team and channel by name, then posts', async () => {
  mock()
    .on('GET', /joinedTeams/, { body: { value: [{ id: 'team-1', displayName: 'Finance' }] } })
    .on('GET', /teams\/team-1\/channels/, { body: { value: [{ id: '19:abc@thread.tacv2', displayName: 'Approvals' }] } })
    .on('POST', /channels\/19%3Aabc%40thread.tacv2\/messages/, { status: 201, body: { id: 'msg-1', webUrl: 'https://teams.example/msg-1' } });
  const out: any = await teamsPost(ms(), { team: 'finance', channel: '#Approvals', message: 'Please approve INV-9' });
  assert.equal(out.messageId, 'msg-1');
  assert.deepEqual(m.last().body, { body: { contentType: 'text', content: 'Please approve INV-9' } });
  mock().on('GET', /joinedTeams/, { body: { value: [{ id: 't', displayName: 'Sales' }] } });
  await assert.rejects(teamsPost(ms(), { team: 'Finance', channel: 'x', message: 'm' }), /not a member of a team called “Finance”. Teams: Sales/);
});
test('onedrive.save: simple upload by path, refuses files over 4 MB', async () => {
  mock().on('PUT', /\/content/, { status: 201, body: { id: 'f1', webUrl: 'https://onedrive.example/f1', size: 5 } });
  const out: any = await onedriveSave(ms(), { folder: '/Reports', filename: 'report.csv', content: 'a,b\n' });
  assert.equal(m.last().url.pathname, '/v1.0/me/drive/root:/Reports/report.csv:/content');
  assert.equal(m.last().headers['content-type'], 'text/csv');
  assert.equal(out.path, '/Reports/report.csv');
  await assert.rejects(onedriveSave(ms(), { folder: '/', filename: 'big.txt', content: 'x'.repeat(4 * 1024 * 1024 + 1) }), /larger than 4 MB/);
});

// ---------------------------------------------------------------- Slack
test('slack.post: resolves #channel across pages and posts; not_in_channel is explained', async () => {
  mock()
    .on('GET', u => u.pathname === '/api/conversations.list' && !u.searchParams.get('cursor'), { body: { ok: true, channels: [{ id: 'C111', name: 'random' }], response_metadata: { next_cursor: 'c2' } } })
    .on('GET', u => u.pathname === '/api/conversations.list' && u.searchParams.get('cursor') === 'c2', { body: { ok: true, channels: [{ id: 'C222', name: 'sales' }] } })
    .on('POST', /chat\.postMessage/, { body: { ok: true, channel: 'C222', ts: '1.2' } }, 1)
    .on('POST', /chat\.postMessage/, { body: { ok: false, error: 'not_in_channel' } });
  const ctx = fakeCtx({ app: 'slack', name: 'Slack' });
  const out: any = await slackPost(ctx, { channel: '#sales', message: 'Deal won' });
  assert.equal(out.ts, '1.2');
  assert.deepEqual(m.seen[2].body, { channel: 'C222', text: 'Deal won', unfurl_links: false });
  assert.equal(m.seen[2].headers.authorization, 'Bearer tok-1');
  await assert.rejects(slackPost(ctx, { channel: 'C0123ABCD', message: 'x' }), (e: any) => e instanceof StepError && /\/invite @EstraFlow/.test(e.message));
});
test('slack.post: unknown channel and revoked token', async () => {
  mock().on('GET', /conversations\.list/, { body: { ok: true, channels: [] } }).on('POST', /chat\.postMessage/, { body: { ok: false, error: 'token_revoked' } });
  await assert.rejects(slackPost(fakeCtx({ app: 'slack', name: 'Slack' }), { channel: '#nope', message: 'x' }), /no channel #nope/);
  await assert.rejects(slackPost(fakeCtx({ app: 'slack', name: 'Slack', refresh: undefined }), { channel: 'C0123ABCD', message: 'x' }), /Reconnect Slack/);
});

// ---------------------------------------------------------------- Notion, HubSpot, Zoho, WhatsApp
test('notion.create: finds the database by title and creates a page with paragraphs', async () => {
  mock()
    .on('POST', /\/v1\/search/, { body: { results: [{ id: 'db-other', title: [{ plain_text: 'Meeting notes archive' }], properties: {} }, { id: 'db-1', url: 'https://notion.so/db1', title: [{ plain_text: 'Meeting notes' }], properties: { Topic: { type: 'title' }, Date: { type: 'date' } } }], has_more: false } })
    .on('POST', /\/v1\/pages/, { body: { id: 'page-1', url: 'https://notion.so/page-1' } });
  const out: any = await notionCreate(fakeCtx({ app: 'notion', name: 'Notion' }), { database: 'meeting notes', title: 'Kaveri intro', content: 'Para 1\n\nPara 2' });
  assert.equal(out.pageId, 'page-1');
  const p = m.last();
  assert.equal(p.headers['notion-version'], '2022-06-28');
  assert.equal(p.body.parent.database_id, 'db-1');
  assert.deepEqual(Object.keys(p.body.properties), ['Topic']);
  assert.equal(p.body.children.length, 2);
  assert.equal(paragraphs('x'.repeat(4500)).length, 3);
  mock().on('POST', /\/v1\/search/, { body: { results: [], has_more: false } });
  await assert.rejects(notionCreate(fakeCtx({ app: 'notion', name: 'Notion' }), { database: 'Nope', title: 't', content: '' }), /Connections, and add EstraFlow/);
});
test('hubspot.upsert: searches by email, creates when missing, updates when found', async () => {
  mock().on('POST', /contacts\/search/, { body: { total: 0, results: [] } }).on('POST', /objects\/contacts$/, { status: 201, body: { id: '501' } });
  const ctx = fakeCtx({ app: 'hubspot', name: 'HubSpot' });
  const a: any = await hubspotUpsert(ctx, { email: 'Priya@KaveriFoods.example', name: 'Priya Nair', company: 'Kaveri Foods', stage: 'In progress' });
  assert.deepEqual(a, { contactId: '501', created: true, email: 'priya@kaverifoods.example', name: 'Priya Nair', company: 'Kaveri Foods', leadStatus: 'IN_PROGRESS' });
  assert.deepEqual(m.seen[0].body.filterGroups[0].filters[0], { propertyName: 'email', operator: 'EQ', value: 'priya@kaverifoods.example' });
  assert.deepEqual(m.last().body.properties, { email: 'priya@kaverifoods.example', firstname: 'Priya', lastname: 'Nair', company: 'Kaveri Foods', hs_lead_status: 'IN_PROGRESS' });
  mock().on('POST', /contacts\/search/, { body: { total: 1, results: [{ id: '777' }] } }).on('PATCH', /contacts\/777$/, { body: { id: '777' } });
  const b: any = await hubspotUpsert(ctx, { email: 'priya@kaverifoods.example', name: '', company: '', stage: '' });
  assert.equal(b.created, false);
  assert.equal(b.contactId, '777');
  assert.equal(leadStatus('Open deal'), 'OPEN_DEAL');
});
test('hubspot.upsert: a 409 race on create falls back to update', async () => {
  mock().on('POST', /contacts\/search/, { body: { results: [] } })
    .on('POST', /objects\/contacts$/, { status: 409, body: { message: 'Contact already exists. Existing ID: 888' } })
    .on('PATCH', /contacts\/888$/, { body: { id: '888' } });
  const r: any = await hubspotUpsert(fakeCtx({ app: 'hubspot', name: 'HubSpot' }), { email: 'a@b.example', name: 'A', company: '', stage: '' });
  assert.equal(r.contactId, '888');
});
test('zoho.upsert: uses api_domain, Zoho-oauthtoken auth and duplicate check on Email', async () => {
  mock().on('POST', /www\.zohoapis\.eu\/crm\/v6\/Leads\/upsert/, { body: { data: [{ code: 'SUCCESS', action: 'insert', details: { id: '4150868000001' } }] } });
  const ctx = fakeCtx({ app: 'zoho', name: 'Zoho', meta: { apiDomain: 'https://www.zohoapis.eu' } });
  const out: any = await zohoUpsert(ctx, { email: 'rohan@lotusretail.example', name: 'Rohan Das', company: 'Lotus Retail', status: 'Contacted' });
  assert.deepEqual(out, { leadId: '4150868000001', created: true, email: 'rohan@lotusretail.example', company: 'Lotus Retail', status: 'Contacted' });
  const r = m.last();
  assert.equal(r.headers.authorization, 'Zoho-oauthtoken tok-1');
  assert.deepEqual(r.body.data[0], { Email: 'rohan@lotusretail.example', Last_Name: 'Das', Company: 'Lotus Retail', First_Name: 'Rohan', Lead_Status: 'Contacted' });
  assert.deepEqual(r.body.duplicate_check_fields, ['Email']);
  mock().on('POST', /Leads\/upsert/, { body: { data: [{ code: 'INVALID_DATA', message: 'invalid data', details: { api_name: 'Lead_Status' } }] } });
  await assert.rejects(zohoUpsert(ctx, { email: 'a@b.example', name: 'A', company: '', status: 'Weird' }), /did not save the lead: invalid data \(field Lead_Status\)/);
  await assert.rejects(zohoUpsert(fakeCtx({ app: 'zoho', name: 'Zoho', meta: { apiDomain: 'https://evil.example' } }), { email: 'a@b.example', name: '', company: '', status: '' }), /unknown data centre/);
});
test('whatsapp.send: Cloud API text message; 24-hour window error is explained', async () => {
  mock().on('POST', /graph\.facebook\.com\/v21\.0\/1098765\/messages/, { body: { contacts: [{ wa_id: '919876543210' }], messages: [{ id: 'wamid.X' }] } }, 1)
    .on('POST', /messages/, { status: 400, body: { error: { code: 131047, message: 'Re-engagement message' } } });
  const ctx = fakeCtx({ app: 'whatsapp', name: 'WhatsApp Business', secret: { phoneNumberId: '1098765', accessToken: 'wa-tok' }, token: async () => 'wa-tok', refresh: undefined });
  const out: any = await whatsappSend(ctx, { to: '+91 98765 43210', message: 'Your order shipped' });
  assert.equal(out.messageId, 'wamid.X');
  assert.equal(m.last().headers.authorization, 'Bearer wa-tok');
  assert.deepEqual(m.last().body, { messaging_product: 'whatsapp', recipient_type: 'individual', to: '919876543210', type: 'text', text: { preview_url: false, body: 'Your order shipped' } });
  await assert.rejects(whatsappSend(ctx, { to: '+919876543210', message: 'hi' }), /within 24 hours/);
  assert.throws(() => phone('9876543210'), /country code/);
});

// ---------------------------------------------------------------- Airtable, Pipedrive
const at = () => fakeCtx({ app: 'airtable', name: 'Airtable', secret: { token: 'pat' }, token: async () => 'pat', refresh: undefined });
test('airtable.create: resolves the base by name and creates a record with typecast', async () => {
  mock().on('GET', /meta\/bases/, { body: { bases: [{ id: 'appAAAAAAAAAAAAAA', name: 'CRM' }] } })
    .on('POST', /v0\/appAAAAAAAAAAAAAA\/Leads/, { body: { records: [{ id: 'rec1', createdTime: '2026-12-26T00:00:00Z', fields: { Name: 'Priya' } }] } });
  const out: any = await airtableCreate(at(), { base: 'crm', table: 'Leads', fields: '{"Name":"Priya"}' });
  assert.equal(out.recordId, 'rec1');
  assert.deepEqual(m.last().body, { records: [{ fields: { Name: 'Priya' } }], typecast: true });
  await assert.rejects(airtableCreate(at(), { base: 'appAAAAAAAAAAAAAA', table: 'T', fields: '[1]' }), /JSON object/);
});
test('airtable.find: formula filter, offset pagination, max records', async () => {
  mock().on('GET', u => /\/Leads$/.test(u.pathname) && !u.searchParams.get('offset'), { body: { records: [{ id: 'r1', fields: { Email: 'a"b@x.example' } }], offset: 'o2' } })
    .on('GET', u => u.searchParams.get('offset') === 'o2', { body: { records: [{ id: 'r2', fields: { Email: 'c@x.example' } }] } });
  const out: any = await airtableFind(at(), { base: 'appAAAAAAAAAAAAAA', table: 'Leads', field: 'Email', value: 'a"b@x.example', max: '5' });
  assert.equal(out.count, 2);
  assert.equal(m.seen[0].url.searchParams.get('filterByFormula'), '{Email} = "a\\"b@x.example"');
  assert.equal(formulaString('x\\y'), '"x\\\\y"');
});
const pd = () => fakeCtx({ app: 'pipedrive', name: 'Pipedrive', secret: { apiToken: 'pd-tok' }, token: async () => '', refresh: undefined });
test('pipedrive.person: skips duplicates by email, creates with organization otherwise', async () => {
  mock().on('GET', /persons\/search/, { body: { data: { items: [{ item: { id: 42, name: 'Priya Nair' } }] } } });
  const dup: any = await pipedrivePerson(pd(), { name: 'Priya Nair', email: 'priya@kaverifoods.example', phone: '', organization: '' });
  assert.deepEqual(dup, { personId: 42, created: false, name: 'Priya Nair', email: 'priya@kaverifoods.example' });
  assert.equal(m.last().url.searchParams.get('api_token'), 'pd-tok');
  assert.equal(m.last().headers.authorization, undefined);
  mock().on('GET', /persons\/search/, { body: { data: { items: [] } } }).on('GET', /organizations\/search/, { body: { data: { items: [] } } })
    .on('POST', u => u.pathname === '/v1/organizations', { body: { data: { id: 9 } } }).on('POST', u => u.pathname === '/v1/persons', { body: { data: { id: 43 } } });
  const made: any = await pipedrivePerson(pd(), { name: 'Rohan Das', email: 'rohan@lotusretail.example', phone: '+91 9', organization: 'Lotus Retail' });
  assert.equal(made.personId, 43);
  assert.deepEqual(m.last().body, { name: 'Rohan Das', email: [{ value: 'rohan@lotusretail.example', primary: true, label: 'work' }], phone: [{ value: '+91 9', primary: true, label: 'work' }], org_id: 9 });
});
test('pipedrive.deal: links the person and parses the value; bad token is explained', async () => {
  mock().on('GET', /persons\/search/, { body: { data: { items: [{ item: { id: 42, name: 'Priya' } }] } } }).on('POST', u => u.pathname === '/v1/deals', { body: { data: { id: 100 } } });
  const d: any = await pipedriveDeal(pd(), { title: 'Pilot', value: '1,80,000', currency: 'inr', person: 'priya@kaverifoods.example' });
  assert.deepEqual(m.last().body, { title: 'Pilot', value: 180000, currency: 'INR', person_id: 42 });
  assert.equal(d.dealId, 100);
  mock().on('POST', /deals/, { status: 401, body: { error: 'unauthorized' } });
  await assert.rejects(pipedriveDeal(pd(), { title: 'x', value: '', currency: '', person: '' }), /refused the API token/);
});
