/** Read models for the platform routes: workspace run history, audit log, workflow versions. All workspace-scoped. */
import { q } from '@estraflow/backend';
import type { AuditEntry, Run, RunStatus, WorkflowDoc } from '@estraflow/core';

const likeEscape = (s: string) => s.replace(/[\\%_]/g, c => `\\${c}`);
const clampLimit = (n: unknown, def: number, max: number) => {
  const v = Math.floor(Number(n)); return Number.isFinite(v) && v > 0 ? Math.min(v, max) : def;
};
const parseTime = (s: unknown): string | null => {
  if (typeof s !== 'string' || !s) return null; const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export interface RunSearch { status?: string; workflowId?: string; q?: string; mode?: string; limit?: unknown; before?: string }
export type RunListItem = Run & { workflowName: string; error: string | null };
const STATUSES: RunStatus[] = ['running', 'waiting', 'success', 'failed', 'stopped'];

/**
 * Workspace-wide runs, newest first. `q` matches the workflow name, the run id, the run error
 * or any step error (case-insensitive). `before` is an ISO time (pass the last startedAt to page).
 */
export async function searchRuns(ws: string, s: RunSearch): Promise<RunListItem[]> {
  const where = ['r.workspace_id = $1'], args: unknown[] = [ws];
  const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replaceAll('?', `$${args.length}`)); };
  const statuses = (s.status ?? '').split(',').map(x => x.trim()).filter((x): x is RunStatus => STATUSES.includes(x as RunStatus));
  if (statuses.length) add('r.status = any(?::text[])', statuses);
  if (s.workflowId) add('r.workflow_id = ?', s.workflowId);
  if (s.mode === 'test' || s.mode === 'live') add('r.mode = ?', s.mode);
  const before = parseTime(s.before); if (before) add('r.started_at < ?', before);
  const text = (s.q ?? '').trim().slice(0, 200);
  if (text) {
    add(`(w.name ilike ? or r.id ilike ? or r.error ilike ? or exists (select 1 from step_runs sr where sr.run_id = r.id and sr.error ilike ?))`, `%${likeEscape(text)}%`);
  }
  args.push(clampLimit(s.limit, 50, 200));
  const rows = (await q(`select r.*, w.name workflow_name from runs r join workflows w on w.id = r.workflow_id
    where ${where.join(' and ')} order by r.started_at desc, r.id desc limit $${args.length}`, args)).rows;
  return rows.map(r => ({
    id: r.id, workflowId: r.workflow_id, workflowName: r.workflow_name, version: r.version, mode: r.mode, source: r.source, status: r.status,
    startedAt: r.started_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null, ms: r.ms, error: r.error ?? null,
  }));
}

/** Audit log, newest first. `before` is an entry id (pass the last id to page). */
export async function listAudit(ws: string, limit: unknown, before: unknown): Promise<AuditEntry[]> {
  const b = Math.floor(Number(before));
  return (await q(`select id, actor, action, target, detail, at from audit_log where workspace_id=$1 and ($2::int is null or id < $2) order by id desc limit $3`,
    [ws, Number.isFinite(b) && b > 0 ? b : null, clampLimit(limit, 50, 200)])).rows
    .map(r => ({ id: r.id, actor: r.actor, action: r.action, target: r.target, detail: r.detail, at: r.at.toISOString() }));
}

export async function listVersions(ws: string, workflowId: string): Promise<{ version: number; publishedAt: string; publishedBy: string | null }[] | null> {
  if (!(await q(`select 1 from workflows where workspace_id=$1 and id=$2`, [ws, workflowId])).rowCount) return null;
  return (await q(`select version, published_at, published_by from workflow_versions where workflow_id=$1 order by version desc`, [workflowId])).rows
    .map(r => ({ version: r.version, publishedAt: r.published_at.toISOString(), publishedBy: r.published_by }));
}

export async function getVersion(ws: string, workflowId: string, version: number): Promise<{ version: number; doc: WorkflowDoc; publishedAt: string; publishedBy: string | null } | null> {
  const r = (await q(`select v.version, v.doc, v.published_at, v.published_by from workflow_versions v join workflows w on w.id = v.workflow_id
    where w.workspace_id=$1 and v.workflow_id=$2 and v.version=$3`, [ws, workflowId, version])).rows[0];
  return r ? { version: r.version, doc: r.doc, publishedAt: r.published_at.toISOString(), publishedBy: r.published_by } : null;
}

// ---------- CSV ----------
/** One CSV cell. Cells that a spreadsheet would run as a formula get a leading apostrophe. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvLine = (cells: unknown[]) => cells.map(csvCell).join(',') + '\r\n';
