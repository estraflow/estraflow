import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import * as db from '@estraflow/backend';
import { startApp, signUp, cleanup, engine, apiDoc, json, type TestUser } from './helpers.js';
import { pkceChallenge, validRedirectUri } from '../../src/ai/oauth.js';

let app: Awaited<ReturnType<typeof startApp>>, u: TestUser;
const clients: string[] = [];
const REDIRECT = 'https://claude.example/api/mcp/auth_callback';

before(async () => {
  engine.install(); app = await startApp(); u = await signUp('oauth');
  await db.createWorkflow(u.ws, 'Translate text', '', apiDoc(), { enabled: true, allowBuild: false, confirm: true });
});
after(async () => {
  if (clients.length) await db.q(`delete from ai_oauth_clients where client_id = any($1)`, [clients]);
  await cleanup(u); await app.app.close(); await db.pool.end();
});

async function register(body: Record<string, unknown> = {}) {
  const r = await fetch(`${app.url}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT], ...body }) });
  const b = await json(r); if (b.client_id) clients.push(b.client_id); return { status: r.status, body: b };
}
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

/** Run the authorize step as the signed-in user and return the code from the redirect. */
async function authorize(clientId: string, verifier: string, access: 'run' | 'build' = 'run', decision = 'allow') {
  const q = { response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', state: 'st-123', scope: 'run build' };
  const page = await fetch(`${app.url}/oauth/authorize?${form(q)}`, { headers: { cookie: u.cookie }, redirect: 'manual' });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Allow Claude to use EstraFlow\?/);
  assert.match(html, /Run only/); assert.match(html, /Run and build/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  const csrf = html.match(/name="csrf" value="([^"]+)"/)![1];
  const ws = html.match(/name="workspace" value="([^"]+)"/)![1];
  const r = await fetch(`${app.url}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie: u.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: form({ ...q, csrf, workspace: ws, access, decision }) });
  assert.equal(r.status, 302);
  return new URL(r.headers.get('location')!);
}
async function token(body: Record<string, string>) {
  const r = await fetch(`${app.url}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form(body) });
  return { status: r.status, body: await json(r) };
}
const mcpList = (tok: string) => fetch(`${app.url}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });

test('metadata documents describe the resource and the authorization server', async () => {
  const pr = await json(await fetch(`${app.url}/.well-known/oauth-protected-resource/mcp`));
  assert.match(pr.resource, /\/mcp$/);
  assert.equal(pr.authorization_servers.length, 1);
  const as = await json(await fetch(`${app.url}/.well-known/oauth-authorization-server`));
  assert.equal(as.issuer, pr.authorization_servers[0]);
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.match(as.registration_endpoint, /\/oauth\/register$/);
  assert.ok(as.grant_types_supported.includes('refresh_token'));
});

test('redirect URI rules', () => {
  assert.ok(validRedirectUri('https://claude.ai/api/mcp/auth_callback'));
  assert.ok(validRedirectUri('http://localhost:33418/callback'));
  assert.ok(validRedirectUri('http://127.0.0.1:5000/cb'));
  assert.ok(!validRedirectUri('http://evil.example/cb'));
  assert.ok(!validRedirectUri('javascript:alert(1)'));
  assert.ok(!validRedirectUri('https://x.example/cb#frag'));
});

test('dynamic client registration', async () => {
  const ok = await register();
  assert.equal(ok.status, 201);
  assert.match(ok.body.client_id, /^efc_/);
  assert.equal(ok.body.token_endpoint_auth_method, 'none');
  assert.equal(ok.body.client_secret, undefined);
  const conf = await register({ token_endpoint_auth_method: 'client_secret_post' });
  assert.match(conf.body.client_secret, /^efcs_/);
  assert.equal((await register({ redirect_uris: ['http://evil.example/cb'] })).status, 400);
  assert.equal((await register({ redirect_uris: [] })).status, 400);
});

test('authorize without a session redirects to the EstraFlow login with next', async () => {
  const { body } = await register();
  const q = form({ response_type: 'code', client_id: body.client_id, redirect_uri: REDIRECT, code_challenge: pkceChallenge('v'.repeat(50)), code_challenge_method: 'S256' });
  const r = await fetch(`${app.url}/oauth/authorize?${q}`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  const loc = r.headers.get('location')!;
  assert.match(loc, /\/#\/login\?next=/);
  assert.match(decodeURIComponent(loc.split('next=')[1]), /\/oauth\/authorize\?response_type=code/);
});

test('authorize rejects unknown clients and redirect URIs on the page, and missing PKCE by redirect', async () => {
  const { body } = await register();
  const bad = await fetch(`${app.url}/oauth/authorize?${form({ response_type: 'code', client_id: 'efc_nope', redirect_uri: REDIRECT })}`, { headers: { cookie: u.cookie }, redirect: 'manual' });
  assert.equal(bad.status, 400);
  const wrongUri = await fetch(`${app.url}/oauth/authorize?${form({ response_type: 'code', client_id: body.client_id, redirect_uri: 'https://other.example/cb' })}`, { headers: { cookie: u.cookie }, redirect: 'manual' });
  assert.equal(wrongUri.status, 400);
  const noPkce = await fetch(`${app.url}/oauth/authorize?${form({ response_type: 'code', client_id: body.client_id, redirect_uri: REDIRECT, state: 's' })}`, { headers: { cookie: u.cookie }, redirect: 'manual' });
  assert.equal(noPkce.status, 302);
  const loc = new URL(noPkce.headers.get('location')!);
  assert.equal(loc.searchParams.get('error'), 'invalid_request');
  assert.equal(loc.searchParams.get('state'), 's');
});

test('full flow: consent, code + PKCE, token works on /mcp, refresh rotates, code cannot be reused', async () => {
  const { body: client } = await register();
  const verifier = randomBytes(40).toString('base64url');
  const loc = await authorize(client.client_id, verifier, 'run');
  assert.equal(loc.origin + loc.pathname, REDIRECT);
  assert.equal(loc.searchParams.get('state'), 'st-123');
  assert.ok(loc.searchParams.get('iss'));
  const code = loc.searchParams.get('code')!;

  const wrong = await token({ grant_type: 'authorization_code', code, code_verifier: randomBytes(40).toString('base64url'), client_id: client.client_id, redirect_uri: REDIRECT });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error, 'invalid_grant');

  // The wrong verifier used the code up: a fresh code for the real exchange.
  const code2 = (await authorize(client.client_id, verifier, 'run')).searchParams.get('code')!;
  const t = await token({ grant_type: 'authorization_code', code: code2, code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.match(t.body.access_token, /^ef_/);
  assert.match(t.body.refresh_token, /^efr_/);
  assert.equal(t.body.token_type, 'Bearer');
  assert.equal(t.body.scope, 'run');
  assert.equal(t.body.expires_in, 3600);

  const reuse = await token({ grant_type: 'authorization_code', code: code2, code_verifier: verifier, client_id: client.client_id });
  assert.equal(reuse.body.error, 'invalid_grant');

  const tools = await json(await mcpList(t.body.access_token));
  const names = tools.result.tools.map((x: any) => x.name);
  assert.ok(names.includes('translate_text'));
  assert.ok(!names.includes('create_workflow'), 'Run only');
  const tokens = await db.listApiTokens(u.ws);
  assert.ok(tokens.some(x => x.name === 'AI app: Claude'));

  const r = await token({ grant_type: 'refresh_token', refresh_token: t.body.refresh_token, client_id: client.client_id });
  assert.equal(r.status, 200);
  assert.notEqual(r.body.access_token, t.body.access_token);
  assert.equal((await mcpList(t.body.access_token)).status, 401, 'old access token is revoked');
  assert.equal((await mcpList(r.body.access_token)).status, 200);
  const again = await token({ grant_type: 'refresh_token', refresh_token: t.body.refresh_token, client_id: client.client_id });
  assert.equal(again.body.error, 'invalid_grant', 'old refresh token no longer works');

  const audits = (await db.q(`select action from audit_log where workspace_id=$1 and action like 'ai.connection.%'`, [u.ws])).rows.map(x => x.action);
  assert.ok(audits.includes('ai.connection.authorized') && audits.includes('ai.connection.created'));
});

test('Run and build scope; expired access tokens get 401 invalid_token; revoking the token disconnects', async () => {
  const { body: client } = await register({ token_endpoint_auth_method: 'client_secret_post' });
  const verifier = randomBytes(40).toString('base64url');
  const code = (await authorize(client.client_id, verifier, 'build')).searchParams.get('code')!;
  const noSecret = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id });
  assert.equal(noSecret.status, 401);
  const code2 = (await authorize(client.client_id, verifier, 'build')).searchParams.get('code')!;
  const t = await token({ grant_type: 'authorization_code', code: code2, code_verifier: verifier, client_id: client.client_id, client_secret: client.client_secret });
  assert.equal(t.body.scope, 'run build');
  const names = (await json(await mcpList(t.body.access_token))).result.tools.map((x: any) => x.name);
  assert.ok(names.includes('create_workflow'));

  await db.q(`update ai_oauth_grants set access_expires_at=now() - interval '1 minute' where client_id=$1`, [client.client_id]);
  const exp = await mcpList(t.body.access_token);
  assert.equal(exp.status, 401);
  assert.match(exp.headers.get('www-authenticate')!, /invalid_token/);

  const grant = (await db.q(`select api_token_id from ai_oauth_grants where client_id=$1`, [client.client_id])).rows[0];
  await db.revokeApiToken(u.ws, grant.api_token_id);
  const r = await token({ grant_type: 'refresh_token', refresh_token: t.body.refresh_token, client_id: client.client_id, client_secret: client.client_secret });
  assert.equal(r.body.error, 'invalid_grant');
  assert.match(r.body.error_description, /disconnected/);
});

test('deny redirects with access_denied; forged consent is rejected', async () => {
  const { body: client } = await register();
  const loc = await authorize(client.client_id, randomBytes(40).toString('base64url'), 'run', 'deny');
  assert.equal(loc.searchParams.get('error'), 'access_denied');
  const forged = await fetch(`${app.url}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie: u.cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: pkceChallenge('x'.repeat(50)), code_challenge_method: 'S256', csrf: 'forged', workspace: u.ws, access: 'build', decision: 'allow' }) });
  assert.equal(forged.status, 400);
});
