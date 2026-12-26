/** Group C helpers: bookmarks for "get new responses" steps, the current run, and small parsers. */
import { Context } from '@temporalio/activity';
import { q, findRows, insertRow, updateRows } from '@estraflow/backend';
import { StepError } from '../../../errors.js';

/** The data table that remembers where each "get new …" step stopped. People can see it in Tables. */
export const BOOKMARKS_TABLE = 'App bookmarks';

/** The EstraFlow workflow and mode of the run this step belongs to (null outside a run). Swappable in tests. */
export const runInfo = {
  current: async (): Promise<{ workflowId: string; mode: 'test' | 'live' } | null> => {
    let temporalId: string;
    try { temporalId = String(Context.current().info.workflowExecution?.workflowId ?? ''); if (!temporalId) return null; } catch { return null; }
    const r = (await q(`select workflow_id, mode from runs where temporal_id=$1 limit 1`, [temporalId])).rows[0];
    return r ? { workflowId: r.workflow_id, mode: r.mode === 'live' ? 'live' : 'test' } : null;
  },
};

/** A saved value in the bookmarks table under `key` (for webhook cursors, always saved). */
export async function bookmarkAt(ws: string, key: string, live = true): Promise<{ value: string | null; live: boolean; save(v: string): Promise<void> }> {
  const row = (await findRows(ws, BOOKMARKS_TABLE, 'key', key, 1))[0];
  return {
    value: row ? String((row.data as any).value ?? '') || null : null, live,
    save: async (v: string) => {
      if (!live) return;
      const data = { value: v, updatedAt: new Date().toISOString() };
      if (row) await updateRows(ws, BOOKMARKS_TABLE, 'key', key, data);
      else await insertRow(ws, BOOKMARKS_TABLE, { key, ...data });
    },
  };
}
/** A bookmark per workflow and source for "get new …" steps. Test runs read it but never move it. */
export async function bookmark(ws: string, source: string) {
  const run = await runInfo.current();
  return bookmarkAt(ws, `${run?.workflowId ?? 'manual'}|${source}`, run?.mode === 'live');
}

export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
export function needEmail(v: string | undefined, label = 'Email'): string {
  const e = String(v ?? '').trim().toLowerCase();
  if (!isEmail(e)) throw new StepError(`“${v ?? ''}” in ${label} is not an email address.`);
  return e;
}
export function amountOf(v: string | undefined, label = 'Amount'): number {
  const n = Number(String(v ?? '').replace(/[,\s₹$€£]/g, ''));
  if (!Number.isFinite(n) || n <= 0) throw new StepError(`${label} must be a number above zero (you gave “${v ?? ''}”).`);
  return Math.round(n * 100) / 100;
}
/** "2027-01-15" (or empty). */
export function dateOf(v: string | undefined, label: string): string | undefined {
  const s = String(v ?? '').trim(); if (!s) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new StepError(`${label} must be a date like 2027-01-15 (you gave “${s}”).`);
  return s;
}
export const today = (tz?: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export function clampInt(v: string | undefined, def: number, max: number): number {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : def;
}
/** JSON object from a step field, with a plain error. */
export function jsonObject(v: string | undefined, label: string): Record<string, unknown> {
  let o: unknown;
  try { o = JSON.parse(String(v ?? '').trim() || '{}'); } catch { throw new StepError(`${label} is not valid JSON. Use {"Column": "value"} with double quotes.`); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new StepError(`${label} must be a JSON object like {"Column": "value"}.`);
  return o as Record<string, unknown>;
}
/** "a = 1\nb: 2" -> {a: "1", b: "2"} */
export function keyValues(v: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of String(v ?? '').split(/\r?\n/)) {
    const m = line.match(/^\s*\{?\{?\s*([^=:{}]+?)\s*\}?\}?\s*[=:]\s*(.*)$/);
    if (m && m[1].trim()) out[m[1].trim()] = m[2].trim();
  }
  return out;
}
