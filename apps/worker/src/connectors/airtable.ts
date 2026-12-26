/** Airtable: create a record, find records (personal access token). */
import { StepError } from '../errors.js';
import { call, paginate, type ConnCtx } from './http.js';

const API = 'https://api.airtable.com/v0';
const errorText = (b: any) => b?.error?.message || (typeof b?.error === 'string' ? b.error : b?.error?.type);

/** Base id ("app…") or base name (needs schema.bases:read). */
export async function resolveBase(ctx: ConnCtx, ref: string): Promise<{ id: string; name: string }> {
  const v = (ref || '').trim();
  if (!v) throw new StepError('Choose an Airtable base.');
  const id = v.match(/\b(app[a-zA-Z0-9]{14})\b/)?.[1];
  if (id) return { id, name: v };
  const bases = await paginate<{ id: string; name: string }>(async offset => {
    const r = await call(ctx, `${API}/meta/bases`, { errorText, query: { offset },
      mapError: s => (s === 403 ? 'The Airtable token cannot list bases. Use the base ID (starts with “app”), or add schema.bases:read to the token.' : undefined) });
    return { items: r.body.bases ?? [], next: r.body.offset };
  }, 10);
  const hit = bases.find(b => b.name.toLowerCase() === v.toLowerCase());
  if (!hit) throw new StepError(`No Airtable base called “${v}” for this token. Give the token access to the base, or use its ID.`);
  return hit;
}

const notFound = (base: string, table: string) => (s: number, b: any) =>
  s === 404 || b?.error?.type === 'TABLE_NOT_FOUND' ? `Could not find the table “${table}” in “${base}”.` : s === 422 ? undefined : undefined;

function parseFields(s: string): Record<string, unknown> {
  try { const v = JSON.parse(s || '{}'); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* fall through */ }
  throw new StepError('“Fields” must be a JSON object, like {"Name": "Priya"}.');
}

export async function airtableCreate(ctx: ConnCtx, c: Record<string, string>) {
  const base = await resolveBase(ctx, c.base);
  const table = (c.table || '').trim();
  const fields = parseFields(c.fields);
  const r = await call(ctx, `${API}/${base.id}/${encodeURIComponent(table)}`, { method: 'POST', errorText, mapError: notFound(base.name, table),
    json: { records: [{ fields }], typecast: true } });
  const rec = r.body.records?.[0];
  return { recordId: rec?.id, createdTime: rec?.createdTime, fields: rec?.fields ?? fields, base: base.name, table };
}

/** Airtable formula string literal. */
export const formulaString = (v: string) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export async function airtableFind(ctx: ConnCtx, c: Record<string, string>) {
  const base = await resolveBase(ctx, c.base);
  const table = (c.table || '').trim();
  const max = Math.min(Math.max(Number(c.max) || 20, 1), 1000);
  const formula = c.field?.trim() ? `{${c.field.trim().replace(/[{}]/g, '')}} = ${formulaString(c.value ?? '')}` : undefined;
  const records = await paginate<any>(async offset => {
    const r = await call(ctx, `${API}/${base.id}/${encodeURIComponent(table)}`, { errorText, mapError: notFound(base.name, table),
      query: { filterByFormula: formula, pageSize: Math.min(100, max), maxRecords: max, offset } });
    return { items: r.body.records ?? [], next: r.body.offset };
  }, Math.ceil(max / 100) + 1);
  const rows = records.slice(0, max).map(r => ({ id: r.id, ...r.fields }));
  return { records: rows, count: rows.length, base: base.name, table };
}
