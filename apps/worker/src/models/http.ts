/** Shared HTTP handling for model providers called over REST (OpenAI, Gemini). */
import { StepError } from '../errors.js';

export interface TextResult { text: string; model: string; usage: unknown }

/** Swappable in tests. */
export const http = { fetch: (url: string, init: RequestInit) => fetch(url, init), timeoutMs: 120_000 };

/** POST JSON; map HTTP errors to clear step errors (bad key, unknown model, bad request) or retryable errors (rate limit, 5xx). */
export async function postJson(provider: string, url: string, headers: Record<string, string>, body: unknown, hints: { badKey?: (status: number, msg: string) => boolean } = {}): Promise<any> {
  let res: Response;
  try {
    res = await http.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(http.timeoutMs) });
  } catch (e: any) {
    throw new Error(`${provider} is not reachable: ${e?.message || e}`); // retried
  }
  const raw = await res.text();
  let json: any = null; try { json = JSON.parse(raw); } catch { /* not JSON */ }
  if (res.ok) {
    if (!json) throw new Error(`${provider} sent a response EstraFlow could not read.`);
    return json;
  }
  const msg = String(json?.error?.message ?? raw.slice(0, 300) ?? '').trim();
  if (res.status === 401 || hints.badKey?.(res.status, msg)) throw new StepError(`${provider} rejected the API key. Update it in Settings.`);
  if (res.status === 403) throw new StepError(`This ${provider} key is not allowed to do that${msg ? `: ${msg}` : '.'}`);
  if (res.status === 404) throw new StepError(`${provider} could not find that model${msg ? `: ${msg}` : '.'} Check the model name in Settings.`);
  if (res.status === 429) throw new Error(`${provider} rate limit or quota reached${msg ? `: ${msg}` : ''}`); // retried
  if (res.status >= 500) throw new Error(`${provider} had a server error (${res.status}).`); // retried
  throw new StepError(`${provider} could not process the request: ${msg || `HTTP ${res.status}`}`);
}

/** Extracted fields: numeric strings become numbers, like the Claude path. */
export function numbersFromStrings(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...o };
  for (const [k, v] of Object.entries(out)) if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) out[k] = Number(v);
  return out;
}

export const EXTRACT_SYSTEM = 'You extract data from text. Use null when a field is missing. Write amounts as plain digits with no currency symbol or separators.';
export const extractPrompt = (keys: string[], text: string) => `Extract these fields: ${keys.join(', ')}.\n\nText:\n${text}`;

/** Parse the JSON a model returned for an extraction and keep only the asked keys. */
export function parseExtraction(provider: string, text: string, keys: string[]): Record<string, unknown> {
  let obj: any;
  try { obj = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { throw new StepError(`${provider} did not return the fields in the expected format.`); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new StepError(`${provider} did not return the fields in the expected format.`);
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = obj[k] === undefined ? null : obj[k];
  return numbersFromStrings(out);
}
