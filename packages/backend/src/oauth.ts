/**
 * OAuth 2.0 for real connectors (owner: connectors workstream).
 *
 * - Provider configs come from the environment (see docs/connectors-setup.md and .env.example "# --- Connectors ---").
 * - The redirect URI to register with every provider is `${PUBLIC_URL}/oauth/callback/<app>`
 *   (in development: http://localhost:8787/oauth/callback/<app>).
 * - Tokens are stored encrypted in `connections.secret` (real=true). They never reach the browser and are never logged.
 * - Token refresh takes a per-connection Postgres advisory lock, so parallel runs refresh once.
 * - CONNECTORS_MOCK_URL (development and tests only) sends every provider call to a local mock server:
 *   https://host/path becomes ${CONNECTORS_MOCK_URL}/host/path.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { CONNECTORS, DEFERRED_SCOPES } from '@estraflow/core';
import { config } from './config.js';
import { pool, q, createConnection, getConnectionSecret, reconnectConnection, updateConnectionSecret } from './db.js';

import { BACKEND_GROUPS } from './connectors-extra/index.js';
const env = process.env;

// ---------------------------------------------------------------- helpers

/** Rewrites a provider URL to the mock server when CONNECTORS_MOCK_URL is set (dev and tests only). */
export function connectorUrl(url: string): string {
  const mock = env.CONNECTORS_MOCK_URL?.replace(/\/+$/, '');
  if (!mock || env.NODE_ENV === 'production') return url;
  const u = new URL(url);
  return `${mock}/${u.host}${u.pathname}${u.search}`;
}
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const callbackUrl = (app: string) => `${config.publicUrl.replace(/\/+$/, '')}/oauth/callback/${app}`;
const webUrl = () => env.WEB_URL || 'http://localhost:5173';
const STATE_TTL_MS = 15 * 60_000;

/** A plain-English problem the user can fix (shown in the UI or the callback page). */
export class ConnectorAuthError extends Error {
  constructor(message: string, public statusCode = 400, public retryable = false) { super(message); this.name = 'ConnectorAuthError'; }
}

// ---------------------------------------------------------------- providers

export interface TokenSet {
  accessToken: string; refreshToken?: string; tokenType?: string; expiresAt?: number | null;
  /** Provider-specific extras kept with the tokens (e.g. Zoho api_domain, Slack team). */
  extra?: Record<string, unknown>;
}
export interface AccountInfo { account: string; meta?: Record<string, unknown> }
export interface Provider {
  app: string; clientId: string; clientSecret: string;
  authorizeUrl: string; tokenUrl: string;
  pkce: boolean; scopeSep: string; baseScopes: string[];
  /** EstraFlow permission name -> provider scopes. */
  scopeMap: Record<string, string[]>;
  /** Extra query parameters on the authorize URL. */
  authParams?: Record<string, string>;
  /** How the client authenticates at the token endpoint. */
  tokenAuth: 'body' | 'basic'; tokenBody: 'form' | 'json';
  /** Name of the scope query parameter (Slack bot scopes use "scope"; user scopes would be "user_scope"). */
  scopeParam?: string;
  /** Account label (email, workspace name) for a fresh token. */
  account(t: TokenSet, meta: Record<string, unknown>): Promise<AccountInfo>;
}

async function getJson(url: string, token: string, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(connectorUrl(url), { headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...headers }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 401) throw new ConnectorAuthError('The app refused the new access token.', 401);
  if (!res.ok) throw new ConnectorAuthError(`Could not read the account details (the app answered ${res.status}).`, 502, res.status >= 500);
  return res.json();
}

const zohoAccounts = () => (env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in').replace(/\/+$/, '');
const msTenant = () => env.MICROSOFT_TENANT_ID || 'common';
const G = 'https://www.googleapis.com/auth/';
const GRAPH = 'https://graph.microsoft.com/';

/** Provider definitions. `null` when the client id/secret are not in the environment. */
export function provider(app: string): Provider | null {
  switch (app) {
    case 'google': {
      if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
      return {
        app, clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET,
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
        pkce: true, scopeSep: ' ', baseScopes: ['openid', 'email'], tokenAuth: 'body', tokenBody: 'form',
        // offline + consent: always get a refresh token; include_granted_scopes: incremental consent.
        authParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
        scopeMap: { sheets: [G + 'spreadsheets'], 'drive.file': [G + 'drive.file'], 'gmail.send': [G + 'gmail.send'], 'calendar.readonly': [G + 'calendar.readonly'], 'gmail.readonly': [G + 'gmail.readonly'],
          // Group C: Forms (read answers and question titles), Docs templates (copy + fill in), Contacts.
          forms: [G + 'forms.responses.readonly', G + 'forms.body.readonly'], docs: [G + 'documents', G + 'drive.file'], contacts: [G + 'contacts'] },
        account: async t => {
          const u = await getJson('https://openidconnect.googleapis.com/v1/userinfo', t.accessToken);
          return { account: u.email || u.sub, meta: { email: u.email } };
        },
      };
    }
    case 'microsoft': {
      if (!env.MICROSOFT_CLIENT_ID || !env.MICROSOFT_CLIENT_SECRET) return null;
      const base = `https://login.microsoftonline.com/${msTenant()}/oauth2/v2.0`;
      return {
        app, clientId: env.MICROSOFT_CLIENT_ID, clientSecret: env.MICROSOFT_CLIENT_SECRET,
        authorizeUrl: `${base}/authorize`, tokenUrl: `${base}/token`,
        pkce: true, scopeSep: ' ', baseScopes: ['openid', 'email', 'profile', 'offline_access', GRAPH + 'User.Read'], tokenAuth: 'body', tokenBody: 'form',
        authParams: { prompt: 'select_account' },
        scopeMap: {
          'Mail.Send': [GRAPH + 'Mail.Send'], 'Mail.Read': [GRAPH + 'Mail.Read'], 'Calendars.Read': [GRAPH + 'Calendars.Read'],
          'Files.ReadWrite': [GRAPH + 'Files.ReadWrite'],
          // Group C: SharePoint lists (delegated, no admin consent by default) and To Do.
          'Sites.ReadWrite.All': [GRAPH + 'Sites.ReadWrite.All'], 'Tasks.ReadWrite': [GRAPH + 'Tasks.ReadWrite'],
          // Posting needs the team and channel lists to find them by name.
          'ChannelMessage.Send': [GRAPH + 'ChannelMessage.Send', GRAPH + 'Team.ReadBasic.All', GRAPH + 'Channel.ReadBasic.All'],
        },
        account: async t => {
          const u = await getJson('https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName,displayName', t.accessToken);
          return { account: u.mail || u.userPrincipalName, meta: { name: u.displayName } };
        },
      };
    }
    case 'slack': {
      if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET) return null;
      return {
        app, clientId: env.SLACK_CLIENT_ID, clientSecret: env.SLACK_CLIENT_SECRET,
        authorizeUrl: 'https://slack.com/oauth/v2/authorize', tokenUrl: 'https://slack.com/api/oauth.v2.access',
        pkce: false, scopeSep: ',', baseScopes: [], tokenAuth: 'body', tokenBody: 'form',
        scopeMap: { 'chat:write': ['chat:write', 'channels:read', 'groups:read'] },
        account: async t => {
          const team = t.extra?.team as { name?: string; id?: string } | undefined;
          return { account: team?.name || 'Slack workspace', meta: { teamId: team?.id, teamName: team?.name } };
        },
      };
    }
    case 'notion': {
      if (!env.NOTION_CLIENT_ID || !env.NOTION_CLIENT_SECRET) return null;
      return {
        app, clientId: env.NOTION_CLIENT_ID, clientSecret: env.NOTION_CLIENT_SECRET,
        authorizeUrl: 'https://api.notion.com/v1/oauth/authorize', tokenUrl: 'https://api.notion.com/v1/oauth/token',
        pkce: false, scopeSep: ' ', baseScopes: [], tokenAuth: 'basic', tokenBody: 'json', authParams: { owner: 'user' },
        scopeMap: { insert_content: [] }, // Notion has no OAuth scopes: the user picks the pages and databases to share.
        account: async t => ({ account: String(t.extra?.workspace_name || 'Notion workspace'), meta: { workspaceId: t.extra?.workspace_id, botId: t.extra?.bot_id } }),
      };
    }
    case 'hubspot': {
      if (!env.HUBSPOT_CLIENT_ID || !env.HUBSPOT_CLIENT_SECRET) return null;
      return {
        app, clientId: env.HUBSPOT_CLIENT_ID, clientSecret: env.HUBSPOT_CLIENT_SECRET,
        authorizeUrl: 'https://app.hubspot.com/oauth/authorize', tokenUrl: 'https://api.hubapi.com/oauth/v1/token',
        pkce: false, scopeSep: ' ', baseScopes: ['oauth'], tokenAuth: 'body', tokenBody: 'form',
        scopeMap: { 'crm.objects.contacts.write': ['crm.objects.contacts.write', 'crm.objects.contacts.read'] },
        account: async t => {
          const i = await getJson(`https://api.hubapi.com/oauth/v1/access-tokens/${encodeURIComponent(t.accessToken)}`, t.accessToken);
          return { account: i.hub_domain || i.user || `HubSpot ${i.hub_id}`, meta: { hubId: i.hub_id, user: i.user } };
        },
      };
    }
    case 'zoho': {
      if (!env.ZOHO_CLIENT_ID || !env.ZOHO_CLIENT_SECRET) return null;
      return {
        app, clientId: env.ZOHO_CLIENT_ID, clientSecret: env.ZOHO_CLIENT_SECRET,
        authorizeUrl: `${zohoAccounts()}/oauth/v2/auth`, tokenUrl: `${zohoAccounts()}/oauth/v2/token`,
        pkce: false, scopeSep: ',', baseScopes: ['ZohoCRM.users.READ'], tokenAuth: 'body', tokenBody: 'form',
        authParams: { access_type: 'offline', prompt: 'consent' },
        scopeMap: { 'ZohoCRM.modules.leads.ALL': ['ZohoCRM.modules.leads.ALL'] },
        account: async (t, meta) => {
          const api = String(t.extra?.api_domain || meta.apiDomain || 'https://www.zohoapis.in');
          const u = await getJson(`${api}/crm/v6/users?type=CurrentUser`, t.accessToken, { authorization: `Zoho-oauthtoken ${t.accessToken}` });
          const me = u.users?.[0];
          return { account: me?.email || 'Zoho CRM', meta: { apiDomain: api } };
        },
      };
    }
  }
  for (const g of BACKEND_GROUPS) { const f = g.providers[app]; if (f) return f(); }
  return null;
}

/** Permissions asked for only when a step needs them (defined in core). */
export { DEFERRED_SCOPES };

/** Provider scopes for EstraFlow permission names. Unknown names are rejected. */
export function providerScopes(p: Provider, scopes: string[]): string[] {
  const out = new Set(p.baseScopes);
  for (const s of scopes) {
    const m = p.scopeMap[s];
    if (!m) throw new ConnectorAuthError(`“${s}” is not a permission of ${CONNECTORS[p.app]?.name ?? p.app}.`);
    m.forEach(x => out.add(x));
  }
  return [...out];
}

/** Which apps are usable: OAuth apps need client ids in .env; API-key apps always are. */
export function oauthApps(): { app: string; configured: boolean; auth: 'oauth' | 'token' }[] {
  return Object.entries(CONNECTORS).filter(([, c]) => !c.later).map(([app, c]) => ({ app, auth: c.auth, configured: c.auth === 'token' || !!provider(app) }));
}

// ---------------------------------------------------------------- authorize

/** PKCE verifier derived from the state, so it needs no extra column. Only the server knows SECRET_KEY. */
const pkceVerifier = (state: string) => b64url(createHmac('sha256', config.secretKey).update(`pkce:${state}`).digest());
const pkceChallenge = (v: string) => b64url(createHash('sha256').update(v).digest());

/** Only same-site return paths (no open redirect). */
export function safeReturnTo(r: string | undefined | null): string | null {
  if (!r) return null;
  if (r.startsWith('/') && !r.startsWith('//')) return r;
  try { const u = new URL(r), w = new URL(webUrl()); return u.origin === w.origin ? u.toString() : null; } catch { return null; }
}

export async function startAuthorization(ws: string, userId: string, app: string, body: { scopes: string[]; reconnectId?: string; returnTo?: string }): Promise<{ url: string }> {
  const C = CONNECTORS[app];
  if (!C) throw new ConnectorAuthError('Unknown app.', 404);
  if (C.auth !== 'oauth') throw new ConnectorAuthError(`${C.name} connects with an API key, not a sign-in.`);
  const p = provider(app);
  if (!p) throw new ConnectorAuthError(`${C.name} sign-in is not set up on this server yet. An admin adds its client id and secret (see docs/connectors-setup.md).`, 409);
  let scopes = [...new Set(body.scopes)];
  if (body.reconnectId) {
    // Incremental consent: keep what the connection already has and add the new permissions.
    const cur = await getConnectionSecret(ws, body.reconnectId);
    if (!cur || cur.conn.app !== app) throw new ConnectorAuthError('Connection not found.', 404);
    scopes = [...new Set([...cur.conn.scopes, ...scopes])];
  }
  // One sign-in covers everything the app's steps need (like Claude's connectors), except permissions
  // that need an extra provider security review (DEFERRED_SCOPES), which are only asked for when a step needs them.
  scopes = [...new Set([...scopes, ...Object.keys(C.scopes).filter(s => !DEFERRED_SCOPES.includes(s))])];
  const pScopes = providerScopes(p, scopes);
  const state = b64url(randomBytes(32));
  await q(`delete from oauth_states where created_at < now() - interval '1 day'`);
  await q(`insert into oauth_states (state, workspace_id, user_id, app, scopes, reconnect_id, return_to) values ($1,$2,$3,$4,$5,$6,$7)`,
    [state, ws, userId, app, JSON.stringify(scopes), body.reconnectId ?? null, safeReturnTo(body.returnTo)]);
  const u = new URL(p.authorizeUrl);
  u.searchParams.set('client_id', p.clientId);
  u.searchParams.set('redirect_uri', callbackUrl(app));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('state', state);
  if (pScopes.length) u.searchParams.set(p.scopeParam ?? 'scope', pScopes.join(p.scopeSep));
  for (const [k, v] of Object.entries(p.authParams ?? {})) u.searchParams.set(k, v);
  if (p.pkce) { u.searchParams.set('code_challenge', pkceChallenge(pkceVerifier(state))); u.searchParams.set('code_challenge_method', 'S256'); }
  return { url: u.toString() };
}

// ---------------------------------------------------------------- token endpoint

function parseTokenResponse(p: Provider, data: any, prev?: TokenSet): TokenSet {
  // Slack answers 200 with ok:false; other providers use error fields.
  if (data?.ok === false || data?.error || !data?.access_token) {
    const code = String(data?.error || 'no_access_token');
    throw Object.assign(new ConnectorAuthError(code), { providerError: code });
  }
  const { access_token, refresh_token, token_type, expires_in, scope: _s, id_token: _i, ...rest } = data;
  return {
    accessToken: access_token, refreshToken: refresh_token ?? prev?.refreshToken, tokenType: token_type,
    expiresAt: expires_in ? Date.now() + Number(expires_in) * 1000 : null,
    extra: { ...(prev?.extra ?? {}), ...rest },
  };
}

async function tokenRequest(p: Provider, params: Record<string, string>, tokenUrl = p.tokenUrl): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const body: Record<string, string> = { ...params };
  if (p.tokenAuth === 'basic') headers.authorization = 'Basic ' + Buffer.from(`${p.clientId}:${p.clientSecret}`).toString('base64');
  else { body.client_id = p.clientId; body.client_secret = p.clientSecret; }
  let res: Response;
  try {
    res = await fetch(connectorUrl(tokenUrl), {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { ...headers, 'content-type': p.tokenBody === 'json' ? 'application/json' : 'application/x-www-form-urlencoded' },
      body: p.tokenBody === 'json' ? JSON.stringify(body) : new URLSearchParams(body).toString(),
    });
  } catch {
    throw new ConnectorAuthError(`Could not reach ${CONNECTORS[p.app]?.name ?? p.app}. Try again in a minute.`, 502, true);
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (res.status >= 500) throw new ConnectorAuthError(`${CONNECTORS[p.app]?.name ?? p.app} had a problem (${res.status}). Try again in a minute.`, 502, true);
  if (!res.ok && !data?.error) data = { ...(data ?? {}), error: `http_${res.status}` };
  return data;
}

// ---------------------------------------------------------------- callback

/** Link an IT admin opens to approve EstraFlow for their whole Microsoft 365 organisation (admin consent). */
export function microsoftAdminConsentUrl(): string | null {
  if (!process.env.MICROSOFT_CLIENT_ID || !process.env.MICROSOFT_CLIENT_SECRET) return null;
  const u = new URL('https://login.microsoftonline.com/organizations/v2.0/adminconsent');
  u.searchParams.set('client_id', process.env.MICROSOFT_CLIENT_ID);
  u.searchParams.set('scope', 'https://graph.microsoft.com/.default');
  u.searchParams.set('redirect_uri', callbackUrl('microsoft'));
  u.searchParams.set('state', 'admin-consent');
  return u.toString();
}
const needsAdmin = (q: Record<string, string | undefined>) =>
  q.error === 'consent_required' || /AADSTS(65001|90094|90095|65004)|admin (approval|consent)/i.test(q.error_description ?? '');

export interface CallbackResult { connectionId: string; app: string; account: string; returnTo: string | null; reconnected: boolean }

/** Handles GET /oauth/callback/:app. Throws ConnectorAuthError with a plain-English message. */
export async function completeAuthorization(app: string, query: Record<string, string | undefined>): Promise<CallbackResult> {
  const C = CONNECTORS[app], name = C?.name ?? app;
  if (!query.state) throw new ConnectorAuthError('This sign-in link is incomplete. Start again from EstraFlow.');
  const st = (await q(`delete from oauth_states where state=$1 returning *`, [query.state])).rows[0];
  if (!st || st.app !== app) throw new ConnectorAuthError('This sign-in link was already used or is not valid. Start again from EstraFlow.');
  if (Date.now() - new Date(st.created_at).getTime() > STATE_TTL_MS) throw new ConnectorAuthError('This sign-in took too long and expired. Start again from EstraFlow.');
  if (query.error && app === 'microsoft' && needsAdmin(query)) {
    const link = microsoftAdminConsentUrl();
    throw new ConnectorAuthError(`Your company lets only IT admins approve new apps. Ask your IT admin to approve EstraFlow once for everyone${link ? ` using this link: ${link}` : ''}. After that, click Connect again.`);
  }
  if (query.error) {
    throw new ConnectorAuthError(query.error === 'access_denied' ? `You cancelled the ${name} sign-in, so nothing was connected.` : `${name} said: ${query.error_description || query.error}.`);
  }
  if (!query.code) throw new ConnectorAuthError(`${name} did not send a sign-in code. Start again from EstraFlow.`);
  const p = provider(app);
  if (!p) throw new ConnectorAuthError(`${name} sign-in is not set up on this server.`, 409);

  const meta: Record<string, unknown> = {};
  // Zoho has data centres: the callback says which accounts server issued the code.
  let tokenUrl = p.tokenUrl;
  if ((app === 'zoho' || app === 'zohobooks') && query['accounts-server']) {
    const srv = query['accounts-server'];
    if (/^https:\/\/accounts\.zoho\.[a-z.]+$/.test(srv)) { tokenUrl = `${srv}/oauth/v2/token`; meta.accountsServer = srv; }
  }
  const params: Record<string, string> = { grant_type: 'authorization_code', code: query.code, redirect_uri: callbackUrl(app) };
  if (p.pkce) params.code_verifier = pkceVerifier(st.state);
  let tokens: TokenSet;
  try { tokens = parseTokenResponse(p, await tokenRequest(p, params, tokenUrl)); }
  catch (e: any) {
    if (e?.providerError) throw new ConnectorAuthError(`${name} did not accept the sign-in (${e.providerError}). Start again from EstraFlow.`);
    throw e;
  }
  if (tokens.extra?.api_domain) meta.apiDomain = tokens.extra.api_domain;
  // QuickBooks names the company (realm) on the callback URL.
  if (app === 'quickbooks' && query.realmId) meta.realmId = query.realmId;
  const info = await p.account(tokens, meta);
  Object.assign(meta, info.meta ?? {}, { providerScopes: providerScopes(p, st.scopes), connectedAt: new Date().toISOString() });
  const expires = tokens.expiresAt ? new Date(tokens.expiresAt) : null;

  if (st.reconnect_id) {
    const cur = await getConnectionSecret<TokenSet>(st.workspace_id, st.reconnect_id);
    if (cur) {
      // Keep the old refresh token if the provider did not send a new one.
      const secret: TokenSet = { ...tokens, refreshToken: tokens.refreshToken ?? cur.secret?.refreshToken };
      await reconnectConnection(st.workspace_id, st.reconnect_id, st.scopes, { secret, tokenExpiresAt: expires, account: info.account });
      await q(`update connections set real=true, meta=$3, token_expires_at=$4 where workspace_id=$1 and id=$2`, [st.workspace_id, st.reconnect_id, JSON.stringify(meta), expires]);
      await q(`insert into audit_log (workspace_id, actor, action, target, detail) values ($1,$2,'connection.reconnected',$3,$4)`,
        [st.workspace_id, st.user_id, st.reconnect_id, JSON.stringify({ app, scopes: st.scopes })]);
      return { connectionId: st.reconnect_id, app, account: info.account, returnTo: st.return_to, reconnected: true };
    }
  }
  const conn = await createConnection(st.workspace_id, app, info.account, st.scopes, { secret: tokens, tokenExpiresAt: expires, meta, real: true });
  await q(`insert into audit_log (workspace_id, actor, action, target, detail) values ($1,$2,'connection.added',$3,$4)`,
    [st.workspace_id, st.user_id, conn.id, JSON.stringify({ app, scopes: st.scopes, real: true })]);
  return { connectionId: conn.id, app, account: info.account, returnTo: st.return_to, reconnected: false };
}

// ---------------------------------------------------------------- tokens at run time

/** Connection fields the worker needs (no secret). */
export interface ConnInfo { id: string; app: string; account: string; scopes: string[]; status: string; real: boolean; meta: Record<string, any> }

async function markRevoked(id: string, message: string): Promise<void> {
  await q(`update connections set status='revoked', meta=coalesce(meta,'{}'::jsonb) || jsonb_build_object('lastError', $2::text, 'lastErrorAt', now()) where id=$1`, [id, message]);
}

/**
 * A valid access token for an OAuth connection. Refreshes when it expires within a minute,
 * or when `stale` (a token the app just refused with 401) is still the stored one.
 */
export async function getAccessToken(ws: string, connectionId: string, opts: { stale?: string } = {}): Promise<string> {
  const cur = await getConnectionSecret<TokenSet>(ws, connectionId);
  if (!cur || !cur.secret) throw new ConnectorAuthError('This connection has no saved sign-in. Reconnect it in Connections.');
  const name = CONNECTORS[cur.conn.app]?.name ?? cur.conn.app;
  if (cur.conn.status !== 'active') throw new ConnectorAuthError(`${name} access for ${cur.conn.account} was revoked. Reconnect it in Connections.`, 401);
  if (!needsRefresh(cur.secret, opts.stale)) return cur.secret.accessToken;

  const client = await pool.connect();
  let ok = false;
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [`estraflow:conn:${connectionId}`]);
    const token = await refreshLocked(ws, connectionId, name, opts.stale);
    ok = true;
    return token;
  } finally {
    // Ending the transaction releases the advisory lock.
    await client.query(ok ? 'commit' : 'rollback').catch(() => undefined);
    client.release();
  }
}
/** Runs while holding the connection's advisory lock. */
async function refreshLocked(ws: string, connectionId: string, name: string, stale?: string): Promise<string> {
  // Someone else may have refreshed while we waited for the lock.
  const fresh = await getConnectionSecret<TokenSet>(ws, connectionId);
  const s = fresh?.secret;
  if (!fresh || !s) throw new ConnectorAuthError('This connection has no saved sign-in. Reconnect it in Connections.');
  if (fresh.conn.status !== 'active') throw new ConnectorAuthError(`${name} access for ${fresh.conn.account} was revoked. Reconnect it in Connections.`, 401);
  if (!needsRefresh(s, stale)) return s.accessToken;
  const p = provider(fresh.conn.app);
  const lost = `${name} access for ${fresh.conn.account} has expired or was removed. Reconnect it in Connections.`;
  if (!s.refreshToken || !p) {
    if (!s.expiresAt && !stale) return s.accessToken; // tokens that never expire (Notion, Slack without rotation)
    await markRevoked(connectionId, lost);
    throw new ConnectorAuthError(lost, 401);
  }
  const row = (await q('select meta from connections where id=$1', [connectionId])).rows[0];
  const accounts = row?.meta?.accountsServer as string | undefined;
  const data = await tokenRequest(p, { grant_type: 'refresh_token', refresh_token: s.refreshToken }, accounts ? `${accounts}/oauth/v2/token` : p.tokenUrl);
  let next: TokenSet;
  try { next = parseTokenResponse(p, data, s); }
  catch (e: any) {
    if (e?.providerError) { await markRevoked(connectionId, lost); throw new ConnectorAuthError(lost, 401); }
    throw e;
  }
  await updateConnectionSecret(connectionId, next, next.expiresAt ? new Date(next.expiresAt) : null);
  return next.accessToken;
}
function needsRefresh(s: TokenSet, stale?: string): boolean {
  if (stale) return s.accessToken === stale;
  return !!s.expiresAt && s.expiresAt - Date.now() < 60_000;
}

// ---------------------------------------------------------------- API-key apps

/** Fields each API-key app collects. `label` is shown in the form; `secret` fields are never shown again. */
export const TOKEN_FIELDS: Record<string, { k: string; label: string; required: boolean; secret?: boolean; hint?: string }[]> = {
  whatsapp: [{ k: 'phoneNumberId', label: 'Phone number ID', required: true }, { k: 'accessToken', label: 'Access token (system user)', required: true }],
  razorpay: [{ k: 'webhookSecret', label: 'Webhook secret', required: true }, { k: 'keyId', label: 'Key ID (optional)', required: false }, { k: 'keySecret', label: 'Key secret (optional)', required: false }],
  stripe: [{ k: 'webhookSecret', label: 'Webhook signing secret (whsec_…)', required: true }, { k: 'secretKey', label: 'Restricted API key (optional)', required: false }],
  airtable: [{ k: 'token', label: 'Personal access token', required: true }],
  pipedrive: [{ k: 'apiToken', label: 'API token', required: true }, { k: 'companyDomain', label: 'Company domain (optional, e.g. yourco)', required: false }],
  typeform: [{ k: 'webhookSecret', label: 'Webhook secret', required: true }],
  calendly: [{ k: 'signingKey', label: 'Webhook signing key', required: true }],
  metaleads: [{ k: 'appSecret', label: 'App secret', required: true }, { k: 'verifyToken', label: 'Verify token (any text you choose)', required: true }, { k: 'pageAccessToken', label: 'Page access token', required: true }],
  estrahq: [{ k: 'token', label: 'Token', required: true }],
};
for (const g of BACKEND_GROUPS) Object.assign(TOKEN_FIELDS, g.tokenFields);


export async function probe(url: string, init: RequestInit): Promise<{ status: number; body: any }> {
  try {
    const res = await fetch(connectorUrl(url), { ...init, signal: AbortSignal.timeout(10_000) });
    let body: any = null; try { body = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, body };
  } catch { return { status: 0, body: null }; }
}

/**
 * Checks an API key with a cheap read-only call where the app has one.
 * Returns an account label suggestion; throws ConnectorAuthError when the key is refused.
 */
export async function validateToken(app: string, secret: Record<string, string>): Promise<{ ok: boolean; detail: string; account?: string }> {
  const C = CONNECTORS[app]; const name = C?.name ?? app;
  const refused = (s: number) => s === 401 || s === 403;
  const check = (r: { status: number }, ok: string, account?: string) => {
    if (refused(r.status)) throw new ConnectorAuthError(`${name} refused this key. Copy it again and check it has the right permissions.`);
    if (r.status === 0 || r.status >= 500) return { ok: false, detail: `Saved, but ${name} could not be reached to check the key.` };
    if (r.status >= 400) throw new ConnectorAuthError(`${name} did not accept these details (${r.status}).`);
    return { ok: true, detail: ok, account };
  };
  switch (app) {
    case 'whatsapp': {
      const r = await probe(`https://graph.facebook.com/v21.0/${encodeURIComponent(secret.phoneNumberId)}?fields=display_phone_number,verified_name`, { headers: { authorization: `Bearer ${secret.accessToken}` } });
      if (r.status === 400) throw new ConnectorAuthError('WhatsApp did not find that phone number ID for this token.');
      return check(r, 'The phone number and token work.', r.body?.display_phone_number);
    }
    case 'airtable': {
      const r = await probe('https://api.airtable.com/v0/meta/whoami', { headers: { authorization: `Bearer ${secret.token}` } });
      return check(r, 'The token works.', r.body?.email);
    }
    case 'pipedrive': {
      const base = secret.companyDomain ? `https://${secret.companyDomain.replace(/[^a-z0-9-]/gi, '')}.pipedrive.com/api/v1` : 'https://api.pipedrive.com/v1';
      const r = await probe(`${base}/users/me?api_token=${encodeURIComponent(secret.apiToken)}`, {});
      return check(r, 'The API token works.', r.body?.data?.email);
    }
    case 'stripe': {
      if (!secret.webhookSecret.startsWith('whsec_')) throw new ConnectorAuthError('A Stripe webhook signing secret starts with whsec_.');
      if (!secret.secretKey) return { ok: true, detail: 'Saved. Stripe checks the signing secret on the first event.' };
      const r = await probe('https://api.stripe.com/v1/balance', { headers: { authorization: `Bearer ${secret.secretKey}` } });
      return check(r, 'The API key works.');
    }
    case 'razorpay': {
      if (!secret.keyId || !secret.keySecret) return { ok: true, detail: 'Saved. Razorpay checks the webhook secret on the first event.' };
      const r = await probe('https://api.razorpay.com/v1/payments?count=1', { headers: { authorization: 'Basic ' + Buffer.from(`${secret.keyId}:${secret.keySecret}`).toString('base64') } });
      return check(r, 'The key works.');
    }
    case 'metaleads': {
      const r = await probe(`https://graph.facebook.com/v21.0/me?fields=id,name&access_token=${encodeURIComponent(secret.pageAccessToken)}`, {});
      return check(r, 'The page access token works.', r.body?.name);
    }
  }
  for (const g of BACKEND_GROUPS) { const v = g.validators[app]; if (v) return v(secret, { probe, check }); }
  return { ok: true, detail: 'Saved. It is checked on first use.' };
}

/** POST /api/connections/token */
export async function createTokenConnection(ws: string, actor: string, app: string, account: string, secret: Record<string, string>) {
  const C = CONNECTORS[app];
  if (!C) throw new ConnectorAuthError('Unknown app.', 404);
  if (C.auth !== 'token') throw new ConnectorAuthError(`${C.name} connects by signing in, not with a key.`);
  const fields = TOKEN_FIELDS[app] ?? [{ k: 'token', label: 'Token', required: true }];
  const clean: Record<string, string> = {};
  for (const f of fields) {
    const v = String(secret[f.k] ?? '').trim();
    if (f.required && !v) throw new ConnectorAuthError(`“${f.label}” is required.`);
    if (v) clean[f.k] = v;
  }
  const v = await validateToken(app, clean);
  const label = account.trim() || v.account || `${C.name} account`;
  const conn = await createConnection(ws, app, label, Object.keys(C.scopes), { secret: clean, meta: { hint: hintOf(clean), checked: v.ok, connectedAt: new Date().toISOString() }, real: true });
  await q(`insert into audit_log (workspace_id, actor, action, target, detail) values ($1,$2,'connection.added',$3,$4)`, [ws, actor, conn.id, JSON.stringify({ app, real: true })]);
  return { ...conn, detail: v.detail };
}
/** The last 4 characters of the main secret, to show in the UI. */
function hintOf(s: Record<string, string>): string {
  const main = s.accessToken || s.token || s.apiToken || s.webhookSecret || s.signingKey || s.appSecret || '';
  return main ? '••••' + main.slice(-4) : '';
}

/** POST /api/connections/:id/test */
export async function testConnection(ws: string, id: string): Promise<{ ok: boolean; detail: string }> {
  const cur = await getConnectionSecret<any>(ws, id);
  if (!cur) throw new ConnectorAuthError('Connection not found.', 404);
  const name = CONNECTORS[cur.conn.app]?.name ?? cur.conn.app;
  if (!cur.conn.real) return { ok: true, detail: `This is a simulated ${name} account. Nothing is sent.` };
  if (cur.conn.status !== 'active') return { ok: false, detail: `Access was revoked. Reconnect ${name}.` };
  if (CONNECTORS[cur.conn.app]?.auth === 'token') {
    try { const v = await validateToken(cur.conn.app, cur.secret ?? {}); return { ok: v.ok, detail: v.detail }; }
    catch (e: any) { return { ok: false, detail: e.message }; }
  }
  const p = provider(cur.conn.app);
  if (!p) return { ok: false, detail: `${name} sign-in is not set up on this server.` };
  try {
    let token = await getAccessToken(ws, id);
    let info: AccountInfo;
    try { info = await p.account({ ...cur.secret, accessToken: token }, cur.conn as any); }
    catch (e: any) {
      if (!(e instanceof ConnectorAuthError) || e.statusCode !== 401) throw e;
      token = await getAccessToken(ws, id, { stale: token });
      info = await p.account({ ...cur.secret, accessToken: token }, cur.conn as any);
    }
    return { ok: true, detail: `Connected as ${info.account}.` };
  } catch (e: any) { return { ok: false, detail: e instanceof ConnectorAuthError ? e.message : 'The test call failed. Try again in a minute.' }; }
}

// ---------------------------------------------------------------- webhook signatures

const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const hmacHex = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('hex');

/** Razorpay: X-Razorpay-Signature = hex HMAC-SHA256(raw body, webhook secret). */
export function verifyRazorpay(raw: string, signature: string | undefined, secret: string): boolean {
  return !!signature && safeEq(hmacHex(secret, raw), signature);
}
/** Stripe: Stripe-Signature "t=…,v1=…"; v1 = hex HMAC-SHA256(`${t}.${raw}`); 5-minute tolerance. */
export function verifyStripe(raw: string, header: string | undefined, secret: string, toleranceSec = 300, now = Date.now()): boolean {
  return verifyTimestamped(raw, header, secret, toleranceSec, now);
}
/** Calendly: Calendly-Webhook-Signature "t=…,v1=…", same scheme as Stripe. */
export function verifyCalendly(raw: string, header: string | undefined, secret: string, toleranceSec = 180, now = Date.now()): boolean {
  return verifyTimestamped(raw, header, secret, toleranceSec, now);
}
function verifyTimestamped(raw: string, header: string | undefined, secret: string, toleranceSec: number, now: number): boolean {
  if (!header) return false;
  const parts = header.split(',').map(p => p.trim().split('=') as [string, string]);
  const t = parts.find(([k]) => k === 't')?.[1];
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !sigs.length || !/^\d+$/.test(t)) return false;
  if (Math.abs(now / 1000 - Number(t)) > toleranceSec) return false;
  const expected = hmacHex(secret, `${t}.${raw}`);
  return sigs.some(s => safeEq(expected, s));
}
/** Typeform: Typeform-Signature "sha256=" + base64 HMAC-SHA256(raw body). */
export function verifyTypeform(raw: string, header: string | undefined, secret: string): boolean {
  if (!header?.startsWith('sha256=')) return false;
  return safeEq('sha256=' + createHmac('sha256', secret).update(raw).digest('base64'), header);
}
/** Meta: X-Hub-Signature-256 "sha256=" + hex HMAC-SHA256(raw body, app secret). */
export function verifyMeta(raw: string, header: string | undefined, secret: string): boolean {
  if (!header?.startsWith('sha256=')) return false;
  return safeEq('sha256=' + hmacHex(secret, raw), header);
}
