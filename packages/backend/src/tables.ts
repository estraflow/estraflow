/** Data tables: small per-workspace tables workflows use to remember things between runs. */
import type { DataTable, DataRow } from '@estraflow/core';
import { q } from './db.js';
import { newId } from './crypto.js';

const toTable = (r: any): DataTable => ({ id: r.id, name: r.name, columns: r.columns, rows: r.rows === undefined ? undefined : Number(r.rows), createdAt: r.created_at.toISOString() });
const toRow = (r: any): DataRow => ({ id: r.id, data: r.data, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() });

export async function listTables(ws: string): Promise<DataTable[]> {
  return (await q(`select t.*, (select count(*) from data_rows r where r.table_id=t.id) rows from data_tables t where t.workspace_id=$1 order by t.name`, [ws])).rows.map(toTable);
}
export async function getTable(ws: string, id: string): Promise<DataTable | null> {
  const r = (await q(`select * from data_tables where workspace_id=$1 and id=$2`, [ws, id])).rows[0]; return r ? toTable(r) : null;
}
/** Find a table by name, creating it if needed (used by workflow steps). */
export async function ensureTable(ws: string, name: string): Promise<DataTable> {
  const clean = name.trim().slice(0, 80) || 'Table';
  const r = (await q(`insert into data_tables (id, workspace_id, name) values ($1,$2,$3) on conflict (workspace_id, name) do update set name=excluded.name returning *`, [newId('tbl'), ws, clean])).rows[0];
  return toTable(r);
}
export async function createTable(ws: string, name: string, columns: string[] = []): Promise<DataTable> {
  const t = await ensureTable(ws, name);
  if (columns.length) await q(`update data_tables set columns=$2 where id=$1`, [t.id, JSON.stringify(columns)]);
  return (await getTable(ws, t.id))!;
}
export async function deleteTable(ws: string, id: string): Promise<void> { await q(`delete from data_tables where workspace_id=$1 and id=$2`, [ws, id]); }
/** Append new column names, keeping the order columns first appeared in. */
async function addColumns(tableId: string, data: Record<string, unknown>) {
  await q(`update data_tables t set columns = t.columns || coalesce((select jsonb_agg(k order by ord) from jsonb_array_elements_text($2::jsonb) with ordinality as x(k, ord)
    where not (t.columns ? k)), '[]'::jsonb) where id=$1`, [tableId, JSON.stringify(Object.keys(data))]);
}
export async function insertRow(ws: string, tableName: string, data: Record<string, unknown>): Promise<DataRow> {
  const t = await ensureTable(ws, tableName); await addColumns(t.id, data);
  return toRow((await q(`insert into data_rows (table_id, data) values ($1,$2) returning *`, [t.id, JSON.stringify(data)])).rows[0]);
}
export async function findRows(ws: string, tableName: string, field?: string, value?: string, limit = 20): Promise<DataRow[]> {
  const t = await ensureTable(ws, tableName);
  const rows = field
    ? await q(`select * from data_rows where table_id=$1 and data->>$2 = $3 order by id desc limit $4`, [t.id, field, value ?? '', limit])
    : await q(`select * from data_rows where table_id=$1 order by id desc limit $2`, [t.id, limit]);
  return rows.rows.map(toRow);
}
export async function updateRows(ws: string, tableName: string, field: string, value: string, set: Record<string, unknown>): Promise<number> {
  const t = await ensureTable(ws, tableName);
  const n = (await q(`update data_rows set data = data || $4::jsonb, updated_at=now() where table_id=$1 and data->>$2 = $3`, [t.id, field, value, JSON.stringify(set)])).rowCount ?? 0;
  if (n) await addColumns(t.id, set);
  return n;
}
export async function listRows(ws: string, tableId: string, limit = 200, before?: number): Promise<DataRow[]> {
  const t = await getTable(ws, tableId); if (!t) return [];
  return (await q(`select * from data_rows where table_id=$1 and ($2::int is null or id < $2) order by id desc limit $3`, [tableId, before ?? null, limit])).rows.map(toRow);
}
export async function patchRow(ws: string, tableId: string, rowId: number, data: Record<string, unknown>): Promise<DataRow | null> {
  if (!(await getTable(ws, tableId))) return null;
  const r = (await q(`update data_rows set data = data || $3::jsonb, updated_at=now() where table_id=$1 and id=$2 returning *`, [tableId, rowId, JSON.stringify(data)])).rows[0];
  if (r) await addColumns(tableId, data);
  return r ? toRow(r) : null;
}
export async function deleteRow(ws: string, tableId: string, rowId: number): Promise<void> {
  if (await getTable(ws, tableId)) await q(`delete from data_rows where table_id=$1 and id=$2`, [tableId, rowId]);
}
