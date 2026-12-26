/**
 * Failure-alert throttling (platform workstream).
 * One row per workflow remembers when we last alerted, so a broken workflow
 * that fails every minute sends at most one alert per window.
 *
 * Functions take the database (a pg Pool or Client) as an argument so this module
 * can be used before it is exported from index.ts without opening a second pool.
 */
export interface Db { query(text: string, params?: unknown[]): Promise<{ rowCount: number | null; rows: any[] }> }

export const ALERT_WINDOW_SECONDS = 10 * 60;

let ready: Promise<void> | null = null;
/** Create the table once per process. Safe to call many times and from many processes. */
export function ensureAlertsTable(db: Db): Promise<void> {
  ready ??= db.query(`create table if not exists alert_throttle (
      workspace_id text not null references workspaces(id) on delete cascade,
      workflow_id text not null,
      last_sent_at timestamptz not null,
      primary key (workspace_id, workflow_id))`).then(() => undefined, e => { ready = null; throw e; });
  return ready;
}

/**
 * Try to take the alert slot for a workflow. Returns true when an alert may be sent now
 * (no alert in the last `windowSeconds`). Atomic: two workers racing get one true and one false.
 */
export async function claimAlertSlot(db: Db, workspaceId: string, workflowId: string, windowSeconds = ALERT_WINDOW_SECONDS): Promise<boolean> {
  await ensureAlertsTable(db);
  const r = await db.query(
    `insert into alert_throttle (workspace_id, workflow_id, last_sent_at) values ($1, $2, now())
     on conflict (workspace_id, workflow_id) do update set last_sent_at = now()
       where alert_throttle.last_sent_at <= now() - make_interval(secs => $3)
     returning 1`,
    [workspaceId, workflowId, windowSeconds]);
  return (r.rowCount ?? 0) > 0;
}

/** Remove throttle rows that no longer matter (used by retention). */
export async function pruneAlertSlots(db: Db, olderThanSeconds = 24 * 3600): Promise<number> {
  await ensureAlertsTable(db);
  return (await db.query(`delete from alert_throttle where last_sent_at < now() - make_interval(secs => $1)`, [olderThanSeconds])).rowCount ?? 0;
}
