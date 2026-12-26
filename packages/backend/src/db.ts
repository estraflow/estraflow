/** Postgres access shared by the API and the worker. Every query is scoped to a workspace. */
import pg from 'pg';
import type { Workflow, WorkflowDoc, Run, StepRun, Connection, AiAccess, RunStatus, Profile } from '@estraflow/core';
import { STEPS, triggerOf, fixFor, DEFAULT_PROFILE } from '@estraflow/core';
import { config } from './config.js';
import { decrypt, encrypt, newId } from './crypto.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
export const q = <T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) => pool.query<T>(text, params);
const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

/** The whole schema. Idempotent. Feature modules add no tables of their own: add them here. */
export async function migrate(): Promise<void> {
  await q(`
    create table if not exists workspaces (id text primary key, name text not null, plan text not null default 'free', created_at timestamptz not null default now());
    -- users and sessions belong to Better Auth (tables "user", "session", "account", "verification", "twoFactor", "rateLimit")
    create table if not exists memberships (workspace_id text not null references workspaces(id) on delete cascade, user_id text not null,
      role text not null, created_at timestamptz not null default now(), primary key (workspace_id, user_id));
    create index if not exists memberships_by_user on memberships (user_id);
    create table if not exists session_workspace (session_id text primary key, workspace_id text not null references workspaces(id) on delete cascade);
    create table if not exists invites (token_hash text primary key, workspace_id text not null references workspaces(id) on delete cascade, email text not null, role text not null,
      created_by text, expires_at timestamptz not null, accepted_at timestamptz, created_at timestamptz not null default now());
    create table if not exists api_tokens (id text primary key, workspace_id text not null references workspaces(id) on delete cascade, name text not null,
      token_hash text not null unique, prefix text not null, scopes jsonb not null, created_by text,
      created_at timestamptz not null default now(), last_used_at timestamptz, revoked_at timestamptz);

    create table if not exists workflows (
      id text primary key, workspace_id text not null references workspaces(id) on delete cascade, name text not null, description text not null default '',
      status text not null default 'draft', version int not null default 1, live_version int,
      changed boolean not null default false, ai jsonb not null, doc jsonb not null,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create index if not exists workflows_by_ws on workflows (workspace_id, updated_at desc);
    create table if not exists workflow_versions (
      workflow_id text not null references workflows(id) on delete cascade, version int not null,
      doc jsonb not null, published_by text, published_at timestamptz not null default now(), primary key (workflow_id, version));
    create table if not exists runs (
      id text primary key, workspace_id text not null references workspaces(id) on delete cascade, workflow_id text not null references workflows(id) on delete cascade,
      version int not null, mode text not null, source text not null, status text not null, parent_run_id text,
      temporal_id text, trigger_output jsonb, error text, started_at timestamptz not null default now(), finished_at timestamptz, ms int);
    create index if not exists runs_by_workflow on runs (workflow_id, started_at desc);
    create index if not exists runs_by_ws on runs (workspace_id, started_at desc);
    create table if not exists step_runs (
      run_id text not null references runs(id) on delete cascade, seq int not null,
      node_id text not null, key text not null, type text not null, label text not null,
      status text not null, input jsonb, output jsonb, error text, ms int, meta jsonb,
      started_at timestamptz not null default now(), primary key (run_id, seq));
    create table if not exists connections (
      id text primary key, workspace_id text not null references workspaces(id) on delete cascade, app text not null, account text not null, scopes jsonb not null,
      status text not null default 'active', secret text, token_expires_at timestamptz, meta jsonb, real boolean not null default false,
      created_at timestamptz not null default now());
    create table if not exists oauth_states (state text primary key, workspace_id text not null, user_id text not null, app text not null, scopes jsonb not null,
      reconnect_id text, return_to text, created_at timestamptz not null default now());
    create table if not exists settings (workspace_id text not null references workspaces(id) on delete cascade, key text not null, value jsonb not null, primary key (workspace_id, key));

    create table if not exists audit_log (id serial primary key, workspace_id text not null references workspaces(id) on delete cascade, actor text not null,
      action text not null, target text, detail jsonb, at timestamptz not null default now());
    create index if not exists audit_by_ws on audit_log (workspace_id, at desc);
    create table if not exists data_tables (id text primary key, workspace_id text not null references workspaces(id) on delete cascade, name text not null,
      columns jsonb not null default '[]', created_at timestamptz not null default now(), unique (workspace_id, name));
    create table if not exists data_rows (id serial primary key, table_id text not null references data_tables(id) on delete cascade, data jsonb not null,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create index if not exists data_rows_by_table on data_rows (table_id, id);
    create table if not exists files (id text primary key, workspace_id text not null references workspaces(id) on delete cascade, run_id text, name text not null,
      mime text not null, size int not null, data bytea not null, created_at timestamptz not null default now());
    create table if not exists usage (workspace_id text not null references workspaces(id) on delete cascade, month text not null, runs int not null default 0,
      ai_calls int not null default 0, primary key (workspace_id, month));
    create table if not exists subscriptions (workspace_id text primary key references workspaces(id) on delete cascade, provider text not null, plan text not null,
      status text not null, external_id text, current_period_end timestamptz, updated_at timestamptz not null default now());
    create table if not exists chat_messages (id serial primary key, workspace_id text not null references workspaces(id) on delete cascade, workflow_id text not null,
      session_id text not null, role text not null, content text not null, run_id text, at timestamptz not null default now());
    create index if not exists chat_by_session on chat_messages (workflow_id, session_id, id);
    create table if not exists alert_throttle (workspace_id text not null references workspaces(id) on delete cascade, workflow_id text not null,
      last_sent_at timestamptz not null, primary key (workspace_id, workflow_id));
    create table if not exists webhook_events (key text primary key, received_at timestamptz not null default now());
    create table if not exists billing_events (id text primary key, provider text not null, type text not null, workspace_id text, received_at timestamptz not null default now());
    -- AI agent memory (Postgres backend; Graphiti keeps its own graph in Neo4j). scope_key = workspace + scope group id.
    create table if not exists memory_facts (id serial primary key, workspace_id text not null references workspaces(id) on delete cascade,
      scope_key text not null, fact text not null, source_run_id text, created_at timestamptz not null default now());
    create index if not exists memory_facts_by_scope on memory_facts (workspace_id, scope_key, created_at desc);
  `);
}

// ---------- workflows ----------
const DEFAULT_AI: AiAccess = { enabled: false, allowBuild: false, confirm: true };
function toWorkflow(r: any): Workflow {
  return {
    id: r.id, name: r.name, description: r.description, status: r.status, version: r.version, liveVersion: r.live_version,
    changed: r.changed, ai: r.ai, doc: r.doc, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
    lastRun: r.lr_status ? { status: r.lr_status, at: r.lr_at.toISOString(), ms: r.lr_ms, version: r.lr_version } : null,
  };
}
const WF_SELECT = `select w.*, lr.status lr_status, lr.started_at lr_at, lr.ms lr_ms, lr.version lr_version from workflows w
  left join lateral (select status, started_at, ms, version from runs where workflow_id = w.id order by started_at desc limit 1) lr on true`;
export async function listWorkflows(ws: string): Promise<Workflow[]> {
  return (await q(`${WF_SELECT} where w.workspace_id=$1 order by w.updated_at desc`, [ws])).rows.map(toWorkflow);
}
export async function getWorkflow(ws: string, id: string): Promise<Workflow | null> {
  const r = (await q(`${WF_SELECT} where w.workspace_id=$1 and w.id=$2`, [ws, id])).rows[0]; return r ? toWorkflow(r) : null;
}
/** Workspace of a workflow, for public triggers (webhooks, forms, chat) that arrive without a session. */
export async function workspaceOfWorkflow(id: string): Promise<string | null> {
  return (await q(`select workspace_id from workflows where id=$1`, [id])).rows[0]?.workspace_id ?? null;
}
export async function createWorkflow(ws: string, name: string, description: string, doc: WorkflowDoc, ai: AiAccess = DEFAULT_AI): Promise<Workflow> {
  const id = newId('wf');
  await q(`insert into workflows (id, workspace_id, name, description, ai, doc) values ($1,$2,$3,$4,$5,$6)`, [id, ws, name, description, ai, doc]);
  return (await getWorkflow(ws, id))!;
}
export async function updateWorkflow(ws: string, id: string, patch: { name?: string; description?: string; doc?: WorkflowDoc; ai?: AiAccess }): Promise<Workflow | null> {
  const cur = await getWorkflow(ws, id); if (!cur) return null;
  const docChanged = patch.doc !== undefined && JSON.stringify(patch.doc) !== JSON.stringify(cur.doc);
  const changed = cur.changed || (cur.status !== 'draft' && docChanged);
  await q(`update workflows set name=$3, description=$4, doc=$5, ai=$6, changed=$7, updated_at=now() where workspace_id=$1 and id=$2`,
    [ws, id, patch.name ?? cur.name, patch.description ?? cur.description, patch.doc ?? cur.doc, patch.ai ?? cur.ai, changed]);
  return getWorkflow(ws, id);
}
export async function deleteWorkflow(ws: string, id: string): Promise<void> { await q(`delete from workflows where workspace_id=$1 and id=$2`, [ws, id]); }
export async function publishWorkflow(ws: string, id: string, by?: string): Promise<Workflow> {
  const cur = (await getWorkflow(ws, id))!;
  await q(`insert into workflow_versions (workflow_id, version, doc, published_by) values ($1,$2,$3,$4) on conflict (workflow_id, version) do update set doc=excluded.doc, published_at=now()`, [id, cur.version, cur.doc, by ?? null]);
  await q(`update workflows set status='live', live_version=$3, version=$3+1, changed=false, updated_at=now() where workspace_id=$1 and id=$2`, [ws, id, cur.version]);
  return (await getWorkflow(ws, id))!;
}
export async function setStatus(ws: string, id: string, status: 'live' | 'paused'): Promise<Workflow | null> {
  await q(`update workflows set status=$3, updated_at=now() where workspace_id=$1 and id=$2`, [ws, id, status]); return getWorkflow(ws, id);
}
export async function getLiveDoc(ws: string, id: string): Promise<{ version: number; doc: WorkflowDoc } | null> {
  const r = (await q(`select v.version, v.doc from workflows w join workflow_versions v on v.workflow_id=w.id and v.version=w.live_version where w.workspace_id=$1 and w.id=$2`, [ws, id])).rows[0];
  return r ? { version: r.version, doc: r.doc } : null;
}
export async function countLive(ws: string): Promise<number> {
  return Number((await q(`select count(*) n from workflows where workspace_id=$1 and status='live'`, [ws])).rows[0].n);
}

// ---------- runs ----------
function toRun(r: any): Run {
  return { id: r.id, workflowId: r.workflow_id, version: r.version, mode: r.mode, source: r.source, status: r.status,
    startedAt: r.started_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null, ms: r.ms, error: r.error ?? null, parentRunId: r.parent_run_id ?? null,
    ...(r.error && (r.status === 'failed' || r.status === 'stopped') ? { fix: fixFor(r.error) } : {}) };
}
function toStep(r: any): StepRun {
  return { seq: r.seq, nodeId: r.node_id, key: r.key, type: r.type, label: r.label, status: r.status, input: r.input, output: r.output, error: r.error, ms: r.ms, meta: r.meta };
}
export type RunRow = Run & { temporalId: string; workspaceId: string };
export async function createRun(ws: string, p: { workflowId: string; version: number; mode: 'test' | 'live'; source: string; triggerOutput: unknown; temporalId?: string; parentRunId?: string }): Promise<RunRow> {
  const id = newId('run');
  await q(`insert into runs (id, workspace_id, workflow_id, version, mode, source, status, trigger_output, temporal_id, parent_run_id) values ($1,$2,$3,$4,$5,$6,'running',$7,$8,$9)`,
    [id, ws, p.workflowId, p.version, p.mode, p.source, JSON.stringify(p.triggerOutput ?? null), p.temporalId ?? `run-${id}`, p.parentRunId ?? null]);
  await bumpUsage(ws, 'runs');
  return (await getRun(ws, id))!;
}
/** ws may be null only for internal callers (worker activities) that already hold a run id. */
export async function getRun(ws: string | null, id: string, withSteps = false): Promise<(RunRow & { steps?: StepRun[] }) | null> {
  const r = (await q(`select * from runs where id=$1 and ($2::text is null or workspace_id=$2)`, [id, ws])).rows[0]; if (!r) return null;
  const run: RunRow & { steps?: StepRun[] } = { ...toRun(r), temporalId: r.temporal_id, workspaceId: r.workspace_id, parentRunId: r.parent_run_id };
  if (withSteps) run.steps = (await q(`select * from step_runs where run_id=$1 order by seq`, [id])).rows.map(toStep);
  return run;
}
export async function listRuns(ws: string, workflowId: string, limit = 20): Promise<Run[]> {
  return (await q(`select * from runs where workspace_id=$1 and workflow_id=$2 order by started_at desc limit $3`, [ws, workflowId, limit])).rows.map(toRun);
}
export async function finishRun(id: string, status: RunStatus, error?: string): Promise<void> {
  await q(`update runs set status=$2, error=$3, finished_at=now(), ms=(extract(epoch from (now()-started_at))*1000)::int where id=$1`, [id, status, error ?? null]);
}
export async function setRunStatus(id: string, status: RunStatus): Promise<void> { await q(`update runs set status=$2 where id=$1`, [id, status]); }
/** Record a step. A step with an error gets meta.fix (the button that helps fix it); the fix is dropped again when a retry succeeds. */
export async function upsertStep(runId: string, s: Omit<Partial<StepRun>, 'status' | 'error'> & { error?: string | null; seq: number; nodeId: string; key: string; type: string; label: string; status: string }): Promise<void> {
  const meta = s.status === 'error' && s.error ? { ...(s.meta ?? {}), fix: fixFor(s.error, s.type) } : s.meta;
  await q(`insert into step_runs (run_id, seq, node_id, key, type, label, status, input, output, error, ms, meta) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    on conflict (run_id, seq) do update set status=excluded.status, input=coalesce(excluded.input, step_runs.input), output=coalesce(excluded.output, step_runs.output),
      error=excluded.error, ms=coalesce(excluded.ms, step_runs.ms),
      meta=case when excluded.status = 'error' then coalesce(step_runs.meta, '{}'::jsonb) || coalesce(excluded.meta, '{}'::jsonb) else coalesce(excluded.meta, step_runs.meta) - 'fix' end`,
    [runId, s.seq, s.nodeId, s.key, s.type, s.label, s.status, j(s.input), j(s.output), s.error ?? null, s.ms ?? null, j(meta)]);
}
/** Trigger data of a workflow's most recent LIVE run (for "Try it with the latest real data"). */
export async function latestLiveTrigger(ws: string, workflowId: string): Promise<unknown | null> {
  const r = (await q(`select trigger_output from runs where workspace_id=$1 and workflow_id=$2 and mode='live' and parent_run_id is null and trigger_output is not null
    order by started_at desc limit 1`, [ws, workflowId])).rows[0];
  return r ? r.trigger_output : null;
}
/** LIVE top-level runs since `days` days ago, newest first, with their steps and workflow name (activity feed). */
export async function recentLiveRuns(ws: string, days: number, limit = 500): Promise<(Run & { workflowName: string; steps: StepRun[] })[]> {
  const runs = (await q(`select r.*, w.name workflow_name from runs r join workflows w on w.id = r.workflow_id
    where r.workspace_id=$1 and r.mode='live' and r.parent_run_id is null and r.started_at > now() - make_interval(days => $2) order by r.started_at desc limit $3`, [ws, days, limit])).rows;
  if (!runs.length) return [];
  const steps = (await q(`select * from step_runs where run_id = any($1) order by run_id, seq`, [runs.map(r => r.id)])).rows;
  const by = new Map<string, StepRun[]>();
  for (const st of steps) { const l = by.get(st.run_id) ?? []; l.push(toStep(st)); by.set(st.run_id, l); }
  return runs.map(r => ({ ...toRun(r), workflowName: r.workflow_name, steps: by.get(r.id) ?? [] }));
}
/** Every step waiting for approval in the workspace (approval steps and AI agent approvals), oldest first. */
export async function waitingApprovals(ws: string): Promise<{ runId: string; workflowId: string; workflowName: string; label: string; input: any; meta: any; since: string; mode: string }[]> {
  return (await q(`select r.id run_id, r.workflow_id, w.name workflow_name, s.label, s.input, s.meta, s.started_at, r.mode from step_runs s
    join runs r on r.id = s.run_id join workflows w on w.id = r.workflow_id
    where r.workspace_id=$1 and r.status='waiting' and s.status='waiting' order by s.started_at`, [ws])).rows
    .map(r => ({ runId: r.run_id, workflowId: r.workflow_id, workflowName: r.workflow_name, label: r.label, input: r.input, meta: r.meta, since: r.started_at.toISOString(), mode: r.mode }));
}
export async function waitingStep(runId: string): Promise<StepRun | null> {
  const r = (await q(`select * from step_runs where run_id=$1 and status='waiting' order by seq desc limit 1`, [runId])).rows[0];
  return r ? toStep(r) : null;
}

// ---------- connections ----------
const toConn = (r: any): Connection & { real: boolean; tokenExpiresAt: string | null } =>
  ({ id: r.id, app: r.app, account: r.account, scopes: r.scopes, status: r.status, real: r.real, tokenExpiresAt: r.token_expires_at?.toISOString() ?? null });
export async function listConnections(ws: string) { return (await q(`select * from connections where workspace_id=$1 order by created_at`, [ws])).rows.map(toConn); }
export async function createConnection(ws: string, app: string, account: string, scopes: string[], opts: { secret?: unknown; tokenExpiresAt?: Date | null; meta?: unknown; real?: boolean } = {}) {
  const id = newId('conn');
  await q(`insert into connections (id, workspace_id, app, account, scopes, secret, token_expires_at, meta, real) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, ws, app, account, JSON.stringify(scopes), opts.secret === undefined ? null : encrypt(JSON.stringify(opts.secret)), opts.tokenExpiresAt ?? null, j(opts.meta), !!opts.real]);
  return toConn((await q(`select * from connections where id=$1`, [id])).rows[0]);
}
export async function setConnectionStatus(ws: string, id: string, status: 'active' | 'revoked') {
  const r = (await q(`update connections set status=$3 where workspace_id=$1 and id=$2 returning *`, [ws, id, status])).rows[0]; return r ? toConn(r) : null;
}
export async function reconnectConnection(ws: string, id: string, scopes: string[], opts: { secret?: unknown; tokenExpiresAt?: Date | null; account?: string } = {}) {
  const r = (await q(`update connections set status='active', scopes=$3, secret=coalesce($4, secret), token_expires_at=coalesce($5, token_expires_at), account=coalesce($6, account)
    where workspace_id=$1 and id=$2 returning *`, [ws, id, JSON.stringify(scopes), opts.secret === undefined ? null : encrypt(JSON.stringify(opts.secret)), opts.tokenExpiresAt ?? null, opts.account ?? null])).rows[0];
  return r ? toConn(r) : null;
}
export async function deleteConnection(ws: string, id: string): Promise<void> { await q(`delete from connections where workspace_id=$1 and id=$2`, [ws, id]); }
/** Decrypted secret (OAuth tokens or API key) of a connection. Worker and API only; never sent to the browser. */
export async function getConnectionSecret<T = any>(ws: string, id: string): Promise<{ conn: ReturnType<typeof toConn>; secret: T | null } | null> {
  const r = (await q(`select * from connections where workspace_id=$1 and id=$2`, [ws, id])).rows[0]; if (!r) return null;
  return { conn: toConn(r), secret: r.secret ? JSON.parse(decrypt(r.secret)) : null };
}
export async function updateConnectionSecret(id: string, secret: unknown, tokenExpiresAt: Date | null): Promise<void> {
  await q(`update connections set secret=$2, token_expires_at=$3 where id=$1`, [id, encrypt(JSON.stringify(secret)), tokenExpiresAt]);
}

// ---------- settings (per workspace) ----------
export async function getSetting<T>(ws: string, key: string): Promise<T | null> {
  const r = (await q(`select value from settings where workspace_id=$1 and key=$2`, [ws, key])).rows[0]; return r ? r.value : null;
}
export async function putSetting(ws: string, key: string, value: unknown): Promise<void> {
  await q(`insert into settings (workspace_id, key, value) values ($1,$2,$3) on conflict (workspace_id, key) do update set value=excluded.value`, [ws, key, JSON.stringify(value)]);
}
export async function deleteSetting(ws: string, key: string): Promise<void> { await q(`delete from settings where workspace_id=$1 and key=$2`, [ws, key]); }
/** Secret settings (model keys) are stored encrypted under `secret:<name>`. */
export async function getSecretSetting(ws: string, name: string): Promise<string | null> {
  const blob = await getSetting<string>(ws, `secret:${name}`); return blob ? decrypt(blob) : null;
}
export async function putSecretSetting(ws: string, name: string, value: string | null): Promise<void> {
  if (!value) await deleteSetting(ws, `secret:${name}`); else await putSetting(ws, `secret:${name}`, encrypt(value));
}
export async function getAnthropicKey(ws: string): Promise<string | null> { return (await getSecretSetting(ws, 'anthropic')) || process.env.ANTHROPIC_API_KEY || null; }
export async function getDefaultModel(ws: string): Promise<string> { return (await getSetting<string>(ws, 'default_model')) || 'claude-opus-5-5'; }
/** The workspace profile (settings key 'profile'), with defaults for missing fields. */
export async function getProfile(ws: string): Promise<Profile> {
  return { ...DEFAULT_PROFILE, ...((await getSetting<Partial<Profile>>(ws, 'profile')) ?? {}) };
}

// ---------- usage and audit ----------
const month = () => new Date().toISOString().slice(0, 7);
/** null when the workspace may start another run this month, otherwise a plain-English reason. */
export async function runQuotaProblem(ws: string): Promise<string | null> {
  const plan = (await q(`select plan from workspaces where id=$1`, [ws])).rows[0]?.plan ?? 'free';
  const { PLANS } = await import('@estraflow/core');
  const limit = PLANS[plan as keyof typeof PLANS]?.limits.runsPerMonth ?? PLANS.free.limits.runsPerMonth;
  const used = (await getUsage(ws)).runs;
  return used >= limit ? `This workspace has used its ${limit.toLocaleString('en-IN')} runs for ${month()}. Upgrade the plan to keep running.` : null;
}
export async function bumpUsage(ws: string, what: 'runs' | 'ai_calls', n = 1): Promise<void> {
  await q(`insert into usage (workspace_id, month, ${what}) values ($1,$2,$3) on conflict (workspace_id, month) do update set ${what}=usage.${what}+$3`, [ws, month(), n]);
}
export async function getUsage(ws: string): Promise<{ month: string; runs: number; aiCalls: number }> {
  const r = (await q(`select * from usage where workspace_id=$1 and month=$2`, [ws, month()])).rows[0];
  return { month: month(), runs: r?.runs ?? 0, aiCalls: r?.ai_calls ?? 0 };
}
/** True the first time a provider event key is seen; false for retried deliveries. */
export async function claimWebhookEvent(key: string): Promise<boolean> {
  return ((await q(`insert into webhook_events (key) values ($1) on conflict do nothing`, [key])).rowCount ?? 0) > 0;
}
export async function audit(ws: string, actor: string, action: string, target?: string | null, detail?: unknown): Promise<void> {
  await q(`insert into audit_log (workspace_id, actor, action, target, detail) values ($1,$2,$3,$4,$5)`, [ws, actor, action, target ?? null, j(detail)]);
}

// ---------- triggers ----------
/** The trigger output used for test runs (and schedules): the sample data configured on the trigger step. */
export function sampleTriggerOutput(doc: WorkflowDoc): unknown {
  const t = triggerOf(doc); if (!t) return null; const c = t.config;
  const parse = (s: string) => { try { return JSON.parse(s || '{}'); } catch { return { raw: s }; } };
  const now = new Date().toISOString();
  switch (t.type) {
    case 'trigger.schedule': return { firedAt: now, schedule: c.when, timezone: c.tz };
    case 'trigger.webhook': return { body: parse(c.sample), receivedAt: now };
    case 'trigger.form': return { form: c.title, submission: parse(c.sample), submittedAt: now };
    case 'trigger.mailbox': return { ...parse(c.sample), to: c.address, receivedAt: now };
    case 'trigger.gmail': case 'trigger.outlook': return { ...parse(c.sample), receivedAt: now };
    case 'trigger.razorpay': case 'trigger.stripe': return { event: c.event, ...parse(c.sample), receivedAt: now };
    case 'trigger.api': case 'trigger.manual': return { ...parse(c.sample), receivedAt: now };
    case 'trigger.chat': return { ...parse(c.sample), receivedAt: now };
    default: return { ...parse(c.sample ?? ''), firedAt: now, type: STEPS[t.type]?.label };
  }
}
