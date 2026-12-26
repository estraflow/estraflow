/** Pickers (options lists) and the approval email. Provider calls are answered by a stubbed fetch; no network. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { demoOptions, realOptions, PASTE_LINK_HINT } from '../src/connectors/options.js';
import { approvalMessage } from '../src/hooks.js';
import type { ConnCtx } from '../src/connectors/http.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const calls: string[] = [];
function stub(routes: [RegExp, number, unknown][]) {
  calls.length = 0;
  globalThis.fetch = (async (url: any) => {
    const u = String(url); calls.push(u);
    const hit = routes.find(([re]) => re.test(u));
    if (!hit) return new Response(JSON.stringify({ error: { message: 'no route' } }), { status: 404 });
    return new Response(JSON.stringify(hit[2]), { status: hit[1], headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}
const ctx = (app: string, name: string): ConnCtx => ({ ws: 'ws_t', connectionId: 'c1', app, name, account: 'demo@yourcompany.example', meta: {}, secret: {}, token: async () => 'tok' });

test('demo options are realistic and follow the parent', () => {
  assert.ok(demoOptions('sheets').some(o => o.label === 'Leads'));
  assert.deepEqual(demoOptions('sheetTabs', 'Sales tracker').map(o => o.value), ['This week', 'Yesterday', 'Targets']);
  assert.ok(demoOptions('slackChannels').every(o => o.value.startsWith('#')));
  assert.deepEqual(demoOptions('teamsChannels', 'Sales').map(o => o.value), ['General', 'Leads']);
  assert.equal(demoOptions('calendars', '', 'microsoft')[0].value, 'Calendar');
  assert.ok(demoOptions('airtableBases')[0].value.startsWith('app'));
});

test('Google Sheets: recent sheets from Drive; without Drive access, ask for the link', async () => {
  stub([[/drive\/v3\/files/, 200, { files: [{ id: 'sheet123', name: 'Leads', modifiedTime: new Date().toISOString() }] }]]);
  const r = await realOptions(ctx('google', 'Google'), 'sheets');
  assert.deepEqual(r.options, [{ value: 'https://docs.google.com/spreadsheets/d/sheet123', label: 'Leads', hint: 'Edited today' }]);
  assert.match(calls[0], /mimeType%3D%27application%2Fvnd.google-apps.spreadsheet%27/);
  stub([[/drive\/v3\/files/, 403, { error: { message: 'Insufficient Permission' } }]]);
  const denied = await realOptions(ctx('google', 'Google'), 'sheets');
  assert.deepEqual(denied, { options: [], demo: false, hint: PASTE_LINK_HINT });
});

test('Google Sheets: tabs and column names of a sheet', async () => {
  stub([[/values\//, 200, { values: [['Name', 'Email', '', 'Status']] }], [/spreadsheets\/abcdefghijklmnopqrstuvwxyz0123456789/, 200, { sheets: [{ properties: { title: 'Leads' } }, { properties: { title: 'Archive' } }] }]]);
  const link = 'https://docs.google.com/spreadsheets/d/abcdefghijklmnopqrstuvwxyz0123456789/edit';
  assert.deepEqual((await realOptions(ctx('google', 'Google'), 'sheetTabs', link)).options.map(o => o.value), ['Leads', 'Archive']);
  const cols = await realOptions(ctx('google', 'Google'), 'sheetColumns', link);
  assert.deepEqual(cols.options.map(o => o.value), ['Name', 'Email', 'Status']);
  assert.match(calls.at(-1)!, /Leads'!1%3A1|Leads%27!1%3A1/);
  await assert.rejects(realOptions(ctx('google', 'Google'), 'sheetTabs', ''), /Choose the sheet first/);
});

test('Slack channels, Airtable tables, Notion databases', async () => {
  stub([[/conversations\.list/, 200, { ok: true, channels: [{ name: 'sales', is_member: true }, { name: 'secret', is_private: true }] }]]);
  assert.deepEqual((await realOptions(ctx('slack', 'Slack'), 'slackChannels')).options, [{ value: '#sales', label: '#sales' }, { value: '#secret', label: '#secret', hint: 'Private' }]);
  stub([[/conversations\.list/, 200, { ok: false, error: 'token_revoked' }]]);
  await assert.rejects(realOptions(ctx('slack', 'Slack'), 'slackChannels'), /Reconnect Slack/);
  stub([[/meta\/bases\/appAAAAAAAAAAAAAA\/tables/, 200, { tables: [{ name: 'Leads' }, { name: 'Deals' }] }]]);
  assert.deepEqual((await realOptions(ctx('airtable', 'Airtable'), 'airtableTables', 'appAAAAAAAAAAAAAA')).options.map(o => o.value), ['Leads', 'Deals']);
  stub([[/notion\.com\/v1\/search/, 200, { results: [{ title: [{ plain_text: 'Meeting notes' }] }] }]]);
  assert.deepEqual((await realOptions(ctx('notion', 'Notion'), 'notionDatabases')).options.map(o => o.value), ['Meeting notes']);
});

test('approval email: plain text with a link to the approvals inbox', () => {
  const m = approvalMessage({ workflowName: 'Invoice check', message: 'Approve invoice INV-2041 from Northwind Supplies?' });
  assert.equal(m.subject, 'EstraFlow: "Invoice check" needs your OK');
  assert.match(m.text, /Approve invoice INV-2041/);
  assert.match(m.link, /\/#\/approvals$/);
  assert.ok(m.text.includes(m.link));
});
