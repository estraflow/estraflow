/**
 * Small fetch client shared by the real connectors.
 * - Adds the access token (refreshing it on 401 once, for OAuth connections).
 * - Waits and retries on 429 using Retry-After.
 * - Turns provider errors into plain-English StepErrors (not retried) or plain Errors (5xx / network: retried by Temporal).
 * Never logs or returns tokens.
 */
import { StepError } from '../errors.js';
import { connectorUrl } from './backend.js';

/** What a connector implementation gets to call its app. */
export interface ConnCtx {
  ws: string;
  connectionId: string;
  app: string;
  /** Display name, e.g. "Google". */
  name: string;
  account: string;
  meta: Record<string, any>;
  /** Decrypted secret for API-key apps (token apps). Empty for OAuth apps. */
  secret: Record<string, any>;
  /** Current access token (OAuth apps). */
  token(): Promise<string>;
  /** A new token after the app refused `stale` (OAuth apps). Throws when the refresh fails. */
  refresh?(stale: string): Promise<string>;
  /** Workspace time zone (IANA), when known. */
  timezone?: string;
}

export interface CallOpts {
  method?: string;
  query?: Record<string, string | number | boolean | undefined>;
  json?: unknown;
  body?: string | Uint8Array;
  headers?: Record<string, string>;
  /** How the token is sent. Default: Authorization: Bearer. */
  auth?: 'bearer' | 'none' | ((token: string) => Record<string, string>);
  /** Pulls a readable message out of an error body. */
  errorText?: (body: any) => string | undefined;
  /** Extra mapping for specific statuses/bodies before the defaults. Return a message to throw a StepError. */
  mapError?: (status: number, body: any) => string | undefined;
  /** Accept these non-2xx statuses as results (e.g. 404 when looking something up). */
  okStatuses?: number[];
}

export interface CallResult<T = any> { status: number; body: T; headers: Headers }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const MAX_429_RETRIES = 3;
const MAX_WAIT_MS = 30_000;

export function retryAfterMs(h: string | null, attempt: number): number {
  if (h) {
    const n = Number(h);
    if (Number.isFinite(n)) return Math.min(Math.max(n * 1000, 0), MAX_WAIT_MS);
    const d = Date.parse(h);
    if (!Number.isNaN(d)) return Math.min(Math.max(d - Date.now(), 0), MAX_WAIT_MS);
  }
  return Math.min(1000 * 2 ** attempt, MAX_WAIT_MS);
}

function defaultErrorText(b: any): string | undefined {
  if (!b) return undefined;
  if (typeof b === 'string') return b.slice(0, 300);
  const e = b.error;
  if (typeof e === 'string') return b.error_description || b.message || e;
  return e?.message || b.message || b.detail || undefined;
}

/** Calls a provider API. `url` is the real provider URL; CONNECTORS_MOCK_URL rewrites it in development and tests. */
export async function call<T = any>(ctx: ConnCtx, url: string, o: CallOpts = {}): Promise<CallResult<T>> {
  const u = new URL(url);
  for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
  const authMode = o.auth ?? 'bearer';
  let token = authMode === 'none' ? '' : await ctx.token();
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'EstraFlow/1.0', ...(o.headers ?? {}) };
    if (authMode === 'bearer') headers.authorization = `Bearer ${token}`;
    else if (typeof authMode === 'function') Object.assign(headers, authMode(token));
    let body: string | Uint8Array | undefined = o.body;
    if (o.json !== undefined) { body = JSON.stringify(o.json); headers['content-type'] ??= 'application/json'; }
    let res: Response;
    try {
      res = await fetch(connectorUrl(u.toString()), { method: o.method ?? (body ? 'POST' : 'GET'), headers, body: body as BodyInit | undefined, signal: AbortSignal.timeout(30_000) });
    } catch (e: any) {
      throw new Error(`Could not reach ${ctx.name}: ${e?.name === 'TimeoutError' ? 'it took too long to answer' : 'network error'}.`); // retried
    }
    const text = await res.text();
    let parsed: any = text;
    if (text) { try { parsed = JSON.parse(text); } catch { /* keep text */ } } else parsed = null;

    if (res.status === 429 && attempt < MAX_429_RETRIES) { await sleep(retryAfterMs(res.headers.get('retry-after'), attempt)); continue; }
    if (res.status === 401 && ctx.refresh && authMode !== 'none' && !refreshed) {
      refreshed = true;
      token = await ctx.refresh(token); // throws a clear StepError when the refresh fails
      continue;
    }
    if (res.ok || o.okStatuses?.includes(res.status)) return { status: res.status, body: parsed as T, headers: res.headers };
    throw toError(ctx, res.status, parsed, o);
  }
}

export function toError(ctx: ConnCtx, status: number, body: any, o: Pick<CallOpts, 'errorText' | 'mapError'> = {}): Error {
  const custom = o.mapError?.(status, body);
  if (custom) return new StepError(custom);
  const detail = (o.errorText ?? defaultErrorText)(body);
  const tail = detail ? ` ${ctx.name} said: ${String(detail).replace(/\s+/g, ' ').slice(0, 300)}` : '';
  if (status === 429) return new Error(`${ctx.name} is limiting requests right now. The step will try again.`); // retried by Temporal
  if (status >= 500) return new Error(`${ctx.name} had a problem (${status}). The step will try again.${tail}`); // retried
  if (status === 401) return new StepError(`${ctx.name} refused access for ${ctx.account}. Reconnect it in Connections.${tail}`);
  if (status === 403) return new StepError(`${ctx.name} did not allow this for ${ctx.account}. Check the account has permission, or reconnect to grant it.${tail}`);
  if (status === 404) return new StepError(`${ctx.name} could not find what this step points to. Check the names in the step.${tail}`);
  return new StepError(`${ctx.name} rejected the request (${status}).${tail}`);
}

/** Splits "a, b; c" lists of email addresses. */
export const splitList = (s: string) => String(s ?? '').split(/[,;]/).map(x => x.trim()).filter(Boolean);

/** Refuses header injection in values that end up in mail headers. */
export function headerSafe(label: string, v: string): string {
  if (/[\r\n]/.test(v)) throw new StepError(`“${label}” cannot contain line breaks.`);
  return v;
}

/** Collects pages from a paginated API. `next` returns the URL/cursor for the next page or undefined. */
export async function paginate<T>(fetchPage: (cursor: string | undefined) => Promise<{ items: T[]; next?: string }>, maxPages = 10): Promise<T[]> {
  const out: T[] = []; let cursor: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const p = await fetchPage(cursor); out.push(...p.items);
    if (!p.next) break; cursor = p.next;
  }
  return out;
}
