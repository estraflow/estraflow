/** Tables for AI connectivity (OAuth for MCP). Created at API start-up; idempotent. */
import { q } from '@estraflow/backend';

let done: Promise<void> | null = null;
export function ensureAiSchema(): Promise<void> {
  done ??= q(`
    -- AI apps registered through dynamic client registration (RFC 7591).
    create table if not exists ai_oauth_clients (
      client_id text primary key, client_secret_hash text, client_name text not null, redirect_uris jsonb not null,
      token_endpoint_auth_method text not null, created_at timestamptz not null default now());
    -- One-time authorization codes (PKCE S256), valid for 10 minutes.
    create table if not exists ai_oauth_codes (
      code_hash text primary key, client_id text not null references ai_oauth_clients(client_id) on delete cascade,
      workspace_id text not null references workspaces(id) on delete cascade, user_id text not null, actor text not null,
      scopes jsonb not null, redirect_uri text not null, code_challenge text not null, resource text,
      expires_at timestamptz not null, used_at timestamptz, created_at timestamptz not null default now());
    -- An AI connection: the current API token (api_tokens) and its refresh token. Access tokens expire; refresh rotates both.
    create table if not exists ai_oauth_grants (
      id text primary key, client_id text not null references ai_oauth_clients(client_id) on delete cascade,
      workspace_id text not null references workspaces(id) on delete cascade, user_id text not null, scopes jsonb not null,
      api_token_id text not null, access_hash text not null unique, access_expires_at timestamptz not null,
      refresh_hash text not null unique, refresh_expires_at timestamptz not null, revoked_at timestamptz,
      created_at timestamptz not null default now(), refreshed_at timestamptz);
    create index if not exists ai_oauth_grants_by_ws on ai_oauth_grants (workspace_id);
  `).then(() => undefined).catch(e => { done = null; throw e; });
  return done;
}
