/**
 * Group C actions against a mocked fetch: request shapes, upserts, error mapping, bookmarks and token refresh.
 * Fictional data only. The bookmark tests use a throwaway workspace in the shared dev database.
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { q, pool, findRows } from '@estraflow/backend';
import { FetchMock, fakeCtx } from '../helpers.js';
import { StepError } from '../../../src/errors.js';
import { runInfo, BOOKMARKS_TABLE, keyValues } from '../../../src/connectors/extra/c/shared.js';
import { gformsResponses, gdocsTemplate, gcontactsCreate, gcontactsFind, formId, rebuildRequests } from '../../../src/connectors/extra/c/google.js';
import { sharepointAdd, sharepointFind, todoCreate, msformsResponses, siteAddress } from '../../../src/connectors/extra/c/microsoft.js';
import { salesforceLead, salesforceContact, salesforceFind } from '../../../src/connectors/extra/c/salesforce.js';
import { quickbooksCustomer, quickbooksInvoice } from '../../../src/connectors/extra/c/quickbooks.js';
import { xeroContact, xeroInvoice } from '../../../src/connectors/extra/c/xero.js';
import { zohobooksCustomer, zohobooksInvoice, zohobooksPayment } from '../../../src/connectors/extra/c/zohobooks.js';
import { dropboxSave, dropboxLink, dropboxNewFiles, asciiJson } from '../../../src/connectors/extra/c/dropbox.js';
import { zoomMeeting, zoomStart } from '../../../src/connectors/extra/c/zoom.js';
import { WORKER_C } from '../../../src/connectors/extra/group-c.js';
import { GROUP_C } from '../../../../../packages/core/src/apps/group-c.js';

const WS = `ws_connc_${randomUUID().slice(0, 8)}`;
let m: FetchMock;
const mock = () => { m?.restore(); return (m = new FetchMock().install()); };
afterEach(() => m?.restore());
const run = { current: runInfo.current };
before(async () => { await q(`insert into workspaces (id, name) values ($1, 'Group C test (fictional)')`, [WS]); });
after(async () => { runInfo.current = run.current; await q(`delete from workspaces where id=$1`, [WS]); await pool.end(); });
const step = (re: RegExp) => (e: any) => e instanceof StepError && re.test(e.message);

const FORM = '1FAIpQLSfakeFormId0000000000000000000';
const DOC = '1fakeTemplateDocId00000000000000000000000';

// ---------------------------------------------------------------- catalogue
test('every group C action has a real implementation and a demo output', () => {
  for (const [t, s] of Object.entries(GROUP_C.steps)) {
    if (s.trigger) continue;
    assert.equal(typeof WORKER_C.implementations[t], 'function', t);
    const d = WORKER_C.demo[t]({ ...Object.fromEntries(s.fields.map(f => [f.k, f.d ?? ''])) });
    assert.ok(d && typeof d === 'object', t);
  }
});

// ---------------------------------------------------------------- Google Forms
test('Google Forms: titles answers by question, filters after the bookmark, moves it only in live runs', async () => {
  runInfo.current = async () => ({ workflowId: 'wf_forms', mode: 'live' });
  const form = { info: { title: 'Book a demo' }, items: [{ title: 'Your name', questionItem: { question: { questionId: 'q1' } } }, { title: 'Topics', questionItem: { question: { questionId: 'q2' } } }] };
  const resp = (id: string, t: string) => ({ responseId: id, lastSubmittedTime: t, respondentEmail: 'priya@kaverifoods.example', answers: { q1: { textAnswers: { answers: [{ value: 'Priya' }] } }, q2: { textAnswers: { answers: [{ value: 'Invoices' }, { value: 'CRM' }] } } } });
  mock().on('GET', u => u.pathname.endsWith(`/forms/${FORM}`), { body: form })
    .on('GET', /\/responses/, { body: { responses: [resp('r2', '2026-12-21T10:00:00Z'), resp('r1', '2026-12-21T09:00:00Z')] } }, 1)
    .on('GET', /\/responses/, { body: {} });
  const ctx = fakeCtx({ app: 'google', name: 'Google', ws: WS });
  const a = await gformsResponses(ctx, { form: `https://docs.google.com/forms/d/${FORM}/edit`, max: '50' });
  assert.equal(a.count, 2);
  assert.deepEqual(a.responses[0], { responseId: 'r1', submittedAt: '2026-12-21T09:00:00Z', email: 'priya@kaverifoods.example', answers: { 'Your name': 'Priya', Topics: 'Invoices, CRM' } });
  assert.match(m.seen[1].url.searchParams.get('filter')!, /^timestamp > \d{4}-/, 'first live run: last 24 hours');
  const b = await gformsResponses(ctx, { form: FORM });
  assert.equal(b.count, 0);
  assert.equal(m.last().url.searchParams.get('filter'), 'timestamp > 2026-12-21T10:00:00Z', 'second run continues from the bookmark');
  const rows = await findRows(WS, BOOKMARKS_TABLE, 'key', `wf_forms|gforms:${FORM}`);
  assert.equal((rows[0].data as any).value, '2026-12-21T10:00:00Z');
  // test runs: no filter, no bookmark change
  runInfo.current = async () => ({ workflowId: 'wf_forms', mode: 'test' });
  mock().on('GET', u => u.pathname.endsWith(`/forms/${FORM}`), { body: form }).on('GET', /\/responses/, { body: { responses: [resp('r3', '2026-12-22T10:00:00Z')] } });
  const c = await gformsResponses(ctx, { form: FORM });
  assert.equal(c.count, 1); assert.equal(m.last().url.searchParams.get('filter'), null);
  assert.equal(((await findRows(WS, BOOKMARKS_TABLE, 'key', `wf_forms|gforms:${FORM}`))[0].data as any).value, '2026-12-21T10:00:00Z');
});
test('Google Forms: the public "fill in" link gets a plain explanation', () => {
  assert.throws(() => formId('https://docs.google.com/forms/d/e/1FAIpQLSdPublicId/viewform'), step(/edit page/));
  assert.equal(formId(`https://docs.google.com/forms/d/${FORM}/edit#responses`), FORM);
});

// ---------------------------------------------------------------- Google Docs
test('Google Docs: copies the template, then fills every {{placeholder}}', async () => {
  mock().on('POST', /\/drive\/v3\/files\/.+\/copy/, { body: { id: 'newdoc1', name: 'Proposal for Kaveri Foods' } })
    .on('POST', /:batchUpdate/, { body: { replies: [{ replaceAllText: { occurrencesChanged: 2 } }, { replaceAllText: { occurrencesChanged: 1 } }] } });
  const r = await gdocsTemplate(fakeCtx({ app: 'google', name: 'Google' }), { template: `https://docs.google.com/document/d/${DOC}/edit`, title: 'Proposal for Kaveri Foods', values: 'name = Priya Nair\n{{company}}: Kaveri Foods' });
  assert.deepEqual(m.seen[0].body, { name: 'Proposal for Kaveri Foods' });
  assert.deepEqual(m.seen[1].body.requests[0], { replaceAllText: { containsText: { text: '{{name}}', matchCase: true }, replaceText: 'Priya Nair' } });
  assert.equal(m.seen[1].body.requests[1].replaceAllText.containsText.text, '{{company}}');
  assert.deepEqual({ id: r.documentId, url: r.url, replaced: r.replaced, formatting: r.formatting }, { id: 'newdoc1', url: 'https://docs.google.com/document/d/newdoc1/edit', replaced: 3, formatting: 'all' });
});
test('Google Docs: without Drive access to the template it rebuilds the text (bold, headings) in a new document', async () => {
  const tpl = { body: { content: [
    { paragraph: { paragraphStyle: { namedStyleType: 'HEADING_1' }, elements: [{ textRun: { content: 'Proposal\n', textStyle: {} } }] } },
    { paragraph: { elements: [{ textRun: { content: 'Dear ', textStyle: {} } }, { textRun: { content: '{{name}}', textStyle: { bold: true } } }, { textRun: { content: '\n', textStyle: {} } }] } },
  ] } };
  mock().on('POST', /\/copy/, { status: 404, body: { error: { message: 'File not found' } } })
    .on('GET', new RegExp(`/documents/${DOC}`), { body: tpl })
    .on('POST', /docs\.googleapis\.com\/v1\/documents$/, { body: { documentId: 'built1' } })
    .on('POST', /:batchUpdate/, { body: { replies: [{ replaceAllText: { occurrencesChanged: 1 } }] } });
  const r = await gdocsTemplate(fakeCtx({ app: 'google', name: 'Google' }), { template: DOC, title: 'X', values: 'name = Priya' });
  assert.equal(r.formatting, 'basic');
  const reqs = m.seen[3].body.requests;
  assert.deepEqual(reqs[0], { insertText: { location: { index: 1 }, text: 'Proposal\nDear {{name}}' } });
  assert.ok(reqs.some((x: any) => x.updateParagraphStyle?.paragraphStyle.namedStyleType === 'HEADING_1' && x.updateParagraphStyle.range.startIndex === 1));
  assert.ok(reqs.some((x: any) => x.updateTextStyle?.textStyle.bold && x.updateTextStyle.range.startIndex === 15 && x.updateTextStyle.range.endIndex === 23));
  assert.deepEqual(rebuildRequests({ body: { content: [] } }), []);
  assert.deepEqual(keyValues('a = 1\n\nb: two = 2\n  {{c}} = 3'), { a: '1', b: 'two = 2', c: '3' });
});
test('Google Docs: a template the account cannot open gets a plain error', async () => {
  mock().on('POST', /\/copy/, { status: 404, body: {} }).on('GET', /\/documents\//, { status: 404, body: { error: { message: 'Requested entity was not found.' } } });
  await assert.rejects(gdocsTemplate(fakeCtx({ app: 'google', name: 'Google' }), { template: DOC, title: 'X', values: '' }), step(/could not open the template/));
});

// ---------------------------------------------------------------- Google Contacts
test('Google Contacts: create sends names, email, phone and company; find warms up then matches the email exactly', async () => {
  mock().on('POST', /people:createContact/, r => ({ body: { resourceName: 'people/c123', ...r.body } }));
  const c = await gcontactsCreate(fakeCtx({ app: 'google', name: 'Google' }), { name: 'Priya Nair', email: 'Priya@KaveriFoods.example', phone: '+91 90000 00001', company: 'Kaveri Foods' });
  assert.deepEqual(m.seen[0].body, { names: [{ givenName: 'Priya', familyName: 'Nair' }], emailAddresses: [{ value: 'priya@kaverifoods.example' }], phoneNumbers: [{ value: '+91 90000 00001' }], organizations: [{ name: 'Kaveri Foods' }] });
  assert.equal(m.seen[0].url.searchParams.get('personFields'), 'names,emailAddresses,phoneNumbers,organizations');
  assert.equal(c.link, 'https://contacts.google.com/person/c123');
  mock().on('GET', u => u.searchParams.get('query') === '', { body: {} })
    .on('GET', /searchContacts/, { body: { results: [{ person: { resourceName: 'people/c9', names: [{ displayName: 'Other' }], emailAddresses: [{ value: 'priya.n@kaverifoods.example' }] } }, { person: { resourceName: 'people/c1', names: [{ displayName: 'Priya Nair' }], emailAddresses: [{ value: 'priya@kaverifoods.example' }] } }] } });
  const f = await gcontactsFind(fakeCtx({ app: 'google', name: 'Google' }), { email: 'priya@kaverifoods.example' });
  assert.equal(m.seen.length, 2);
  assert.deepEqual([f.found, (f as any).name], [true, 'Priya Nair']);
  await assert.rejects(gcontactsFind(fakeCtx({ app: 'google', name: 'Google' }), { email: 'not-an-email' }), step(/not an email/));
});

// ---------------------------------------------------------------- SharePoint and To Do
test('SharePoint: site link -> site, list by name, add item; find filters a column', async () => {
  assert.equal(siteAddress('https://yourco.sharepoint.com/sites/Sales/Lists/Leads/AllItems.aspx'), '/sites/yourco.sharepoint.com:/sites/Sales');
  assert.equal(siteAddress('https://yourco.sharepoint.com/'), '/sites/yourco.sharepoint.com');
  assert.throws(() => siteAddress('https://example.com/x'), step(/not a SharePoint link/));
  const site = () => mock().on('GET', /\/sites\/yourco\.sharepoint\.com:\/sites\/Sales/, { body: { id: 'yourco.sharepoint.com,s1,w1', displayName: 'Sales' } })
    .on('GET', /\/lists\/Leads/, { body: { id: 'L1', displayName: 'Leads', webUrl: 'https://yourco.sharepoint.com/sites/Sales/Lists/Leads' } });
  site().on('POST', /\/lists\/L1\/items$/, r => ({ status: 201, body: { id: '7', fields: r.body.fields } }));
  const a = await sharepointAdd(fakeCtx({ app: 'microsoft', name: 'Microsoft 365' }), { site: 'https://yourco.sharepoint.com/sites/Sales', list: 'Leads', fields: '{"Title":"Kaveri Foods","Email":"priya@kaverifoods.example"}' });
  assert.deepEqual(m.last().body, { fields: { Title: 'Kaveri Foods', Email: 'priya@kaverifoods.example' } });
  assert.equal(a.itemId, '7');
  site().on('GET', /\/lists\/L1\/items/, { body: { value: [{ id: '7', webUrl: 'u', fields: { '@odata.etag': 'x', Title: "O'Brien Traders" } }] } });
  const f = await sharepointFind(fakeCtx({ app: 'microsoft', name: 'Microsoft 365' }), { site: 'https://yourco.sharepoint.com/sites/Sales', list: 'Leads', field: 'Title', value: "O'Brien Traders", max: '5' });
  assert.equal(m.last().url.searchParams.get('$filter'), "fields/Title eq 'O''Brien Traders'");
  assert.equal(m.last().headers.prefer, 'HonorNonIndexedQueriesWarningMayFailRandomly');
  assert.deepEqual(f.items, [{ id: '7', url: 'u', Title: "O'Brien Traders" }]);
  mock().on('GET', /\/sites\/yourco/, { body: { id: 's', displayName: 'Sales' } }).on('GET', /\/lists\/Nope/, { status: 404, body: {} }).on('GET', /\/lists\?/, { body: { value: [{ displayName: 'Leads' }] } });
  await assert.rejects(sharepointFind(fakeCtx({ app: 'microsoft', name: 'Microsoft 365' }), { site: 'https://yourco.sharepoint.com/sites/Sales', list: 'Nope' }), step(/no list called “Nope”. Lists: Leads/));
});
test('To Do: "Tasks" means the default list; due date and importance are sent', async () => {
  mock().on('GET', /\/me\/todo\/lists/, { body: { value: [{ id: 'A', displayName: 'Errands', wellknownListName: 'none' }, { id: 'D', displayName: 'Tasks', wellknownListName: 'defaultList' }] } })
    .on('POST', /\/me\/todo\/lists\/D\/tasks/, { status: 201, body: { id: 't1', status: 'notStarted' } });
  const r = await todoCreate(fakeCtx({ app: 'microsoft', name: 'Microsoft 365', timezone: 'Asia/Kolkata' }), { title: 'Call Kaveri Foods', list: 'Tasks', notes: 'About the renewal', due: '2027-01-15', importance: 'High' });
  assert.deepEqual(m.last().body, { title: 'Call Kaveri Foods', importance: 'high', body: { content: 'About the renewal', contentType: 'text' }, dueDateTime: { dateTime: '2027-01-15T00:00:00', timeZone: 'Asia/Kolkata' } });
  assert.equal(r.list, 'Tasks');
  await assert.rejects(todoCreate(fakeCtx({ app: 'microsoft', name: 'Microsoft 365' }), { title: 'x', due: '15/01/2027' }), step(/date like 2027-01-15/));
});
test('Microsoft Forms: reads the form’s Excel table after the bookmark', async () => {
  runInfo.current = async () => ({ workflowId: 'wf_msf', mode: 'live' });
  const serial = (ms: number) => ms / 86_400_000 + 25569;
  const old = serial(Date.now() - 3 * 86_400_000), fresh = serial(Date.now() - 3600_000);
  const tables = () => mock().on('GET', /\/workbook\/tables\?/, { body: { value: [{ name: 'Table1' }] } })
    .on('GET', /headerRowRange/, { body: { values: [['ID', 'Start time', 'Completion time', 'Email', 'Your name']] } });
  tables().on('GET', /\/rows/, { body: { value: [{ values: [[1, old, old, 'anonymous', 'Old answer']] }, { values: [[2, fresh, fresh, 'anonymous', 'Meera']] }] } });
  const ctx = fakeCtx({ app: 'microsoft', name: 'Microsoft 365', ws: WS });
  const a = await msformsResponses(ctx, { workbook: 'Event sign-ups.xlsx', table: '' });
  assert.equal(a.count, 1);
  assert.equal(a.responses[0]['Your name'], 'Meera');
  assert.match(String(a.responses[0]['Completion time']), /^\d{4}-\d{2}-\d{2}T/);
  tables().on('GET', /\/rows/, { body: { value: [{ values: [[1, old, old, 'a', 'Old answer']] }, { values: [[2, fresh, fresh, 'a', 'Meera']] }, { values: [[3, fresh, fresh, 'a', 'Arun']] }] } });
  const b = await msformsResponses(ctx, { workbook: 'Event sign-ups.xlsx' });
  assert.deepEqual(b.responses.map((r: any) => r['Your name']), ['Arun']);
});

// ---------------------------------------------------------------- Salesforce
const sfCtx = () => fakeCtx({ app: 'salesforce', name: 'Salesforce', meta: { instanceUrl: 'https://kaveri-dev.my.salesforce.com' } });
test('Salesforce: lead upsert updates an existing lead by email (no placeholder company) or creates one', async () => {
  mock().on('GET', /\/query/, { body: { records: [{ Id: '00Q1' }] } }).on('PATCH', /\/sobjects\/Lead\/00Q1/, { status: 200 });
  const u = await salesforceLead(sfCtx(), { email: 'priya@kaverifoods.example', name: 'Priya Nair', phone: '+91 90000 00001' });
  assert.match(decodeURIComponent(m.seen[0].url.search), /WHERE Email = 'priya@kaverifoods.example' AND IsConverted = false/);
  assert.ok(m.seen[0].url.pathname.includes('/services/data/v68.0/query'));
  assert.deepEqual(m.seen[1].body, { FirstName: 'Priya', LastName: 'Nair', Phone: '+91 90000 00001' });
  assert.deepEqual([u.leadId, u.created, u.url], ['00Q1', false, 'https://kaveri-dev.my.salesforce.com/lightning/r/Lead/00Q1/view']);
  mock().on('GET', /\/query/, { body: { records: [] } }).on('POST', /\/sobjects\/Lead\//, { status: 201, body: { id: '00Q2', success: true } });
  const c = await salesforceLead(sfCtx(), { email: "o'brien@traders.example", name: 'Sam' });
  assert.match(decodeURIComponent(m.seen[0].url.search), /Email = 'o\\'brien@traders.example'/, 'quotes are escaped');
  assert.deepEqual(m.seen[1].body, { Email: "o'brien@traders.example", LastName: 'Sam', Company: 'Not given' });
  assert.equal(c.created, true);
  mock().on('GET', /\/query/, { body: { records: [] } }).on('POST', /\/sobjects\/Lead\//, { status: 400, body: [{ message: 'Status: bad value for restricted picklist field: Hot', errorCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST' }] });
  await assert.rejects(salesforceLead(sfCtx(), { email: 'a@b.example', status: 'Hot' }), step(/did not accept this: Status: bad value/));
  await assert.rejects(salesforceLead(fakeCtx({ app: 'salesforce', name: 'Salesforce' }), { email: 'a@b.example' }), step(/Reconnect Salesforce/));
});
test('Salesforce: contact upsert and find; an expired session refreshes once', async () => {
  mock().on('GET', /\/query/, { status: 401, body: [{ message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' }] }, 1)
    .on('GET', /\/query/, { body: { records: [] } }).on('POST', /\/sobjects\/Contact\//, { status: 201, body: { id: '0031' } });
  const ctx = sfCtx();
  const r = await salesforceContact(ctx, { email: 'rohan@lotusretail.example', name: 'Rohan Das', title: 'Owner' });
  assert.deepEqual(ctx.refreshed, ['tok-1']);
  assert.deepEqual(m.last().body, { Email: 'rohan@lotusretail.example', FirstName: 'Rohan', LastName: 'Das', Title: 'Owner' });
  assert.equal(r.contactId, '0031');
  mock().on('GET', /\/query/, { body: { records: [{ attributes: { type: 'Account' }, Id: '0011', Name: 'Lotus Retail' }] } });
  const f = await salesforceFind(sfCtx(), { object: 'account', field: 'Name', value: 'Lotus Retail', max: '5' });
  assert.match(decodeURIComponent(m.last().url.search), /SELECT FIELDS\(STANDARD\) FROM Account WHERE Name = 'Lotus Retail' LIMIT 5/);
  assert.deepEqual(f.first, { Id: '0011', Name: 'Lotus Retail', url: 'https://kaveri-dev.my.salesforce.com/lightning/r/Account/0011/view' });
  await assert.rejects(salesforceFind(sfCtx(), { object: 'Contact', field: 'Email; DROP', value: 'x' }), step(/not a Salesforce field name/));
});

// ---------------------------------------------------------------- QuickBooks
const qbCtx = (sandbox = true) => fakeCtx({ app: 'quickbooks', name: 'QuickBooks', meta: { realmId: '9130350000000001', sandbox } });
test('QuickBooks: customer reuses a match by email, otherwise creates one (sandbox host, minor version 75)', async () => {
  mock().on('GET', /\/query/, { body: { QueryResponse: { Customer: [{ Id: '58', DisplayName: 'Kaveri Foods', PrimaryEmailAddr: { Address: 'priya@kaverifoods.example' } }] } } });
  const a = await quickbooksCustomer(qbCtx(), { name: 'Kaveri Foods', email: 'priya@kaverifoods.example' });
  assert.equal(m.seen[0].url.host + m.seen[0].url.pathname, 'sandbox-quickbooks.api.intuit.com/v3/company/9130350000000001/query');
  assert.equal(m.seen[0].url.searchParams.get('minorversion'), '75');
  assert.equal(m.seen[0].url.searchParams.get('query'), "select * from Customer where PrimaryEmailAddr = 'priya@kaverifoods.example'");
  assert.deepEqual([a.customerId, a.created], ['58', false]);
  mock().on('GET', /\/query/, { body: { QueryResponse: {} } }).on('POST', /\/customer/, r => ({ body: { Customer: { Id: '59', ...r.body } } }));
  const b = await quickbooksCustomer(qbCtx(false), { name: 'Lotus Retail', email: 'rohan@lotusretail.example', company: 'Lotus Retail Pvt', phone: '+91 90000 00002' });
  assert.equal(m.last().url.host, 'quickbooks.api.intuit.com');
  assert.deepEqual(m.last().body, { DisplayName: 'Lotus Retail', PrimaryEmailAddr: { Address: 'rohan@lotusretail.example' }, CompanyName: 'Lotus Retail Pvt', PrimaryPhone: { FreeFormNumber: '+91 90000 00002' } });
  assert.equal(b.created, true);
  await assert.rejects(quickbooksCustomer(fakeCtx({ app: 'quickbooks', name: 'QuickBooks' }), { name: 'x' }), step(/Reconnect QuickBooks/));
});
test('QuickBooks: invoice finds the customer and the first service item, one line for the amount', async () => {
  mock().on('GET', u => /Customer/.test(u.searchParams.get('query') ?? ''), { body: { QueryResponse: { Customer: [{ Id: '58', DisplayName: 'Kaveri Foods', PrimaryEmailAddr: { Address: 'priya@kaverifoods.example' } }] } } })
    .on('GET', u => /Item/.test(u.searchParams.get('query') ?? ''), { body: { QueryResponse: { Item: [{ Id: '1', Name: 'Services' }] } } })
    .on('POST', /\/invoice/, { body: { Invoice: { Id: '130', DocNumber: '1037', TotalAmt: 25000, Balance: 25000, DueDate: '2027-01-31' } } });
  const r = await quickbooksInvoice(qbCtx(), { customer: 'priya@kaverifoods.example', description: 'December retainer', amount: '25,000', due: '2027-01-31' });
  assert.deepEqual(m.last().body, { CustomerRef: { value: '58' }, Line: [{ DetailType: 'SalesItemLineDetail', Amount: 25000, Description: 'December retainer', SalesItemLineDetail: { ItemRef: { value: '1', name: 'Services' }, Qty: 1, UnitPrice: 25000 } }], DueDate: '2027-01-31', BillEmail: { Address: 'priya@kaverifoods.example' } });
  assert.equal(r.url, 'https://app.sandbox.qbo.intuit.com/app/invoice?txnId=130');
  mock().on('GET', /\/query/, { body: { QueryResponse: {} } });
  await assert.rejects(quickbooksInvoice(qbCtx(), { customer: 'Nobody', description: 'x', amount: '10' }), step(/No QuickBooks customer “Nobody”/));
  await assert.rejects(quickbooksInvoice(qbCtx(), { customer: 'x', description: 'x', amount: 'abc' }), step(/number above zero/));
});

// ---------------------------------------------------------------- Xero
const xCtx = () => fakeCtx({ app: 'xero', name: 'Xero', meta: { tenantId: 'tenant-1' } });
test('Xero: contact by email or new; draft invoice with the tenant header', async () => {
  mock().on('GET', /\/Contacts\?where/, { body: { Contacts: [] } }).on('POST', /\/Contacts$/, r => ({ body: { Contacts: [{ ContactID: 'c-1', ...r.body.Contacts[0] }] } }));
  const c = await xeroContact(xCtx(), { name: 'Lotus Retail', email: 'Rohan@LotusRetail.example', phone: '+91 90000 00002' });
  assert.equal(m.seen[0].url.searchParams.get('where'), 'EmailAddress=="rohan@lotusretail.example"');
  assert.equal(m.seen[0].headers['xero-tenant-id'], 'tenant-1');
  assert.deepEqual(m.last().body, { Contacts: [{ Name: 'Lotus Retail', EmailAddress: 'rohan@lotusretail.example', Phones: [{ PhoneType: 'DEFAULT', PhoneNumber: '+91 90000 00002' }] }] });
  assert.equal(c.created, true);
  mock().on('GET', /\/Contacts\?where/, { body: { Contacts: [{ ContactID: 'c-1', Name: 'Lotus Retail' }] } })
    .on('POST', /\/Invoices$/, { body: { Invoices: [{ InvoiceID: 'i-1', InvoiceNumber: 'INV-0042', Status: 'DRAFT', Total: 18000 }] } });
  const i = await xeroInvoice(xCtx(), { contact: 'Lotus Retail', description: 'Store audit', amount: '18000', account: '200', reference: 'PO-118' });
  const inv = m.last().body.Invoices[0];
  assert.equal(inv.Type, 'ACCREC'); assert.equal(inv.Status, 'DRAFT'); assert.equal(inv.Reference, 'PO-118');
  assert.deepEqual(inv.LineItems, [{ Description: 'Store audit', Quantity: 1, UnitAmount: 18000, AccountCode: '200' }]);
  assert.equal(i.url, 'https://go.xero.com/AccountsReceivable/Edit.aspx?InvoiceID=i-1');
  mock().on('POST', /\/Contacts$/, { status: 400, body: { Elements: [{ ValidationErrors: [{ Message: 'The contact name Lotus Retail is already assigned to another contact.' }] }] } }).on('GET', /Contacts/, { body: { Contacts: [] } });
  await assert.rejects(xeroContact(xCtx(), { name: 'Lotus Retail' }), step(/already assigned/));
});

// ---------------------------------------------------------------- Zoho Books
const zbCtx = () => fakeCtx({ app: 'zohobooks', name: 'Zoho Books', meta: { apiDomain: 'https://www.zohoapis.in', organizationId: '60012345' } });
test('Zoho Books: customer, invoice and payment use the organisation and the Zoho token header', async () => {
  mock().on('GET', /\/books\/v3\/contacts/, { body: { code: 0, contacts: [] } }).on('POST', /\/books\/v3\/contacts/, { body: { code: 0, contact: { contact_id: '460000000026049', contact_name: 'Kaveri Foods' } } });
  const c = await zohobooksCustomer(zbCtx(), { name: 'Kaveri Foods', email: 'priya@kaverifoods.example', company: 'Kaveri Foods Pvt' });
  assert.equal(m.seen[0].url.searchParams.get('organization_id'), '60012345');
  assert.equal(m.seen[0].headers.authorization, 'Zoho-oauthtoken tok-1');
  assert.equal(m.last().body.contact_persons[0].email, 'priya@kaverifoods.example');
  assert.deepEqual([c.customerId, c.created], ['460000000026049', true]);
  mock().on('GET', /\/contacts/, { body: { code: 0, contacts: [{ contact_id: '4600', contact_name: 'Kaveri Foods' }] } })
    .on('POST', /\/invoices/, { body: { code: 0, invoice: { invoice_id: '9001', invoice_number: 'INV-000042', status: 'draft', total: 25000, invoice_url: 'https://books.zoho.in/SecurePayment?x' } } });
  const i = await zohobooksInvoice(zbCtx(), { customer: 'priya@kaverifoods.example', description: 'December retainer', amount: '25000', reference: 'SO-7' });
  assert.deepEqual(m.last().body.line_items, [{ name: 'December retainer', description: 'December retainer', rate: 25000, quantity: 1 }]);
  assert.equal(i.number, 'INV-000042');
  mock().on('GET', /\/invoices/, { body: { code: 0, invoices: [{ invoice_id: '9001', invoice_number: 'INV-000042', customer_id: '4600', customer_name: 'Kaveri Foods', balance: 25000 }] } })
    .on('POST', /\/customerpayments/, { body: { code: 0, payment: { payment_id: 'p1' } } });
  const p = await zohobooksPayment(zbCtx(), { invoice: 'INV-000042', amount: '10000', mode: 'UPI', date: '2027-01-10' });
  assert.deepEqual(m.last().body, { customer_id: '4600', payment_mode: 'others', amount: 10000, date: '2027-01-10', invoices: [{ invoice_id: '9001', amount_applied: 10000 }] });
  assert.equal(p.paymentId, 'p1');
  mock().on('GET', /\/contacts/, { body: { code: 0, contacts: [] } }).on('POST', /\/contacts/, { body: { code: 3062, message: 'This customer has been added already.' } });
  await assert.rejects(zohobooksCustomer(zbCtx(), { name: 'X' }), step(/Zoho Books said: This customer has been added already/));
});

// ---------------------------------------------------------------- Dropbox
test('Dropbox: saves text with an ASCII-safe header; copies from a link and waits for the job', async () => {
  mock().on('POST', /content\.dropboxapi\.com\/2\/files\/upload/, { body: { name: 'Café notes.txt', path_display: '/EstraFlow/Café notes.txt', id: 'id:1', size: 5 } });
  const a = await dropboxSave(fakeCtx({ app: 'dropbox', name: 'Dropbox' }), { folder: '/EstraFlow/', filename: 'Café notes.txt', content: 'hello' });
  assert.equal(m.seen[0].headers['dropbox-api-arg'], asciiJson({ path: '/EstraFlow/Café notes.txt', mode: 'add', autorename: true, mute: false }));
  assert.ok(/^[\x20-\x7e]+$/.test(m.seen[0].headers['dropbox-api-arg']));
  assert.equal(m.seen[0].rawBody, 'hello');
  assert.equal(a.path, '/EstraFlow/Café notes.txt');
  mock().on('POST', /\/files\/save_url$/, { body: { '.tag': 'async_job_id', async_job_id: 'job1' } })
    .on('POST', /check_job_status/, { body: { '.tag': 'in_progress' } }, 1)
    .on('POST', /check_job_status/, { body: { '.tag': 'complete', name: 'po.pdf', path_display: '/Orders/po.pdf', id: 'id:2' } });
  const b = await dropboxSave(fakeCtx({ app: 'dropbox', name: 'Dropbox' }), { folder: 'Orders', filename: 'po.pdf', url: 'https://files.example.com/po.pdf' });
  assert.deepEqual(m.seen[0].body, { path: '/Orders/po.pdf', url: 'https://files.example.com/po.pdf' });
  assert.equal(b.path, '/Orders/po.pdf');
  await assert.rejects(dropboxSave(fakeCtx({ app: 'dropbox', name: 'Dropbox' }), { filename: 'x.txt' }), step(/Write the text to save/));
});
test('Dropbox: share link, or the existing one; a missing file is explained', async () => {
  mock().on('POST', /create_shared_link_with_settings/, { body: { url: 'https://www.dropbox.com/scl/fi/abc/notes.txt?dl=0', path_display: '/EstraFlow/notes.txt' } });
  assert.equal((await dropboxLink(fakeCtx({ app: 'dropbox', name: 'Dropbox' }), { path: '/EstraFlow/notes.txt' })).created, true);
  mock().on('POST', /create_shared_link_with_settings/, { status: 409, body: { error_summary: 'shared_link_already_exists/metadata/..', error: { '.tag': 'shared_link_already_exists' } } })
    .on('POST', /list_shared_links/, { body: { links: [{ url: 'https://www.dropbox.com/scl/fi/old/notes.txt?dl=0' }] } });
  const r = await dropboxLink(fakeCtx({ app: 'dropbox', name: 'Dropbox' }), { path: 'EstraFlow/notes.txt' });
  assert.deepEqual([r.url, r.created], ['https://www.dropbox.com/scl/fi/old/notes.txt?dl=0', false]);
  mock().on('POST', /create_shared_link_with_settings/, { status: 409, body: { error_summary: 'path/not_found/..' } });
  await assert.rejects(dropboxLink(fakeCtx({ app: 'dropbox', name: 'Dropbox' }), { path: '/nope.txt' }), step(/could not find that file/));
});
test('Dropbox: new files since the cursor (trigger helper); a reset cursor starts over', async () => {
  mock().on('POST', /list_folder\/continue/, { body: { entries: [{ '.tag': 'file', name: 'po.pdf', path_display: '/Orders/po.pdf', id: 'id:9', size: 10, server_modified: '2026-12-21T09:30:00Z' }, { '.tag': 'folder', name: 'x' }], cursor: 'c2', has_more: false } });
  const a = await dropboxNewFiles(fakeCtx({ app: 'dropbox', name: 'Dropbox' }), '/Orders', 'c1');
  assert.deepEqual([a.files.map(f => f.name), a.cursor], [['po.pdf'], 'c2']);
  mock().on('POST', /list_folder\/continue/, { status: 409, body: { error_summary: 'reset/..' } })
    .on('POST', /list_folder$/, { body: { entries: [{ '.tag': 'file', name: 'old.pdf', id: 'id:1', server_modified: '2020-01-01T00:00:00Z' }, { '.tag': 'file', name: 'new.pdf', id: 'id:2', server_modified: new Date().toISOString() }], cursor: 'c3', has_more: false } });
  const b = await dropboxNewFiles(fakeCtx({ app: 'dropbox', name: 'Dropbox' }), 'Orders', 'stale');
  assert.deepEqual(m.last().body, { path: '/Orders', recursive: true, include_deleted: false });
  assert.deepEqual([b.files.map(f => f.name), b.cursor], [['new.pdf'], 'c3']);
});

// ---------------------------------------------------------------- Zoom
test('Zoom: scheduled meeting in the workspace time zone, or an instant one; join link back', async () => {
  mock().on('POST', /\/v2\/users\/me\/meetings/, r => ({ status: 201, body: { id: 81234567890, join_url: 'https://zoom.us/j/81234567890?pwd=x', password: 'a1b2', topic: r.body.topic, start_time: '2027-01-12T09:30:00Z', timezone: r.body.timezone, duration: r.body.duration } }));
  const r = await zoomMeeting(fakeCtx({ app: 'zoom', name: 'Zoom', timezone: 'Asia/Kolkata' }), { topic: 'Intro call', start: '2027-01-12 15:00', duration: '45', agenda: 'Pricing' });
  assert.deepEqual(m.last().body, { topic: 'Intro call', type: 2, duration: 45, timezone: 'Asia/Kolkata', settings: { join_before_host: false, waiting_room: true }, start_time: '2027-01-12T15:00:00', agenda: 'Pricing' });
  assert.deepEqual([r.meetingId, r.joinUrl], ['81234567890', 'https://zoom.us/j/81234567890?pwd=x']);
  await zoomMeeting(fakeCtx({ app: 'zoom', name: 'Zoom' }), { topic: 'Now' });
  assert.equal(m.last().body.type, 1);
  assert.equal(zoomStart('2027-01-12T9:05'), '2027-01-12T09:05:00');
  assert.throws(() => zoomStart('next tuesday'), step(/must look like 2027-01-12 15:00/));
});
