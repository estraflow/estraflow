/**
 * Databases: Supabase (REST), Postgres and MySQL.
 * - Queries only read data unless the step's "Allow changes" is Yes: Postgres runs them in a READ ONLY transaction through a cursor,
 *   MySQL in a read-only session and transaction, and both refuse anything but a read statement up front.
 * - Values always travel separately from the SQL ($1 / ?), one statement per step, with a time limit and a row limit.
 * - Database hosts must be public addresses (resolved once, then connected to by address) unless ALLOW_PRIVATE_NETWORK=1.
 */
import net from 'node:net';
import pg from 'pg';
import mysql from 'mysql2';
import { StepError } from '../../../errors.js';
import { call, type ConnCtx, type CallOpts } from '../../http.js';
import { customerBase, dbSettings, jsonObject, need, publicDbAddress, str } from './util.js';

export const LIMITS = { defaultRows: 200, maxRows: 5000, statementMs: 30_000, connectMs: 10_000 };
export function rowLimit(v: unknown): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, LIMITS.maxRows) : LIMITS.defaultRows;
}
/** "Values" box: one value per line, or a JSON list. */
export function parseParams(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  const s = String(v ?? '');
  if (!s.trim()) return [];
  if (s.trim().startsWith('[')) { try { const a = JSON.parse(s); if (Array.isArray(a)) return a; } catch { /* lines */ } }
  const lines = s.split(/\r?\n/).map(l => l.trim());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.map(l => (l === 'null' ? null : l));
}
/** Leading keyword of a statement, ignoring comments and brackets. */
export function firstKeyword(sql: string): string {
  const s = sql.replace(/--[^\n]*\n?/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[\s(]+/, '');
  return (s.match(/^[a-z]+/i)?.[0] ?? '').toLowerCase();
}
const READ_WORDS = new Set(['select', 'with', 'values', 'table', 'show', 'describe', 'desc', 'explain']);
export function checkReadOnly(sql: string, allow: boolean) {
  if (allow) return;
  const k = firstKeyword(sql);
  if (!READ_WORDS.has(k)) throw new StepError(`This query would change data (it starts with “${k.toUpperCase() || '?'}”). Set “Allow changes” to Yes if that is intended.`);
}
const allowChanges = (v: unknown) => /^(yes|true|1|on)$/i.test(str(v));
const cell = (v: unknown) => (v !== null && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v) ? JSON.stringify(v) : v);

/** Identifier for Postgres: plain names stay as typed (Postgres lower-cases them), anything else is quoted. */
export function pgIdent(name: string): string {
  const parts = need(name, 'Table').split('.');
  if (parts.length > 2 || parts.some(p => !p)) throw new StepError('“Table” should be a table name, or schema.table.');
  return parts.map(p => (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(p) ? p : `"${p.replace(/"/g, '""')}"`)).join('.');
}
export function pgInsertSql(table: string, row: Record<string, unknown>): { text: string; values: unknown[] } {
  const cols = Object.keys(row);
  if (!cols.length) throw new StepError('“Row” is empty. Add at least one column.');
  return { text: `insert into ${pgIdent(table)} (${cols.map(c => pgIdent(c)).join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, values: cols.map(c => cell(row[c])) };
}

// ---------------------------------------------------------------- Postgres
function pgError(e: any): Error {
  const code = String(e?.code ?? ''), msg = String(e?.message ?? e);
  if (e instanceof StepError) return e;
  if (code === '25006' || /data-modifying/i.test(msg)) return new StepError('This query tries to change data. Set “Allow changes” to Yes if that is intended.');
  if (code === '57014') return new StepError(`The query took longer than ${LIMITS.statementMs / 1000} seconds and was stopped.`);
  if (code === '28P01' || code === '28000') return new StepError('Postgres refused the user name or password. Update the connection.');
  if (code === '3D000') return new StepError('The database on the connection does not exist. Update the connection.');
  if (code === '42P01') return new StepError(`Postgres said: ${msg}. Check the table name.`);
  if (code === '42601' && /DECLARE|cursor/i.test(msg)) return new StepError('In read-only mode a query must read rows (SELECT or WITH). Set “Allow changes” to Yes for other statements.');
  if (code === '42601' && /multiple commands|cannot insert multiple/i.test(msg)) return new StepError('Run one statement per step.');
  if (/^(08|53|57P)/.test(code) || /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|timeout expired|Connection terminated/i.test(msg)) return new Error(`Could not reach the Postgres database: ${msg}`);
  if (code) return new StepError(`Postgres said: ${msg}`);
  return new Error(`Postgres problem: ${msg}`);
}
async function withPg<T>(ctx: ConnCtx, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const d = dbSettings('postgres', ctx.secret);
  const address = await publicDbAddress(d.host);
  const client = new pg.Client({ host: address, port: d.port, database: d.database || undefined, user: d.user, password: d.password,
    ssl: d.ssl ? { servername: net.isIP(d.host) ? undefined : d.host, rejectUnauthorized: false } : false,
    connectionTimeoutMillis: LIMITS.connectMs, query_timeout: LIMITS.statementMs + 5000, application_name: 'EstraFlow' });
  client.on('error', () => undefined);
  try { await client.connect(); return await fn(client); }
  catch (e) { throw pgError(e); }
  finally { await client.end().catch(() => undefined); }
}
export async function postgresQuery(ctx: ConnCtx, c: Record<string, string>) {
  const sql = need(c.sql, 'Query').trim().replace(/;\s*$/, '');
  const allow = allowChanges(c.allowChanges), max = rowLimit(c.max), values = parseParams(c.params).map(cell);
  checkReadOnly(sql, allow);
  return withPg(ctx, async db => {
    const q = (text: string, v?: unknown[]) => db.query({ text, values: v as any[], queryMode: 'extended' } as any);
    await db.query(allow ? 'begin' : 'begin read only');
    try {
      await db.query(`set local statement_timeout = ${LIMITS.statementMs}`);
      let rows: any[], rowCount: number | null, command: string;
      if (allow) {
        const r = await q(sql, values); rows = r.rows ?? []; rowCount = r.rowCount ?? null; command = r.command;
      } else {
        await q(`declare estraflow_rows no scroll cursor for ${sql}`, values);
        const r = await db.query(`fetch forward ${max + 1} from estraflow_rows`); rows = r.rows; rowCount = null; command = 'SELECT';
      }
      await db.query(allow ? 'commit' : 'rollback');
      const truncated = rows.length > max;
      return { rows: rows.slice(0, max), count: Math.min(rows.length, max), truncated, changed: allow && command !== 'SELECT' ? rowCount : 0, command };
    } catch (e) { await db.query('rollback').catch(() => undefined); throw e; }
  });
}
export async function postgresInsert(ctx: ConnCtx, c: Record<string, string>) {
  const { text, values } = pgInsertSql(c.table, jsonObject(c.row, 'Row'));
  return withPg(ctx, async db => {
    await db.query('begin');
    try {
      await db.query(`set local statement_timeout = ${LIMITS.statementMs}`);
      const r = await db.query({ text, values: values as any[] });
      await db.query('commit');
      return { row: r.rows[0] ?? null, table: str(c.table) };
    } catch (e) { await db.query('rollback').catch(() => undefined); throw e; }
  });
}

// ---------------------------------------------------------------- MySQL
function myError(e: any): Error {
  const code = String(e?.code ?? ''), msg = String(e?.sqlMessage ?? e?.message ?? e);
  if (e instanceof StepError) return e;
  if (code === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION' || e?.errno === 1792) return new StepError('This query tries to change data. Set “Allow changes” to Yes if that is intended.');
  if (code === 'PROTOCOL_SEQUENCE_TIMEOUT' || e?.errno === 3024) return new StepError(`The query took longer than ${LIMITS.statementMs / 1000} seconds and was stopped.`);
  if (code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_DBACCESS_DENIED_ERROR') return new StepError('MySQL refused the user name or password. Update the connection.');
  if (code === 'ER_BAD_DB_ERROR') return new StepError('The database on the connection does not exist. Update the connection.');
  if (code === 'ER_NO_SUCH_TABLE') return new StepError(`MySQL said: ${msg}. Check the table name.`);
  if (code === 'ER_PARSE_ERROR') return new StepError(`MySQL could not read the query: ${msg}`);
  if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|PROTOCOL_CONNECTION_LOST|ECONNRESET/.test(code + msg)) return new Error(`Could not reach the MySQL database: ${msg}`);
  if (code.startsWith('ER_')) return new StepError(`MySQL said: ${msg}`);
  return new Error(`MySQL problem: ${msg}`);
}
async function withMysql<T>(ctx: ConnCtx, fn: (c: mysql.Connection) => Promise<T>): Promise<T> {
  const d = dbSettings('mysql', ctx.secret);
  const address = await publicDbAddress(d.host);
  // Connect to the checked address, but keep the host name for the secure connection (SNI).
  const conn = mysql.createConnection({ host: d.host, port: d.port, user: d.user, password: d.password, database: d.database || undefined,
    stream: () => net.connect({ host: address, port: d.port }),
    ssl: d.ssl ? { rejectUnauthorized: false } : undefined,
    connectTimeout: LIMITS.connectMs, multipleStatements: false, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
  conn.on('error', () => undefined);
  try {
    await new Promise<void>((res, rej) => conn.connect(e => (e ? rej(e) : res())));
    return await fn(conn);
  } catch (e) { throw myError(e); }
  finally { conn.destroy(); }
}
const myq = (conn: mysql.Connection, sql: string, values?: unknown[]) =>
  new Promise<any>((res, rej) => conn.query({ sql, values, timeout: LIMITS.statementMs + 5000 }, (e, r) => (e ? rej(e) : res(r))));
/** Streams rows and stops reading after `max + 1`, so a huge result never fills memory. */
function myRows(conn: mysql.Connection, sql: string, values: unknown[], max: number): Promise<{ rows: any[]; result?: any }> {
  return new Promise((resolve, reject) => {
    const rows: any[] = []; let result: any, done = false;
    const finish = (e?: unknown) => { if (done) return; done = true; e ? reject(e) : resolve({ rows, result }); };
    const qy = conn.query({ sql, values, timeout: LIMITS.statementMs + 5000 });
    qy.on('error', e => finish(e));
    qy.on('result', (r: any) => {
      if (r && r.constructor?.name === 'ResultSetHeader') { result = r; return; }
      rows.push(r);
      if (rows.length > max) { finish(); conn.destroy(); }
    });
    qy.on('end', () => finish());
  });
}
export async function mysqlQuery(ctx: ConnCtx, c: Record<string, string>) {
  const sql = need(c.sql, 'Query').trim().replace(/;\s*$/, '');
  const allow = allowChanges(c.allowChanges), max = rowLimit(c.max), values = parseParams(c.params).map(cell);
  checkReadOnly(sql, allow);
  return withMysql(ctx, async conn => {
    await myq(conn, 'set session max_execution_time = ?', [LIMITS.statementMs]).catch(() => undefined); // MySQL only; MariaDB ignores
    if (!allow) { await myq(conn, 'set session transaction read only'); await myq(conn, 'start transaction read only'); }
    const { rows, result } = await myRows(conn, sql, values, max);
    if (!allow && rows.length <= max) await myq(conn, 'rollback').catch(() => undefined);
    const truncated = rows.length > max;
    return { rows: rows.slice(0, max), count: Math.min(rows.length, max), truncated, changed: allow ? result?.affectedRows ?? 0 : 0, insertId: result?.insertId || null };
  });
}
export function myInsertValues(row: Record<string, unknown>): Record<string, unknown> {
  if (!Object.keys(row).length) throw new StepError('“Row” is empty. Add at least one column.');
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, cell(v)]));
}
export async function mysqlInsert(ctx: ConnCtx, c: Record<string, string>) {
  const table = need(c.table, 'Table');
  if (table.split('.').length > 2) throw new StepError('“Table” should be a table name, or database.table.');
  const row = myInsertValues(jsonObject(c.row, 'Row'));
  return withMysql(ctx, async conn => {
    const r = await myq(conn, 'insert into ?? set ?', [table, row]);
    return { insertId: r?.insertId || null, changed: r?.affectedRows ?? 0, table, row };
  });
}

// ---------------------------------------------------------------- Supabase (PostgREST)
const ident = (v: unknown, what: string) => {
  const s = need(v, what);
  if (!/^[A-Za-z_][\w$-]*$/.test(s)) throw new StepError(`“${what}” should be a plain name (letters, numbers and _).`);
  return s;
};
async function supa(ctx: ConnCtx, table: string, o: CallOpts) {
  const base = await customerBase(ctx.secret.url, 'Supabase project');
  const key = str(ctx.secret.key);
  return call(ctx, `${base}/rest/v1/${encodeURIComponent(table)}`, { ...o,
    auth: () => ({ apikey: key, ...(key.startsWith('eyJ') ? { authorization: `Bearer ${key}` } : {}) }),
    errorText: b => [b?.message, b?.hint].filter(Boolean).join(' ') || undefined,
    mapError: (s, b) => (s === 401 ? 'Supabase refused the key. Copy the secret key again and update the connection.'
      : s === 404 || b?.code === 'PGRST205' || b?.code === '42P01' ? `Supabase has no table called “${table}” (in the public schema).`
      : b?.code === 'PGRST204' || b?.code === '42703' ? `Supabase said: ${b?.message}. Check the column names.` : undefined) });
}
export async function supabaseInsert(ctx: ConnCtx, c: Record<string, string>) {
  const table = ident(c.table, 'Table');
  const row = jsonObject(c.row, 'Row');
  if (!Object.keys(row).length) throw new StepError('“Row” is empty. Add at least one column.');
  const r = await supa(ctx, table, { method: 'POST', json: row, headers: { prefer: 'return=representation' } });
  return { row: Array.isArray(r.body) ? r.body[0] ?? null : r.body, table };
}
export async function supabaseSelect(ctx: ConnCtx, c: Record<string, string>) {
  const table = ident(c.table, 'Table'), max = Math.min(rowLimit(c.max || 50), 1000);
  const col = str(c.column);
  const r = await supa(ctx, table, { query: { select: '*', limit: max, ...(col ? { [ident(col, 'Where column')]: `eq.${str(c.value)}` } : {}) } });
  const rows = Array.isArray(r.body) ? r.body : [];
  return { rows, count: rows.length, table };
}
export async function supabaseUpdate(ctx: ConnCtx, c: Record<string, string>) {
  const table = ident(c.table, 'Table'), col = ident(c.column, 'Where column');
  const set = jsonObject(c.set, 'New values', '{"status": "contacted"}');
  if (!Object.keys(set).length) throw new StepError('“New values” is empty.');
  const r = await supa(ctx, table, { method: 'PATCH', json: set, headers: { prefer: 'return=representation' }, query: { [col]: `eq.${str(c.value)}` } });
  const rows = Array.isArray(r.body) ? r.body : [];
  return { rows: rows.slice(0, 100), changed: rows.length, table };
}
