/** Sign-up, login, workspaces, members, invites and API tokens. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import * as acc from '@estraflow/backend';
import { audit, PLANS_LIMIT_MEMBERS } from './_shared.js';
import { fromNodeHeaders } from 'better-auth/node';
import { need, parseBody, HttpError } from '../context.js';

const RoleE = z.enum(['owner', 'admin', 'editor', 'viewer']);

/** Turn Better Auth's Web Response into a Fastify reply (keeping every Set-Cookie header). */
async function sendWeb(reply: any, res: Response) {
  reply.status(res.status);
  res.headers.forEach((value, key) => { if (key.toLowerCase() !== 'set-cookie') reply.header(key, value); });
  const cookies = res.headers.getSetCookie(); if (cookies.length) reply.header('set-cookie', cookies);
  return reply.send(res.body ? await res.text() : null);
}

export default async function routes(app: FastifyInstance) {
  // Better Auth: sign-up, sign-in (email, Google, Microsoft, magic link), sign-out, sessions, reset, verification, two-factor.
  app.route({
    method: ['GET', 'POST'], url: '/api/auth/*',
    async handler(req, reply) {
      const url = new URL(req.url, acc.webUrl());
      const body = req.method === 'POST' && req.body !== undefined ? JSON.stringify(req.body) : undefined;
      const headers = fromNodeHeaders(req.headers); if (body) headers.set('content-type', 'application/json');
      try { return await sendWeb(reply, await acc.auth.handler(new Request(url, { method: req.method, headers, body }))); }
      catch (e) { app.log.error(e); return reply.code(500).send({ error: 'Sign-in failed on the server' }); }
    },
  });
  /** Which sign-in methods are available (for the login screen). */
  app.get('/api/auth-config', async () => acc.authProviders());

  app.get('/api/me', async req => {
    const c = need(req); if (c.via !== 'session') throw new HttpError(400, 'Use a browser session for this endpoint.');
    return acc.me(c);
  });
  app.post('/api/session/workspace', async req => {
    const c = need(req); const b = parseBody(z.object({ workspaceId: z.string() }), req.body);
    try { await acc.switchWorkspace(c.sessionId!, b.workspaceId, c.userId!); } catch (e) { if (e instanceof acc.AuthError) throw new HttpError(e.statusCode, e.message); throw e; }
    return acc.me({ ...c, workspaceId: b.workspaceId });
  });
  app.post('/api/workspaces', async (req, reply) => {
    const c = need(req); const b = parseBody(z.object({ name: z.string().min(1).max(100) }), req.body);
    const id = await acc.createWorkspace(b.name, c.userId!);
    await acc.switchWorkspace(c.sessionId!, id, c.userId!);
    await acc.audit(id, c.actor, 'workspace.created');
    return acc.me({ ...c, workspaceId: id, role: 'owner' });
  });
  app.patch('/api/workspace', async req => {
    const c = need(req, 'admin'); const b = parseBody(z.object({ name: z.string().min(1).max(100) }), req.body);
    await acc.renameWorkspace(c.workspaceId, b.name); await audit(c, 'workspace.renamed', null, { name: b.name });
    return acc.getWorkspace(c.workspaceId);
  });

  // members and invites
  app.get('/api/members', async req => acc.listMembers(need(req).workspaceId));
  app.patch<{ Params: { userId: string } }>('/api/members/:userId', async req => {
    const c = need(req, 'admin'); const b = parseBody(z.object({ role: RoleE }), req.body);
    if (b.role === 'owner' && c.role !== 'owner') throw new HttpError(403, 'Only an owner can make someone an owner.');
    try { await acc.setRole(c.workspaceId, req.params.userId, b.role); } catch (e) { if (e instanceof acc.AuthError) throw new HttpError(400, e.message); throw e; }
    await audit(c, 'member.role_changed', req.params.userId, { role: b.role }); return acc.listMembers(c.workspaceId);
  });
  app.delete<{ Params: { userId: string } }>('/api/members/:userId', async req => {
    const c = need(req, req.params.userId === req.ctx?.userId ? 'viewer' : 'admin');
    try { await acc.removeMember(c.workspaceId, req.params.userId); } catch (e) { if (e instanceof acc.AuthError) throw new HttpError(400, e.message); throw e; }
    await audit(c, 'member.removed', req.params.userId); return { ok: true };
  });
  app.post('/api/invites', async req => {
    const c = need(req, 'admin'); const b = parseBody(z.object({ email: z.string().email(), role: RoleE.exclude(['owner']) }), req.body);
    await PLANS_LIMIT_MEMBERS(c.workspaceId);
    const t = await acc.createInvite(c.workspaceId, b.email, b.role, c.userId!);
    await audit(c, 'member.invited', b.email, { role: b.role });
    return { link: `${process.env.WEB_URL || 'http://localhost:5173'}/#/invite/${t}`, expiresInDays: 7 };
  });
  app.get<{ Params: { token: string } }>('/api/invites/:token', async req => {
    const info = await acc.inviteInfo(req.params.token); if (!info) throw new HttpError(410, 'This invite has expired or was already used.'); return info;
  });
  app.post<{ Params: { token: string } }>('/api/invites/:token/accept', async req => {
    const c = need(req);
    try { const ws = await acc.acceptInvite(req.params.token, c.userId!); await acc.switchWorkspace(c.sessionId!, ws, c.userId!); return acc.me({ ...c, workspaceId: ws }); }
    catch (e) { if (e instanceof acc.AuthError) throw new HttpError(e.statusCode, e.message); throw e; }
  });

  // API tokens (used by the public API /v1 and the MCP server /mcp)
  app.get('/api/tokens', async req => acc.listApiTokens(need(req, 'admin').workspaceId));
  app.post('/api/tokens', async req => {
    const c = need(req, 'admin'); const b = parseBody(z.object({ name: z.string().min(1).max(80), scopes: z.array(z.enum(['run', 'build'])).min(1) }), req.body);
    const r = await acc.createApiToken(c.workspaceId, b.name, b.scopes, c.userId); await audit(c, 'token.created', b.name, { scopes: b.scopes });
    return r; // the full token is shown once
  });
  app.delete<{ Params: { id: string } }>('/api/tokens/:id', async req => {
    const c = need(req, 'admin'); await acc.revokeApiToken(c.workspaceId, req.params.id); await audit(c, 'token.revoked', req.params.id); return { ok: true };
  });
}
