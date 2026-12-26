/**
 * Retention: delete run history older than the workspace plan keeps (PLANS[plan].limits.historyDays),
 * with their step runs (cascade) and files, plus expired OAuth states and invites.
 * Runs hourly in every API instance; a Postgres advisory lock makes sure only one instance works at a time.
 */
import { pool } from '@estraflow/backend';
import { PLANS, type PlanId } from '@estraflow/core';
import { pruneAlertSlots } from '../../../../packages/backend/src/alerts.js';

/** Arbitrary constant: the advisory lock id for retention ("EFRETAIN"). */
export const RETENTION_LOCK_ID = 0x454652455441494en;
const BATCH = 1000;

export interface RetentionResult { ran: boolean; runs: number; files: number; oauthStates: number; invites: number; alertSlots: number }

/** SQL for the number of days each plan keeps, e.g. case w.plan when 'free' then 7 … else 7 end. */
function historyDaysSql(): string {
  const plans = Object.keys(PLANS) as PlanId[];
  return `case w.plan ${plans.map(p => `when '${p}' then ${Math.floor(PLANS[p].limits.historyDays)}`).join(' ')} else ${PLANS.free.limits.historyDays} end`;
}

/** `workspaceIds` limits every delete to those workspaces (used by tests on a shared database). */
export async function runRetention(opts: { workspaceIds?: string[] } = {}): Promise<RetentionResult> {
  const scope = opts.workspaceIds ?? null;
  const out: RetentionResult = { ran: false, runs: 0, files: 0, oauthStates: 0, invites: 0, alertSlots: 0 };
  const client = await pool.connect();
  try {
    const got = (await client.query(`select pg_try_advisory_lock($1::bigint) ok`, [RETENTION_LOCK_ID.toString()])).rows[0]?.ok;
    if (!got) return out;
    out.ran = true;
    try {
      // Finished runs only: a run still running or waiting for approval is never removed.
      for (;;) {
        const r = await client.query(`
          with old as (
            select r.id from runs r join workspaces w on w.id = r.workspace_id
            where ($1::text[] is null or r.workspace_id = any($1)) and r.status not in ('running','waiting') and r.started_at < now() - make_interval(days => ${historyDaysSql()})
            limit ${BATCH}),
          gone as (delete from runs where id in (select id from old) returning id),
          f as (delete from files where run_id in (select id from gone) returning 1)
          select (select count(*) from gone)::int runs, (select count(*) from f)::int files`, [scope]);
        out.runs += r.rows[0].runs; out.files += r.rows[0].files;
        if (r.rows[0].runs < BATCH) break;
      }
      out.oauthStates = (await client.query(`delete from oauth_states where ($1::text[] is null or workspace_id = any($1)) and created_at < now() - interval '1 hour'`, [scope])).rowCount ?? 0;
      out.invites = (await client.query(`delete from invites where ($1::text[] is null or workspace_id = any($1)) and expires_at < now()`, [scope])).rowCount ?? 0;
      if (!scope) out.alertSlots = await pruneAlertSlots(client);
    } finally {
      await client.query(`select pg_advisory_unlock($1::bigint)`, [RETENTION_LOCK_ID.toString()]);
    }
    return out;
  } finally {
    client.release();
  }
}

/** Start the hourly job. Returns a stop function. RETENTION_DISABLED=1 turns it off (e.g. in tests). */
export function startRetention(log: { info(o: unknown, m?: string): void; error(o: unknown, m?: string): void }, everyMs = 60 * 60 * 1000): () => void {
  if (process.env.RETENTION_DISABLED === '1') return () => undefined;
  let busy = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try {
      const r = await runRetention();
      if (r.ran && (r.runs || r.files || r.oauthStates || r.invites)) log.info({ retention: r }, 'Retention removed old data');
    } catch (e) { log.error(e, 'Retention failed'); }
    finally { busy = false; }
  };
  const first = setTimeout(tick, 60 * 1000); first.unref();
  const timer = setInterval(tick, everyMs); timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
