/** Who is calling: a signed-in member (session cookie) or an API token (Authorization: Bearer). */
import type { FastifyRequest, FastifyReply } from 'fastify';
import { canDo, type Role } from '@estraflow/core';
import { fromNodeHeaders } from 'better-auth/node';
import { auth, userContext, tokenContext, type AuthContext } from '@estraflow/backend';

declare module 'fastify' { interface FastifyRequest { ctx: AuthContext | null } }

export class HttpError extends Error { constructor(public statusCode: number, message: string, public extra?: Record<string, unknown>) { super(message); } }

/** Paths that need no session. Everything else under /api requires one; /v1 and /mcp require a token. */
const PUBLIC = [/^\/api\/health$/, /^\/api\/auth\//, /^\/api\/auth-config$/, /^\/\.well-known\//, /^\/oauth\/(register|authorize|token)$/, /^\/api\/invites\/[^/]+$/, /^\/hooks\//, /^\/forms\//, /^\/chat\//, /^\/oauth\/callback\//, /^\/billing\/webhook\//, /^\/files\/public\//];

export async function authenticate(req: FastifyRequest): Promise<void> {
  req.ctx = null;
  const bearer = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearer) req.ctx = await tokenContext(bearer.trim());
  const path = req.url.split('?')[0];
  if (!bearer && !path.startsWith('/api/auth/') && req.headers.cookie) {
    const s = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (s) req.ctx = await userContext(s.user.id, s.session.id, s.user.email);
  }
  if (PUBLIC.some(r => r.test(path))) return;
  if ((path.startsWith('/v1/') || path === '/mcp' || path.startsWith('/mcp/')) && req.ctx?.via !== 'token') throw new HttpError(401, 'Send an EstraFlow API token: Authorization: Bearer ef_…');
  if (path.startsWith('/api/') && !req.ctx) throw new HttpError(401, 'Please log in.');
}
/** The caller's context, requiring at least `role` (viewer < editor < admin < owner). */
export function need(req: FastifyRequest, role: Role = 'viewer'): AuthContext {
  const c = req.ctx; if (!c) throw new HttpError(401, 'Please log in.');
  if (!canDo(c.role, role)) throw new HttpError(403, `This needs the ${role} role or higher.`);
  return c;
}
export function parseBody<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: any } }, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new HttpError(400, 'Invalid request', { details: r.error.issues ?? r.error });
  return r.data;
}
export type Reply = FastifyReply;
