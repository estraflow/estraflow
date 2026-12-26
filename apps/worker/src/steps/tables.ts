/** Data table steps: add, find and update rows in the workspace's own small tables. */
import type { StepResult } from '../executors.js';
import { StepError } from '../errors.js';
import { deps } from './deps.js';
import { parseObject } from './json.js';

const tableName = (c: Record<string, string>) => {
  const t = (c.table ?? '').trim();
  if (!t) throw new StepError('“Table name” is required.');
  if (t.length > 80) throw new StepError('“Table name” must be 80 characters or fewer.');
  return t;
};
const flat = (r: { id: number; data: Record<string, unknown>; createdAt: string; updatedAt: string }) => ({ ...r.data, _id: r.id, _createdAt: r.createdAt, _updatedAt: r.updatedAt });

export async function tablesInsert(ws: string, c: Record<string, string>): Promise<StepResult> {
  const table = tableName(c);
  const row = parseObject(c.row, 'Row', '{"email": "{{form.submission.email}}"}');
  if (!Object.keys(row).length) throw new StepError('“Row” has no fields. Add at least one, like {"email": "…"}');
  const r = await deps.insertRow(ws, table, row);
  return { output: { table, id: r.id, row: flat(r) } };
}

export async function tablesFind(ws: string, c: Record<string, string>): Promise<StepResult> {
  const table = tableName(c), field = (c.field ?? '').trim();
  const n = Number.parseInt(c.limit ?? '', 10), limit = Number.isFinite(n) ? Math.min(Math.max(n, 1), 500) : 20;
  const rows = (await deps.findRows(ws, table, field || undefined, field ? (c.value ?? '') : undefined, limit)).map(flat);
  return { output: { table, rows, count: rows.length, first: rows[0] ?? null, found: rows.length > 0 } };
}

export async function tablesUpdate(ws: string, c: Record<string, string>): Promise<StepResult> {
  const table = tableName(c), field = (c.field ?? '').trim();
  if (!field) throw new StepError('Fill in “Where field” so EstraFlow knows which rows to change.');
  const set = parseObject(c.set, 'Set', '{"status": "contacted"}');
  if (!Object.keys(set).length) throw new StepError('“Set” has no fields to change.');
  const updated = await deps.updateRows(ws, table, field, c.value ?? '', set);
  return { output: { table, updated, where: { [field]: c.value ?? '' }, set } };
}
