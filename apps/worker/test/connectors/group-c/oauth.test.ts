/**
 * Group C sign-ins against a local mock OAuth server and the shared Postgres: start (authorize URL, PKCE, scopes),
 * callback (token exchange, client auth, account label and meta), refresh, and deferred Google/Microsoft permissions.
 * Fictional data; creates its own workspace and deletes it afterwards.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

const APPS = ['salesforce', 'quickbooks', 'xero', 'zohobooks', 'dropbox', 'zoom'] as const;
Object.assign(process.env, {
  PUBLIC_URL: 'http://localhost:8803',
  SALESFORCE_CLIENT_ID: 'sf-client', SALESFORCE_CLIENT_SECRET: 'sf-secret', SALESFORCE_LOGIN_URL: 'https://login.salesforce.com',
  QUICKBOOKS_CLIENT_ID: 'qb-client', QUICKBOOKS_CLIENT_SECRET: 'qb-secret', QUICKBOOKS_SANDBOX: '1',
  XERO_CLIENT_ID: 'xe-client', XERO_CLIENT_SECRET: 'xe-secret',
  ZOHO_BOOKS_CLIENT_ID: 'zb-client', ZOHO_BOOKS_CLIENT_SECRET: 'zb-secret', ZOHO_ACCOUNTS_URL: 'https://accounts.zoho.in',
  DROPBOX_CLIENT_ID: 'db-client', DROPBOX_CLIENT_SECRET: 'db-secret',
  ZOOM_CLIENT_ID: 'zm-client', ZOOM_CLIENT_SECRET: 'zm-secret',
  GOOGLE_CLIENT_ID: 'g-client', GOOGLE_CLIENT_SECRET: 'g-secret', MICROSOFT_CLIENT_ID: 'ms-client', MICROSOFT_CLIENT_SECRET: 'ms-secret',
});

const WS = `ws_connc_oauth_${randomUUID().slice(0, 8)}`;
const TOKEN_PATHS: Record<string, { path: string; auth: 'basic' | 'body'; id: string; secret: string; pkce: boolean }> = {
  salesforce: { path: '/login.salesforce.com/services/oauth2/token', auth: 'body', id: 'sf-client', secret: 'sf-secret', pkce: true },
  quickbooks: { path: '/oauth.platform.intuit.com/oauth2/v1/tokens/bearer', auth: 'basic', id: 'qb-client', secret: 'qb-secret', pkce: false },
  xero: { path: '/identity.xero.com/connect/token', auth: 'basic', id: 'xe-client', secret: 'xe-secret', pkce: false },
  zohobooks: { path: '/accounts.zoho.in/oauth/v2/token', auth: 'body', id: 'zb-client', secret: 'zb-secret', pkce: false },
  dropbox: { path: '/api.dropboxapi.com/oauth2/token', auth: 'body', id: 'db-client', secret: 'db-secret', pkce: true },
  zoom: { path: '/zoom.us/oauth/token', auth: 'basic', id: 'zm-client', secret: 'zm-secret', pkce: true },
};
const challenges = new Map<string, string>();
const refreshes: Record<string, number> = {};
const lastToken: Record<string, Record<string, string>> = {};
let server: http.Server;
let oauth: typeof import('../../../../../packages/backend/src/oauth.js');
let db: typeof import('../../../../../packages/backend/src/db.js');
const readBody = (req: http.IncomingMessage) => new Promise<string>(r => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => r(b)); });
const send = (res: http.ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const bearer = (req: http.IncomingMessage, pre = 'Bearer acc-') => String(req.headers.authorization ?? '').startsWith(pre);

before(async () => {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://mock');
    const app = Object.keys(TOKEN_PATHS).find(a => TOKEN_PATHS[a].path === url.pathname);
    if (app) {
      const T = TOKEN_PATHS[app];
      const p = Object.fromEntries(new URLSearchParams(await readBody(req)));
      lastToken[app] = { ...p, authorization: String(req.headers.authorization ?? '') };
      const [cid, csec] = T.auth === 'basic' ? Buffer.from(String(req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().split(':') : [p.client_id, p.client_secret];
      if (cid !== T.id || csec !== T.secret) return send(res, 401, { error: 'invalid_client' });
      if (p.grant_type === 'authorization_code') {
        if (p.redirect_uri !== `http://localhost:8803/oauth/callback/${app}`) return send(res, 400, { error: 'redirect_uri_mismatch' });
        if (T.pkce && createHash('sha256').update(p.code_verifier ?? '').digest('base64url') !== challenges.get(`${app}:${p.code}`)) return send(res, 400, { error: 'invalid_grant', error_description: 'PKCE' });
        if (!T.pkce && p.code_verifier) return send(res, 400, { error: 'unexpected_verifier' });
        const base: any = { access_token: `acc-${app}-1`, refresh_token: `ref-${app}-1`, token_type: 'bearer' };
        if (app === 'salesforce') return send(res, 200, { ...base, instance_url: 'https://kaveri-dev.my.salesforce.com', id: 'https://login.salesforce.com/id/00D/005', issued_at: String(Date.now()) });
        if (app === 'zohobooks') return send(res, 200, { ...base, api_domain: 'https://www.zohoapis.in', expires_in: 3600 });
        if (app === 'dropbox') return send(res, 200, { ...base, expires_in: 14400, account_id: 'dbid:AAfictional', uid: '1' });
        return send(res, 200, { ...base, expires_in: 3600 });
      }
      if (p.grant_type === 'refresh_token') {
        if (p.refresh_token !== `ref-${app}-1` && p.refresh_token !== `ref-${app}-2`) return send(res, 400, { error: 'invalid_grant' });
        refreshes[app] = (refreshes[app] ?? 0) + 1;
        // Xero, Zoom and QuickBooks rotate refresh tokens; the others keep the old one.
        const rotate = ['xero', 'zoom', 'quickbooks'].includes(app) ? { refresh_token: `ref-${app}-2` } : {};
        return send(res, 200, { access_token: `acc-${app}-r${refreshes[app]}`, ...rotate, ...(app === 'salesforce' ? { instance_url: 'https://kaveri-dev.my.salesforce.com' } : { expires_in: 3600 }) });
      }
    }
    if (url.pathname === '/kaveri-dev.my.salesforce.com/services/oauth2/userinfo') return bearer(req) ? send(res, 200, { email: 'admin@kaverifoods.example', organization_id: '00D', user_id: '005' }) : send(res, 401, {});
    if (url.pathname === '/sandbox-accounts.platform.intuit.com/v1/openid_connect/userinfo') return bearer(req) ? send(res, 200, { sub: 'x', email: 'books@kaverifoods.example', emailVerified: true }) : send(res, 401, {});
    if (url.pathname === '/api.xero.com/connections') return bearer(req) ? send(res, 200, [
      { id: 'c1', tenantId: 'tenant-old', tenantName: 'Old Co', tenantType: 'ORGANISATION', updatedDateUtc: '2026-01-01T00:00:00' },
      { id: 'c2', tenantId: 'tenant-new', tenantName: 'Lotus Retail', tenantType: 'ORGANISATION', updatedDateUtc: '2026-12-26T09:00:00' },
      { id: 'c3', tenantId: 'pm', tenantName: 'Practice', tenantType: 'PRACTICEMANAGER', updatedDateUtc: '2026-12-26T10:00:00' }]) : send(res, 401, {});
    if (url.pathname === '/www.zohoapis.in/books/v3/organizations') return bearer(req, 'Zoho-oauthtoken acc-') ? send(res, 200, { code: 0, organizations: [{ organization_id: 111, name: 'Side Org', is_default_org: false }, { organization_id: 60012345, name: 'Kaveri Foods', is_default_org: true, currency_code: 'INR' }] }) : send(res, 401, {});
    if (url.pathname === '/api.dropboxapi.com/2/users/get_current_account' && req.method === 'POST') return bearer(req) ? send(res, 200, { account_id: 'dbid:AAfictional', email: 'files@kaverifoods.example', name: { display_name: 'Kaveri Files' } }) : send(res, 401, {});
    if (url.pathname === '/api.zoom.us/v2/users/me') return bearer(req) ? send(res, 200, { id: 'zu1', email: 'host@kaverifoods.example', account_id: 'za1', timezone: 'Asia/Kolkata' }) : send(res, 401, {});
    send(res, 404, { error: 'not found' });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  process.env.CONNECTORS_MOCK_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  oauth = await import('../../../../../packages/backend/src/oauth.js');
  db = await import('../../../../../packages/backend/src/db.js');
  await db.migrate();
  await db.q(`insert into workspaces (id, name) values ($1, 'Group C OAuth test (fictional)')`, [WS]);
});
after(async () => {
  await db.q(`delete from oauth_states where workspace_id=$1`, [WS]);
  await db.q(`delete from workspaces where id=$1`, [WS]);
  await db.pool.end();
  server.close();
});

async function start(app: string, code: string, scopes: string[] = [], reconnectId?: string) {
  const { url } = await oauth.startAuthorization(WS, 'user_test', app, { scopes, reconnectId });
  const u = new URL(url);
  if (u.searchParams.get('code_challenge')) challenges.set(`${app}:${code}`, u.searchParams.get('code_challenge')!);
  return { u, state: u.searchParams.get('state')! };
}

test('authorize URLs: endpoints, scopes, PKCE where the app supports it, offline access', async () => {
  const want: Record<string, { at: string; scope: string[]; pkce: boolean; extra?: Record<string, string> }> = {
    salesforce: { at: 'https://login.salesforce.com/services/oauth2/authorize', scope: ['api', 'id', 'refresh_token'], pkce: true },
    quickbooks: { at: 'https://appcenter.intuit.com/connect/oauth2', scope: ['com.intuit.quickbooks.accounting', 'email', 'openid'], pkce: false },
    xero: { at: 'https://login.xero.com/identity/connect/authorize', scope: ['accounting.contacts', 'accounting.invoices', 'accounting.settings.read', 'email', 'offline_access', 'openid', 'profile'], pkce: false },
    zohobooks: { at: 'https://accounts.zoho.in/oauth/v2/auth', scope: ['ZohoBooks.contacts.CREATE', 'ZohoBooks.contacts.READ', 'ZohoBooks.customerpayments.CREATE', 'ZohoBooks.invoices.CREATE', 'ZohoBooks.invoices.READ', 'ZohoBooks.settings.READ'], pkce: false, extra: { access_type: 'offline', prompt: 'consent' } },
    dropbox: { at: 'https://www.dropbox.com/oauth2/authorize', scope: ['account_info.read', 'files.content.read', 'files.content.write', 'files.metadata.read', 'sharing.read', 'sharing.write'], pkce: true, extra: { token_access_type: 'offline' } },
    zoom: { at: 'https://zoom.us/oauth/authorize', scope: ['cloud_recording:read:list_recording_files', 'meeting:write:meeting', 'user:read:user'], pkce: true },
  };
  for (const app of APPS) {
    const { u } = await start(app, 'probe');
    const w = want[app];
    assert.equal(u.origin + u.pathname, w.at, app);
    assert.equal(u.searchParams.get('redirect_uri'), `http://localhost:8803/oauth/callback/${app}`);
    assert.deepEqual(u.searchParams.get('scope')!.split(app === 'zohobooks' ? ',' : ' ').sort(), w.scope.sort(), app);
    assert.equal(!!u.searchParams.get('code_challenge'), w.pkce, `${app} pkce`);
    for (const [k, v] of Object.entries(w.extra ?? {})) assert.equal(u.searchParams.get(k), v, `${app} ${k}`);
  }
  assert.deepEqual(oauth.oauthApps().filter(a => (APPS as readonly string[]).includes(a.app)).map(a => a.configured), APPS.map(() => true));
});

const conns: Record<string, string> = {};
test('callbacks: code exchange with the right client auth, account label and the details steps need', async () => {
  const expect: Record<string, { account: string; meta: Record<string, unknown> }> = {
    salesforce: { account: 'admin@kaverifoods.example', meta: { instanceUrl: 'https://kaveri-dev.my.salesforce.com', orgId: '00D' } },
    quickbooks: { account: 'books@kaverifoods.example', meta: { sandbox: true } },
    xero: { account: 'Lotus Retail', meta: { tenantId: 'tenant-new', organisations: 2 } },
    zohobooks: { account: 'Kaveri Foods', meta: { apiDomain: 'https://www.zohoapis.in', organizationId: '60012345' } },
    dropbox: { account: 'files@kaverifoods.example', meta: { accountId: 'dbid:AAfictional' } },
    zoom: { account: 'host@kaverifoods.example', meta: { zoomUserId: 'zu1', zoomAccountId: 'za1' } },
  };
  for (const app of APPS) {
    const { state } = await start(app, 'c1');
    const r = await oauth.completeAuthorization(app, { code: 'c1', state, ...(app === 'quickbooks' ? { realmId: '9130350000000001' } : {}) });
    assert.equal(r.account, expect[app].account, app);
    const T = TOKEN_PATHS[app];
    if (T.auth === 'basic') { assert.match(lastToken[app].authorization, /^Basic /); assert.equal(lastToken[app].client_secret, undefined, `${app}: secret only in the header`); }
    else assert.equal(lastToken[app].client_secret, T.secret);
    const row = (await db.q(`select meta, real, secret from connections where id=$1`, [r.connectionId])).rows[0];
    assert.equal(row.real, true);
    assert.ok(!String(row.secret).includes(`acc-${app}`), `${app}: tokens are encrypted`);
    for (const [k, v] of Object.entries(expect[app].meta)) assert.deepEqual(row.meta[k], v, `${app} meta.${k}`);
    conns[app] = r.connectionId;
  }
});

test('refresh: expired tokens refresh once; rotated refresh tokens are kept; Salesforce refreshes after a refused token', async () => {
  for (const app of APPS) {
    const id = conns[app];
    const s = await db.getConnectionSecret<any>(WS, id);
    if (app === 'salesforce') {
      assert.equal(s!.secret.expiresAt, null, 'Salesforce sends no expiry');
      assert.equal(await oauth.getAccessToken(WS, id), 'acc-salesforce-1');
      assert.equal(await oauth.getAccessToken(WS, id, { stale: 'acc-salesforce-1' }), 'acc-salesforce-r1');
    } else {
      await db.updateConnectionSecret(id, { ...s!.secret, expiresAt: Date.now() - 1000 }, new Date(Date.now() - 1000));
      const tokens = await Promise.all([1, 2, 3].map(() => oauth.getAccessToken(WS, id)));
      assert.deepEqual(new Set(tokens), new Set([`acc-${app}-r1`]), app);
    }
    assert.equal(refreshes[app], 1, `${app} refreshed exactly once`);
    const after = await db.getConnectionSecret<any>(WS, id);
    assert.equal(after!.secret.refreshToken, ['xero', 'zoom', 'quickbooks'].includes(app) ? `ref-${app}-2` : `ref-${app}-1`, app);
    assert.equal((await oauth.testConnection(WS, id)).ok, true, `${app} test call`);
  }
});

test('a refused refresh marks the connection revoked with a plain message', async () => {
  const id = conns.dropbox;
  const s = await db.getConnectionSecret<any>(WS, id);
  await db.updateConnectionSecret(id, { ...s!.secret, refreshToken: 'gone', expiresAt: Date.now() - 1000 }, new Date(Date.now() - 1000));
  await assert.rejects(oauth.getAccessToken(WS, id), /Dropbox access for files@kaverifoods\.example has expired or was removed/);
  assert.equal((await db.q(`select status from connections where id=$1`, [id])).rows[0].status, 'revoked');
});

test('Google and Microsoft: the new permissions are not in the default sign-in; a step asks for them when needed', async () => {
  const g = new URL((await oauth.startAuthorization(WS, 'user_test', 'google', { scopes: [] })).url).searchParams.get('scope')!;
  for (const s of ['forms.responses.readonly', 'forms.body.readonly', '/auth/documents', '/auth/contacts']) assert.ok(!g.includes(s), `google default excludes ${s}`);
  const g2 = new URL((await oauth.startAuthorization(WS, 'user_test', 'google', { scopes: ['forms', 'docs', 'contacts'] })).url).searchParams.get('scope')!.split(' ');
  for (const s of ['forms.responses.readonly', 'forms.body.readonly', 'documents', 'drive.file', 'contacts']) assert.ok(g2.includes(`https://www.googleapis.com/auth/${s}`), s);
  const ms = new URL((await oauth.startAuthorization(WS, 'user_test', 'microsoft', { scopes: [] })).url).searchParams.get('scope')!;
  assert.ok(!ms.includes('Sites.ReadWrite.All') && !ms.includes('Tasks.ReadWrite'));
  const ms2 = new URL((await oauth.startAuthorization(WS, 'user_test', 'microsoft', { scopes: ['Sites.ReadWrite.All', 'Tasks.ReadWrite'] })).url).searchParams.get('scope')!.split(' ');
  assert.ok(ms2.includes('https://graph.microsoft.com/Sites.ReadWrite.All') && ms2.includes('https://graph.microsoft.com/Tasks.ReadWrite'));
});
