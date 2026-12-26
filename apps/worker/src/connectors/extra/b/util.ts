/** Small helpers shared by the group-B connectors: reading links people paste, JSON fields, dates and address checks. */
import dns from 'node:dns';
import net from 'node:net';
import { StepError } from '../../../errors.js';
import { assertPublicUrl, isBlockedAddress, privateNetworkAllowed, BlockedAddressError } from '../../../steps/net.js';

/** Development and tests: provider calls go to the mock server, so customer hosts are not looked up. */
export const mocked = () => !!process.env.CONNECTORS_MOCK_URL && process.env.NODE_ENV !== 'production';

export const basic = (a: string, b: string) => 'Basic ' + Buffer.from(`${a}:${b}`).toString('base64');
export const str = (v: unknown) => (v === undefined || v === null ? '' : String(v)).trim();
export function need(v: unknown, what: string): string {
  const s = str(v); if (!s) throw new StepError(`Fill in “${what}”.`); return s;
}

/** A JSON object field ("Row", "Column values"…). Empty means {}. */
export function jsonObject(s: unknown, what: string, example = '{"name": "Priya"}'): Record<string, unknown> {
  if (s && typeof s === 'object' && !Array.isArray(s)) return s as Record<string, unknown>;
  const t = str(s); if (!t) return {};
  try { const v = JSON.parse(t); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* below */ }
  throw new StepError(`“${what}” must be a JSON object, like ${example}.`);
}
export function jsonArray(s: unknown, what: string, example: string): unknown[] {
  if (Array.isArray(s)) return s;
  try { const v = JSON.parse(str(s)); if (Array.isArray(v)) return v; if (v && typeof v === 'object') return [v]; } catch { /* below */ }
  throw new StepError(`“${what}” must be a JSON list, like ${example}.`);
}
export function num(v: unknown, what: string): number {
  const n = Number(str(v).replace(/[,\s₹$€£]/g, ''));
  if (!str(v) || !Number.isFinite(n)) throw new StepError(`“${what}” must be a number.`);
  return n;
}
/** "2027-01-31" (or any date) -> YYYY-MM-DD. Empty stays empty. */
export function day(v: unknown, what = 'Due date'): string {
  const s = str(v); if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s); if (Number.isNaN(d.getTime())) throw new StepError(`“${what}” should be a date like 2027-01-31.`);
  return d.toISOString().slice(0, 10);
}
export const yes = (v: unknown) => /^(yes|true|1|on)$/i.test(str(v));
export const splitComma = (v: unknown) => str(v).split(',').map(x => x.trim()).filter(Boolean);

// ---------------------------------------------------------------- links people paste
/** Trello board/card: link (trello.com/b/<id>/…) or id. */
export function trelloId(v: unknown, kind: 'b' | 'c', what: string): string {
  const s = need(v, what);
  const m = s.match(new RegExp(`trello\\.com/${kind}/([A-Za-z0-9]+)`)); if (m) return m[1];
  if (/^[A-Za-z0-9]{6,32}$/.test(s)) return s;
  throw new StepError(`“${what}” should be a Trello link like https://trello.com/${kind}/AbCd1234.`);
}
/** Asana project/task: link or numeric gid. Old links: /0/<project>/<task>; new links: /1/<ws>/project/<gid>/task/<gid>. */
export function asanaGid(v: unknown, kind: 'project' | 'task', what: string): string {
  const s = need(v, what);
  if (/^\d{6,}$/.test(s)) return s;
  const named = s.match(new RegExp(`/${kind}/(\\d+)`)); if (named) return named[1];
  const old = s.match(/app\.asana\.com\/0\/(\d+)(?:\/(\d+))?/);
  if (old) { const id = kind === 'project' ? old[1] : old[2] ?? (old[1] !== '0' ? old[1] : ''); if (id) return id; }
  throw new StepError(`“${what}” should be an Asana link or ID.`);
}
/** ClickUp list: link (…/v/li/<id> or …/li/<id>) or id. Returns team (workspace) id when the link has it. */
export function clickupList(v: unknown, what = 'List'): { listId: string; teamId?: string } {
  const s = need(v, what);
  if (/^\d+$/.test(s)) return { listId: s };
  const m = s.match(/app\.clickup\.com\/(\d+)\/.*?\/li\/(\d+)/) ?? s.match(/app\.clickup\.com\/(\d+)\/.*?li\/(\d+)/);
  if (m) return { teamId: m[1], listId: m[2] };
  const l = s.match(/\/li\/(\d+)/); if (l) return { listId: l[1] };
  throw new StepError(`“${what}” should be a ClickUp list link like https://app.clickup.com/9012345/v/li/901200000001.`);
}
export function mondayBoard(v: unknown, what = 'Board'): string {
  const s = need(v, what);
  if (/^\d+$/.test(s)) return s;
  const m = s.match(/\/boards\/(\d+)/); if (m) return m[1];
  throw new StepError(`“${what}” should be a monday.com board link like https://yourteam.monday.com/boards/9876543210.`);
}
export function githubRepo(v: unknown, what = 'Repository'): { owner: string; repo: string } {
  const s = need(v, what).replace(/\.git$/, '');
  const m = s.match(/github\.com[/:]([\w.-]+)\/([\w.-]+)/) ?? s.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) throw new StepError(`“${what}” should look like owner/name, for example lotus-retail/storefront.`);
  return { owner: m[1], repo: m[2] };
}

// ---------------------------------------------------------------- addresses from the connection
export function jiraBase(site: unknown): string {
  const raw = str(site).replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  const host = raw.includes('.') ? raw : `${raw}.atlassian.net`;
  if (!/^[a-z0-9-]+\.(atlassian\.net|jira\.com)$/.test(host)) throw new StepError('The Jira address on the connection should look like yourteam.atlassian.net. Fix it in Connections.');
  return `https://${host}`;
}
export function shopHost(shop: unknown): string {
  const raw = str(shop).replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  const host = raw.includes('.') ? raw : `${raw}.myshopify.com`;
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(host)) throw new StepError('The shop address on the connection should look like your-shop.myshopify.com. Fix it in Connections.');
  return host;
}
/** A customer-hosted base URL (WooCommerce store, Supabase project): https only and never a private address. */
export async function customerBase(url: unknown, what: string): Promise<string> {
  const raw = str(url);
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { throw new StepError(`The ${what} address on the connection is not valid. Fix it in Connections.`); }
  if (u.protocol !== 'https:' && !privateNetworkAllowed()) throw new StepError(`The ${what} address must start with https://. Fix it in Connections.`);
  if (!mocked()) await assertPublicUrl(u.origin);
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}
export const isLive = (mode: unknown) => str(mode).toLowerCase() === 'live';
export const cashfreeBase = (mode: unknown) => (isLive(mode) ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg');
export const paypalBase = (mode: unknown) => (isLive(mode) ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');

/** Resolves a database host once and refuses private answers; the driver then connects to that exact address (no DNS rebinding). */
export async function publicDbAddress(host: string): Promise<string> {
  const h = host.replace(/^\[|\]$/g, '');
  if (privateNetworkAllowed()) return h;
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(h)) throw new BlockedAddressError(h);
  if (net.isIP(h)) { if (isBlockedAddress(h)) throw new BlockedAddressError(h); return h; }
  let addrs: dns.LookupAddress[];
  try { addrs = await dns.promises.lookup(h, { all: true }); } catch { throw new StepError(`Could not find the database server “${h}”. Check the address in Connections.`); }
  if (!addrs.length || addrs.some(a => isBlockedAddress(a.address))) throw new BlockedAddressError(h);
  return addrs[0].address;
}

/** Database settings from a connection address or the separate boxes. */
export function dbSettings(kind: 'postgres' | 'mysql', s: Record<string, any>) {
  let host = str(s.host), port = Number(s.port) || (kind === 'postgres' ? 5432 : 3306), database = str(s.database), user = str(s.user), password = String(s.password ?? '');
  let ssl = !/^(no|false|off|0|disable)$/i.test(str(s.ssl));
  if (str(s.url)) {
    let u: URL;
    try { u = new URL(str(s.url)); } catch { throw new StepError('The connection address is not valid. Fix it in Connections.'); }
    host = u.hostname.replace(/^\[|\]$/g, ''); port = Number(u.port) || port; database = decodeURIComponent(u.pathname.replace(/^\//, '')) || database;
    user = decodeURIComponent(u.username) || user; password = decodeURIComponent(u.password) || password;
    const mode = u.searchParams.get('sslmode') ?? u.searchParams.get('ssl-mode') ?? u.searchParams.get('ssl');
    if (mode && /^(disable|false|0|disabled)$/i.test(mode)) ssl = false;
  }
  if (!host || !user) throw new StepError('The database connection is missing the server address or user name. Fix it in Connections.');
  return { host, port, database, user, password, ssl };
}
