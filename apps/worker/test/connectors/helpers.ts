/** Test helpers: a scripted fetch mock and a fake connector context. */
import type { ConnCtx } from '../../src/connectors/http.js';

export interface Seen { method: string; url: URL; headers: Record<string, string>; body: any; rawBody: string }
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Route = { method?: string; match: RegExp | ((u: URL) => boolean); reply: Reply | ((req: Seen) => Reply); times?: number };

export class FetchMock {
  seen: Seen[] = [];
  private routes: Route[] = [];
  private original = globalThis.fetch;
  on(method: string | undefined, match: Route['match'], reply: Route['reply'], times?: number): this { this.routes.push({ method, match, reply, times }); return this; }
  install(): this {
    globalThis.fetch = (async (input: any, init: any = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = String(v);
      const rawBody = init.body === undefined ? '' : typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString('utf8');
      let body: any = rawBody; try { body = rawBody ? JSON.parse(rawBody) : null; } catch { /* text */ }
      const req: Seen = { method: init.method ?? 'GET', url, headers, body, rawBody };
      this.seen.push(req);
      const i = this.routes.findIndex(r => (!r.method || r.method === req.method) && (typeof r.match === 'function' ? r.match(url) : r.match.test(url.toString())) && (r.times === undefined || r.times > 0));
      if (i < 0) throw new Error(`Unexpected request ${req.method} ${url}`);
      const r = this.routes[i]; if (r.times !== undefined) r.times--;
      const rep = typeof r.reply === 'function' ? r.reply(req) : r.reply;
      return new Response(rep.body === undefined ? '' : typeof rep.body === 'string' ? rep.body : JSON.stringify(rep.body), { status: rep.status ?? 200, headers: { 'content-type': 'application/json', ...(rep.headers ?? {}) } });
    }) as typeof fetch;
    return this;
  }
  restore(): void { globalThis.fetch = this.original; }
  last(): Seen { return this.seen[this.seen.length - 1]; }
}

export function fakeCtx(p: Partial<ConnCtx> & { app: string; name: string }): ConnCtx & { refreshed: string[] } {
  let tok = 'tok-1';
  const refreshed: string[] = [];
  return {
    ws: 'ws_test', connectionId: 'conn_test', account: 'sam@example.com', meta: {}, secret: {}, timezone: 'UTC',
    token: async () => tok,
    refresh: async (stale: string) => { refreshed.push(stale); tok = 'tok-2'; return tok; },
    ...p, refreshed,
  };
}
