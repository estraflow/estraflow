/**
 * Outbound HTTP for steps (HTTP request, Read a web page) with SSRF protection.
 *
 * Every connection is checked at connect time (custom DNS lookup), so a hostname that resolves to a private
 * address, or changes its answer between check and connect (DNS rebinding), is refused. Redirects are followed
 * by hand so each hop is checked too. Set ALLOW_PRIVATE_NETWORK=1 to allow private addresses (local development).
 */
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
import { StepError } from '../errors.js';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) blocked.addSubnet(a, p, 'ipv6');

export const privateNetworkAllowed = () => process.env.ALLOW_PRIVATE_NETWORK === '1';

/** True when an IP address is loopback, private, link-local, unspecified or a cloud metadata address. */
export function isBlockedAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v = net.isIP(ip);
  if (v === 4) return blocked.check(ip, 'ipv4');
  if (v === 6) {
    const mapped = ip.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return blocked.check(mapped[1], 'ipv4');
    const hexMapped = ip.toLowerCase().match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16), lo = parseInt(hexMapped[2], 16);
      return blocked.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, 'ipv4');
    }
    return blocked.check(ip, 'ipv6');
  }
  return false;
}

export class BlockedAddressError extends StepError {
  constructor(host: string) {
    super(`EstraFlow does not call private or internal addresses (${host}). Use a public URL.`);
  }
}

/** DNS lookup that refuses private answers. Matches the shape node:net expects (with and without `all`). */
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (callback as any)(err);
    const list = addresses as dns.LookupAddress[];
    if (!privateNetworkAllowed() && list.some(a => isBlockedAddress(a.address))) return (callback as any)(new BlockedAddressError(hostname));
    if ((options as dns.LookupOptions).all) return (callback as any)(null, list);
    (callback as any)(null, list[0].address, list[0].family);
  });
};

/** Check a URL before connecting, for a clear message (the connect-time lookup is the real guard). */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new StepError('That is not a valid URL. It should look like https://example.com/page'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new StepError('The URL must start with http:// or https://');
  if (url.username || url.password) throw new StepError('Put credentials in a header, not in the URL.');
  if (privateNetworkAllowed()) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) { if (isBlockedAddress(host)) throw new BlockedAddressError(host); return url; }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) throw new BlockedAddressError(host);
  let addrs: dns.LookupAddress[];
  try { addrs = await dns.promises.lookup(host, { all: true }); }
  catch { throw new StepError(`Could not find the server “${host}”. Check the address.`); }
  if (addrs.some(a => isBlockedAddress(a.address))) throw new BlockedAddressError(host);
  return url;
}

export interface SafeResponse { status: number; url: string; headers: http.IncomingHttpHeaders; body: Buffer; truncated: boolean; redirects: number }
export interface SafeFetchOptions { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; maxBytes?: number; maxRedirects?: number }

/** Fetch with SSRF checks on every hop, a total time limit, a size cap (the rest is cut off) and limited redirects. */
export async function safeFetch(raw: string, o: SafeFetchOptions = {}): Promise<SafeResponse> {
  const timeoutMs = o.timeoutMs ?? 15_000, maxBytes = o.maxBytes ?? 2 * 1024 * 1024, maxRedirects = o.maxRedirects ?? 3;
  const deadline = Date.now() + timeoutMs;
  let url = await assertPublicUrl(raw), method = (o.method || 'GET').toUpperCase(), body = o.body;
  for (let hop = 0; ; hop++) {
    const res = await request(url, method, o.headers ?? {}, body, deadline - Date.now(), maxBytes);
    const loc = res.headers.location;
    if (res.status >= 300 && res.status < 400 && loc) {
      if (hop >= maxRedirects) throw new StepError(`Too many redirects (more than ${maxRedirects}).`);
      url = await assertPublicUrl(new URL(loc, url).toString());
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET' && method !== 'HEAD')) { method = 'GET'; body = undefined; }
      continue;
    }
    return { ...res, url: url.toString(), redirects: hop };
  }
}

function request(url: URL, method: string, headers: Record<string, string>, body: string | undefined, timeoutMs: number, maxBytes: number)
  : Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer; truncated: boolean }> {
  if (timeoutMs <= 0) return Promise.reject(new Error('The request took too long.'));
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      method, lookup: guardedLookup,
      headers: { 'user-agent': 'EstraFlow/0.1 (+https://estraflow.com)', 'accept-encoding': 'gzip, deflate, br', ...headers, ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}) },
    }, res => {
      const chunks: Buffer[] = []; let size = 0, truncated = false;
      const done = () => {
        clearTimeout(timer);
        let buf = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        try {
          if (enc === 'gzip' || enc === 'x-gzip') buf = zlib.gunzipSync(buf, { maxOutputLength: maxBytes, finishFlush: zlib.constants.Z_SYNC_FLUSH });
          else if (enc === 'deflate') buf = zlib.inflateSync(buf, { maxOutputLength: maxBytes, finishFlush: zlib.constants.Z_SYNC_FLUSH });
          else if (enc === 'br') buf = zlib.brotliDecompressSync(buf, { maxOutputLength: maxBytes, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH });
        } catch (e: any) {
          if (e?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|too large/i.test(String(e?.message))) truncated = true;
          else if (!truncated) return reject(new StepError('The server sent a response that could not be decoded.'));
        }
        if (buf.length > maxBytes) { buf = buf.subarray(0, maxBytes); truncated = true; }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: buf, truncated });
      };
      // Redirect bodies are not needed.
      if ((res.statusCode ?? 0) >= 300 && (res.statusCode ?? 0) < 400 && res.headers.location) { res.resume(); clearTimeout(timer); return resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.alloc(0), truncated: false }); }
      res.on('data', (c: Buffer) => {
        if (truncated) return;
        size += c.length; chunks.push(c);
        if (size > maxBytes) { truncated = true; res.destroy(); done(); }
      });
      res.on('end', () => { if (!truncated) done(); });
      res.on('error', e => { if (!truncated) { clearTimeout(timer); reject(e); } });
    });
    const timer = setTimeout(() => req.destroy(new Error('The request took too long.')), timeoutMs);
    req.on('error', e => { clearTimeout(timer); reject(e instanceof StepError ? e : new Error(`Request failed: ${e.message}`)); });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** Decode a body with the charset from its content type (UTF-8 when unknown). */
export function decodeBody(body: Buffer, contentType: string | undefined): string {
  const cs = /charset=["']?([\w-]+)/i.exec(contentType || '')?.[1]?.toLowerCase() || 'utf-8';
  try { return new TextDecoder(cs).decode(body); } catch { return new TextDecoder('utf-8').decode(body); }
}
