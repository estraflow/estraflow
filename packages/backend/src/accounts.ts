/** Users, workspaces, sessions, invites and API tokens. */
import { createHash, randomBytes } from 'node:crypto';
import type { Me, Member, Role, Workspace, ApiToken, PlanId } from '@estraflow/core';
import { q } from './db.js';
import { newId } from './crypto.js';
import { verifyPassword } from 'better-auth/crypto';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const token = (bytes = 32) => randomBytes(bytes).toString('base64url');

export class AuthError extends Error { constructor(message: string, public statusCode = 400) { super(message); } }

export async function createWorkspace(name: string, ownerId: string): Promise<string> {
  const id = newId('ws');
  await q(`insert into workspaces (id, name) values ($1,$2)`, [id, name]);
  await q(`insert into memberships (workspace_id, user_id, role) values ($1,$2,'owner')`, [id, ownerId]);
  return id;
}
export interface AuthContext { userId: string | null; workspaceId: string; role: Role; actor: string; via: 'session' | 'token'; tokenScopes?: string[]; sessionId?: string }
/** Context for a signed-in Better Auth user. The current workspace is remembered per session. */
export async function userContext(userId: string, sessionId: string, email: string): Promise<AuthContext | null> {
  const cur = (await q(`select sw.workspace_id, m.role from session_workspace sw join memberships m on m.workspace_id=sw.workspace_id and m.user_id=$2 where sw.session_id=$1`, [sessionId, userId])).rows[0];
  const m = cur ?? (await q(`select workspace_id, role from memberships where user_id=$1 order by created_at limit 1`, [userId])).rows[0];
  if (!m) return null;
  return { userId, workspaceId: m.workspace_id, role: m.role, actor: email, via: 'session', sessionId };
}
export async function switchWorkspace(sessionId: string, workspaceId: string, userId: string): Promise<void> {
  const ok = (await q(`select 1 from memberships where workspace_id=$1 and user_id=$2`, [workspaceId, userId])).rowCount;
  if (!ok) throw new AuthError('You are not a member of that workspace.', 403);
  await q(`insert into session_workspace (session_id, workspace_id) values ($1,$2) on conflict (session_id) do update set workspace_id=excluded.workspace_id`, [sessionId, workspaceId]);
}
export async function me(ctx: AuthContext): Promise<Me> {
  const u = (await q(`select id, email, name, "emailVerified" as "emailVerified", "twoFactorEnabled" as "twoFactorEnabled" from "user" where id=$1`, [ctx.userId])).rows[0];
  const ws = (await q(`select w.id, w.name, w.plan, m.role from workspaces w join memberships m on m.workspace_id=w.id where m.user_id=$1 order by m.created_at`, [ctx.userId])).rows;
  const cur = ws.find(w => w.id === ctx.workspaceId)!;
  return { user: u, workspace: { id: cur.id, name: cur.name, plan: cur.plan }, role: cur.role, workspaces: ws.map(w => ({ id: w.id, name: w.name, plan: w.plan, role: w.role })) };
}
export async function getWorkspace(id: string): Promise<Workspace | null> {
  const r = (await q(`select id, name, plan from workspaces where id=$1`, [id])).rows[0]; return r ?? null;
}
export async function renameWorkspace(id: string, name: string): Promise<void> { await q(`update workspaces set name=$2 where id=$1`, [id, name]); }
export async function setPlan(id: string, plan: PlanId): Promise<void> { await q(`update workspaces set plan=$2 where id=$1`, [id, plan]); }

// ---------- members and invites ----------
export async function listMembers(ws: string): Promise<Member[]> {
  return (await q(`select u.id, u.email, u.name, m.role, m.created_at from memberships m join "user" u on u.id=m.user_id where m.workspace_id=$1 order by m.created_at`, [ws]))
    .rows.map(r => ({ userId: r.id, email: r.email, name: r.name, role: r.role, joinedAt: r.created_at.toISOString() }));
}
export async function setRole(ws: string, userId: string, role: Role): Promise<void> {
  if (role !== 'owner') {
    const owners = (await q(`select user_id from memberships where workspace_id=$1 and role='owner'`, [ws])).rows;
    if (owners.length === 1 && owners[0].user_id === userId) throw new AuthError('A workspace needs at least one owner.');
  }
  await q(`update memberships set role=$3 where workspace_id=$1 and user_id=$2`, [ws, userId, role]);
}
export async function removeMember(ws: string, userId: string): Promise<void> {
  const owners = (await q(`select user_id from memberships where workspace_id=$1 and role='owner'`, [ws])).rows;
  if (owners.length === 1 && owners[0].user_id === userId) throw new AuthError('A workspace needs at least one owner.');
  await q(`delete from memberships where workspace_id=$1 and user_id=$2`, [ws, userId]);
}
export async function createInvite(ws: string, email: string, role: Role, by: string): Promise<string> {
  const t = token(24);
  await q(`insert into invites (token_hash, workspace_id, email, role, created_by, expires_at) values ($1,$2,$3,$4,$5, now() + interval '7 days')`, [sha256(t), ws, email.trim().toLowerCase(), role, by]);
  return t;
}
export async function inviteInfo(t: string): Promise<{ workspaceName: string; email: string; role: Role } | null> {
  const r = (await q(`select i.email, i.role, w.name from invites i join workspaces w on w.id=i.workspace_id where i.token_hash=$1 and i.expires_at > now() and i.accepted_at is null`, [sha256(t)])).rows[0];
  return r ? { workspaceName: r.name, email: r.email, role: r.role } : null;
}
export async function acceptInvite(t: string, userId: string): Promise<string> {
  const r = (await q(`select * from invites where token_hash=$1 and expires_at > now() and accepted_at is null`, [sha256(t)])).rows[0];
  if (!r) throw new AuthError('This invite has expired or was already used.', 410);
  await q(`insert into memberships (workspace_id, user_id, role) values ($1,$2,$3) on conflict do nothing`, [r.workspace_id, userId, r.role]);
  await q(`update invites set accepted_at=now() where token_hash=$1`, [sha256(t)]);
  return r.workspace_id;
}

// ---------- API tokens (public API and MCP) ----------
export async function createApiToken(ws: string, name: string, scopes: ('run' | 'build')[], by: string | null): Promise<{ token: string; info: ApiToken }> {
  const t = `ef_${token(30)}`, id = newId('tok');
  await q(`insert into api_tokens (id, workspace_id, name, token_hash, prefix, scopes, created_by) values ($1,$2,$3,$4,$5,$6,$7)`, [id, ws, name, sha256(t), t.slice(0, 10), JSON.stringify(scopes), by]);
  return { token: t, info: (await listApiTokens(ws)).find(x => x.id === id)! };
}
export async function listApiTokens(ws: string): Promise<ApiToken[]> {
  return (await q(`select * from api_tokens where workspace_id=$1 and revoked_at is null order by created_at desc`, [ws])).rows
    .map(r => ({ id: r.id, name: r.name, prefix: r.prefix, scopes: r.scopes, createdAt: r.created_at.toISOString(), lastUsedAt: r.last_used_at?.toISOString() ?? null }));
}
export async function revokeApiToken(ws: string, id: string): Promise<void> { await q(`update api_tokens set revoked_at=now() where workspace_id=$1 and id=$2`, [ws, id]); }
export async function tokenContext(t: string): Promise<AuthContext | null> {
  const r = (await q(`update api_tokens set last_used_at=now() where token_hash=$1 and revoked_at is null returning id, workspace_id, name, scopes`, [sha256(t)])).rows[0];
  return r ? { userId: null, workspaceId: r.workspace_id, role: r.scopes.includes('build') ? 'editor' : 'viewer', actor: `token:${r.name}`, via: 'token', tokenScopes: r.scopes } : null;
}

// ---------------------------------------------------------------- confirming risky actions
/** Checks a signed-in person's password before a risky action (deleting an automation).
 *  'none' = the account has no password (signed up with Google, Microsoft or a magic link). */
const attempts = new Map<string, { n: number; until: number }>();
export async function confirmPassword(userId: string, password: string): Promise<'ok' | 'wrong' | 'none' | 'locked'> {
  const a = attempts.get(userId);
  if (a && a.until > Date.now() && a.n >= 5) return 'locked';
  const row = (await q(`select password from account where "userId"=$1 and "providerId"='credential' and password is not null limit 1`, [userId])).rows[0];
  if (!row) return 'none';
  const ok = !!password && await verifyPassword({ hash: row.password, password }).catch(() => false);
  if (ok) { attempts.delete(userId); return 'ok'; }
  const cur = a && a.until > Date.now() ? a : { n: 0, until: Date.now() + 10 * 60_000 };
  attempts.set(userId, { n: cur.n + 1, until: cur.until });
  return 'wrong';
}
/** Whether the person has a password (decides what the delete box asks for). */
export async function hasPassword(userId: string): Promise<boolean> {
  return !!(await q(`select 1 from account where "userId"=$1 and "providerId"='credential' and password is not null limit 1`, [userId])).rows[0];
}

