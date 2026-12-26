/**
 * OAuth flow against a tiny local mock provider and the shared Postgres:
 * start -> callback -> tokens stored encrypted -> refresh (once, under a lock) -> 401 refresh -> incremental reconnect -> revoked.
 * Creates its own workspace and deletes it afterwards.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

// Provider settings must be in the environment before the backend modules load.
process.env.GOOGLE_CLIENT_ID = 'test-google-client';
process.env.GOOGLE_CLIENT_SECRET = 'test-google-secret';
process.env.PUBLIC_URL = 'http://localhost:8792';

const WS = `ws_conntest_${randomUUID().slice(0, 8)}`;
let server: http.Server;
let mode: 'ok' | 'revoked' = 'ok';
let refreshCalls = 0;
const challenges = new Map<string, string>(); // code -> expected code_challenge
let lastTokenRequest: Record<string, string> = {};

let oauth: typeof import('../../../../packages/backend/src/oauth.js');
let db: typeof import('../../../../packages/backend/src/db.js');

const readBody = (req: http.IncomingMessage) => new Promise<string>(r => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => r(b)); });
const send = (res: http.ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

before(async () => {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://mock');
    if (url.pathname === '/oauth2.googleapis.com/token') {
      const p = Object.fromEntries(new URLSearchParams(await readBody(req)));
      lastTokenRequest = p;
      if (p.client_id !== 'test-google-client' || p.client_secret !== 'test-google-secret') return send(res, 401, { error: 'invalid_client' });
      if (p.grant_type === 'authorization_code') {
        const want = challenges.get(p.code);
        if (!want) return send(res, 400, { error: 'invalid_grant' });
        const got = createHash('sha256').update(p.code_verifier ?? '').digest('base64url');
        if (got !== want) return send(res, 400, { error: 'invalid_grant', error_description: 'PKCE mismatch' });
        if (p.redirect_uri !== 'http://localhost:8792/oauth/callback/google') return send(res, 400, { error: 'redirect_uri_mismatch' });
        // Google sends no new refresh token on the second consent in this mock.
        return send(res, 200, { access_token: `acc-${p.code}`, ...(p.code === 'first' ? { refresh_token: 'ref-1' } : {}), expires_in: 3600, token_type: 'Bearer', scope: 'x', id_token: 'jwt' });
      }
      if (p.grant_type === 'refresh_token') {
        if (mode === 'revoked' || p.refresh_token !== 'ref-1') return send(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        refreshCalls++;
        await new Promise(r => setTimeout(r, 80)); // widen the race window
        return send(res, 200, { access_token: `acc-r${refreshCalls}`, expires_in: 3600, token_type: 'Bearer' });
      }
    }
    if (url.pathname === '/openidconnect.googleapis.com/v1/userinfo') {
      if (!String(req.headers.authorization).startsWith('Bearer acc-')) return send(res, 401, {});
      return send(res, 200, { sub: '1', email: 'sam@example.com' });
    }
    if (url.pathname === '/api.airtable.com/v0/meta/whoami') {
      return req.headers.authorization === 'Bearer good-pat' ? send(res, 200, { id: 'usr1', email: 'ops@example.com' }) : send(res, 401, { error: { type: 'AUTHENTICATION_REQUIRED' } });
    }
    send(res, 404, { error: 'not found' });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  process.env.CONNECTORS_MOCK_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  oauth = await import('../../../../packages/backend/src/oauth.js');
  db = await import('../../../../packages/backend/src/db.js');
  await db.migrate();
  await db.q(`insert into workspaces (id, name) values ($1, 'Connectors test (fictional)')`, [WS]);
});
after(async () => {
  await db.q(`delete from oauth_states where workspace_id=$1`, [WS]);
  await db.q(`delete from workspaces where id=$1`, [WS]);
  await db.pool.end();
  server.close();
});

async function authorize(scopes: string[], code: string, reconnectId?: string) {
  const { url } = await oauth.startAuthorization(WS, 'user_test', 'google', { scopes, reconnectId, returnTo: '/connections' });
  const u = new URL(url);
  challenges.set(code, u.searchParams.get('code_challenge')!);
  return { u, state: u.searchParams.get('state')! };
}

let connId = '';
test('start builds the Google authorize URL with PKCE, offline access and incremental consent', async () => {
  const { u } = await authorize(['drive.file', 'gmail.send'], 'first');
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('client_id'), 'test-google-client');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:8792/oauth/callback/google');
  // One sign-in asks for every Google permission the steps need, except reading the inbox (needs Google's extra review).
  assert.deepEqual(u.searchParams.get('scope')!.split(' ').sort(), ['email', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/spreadsheets', 'openid']);
  assert.ok(!u.searchParams.get('scope')!.includes('gmail.readonly'));
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('include_granted_scopes'), 'true');
  await assert.rejects(oauth.startAuthorization(WS, 'user_test', 'google', { scopes: ['everything'] }), /not a permission of Google/);
  await assert.rejects(oauth.startAuthorization(WS, 'user_test', 'whatsapp', { scopes: [] }), /API key/);
  await assert.rejects(oauth.startAuthorization(WS, 'user_test', 'slack', { scopes: ['chat:write'] }), /not set up on this server/);
});

test('callback exchanges the code (PKCE verified), labels the account and stores tokens encrypted', async () => {
  const { state } = await authorize(['drive.file', 'gmail.send'], 'first');
  const r = await oauth.completeAuthorization('google', { code: 'first', state });
  assert.equal(r.account, 'sam@example.com');
  assert.equal(r.reconnected, false);
  assert.equal(r.returnTo, '/connections');
  connId = r.connectionId;
  const row = (await db.q(`select * from connections where id=$1`, [connId])).rows[0];
  assert.equal(row.real, true);
  assert.equal(row.workspace_id, WS);
  assert.deepEqual([...row.scopes].sort(), ['calendar.readonly', 'drive.file', 'gmail.send', 'sheets']);
  assert.ok(row.token_expires_at > new Date());
  assert.ok(!row.secret.includes('acc-first') && !row.secret.includes('ref-1'), 'secret column must be encrypted');
  assert.ok(!JSON.stringify(row.meta).includes('acc-first'));
  const s = await db.getConnectionSecret<any>(WS, connId);
  assert.equal(s!.secret.accessToken, 'acc-first');
  assert.equal(s!.secret.refreshToken, 'ref-1');
  assert.equal(s!.secret.extra.id_token, undefined);
  // the state works once
  await assert.rejects(oauth.completeAuthorization('google', { code: 'first', state }), /already used/);
});

test('callback explains a cancelled sign-in', async () => {
  const { state } = await authorize(['drive.file'], 'x');
  await assert.rejects(oauth.completeAuthorization('google', { error: 'access_denied', state }), /cancelled the Google sign-in/);
});

test('a valid token is used as is; an expired one is refreshed exactly once under parallel load', async () => {
  assert.equal(await oauth.getAccessToken(WS, connId), 'acc-first');
  assert.equal(refreshCalls, 0);
  const s = await db.getConnectionSecret<any>(WS, connId);
  await db.updateConnectionSecret(connId, { ...s!.secret, expiresAt: Date.now() - 1000 }, new Date(Date.now() - 1000));
  const tokens = await Promise.all(Array.from({ length: 6 }, () => oauth.getAccessToken(WS, connId)));
  assert.deepEqual(new Set(tokens), new Set(['acc-r1']));
  assert.equal(refreshCalls, 1);
  assert.equal(lastTokenRequest.grant_type, 'refresh_token');
  const after = await db.getConnectionSecret<any>(WS, connId);
  assert.equal(after!.secret.refreshToken, 'ref-1', 'refresh token kept when the provider sends none');
});

test('a token the app refused (401) is refreshed once; parallel callers share the new token', async () => {
  const a = await Promise.all([oauth.getAccessToken(WS, connId, { stale: 'acc-r1' }), oauth.getAccessToken(WS, connId, { stale: 'acc-r1' })]);
  assert.deepEqual(a, ['acc-r2', 'acc-r2']);
  assert.equal(refreshCalls, 2);
});

test('reconnect adds permissions to the same connection and keeps the refresh token', async () => {
  const { u, state } = await authorize(['calendar.readonly'], 'second', connId);
  assert.match(u.searchParams.get('scope')!, /calendar\.readonly/);
  assert.match(u.searchParams.get('scope')!, /drive\.file/);
  const r = await oauth.completeAuthorization('google', { code: 'second', state });
  assert.equal(r.connectionId, connId);
  assert.equal(r.reconnected, true);
  const s = await db.getConnectionSecret<any>(WS, connId);
  assert.deepEqual(s!.conn.scopes.sort(), ['calendar.readonly', 'drive.file', 'gmail.send', 'sheets']);
  assert.equal(s!.secret.accessToken, 'acc-second');
  assert.equal(s!.secret.refreshToken, 'ref-1');
});

test('connection test calls the account endpoint', async () => {
  assert.deepEqual(await oauth.testConnection(WS, connId), { ok: true, detail: 'Connected as sam@example.com.' });
});

test('a failed refresh marks the connection revoked with a clear message', async () => {
  mode = 'revoked';
  const s = await db.getConnectionSecret<any>(WS, connId);
  await db.updateConnectionSecret(connId, { ...s!.secret, expiresAt: Date.now() - 1000 }, new Date(Date.now() - 1000));
  await assert.rejects(oauth.getAccessToken(WS, connId), (e: any) => e instanceof oauth.ConnectorAuthError && /Reconnect it in Connections/.test(e.message) && !e.retryable);
  const row = (await db.q(`select status, meta from connections where id=$1`, [connId])).rows[0];
  assert.equal(row.status, 'revoked');
  assert.match(row.meta.lastError, /expired or was removed/);
  await assert.rejects(oauth.getAccessToken(WS, connId), /was revoked/);
  mode = 'ok';
});

test('API-key apps: the key is checked with a cheap call and stored encrypted', async () => {
  const c = await oauth.createTokenConnection(WS, 'tester', 'airtable', '', { token: 'good-pat' });
  assert.equal(c.account, 'ops@example.com');
  assert.equal(c.real, true);
  const row = (await db.q(`select secret, meta from connections where id=$1`, [c.id])).rows[0];
  assert.ok(!row.secret.includes('good-pat'));
  assert.equal(row.meta.hint, '••••-pat');
  await assert.rejects(oauth.createTokenConnection(WS, 'tester', 'airtable', '', { token: 'bad' }), /refused this key/);
  await assert.rejects(oauth.createTokenConnection(WS, 'tester', 'whatsapp', '', { phoneNumberId: '1' }), /“Access token \(system user\)” is required/);
  await assert.rejects(oauth.createTokenConnection(WS, 'tester', 'google', '', {}), /by signing in/);
  await assert.rejects(oauth.createTokenConnection(WS, 'tester', 'stripe', '', { webhookSecret: 'nope' }), /whsec_/);
});

test('oauthApps lists configured OAuth apps and all API-key apps', () => {
  const apps = oauth.oauthApps();
  assert.deepEqual(apps.find(a => a.app === 'google'), { app: 'google', auth: 'oauth', configured: true });
  assert.equal(apps.find(a => a.app === 'slack')!.configured, false);
  assert.equal(apps.find(a => a.app === 'airtable')!.configured, true);
  assert.equal(apps.find(a => a.app === 'estrahq'), undefined);
  assert.equal(oauth.safeReturnTo('//evil.example/x'), null);
  assert.equal(oauth.safeReturnTo('https://evil.example/x'), null);
  assert.equal(oauth.safeReturnTo('/workflows/1'), '/workflows/1');
});
