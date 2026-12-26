/** "Read a web page": fetch a public URL and return clean, readable text. */
import type { StepResult } from '../executors.js';
import { StepError } from '../errors.js';
import { safeFetch, decodeBody } from './net.js';
import { htmlToText } from './html.js';

export const WEB_MAX_BYTES = 2 * 1024 * 1024;

export async function webRead(c: Record<string, string>): Promise<StepResult> {
  const n = Number.parseInt(c.maxChars ?? '', 10), maxChars = Number.isFinite(n) && n > 0 ? Math.min(n, 1_000_000) : 20_000;
  const res = await safeFetch((c.url ?? '').trim(), { timeoutMs: 15_000, maxBytes: WEB_MAX_BYTES, maxRedirects: 3, headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' } });
  if (res.status >= 500) throw new Error(`The page's server answered ${res.status}.`); // retried
  if (res.status === 404 || res.status === 410) throw new StepError(`The page was not found (${res.status}).`);
  if (res.status === 401 || res.status === 403) throw new StepError(`The page needs a sign-in or blocks automated readers (${res.status}).`);
  if (res.status === 429) throw new Error('The site asked us to slow down (429).'); // retried
  if (res.status >= 400) throw new StepError(`The page could not be read (${res.status}).`);
  const type = String(res.headers['content-type'] || '').toLowerCase();
  if (/^(image|audio|video|font)\/|application\/(pdf|zip|octet-stream)/.test(type)) throw new StepError(`That URL is a file (${type.split(';')[0]}), not a web page.`);
  const raw = decodeBody(res.body, type);
  const isHtml = type.includes('html') || (!type && /<html|<body|<!doctype html/i.test(raw.slice(0, 2000)));
  const { title, text } = isHtml ? htmlToText(raw) : { title: '', text: raw.trim() };
  return {
    output: { url: res.url, title, text: text.slice(0, maxChars), length: text.length, truncated: text.length > maxChars || res.truncated, status: res.status },
    meta: { contentType: type || null, bytes: res.body.length, redirects: res.redirects },
  };
}
