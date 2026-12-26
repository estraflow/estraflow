/**
 * OAuth 2.1 for the MCP server, so AI apps (Claude, ChatGPT, Cursor…) can add EstraFlow as a connector.
 *  - Metadata: /.well-known/oauth-protected-resource (RFC 9728) and /.well-known/oauth-authorization-server (RFC 8414)
 *  - Dynamic client registration: POST /oauth/register (RFC 7591)
 *  - GET/POST /oauth/authorize: Better Auth session + consent page (Run only / Run and build)
 *  - POST /oauth/token: authorization_code with PKCE S256, refresh_token (rotating)
 * Access tokens are ordinary EstraFlow API tokens ("AI app: <client>") that expire after an hour; revoking the token
 * in Settings › API tokens disconnects the AI app (its refresh token stops working).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import * as db from '@estraflow/backend';
import { config, sha256, newId, type AuthContext } from '@estraflow/backend';
import { canDo, type Role } from '@estraflow/core';
import { ensureAiSchema } from './schema.js';
import { RateLimiter } from './ratelimit.js';

export const ACCESS_TTL_S = 3600;
const REFRESH_TTL_DAYS = 90, CODE_TTL_S = 600;
export const SCOPES = ['run', 'build'] as const;
type Scope = typeof SCOPES[number];

export const issuer = () => config.publicUrl.replace(/\/+$/, '');
export const resourceUrl = () => `${issuer()}/mcp`;
export const resourceMetadataUrl = () => `${issuer()}/.well-known/oauth-protected-resource/mcp`;
/** WWW-Authenticate value for 401s from /mcp and /v1. */
export const wwwAuthenticate = (error?: string, desc?: string) =>
  `Bearer resource_metadata="${resourceMetadataUrl()}"${error ? `, error="${error}"` : ''}${desc ? `, error_description="${desc.replace(/"/g, "'")}"` : ''}, scope="run build"`;

const b64url = (b: Buffer) => b.toString('base64url');
const rand = (n = 32) => b64url(randomBytes(n));
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export function pkceChallenge(verifier: string): string { return b64url(createHash('sha256').update(verifier).digest()); }

/** Redirect URIs must be https, or http on the local machine (desktop and CLI apps). */
export function validRedirectUri(u: string): boolean {
  try {
    const url = new URL(u);
    if (url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch { return false; }
}

function parseScopes(s: unknown): Scope[] {
  const asked = String(s ?? '').split(/[\s,+]+/).filter(Boolean);
  return SCOPES.filter(x => asked.includes(x));
}

interface Client { client_id: string; client_secret_hash: string | null; client_name: string; redirect_uris: string[]; token_endpoint_auth_method: string }
async function getClient(id: unknown): Promise<Client | null> {
  if (typeof id !== 'string' || id.length > 100) return null;
  return (await db.q(`select * from ai_oauth_clients where client_id=$1`, [id])).rows[0] ?? null;
}

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#0c111e;color:#e8ebf4;display:grid;place-items:center;min-height:100vh;margin:0}
.box{background:#151c2e;border:1px solid #2a3350;border-radius:16px;padding:28px;width:min(460px,92vw)}h1{font-size:20px;margin:0 0 12px}
p{color:#b3bbcf;margin:8px 0}label.opt{display:flex;gap:10px;align-items:flex-start;border:1px solid #2a3350;border-radius:10px;padding:10px 12px;margin:8px 0;cursor:pointer}
label.opt small{display:block;color:#7c869e}select{width:100%;background:#0f1524;color:inherit;border:1px solid #2a3350;border-radius:9px;padding:8px;margin-top:4px}
.row{display:flex;gap:10px;margin-top:18px}button{flex:1;border:0;border-radius:9px;padding:10px 16px;font-weight:600;cursor:pointer}
.allow{background:#7c6cff;color:#fff}.deny{background:#232b42;color:#e8ebf4}.muted{font-size:13px;color:#7c869e;margin-top:16px}</style></head><body><div class="box">${body}</div></body></html>`;
}

/** Ties the consent form to the session and the request, so another site cannot submit it. */
const csrfFor = (sessionId: string, clientId: string, redirectUri: string, challenge: string) =>
  createHmac('sha256', config.secretKey).update(`oauth-consent|${sessionId}|${clientId}|${redirectUri}|${challenge}`).digest('base64url');

function redirectWith(reply: FastifyReply, redirectUri: string, params: Record<string, string | undefined>) {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  url.searchParams.set('iss', issuer());
  return reply.redirect(url.toString(), 302);
}

const tokenError = (reply: FastifyReply, code: number, error: string, description: string) =>
  reply.code(code).header('cache-control', 'no-store').send({ error, error_description: description });

const registerLimit = new RateLimiter(20, 60 * 60 * 1000);
const tokenLimit = new RateLimiter(60, 60 * 1000);

/** Issue a new API token + refresh token for a grant (new grant, or rotation of an existing one). */
async function issueTokens(p: { ws: string; userId: string; actor: string; client: Client; scopes: Scope[]; grantId?: string; oldTokenId?: string }) {
  const { token, info } = await db.createApiToken(p.ws, `AI app: ${p.client.client_name}`.slice(0, 100), p.scopes, p.actor);
  const refresh = `efr_${rand(32)}`;
  if (p.grantId) {
    await db.q(`update ai_oauth_grants set api_token_id=$2, access_hash=$3, access_expires_at=now() + make_interval(secs => $4), refresh_hash=$5, refreshed_at=now() where id=$1`,
      [p.grantId, info.id, sha256(token), ACCESS_TTL_S, sha256(refresh)]);
    if (p.oldTokenId) await db.revokeApiToken(p.ws, p.oldTokenId);
  } else {
    await db.q(`insert into ai_oauth_grants (id, client_id, workspace_id, user_id, scopes, api_token_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
      values ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(secs => $8), $9, now() + make_interval(days => $10))`,
      [newId('grant'), p.client.client_id, p.ws, p.userId, JSON.stringify(p.scopes), info.id, sha256(token), ACCESS_TTL_S, sha256(refresh), REFRESH_TTL_DAYS]);
  }
  return { access_token: token, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: p.scopes.join(' ') };
}

/** For /mcp and /v1: is this bearer token an OAuth access token that has expired? */
export async function oauthTokenExpired(bearer: string): Promise<boolean> {
  await ensureAiSchema();
  const r = (await db.q(`select access_expires_at < now() as expired from ai_oauth_grants where access_hash=$1`, [sha256(bearer)])).rows[0];
  return !!r?.expired;
}

export default async function oauthRoutes(app: FastifyInstance) {
  const protectedResource = async () => ({
    resource: resourceUrl(), authorization_servers: [issuer()], scopes_supported: [...SCOPES],
    bearer_methods_supported: ['header'], resource_name: 'EstraFlow', resource_documentation: `${issuer()}/v1/openapi.json`,
  });
  app.get('/.well-known/oauth-protected-resource', protectedResource);
  app.get('/.well-known/oauth-protected-resource/mcp', protectedResource);
  const asMetadata = async () => ({
    issuer: issuer(),
    authorization_endpoint: `${issuer()}/oauth/authorize`,
    token_endpoint: `${issuer()}/oauth/token`,
    registration_endpoint: `${issuer()}/oauth/register`,
    scopes_supported: [...SCOPES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${db.webUrl()}/#/settings/ai`,
  });
  app.get('/.well-known/oauth-authorization-server', asMetadata);
  app.get('/.well-known/oauth-authorization-server/mcp', asMetadata);

  // ---------- dynamic client registration ----------
  app.post('/oauth/register', async (req, reply) => {
    await ensureAiSchema();
    if (!registerLimit.hit(req.ip)) return reply.code(429).header('retry-after', registerLimit.retryAfter(req.ip)).send({ error: 'too_many_requests', error_description: 'Too many registrations. Try again later.' });
    const b = (req.body ?? {}) as Record<string, any>;
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u: unknown) => typeof u === 'string') as string[] : [];
    if (!uris.length || uris.length > 10 || uris.some(u => u.length > 500 || !validRedirectUri(u)))
      return reply.code(400).send({ error: 'invalid_redirect_uri', error_description: 'Give 1 to 10 redirect_uris; each must be https, or http on localhost.' });
    const method = b.token_endpoint_auth_method ?? 'none';
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) return reply.code(400).send({ error: 'invalid_client_metadata', error_description: 'Unsupported token_endpoint_auth_method.' });
    if (b.grant_types && (!Array.isArray(b.grant_types) || b.grant_types.some((g: string) => !['authorization_code', 'refresh_token'].includes(g))))
      return reply.code(400).send({ error: 'invalid_client_metadata', error_description: 'Only authorization_code and refresh_token are supported.' });
    const name = String(b.client_name || 'AI app').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80) || 'AI app';
    const clientId = `efc_${rand(18)}`, secret = method === 'none' ? null : `efcs_${rand(32)}`;
    await db.q(`insert into ai_oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, token_endpoint_auth_method) values ($1,$2,$3,$4,$5)`,
      [clientId, secret ? sha256(secret) : null, name, JSON.stringify(uris), method]);
    return reply.code(201).header('cache-control', 'no-store').send({
      client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: method,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    });
  });

  // ---------- authorization ----------
  type AuthzParams = Record<string, string | undefined>;
  /** Check the request. Errors about the client or redirect URI are shown to the user (never redirected). */
  async function checkAuthz(p: AuthzParams): Promise<{ client: Client; redirectUri: string } | { show: string } | { redirect: string; error: string; desc: string }> {
    const client = await getClient(p.client_id);
    if (!client) return { show: 'This AI app is not registered with EstraFlow. Remove the connector in your AI app and add it again.' };
    const redirectUri = p.redirect_uri ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : '');
    if (!redirectUri || !client.redirect_uris.includes(redirectUri)) return { show: 'The AI app sent a return address EstraFlow does not know. Remove the connector and add it again.' };
    if (p.response_type !== 'code') return { redirect: redirectUri, error: 'unsupported_response_type', desc: 'Only response_type=code is supported.' };
    if (!p.code_challenge || p.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge)) return { redirect: redirectUri, error: 'invalid_request', desc: 'PKCE with code_challenge_method=S256 is required.' };
    if (p.resource && p.resource.replace(/\/+$/, '') !== resourceUrl() && p.resource.replace(/\/+$/, '') !== issuer()) return { redirect: redirectUri, error: 'invalid_target', desc: 'Unknown resource.' };
    return { client, redirectUri };
  }

  app.get<{ Querystring: AuthzParams }>('/oauth/authorize', async (req, reply) => {
    await ensureAiSchema();
    const p = req.query ?? {};
    const chk = await checkAuthz(p);
    reply.header('x-frame-options', 'DENY').header('content-security-policy', "frame-ancestors 'none'").header('cache-control', 'no-store');
    if ('show' in chk) return reply.code(400).type('text/html').send(page('Cannot connect', `<h1>Cannot connect</h1><p>${esc(chk.show)}</p>`));
    if ('redirect' in chk) return redirectWith(reply, chk.redirect, { error: chk.error, error_description: chk.desc, state: p.state });
    const ctx = req.ctx;
    if (!ctx || ctx.via !== 'session') {
      const next = `${issuer()}${req.url}`;
      return reply.redirect(`${db.webUrl()}/#/login?next=${encodeURIComponent(next)}`, 302);
    }
    const me = await db.me(ctx);
    const choices = me.workspaces.filter(w => canDo(w.role as Role, 'editor'));
    if (!choices.length) return reply.code(403).type('text/html').send(page('Cannot connect', `<h1>Cannot connect</h1><p>You need the editor role or higher in a workspace to connect an AI app. Ask a workspace admin.</p>`));
    const asked = parseScopes(p.scope);
    const wantBuild = asked.includes('build');
    const current = choices.find(w => w.id === ctx.workspaceId) ?? choices[0];
    const hidden = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'resource', 'scope']
      .map(k => p[k] !== undefined ? `<input type="hidden" name="${k}" value="${esc(p[k])}">` : '').join('');
    const csrf = csrfFor(ctx.sessionId!, chk.client.client_id, chk.redirectUri, p.code_challenge!);
    const wsField = choices.length === 1
      ? `<input type="hidden" name="workspace" value="${esc(current.id)}"><p>Workspace: <b>${esc(current.name)}</b></p>`
      : `<label>Workspace<select name="workspace">${choices.map(w => `<option value="${esc(w.id)}"${w.id === current.id ? ' selected' : ''}>${esc(w.name)}</option>`).join('')}</select></label>`;
    return reply.type('text/html').send(page('Connect an AI app', `<form method="post" action="/oauth/authorize">
      <h1>Allow ${esc(chk.client.client_name)} to use EstraFlow?</h1>
      <p>Signed in as ${esc(me.user.email)}.</p>${wsField}
      <label class="opt"><input type="radio" name="access" value="run"${wantBuild ? '' : ' checked'}><span><b>Run only</b><small>Run workflows you made available to AI, see their results, approve steps.</small></span></label>
      <label class="opt"><input type="radio" name="access" value="build"${wantBuild ? ' checked' : ''}><span><b>Run and build</b><small>Also create and change draft workflows and test them. Only a person can publish.</small></span></label>
      ${hidden}<input type="hidden" name="csrf" value="${esc(csrf)}">
      <div class="row"><button class="deny" name="decision" value="deny">Deny</button><button class="allow" name="decision" value="allow">Allow</button></div>
      <p class="muted">You can disconnect at any time in Settings › API tokens. ${esc(chk.client.client_name)} is not made by EstraFlow; only allow apps you trust.</p></form>`));
  });

  app.post('/oauth/authorize', async (req, reply) => {
    await ensureAiSchema();
    const p = (req.body ?? {}) as AuthzParams;
    reply.header('cache-control', 'no-store').header('x-frame-options', 'DENY');
    const chk = await checkAuthz(p);
    if ('show' in chk) return reply.code(400).type('text/html').send(page('Cannot connect', `<h1>Cannot connect</h1><p>${esc(chk.show)}</p>`));
    if ('redirect' in chk) return redirectWith(reply, chk.redirect, { error: chk.error, error_description: chk.desc, state: p.state });
    const ctx = req.ctx as AuthContext | null;
    if (!ctx || ctx.via !== 'session') return reply.code(401).type('text/html').send(page('Signed out', '<h1>Please sign in again</h1><p>Your EstraFlow session ended. Start connecting again from your AI app.</p>'));
    if (!p.csrf || !safeEq(p.csrf, csrfFor(ctx.sessionId!, chk.client.client_id, chk.redirectUri, p.code_challenge!)))
      return reply.code(400).type('text/html').send(page('Cannot connect', '<h1>Cannot connect</h1><p>This form expired. Start connecting again from your AI app.</p>'));
    if (p.decision !== 'allow') return redirectWith(reply, chk.redirectUri, { error: 'access_denied', error_description: 'The user denied access.', state: p.state });
    const me = await db.me(ctx);
    const w = me.workspaces.find(x => x.id === p.workspace);
    if (!w || !canDo(w.role as Role, 'editor')) return reply.code(403).type('text/html').send(page('Cannot connect', '<h1>Cannot connect</h1><p>You need the editor role or higher in that workspace.</p>'));
    const scopes: Scope[] = p.access === 'build' ? ['run', 'build'] : ['run'];
    const code = rand(32);
    await db.q(`insert into ai_oauth_codes (code_hash, client_id, workspace_id, user_id, actor, scopes, redirect_uri, code_challenge, resource, expires_at)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(secs => $10))`,
      [sha256(code), chk.client.client_id, w.id, ctx.userId, ctx.actor, JSON.stringify(scopes), chk.redirectUri, p.code_challenge, p.resource ?? null, CODE_TTL_S]);
    await db.audit(w.id, ctx.actor, 'ai.connection.authorized', chk.client.client_id, { client: chk.client.client_name, scopes });
    return redirectWith(reply, chk.redirectUri, { code, state: p.state });
  });

  // ---------- token ----------
  app.post('/oauth/token', async (req: FastifyRequest, reply) => {
    await ensureAiSchema();
    if (!tokenLimit.hit(req.ip)) return tokenError(reply, 429, 'slow_down', 'Too many requests.');
    const b = (req.body ?? {}) as Record<string, string | undefined>;
    // Client authentication: client_secret_basic, client_secret_post or none (public client with PKCE).
    let clientId = b.client_id, secret = b.client_secret;
    const basic = req.headers.authorization?.match(/^Basic\s+(.+)$/i)?.[1];
    if (basic) {
      const [id, s] = Buffer.from(basic, 'base64').toString().split(':');
      clientId = decodeURIComponent(id ?? ''); secret = decodeURIComponent(s ?? '');
    }
    const client = await getClient(clientId);
    if (!client) return tokenError(reply, 401, 'invalid_client', 'Unknown client.');
    if (client.client_secret_hash && (!secret || !safeEq(sha256(secret), client.client_secret_hash))) return tokenError(reply, 401, 'invalid_client', 'Client authentication failed.');

    if (b.grant_type === 'authorization_code') {
      if (!b.code || !b.code_verifier) return tokenError(reply, 400, 'invalid_request', 'code and code_verifier are required.');
      const row = (await db.q(`update ai_oauth_codes set used_at=now() where code_hash=$1 and used_at is null returning *, expires_at < now() as expired`, [sha256(b.code)])).rows[0];
      if (!row) return tokenError(reply, 400, 'invalid_grant', 'The code is invalid or was already used.');
      if (row.expired) return tokenError(reply, 400, 'invalid_grant', 'The code has expired.');
      if (row.client_id !== client.client_id) return tokenError(reply, 400, 'invalid_grant', 'The code was issued to another client.');
      if (b.redirect_uri && b.redirect_uri !== row.redirect_uri) return tokenError(reply, 400, 'invalid_grant', 'redirect_uri does not match.');
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(b.code_verifier) || !safeEq(pkceChallenge(b.code_verifier), row.code_challenge)) return tokenError(reply, 400, 'invalid_grant', 'PKCE verification failed.');
      const out = await issueTokens({ ws: row.workspace_id, userId: row.user_id, actor: row.actor, client, scopes: row.scopes });
      await db.audit(row.workspace_id, row.actor, 'ai.connection.created', client.client_id, { client: client.client_name, scopes: row.scopes });
      return reply.header('cache-control', 'no-store').send(out);
    }
    if (b.grant_type === 'refresh_token') {
      if (!b.refresh_token) return tokenError(reply, 400, 'invalid_request', 'refresh_token is required.');
      const g = (await db.q(`select g.*, g.refresh_expires_at < now() as expired, t.revoked_at as token_revoked from ai_oauth_grants g
        left join api_tokens t on t.id=g.api_token_id where g.refresh_hash=$1`, [sha256(b.refresh_token)])).rows[0];
      if (!g || g.client_id !== client.client_id || g.revoked_at || g.expired) return tokenError(reply, 400, 'invalid_grant', 'The refresh token is invalid or expired. Connect again.');
      if (g.token_revoked) {
        await db.q(`update ai_oauth_grants set revoked_at=now() where id=$1`, [g.id]);
        return tokenError(reply, 400, 'invalid_grant', 'This AI connection was disconnected in EstraFlow. Connect again.');
      }
      // A narrower scope may be asked for on refresh, never a wider one.
      const asked = b.scope ? parseScopes(b.scope).filter(s => g.scopes.includes(s)) : g.scopes;
      const actor = (await db.q(`select email from "user" where id=$1`, [g.user_id])).rows[0]?.email ?? g.user_id;
      const out = await issueTokens({ ws: g.workspace_id, userId: g.user_id, actor, client, scopes: asked.length ? asked : g.scopes, grantId: g.id, oldTokenId: g.api_token_id });
      return reply.header('cache-control', 'no-store').send(out);
    }
    return tokenError(reply, 400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
  });
}
