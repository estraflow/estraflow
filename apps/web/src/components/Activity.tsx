/** Activity (what your automations did, in plain sentences), and everything waiting for your OK. */
import { useEffect, useState } from 'react';
import { STEPS, type StepRun, type WorkflowDoc } from '@estraflow/core';
import { api, isMissing, type Activity, type ActivityItem, type Approval, type Fix, type RunWithSteps } from '../api';
import { useStore } from '../state/store';
import { applyFix, decideRun, getState, go, loadApprovals, openWorkflow, selectHistoryRun } from '../state/actions';
import { isAgentSub } from '../lib/agent';
import { sentence } from '../lib/words';
import { timeAgo } from '../lib/util';
import { ErrorNote, Page, useLoad } from './common';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export const RUN_WORDS: Record<string, string> = { success: 'Done', failed: 'Something went wrong', waiting: 'Waiting for your OK', running: 'Running now', stopped: 'Stopped' };

/** The fix offered for a failed step or run (from the engine's meta), if any. */
export function fixOf(x: { meta?: unknown } | null | undefined): Fix | null {
  const m = isObj(x?.meta) ? x!.meta as Obj : null;
  const f = m && isObj(m.fix) ? m.fix as unknown as Fix : null;
  return f && typeof f.action === 'string' ? f : null;
}

/** One plain sentence for a step that ran. */
export function stepSentence(s: StepRun, doc?: WorkflowDoc): string {
  const m = isObj(s.meta) ? s.meta : {};
  const o = isObj(s.output) ? s.output : {};
  if (typeof o.wouldDo === 'string') return o.wouldDo;
  if (typeof m.sentence === 'string') return m.sentence;
  const n = doc?.nodes.find(x => x.id === s.nodeId);
  if (n) return sentence(doc!, n);
  return s.label || STEPS[s.type]?.label || s.type;
}
/** The error in plain words (the engine may add meta.plain). */
export function plainError(s: { error?: string | null; meta?: unknown }): string {
  const m = isObj(s.meta) ? s.meta : {};
  if (typeof m.plain === 'string') return m.plain;
  return (s.error ?? 'Something went wrong.').split('\n')[0].slice(0, 220);
}

export function FixButton({ fix, nodeId, workflowId }: { fix: Fix; nodeId?: string; workflowId?: string }) {
  const onClick = async () => {
    if ((fix.action === 'choose-again' || fix.action === 'open-step') && workflowId && getState().wf?.id !== workflowId) await openWorkflow(workflowId);
    applyFix(fix, nodeId);
  };
  return <button className="btn small primary" onClick={() => void onClick()}>{fix.label || 'Fix it'}</button>;
}

/** The steps of one run as a checklist. */
export function RunSteps({ run, doc }: { run: RunWithSteps; doc?: WorkflowDoc }) {
  const steps = (run.steps ?? []).filter(s => !isAgentSub(s) || s.status === 'waiting');
  return (
    <ul className="checklist">
      {steps.map(s => {
        const icon = s.status === 'success' ? '✓' : s.status === 'error' ? '✕' : s.status === 'waiting' ? '…' : s.status === 'skipped' ? '–' : s.status === 'rejected' ? '✕' : '•';
        const fix = s.status === 'error' ? fixOf(s) : null;
        const o = isObj(s.output) ? s.output : {};
        return (
          <li key={s.seq} className={'ck ' + s.status}>
            <span className="cki" aria-hidden="true">{icon}</span>
            <div>
              <div>{stepSentence(s, doc)}</div>
              {s.status === 'error' && <div className="ckerr">{plainError(s)}</div>}
              {s.status === 'waiting' && <div className="muted small">Waiting for your OK.</div>}
              {s.status === 'success' && typeof o.text === 'string' && !o.wouldDo && <div className="ckout">“{o.text.slice(0, 220)}{o.text.length > 220 ? '…' : ''}”</div>}
              {fix && <div style={{ marginTop: 6 }}><FixButton fix={fix} nodeId={s.nodeId} workflowId={run.workflowId} /></div>}
            </div>
          </li>
        );
      })}
      {!steps.length && <li className="muted small">Nothing ran yet.</li>}
    </ul>
  );
}

/** Editor, Simple mode: this automation's recent activity. */
export function SimpleActivity() {
  const runs = useStore(s => s.runs);
  const run = useStore(s => s.run);
  const wf = useStore(s => s.wf);
  const [open, setOpen] = useState<string | null>(null);
  if (!wf) return null;
  const list = runs.slice(0, 8);
  return (
    <section className="sact" aria-label="Activity">
      <h4>Activity</h4>
      {!list.length && <p className="muted small">Nothing has happened yet. Press <b>Try it</b> to see what it would do.</p>}
      {list.map(r => (
        <div key={r.id} className={'actrow ' + r.status}>
          <button className="actline" aria-expanded={open === r.id} onClick={() => { const o = open === r.id ? null : r.id; setOpen(o); if (o) void selectHistoryRun(r.id); }}>
            <span className={'dot ' + (r.status === 'failed' ? 'error' : r.status)} />
            <span className="acttext">{RUN_WORDS[r.status] ?? r.status}{r.mode === 'test' ? ' (try-out)' : ''}</span>
            <span className="muted small">{timeAgo(r.startedAt)}</span>
          </button>
          {open === r.id && run?.id === r.id && (
            <div className="actbody">
              {r.status === 'waiting' && <ApproveRow runId={r.id} />}
              <RunSteps run={run} doc={wf.doc} />
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

function ApproveRow({ runId }: { runId: string }) {
  const [busy, setBusy] = useState(false);
  const act = async (ok: boolean) => { setBusy(true); await decideRun(runId, ok); setBusy(false); };
  return (
    <div className="row" style={{ marginBottom: 8 }}>
      <button className="btn ok small" disabled={busy} onClick={() => void act(true)}>Approve</button>
      <button className="btn small" disabled={busy} onClick={() => void act(false)}>Decline</button>
    </div>
  );
}

/* ------------------------------------------------------------ approvals */

export function ApprovalCard({ a }: { a: Approval }) {
  const [busy, setBusy] = useState(false);
  const act = async (ok: boolean) => { setBusy(true); await decideRun(a.runId, ok); setBusy(false); };
  return (
    <div className="appr">
      <div className="apprtop"><b>{a.workflowName || 'Automation'}</b><span className="muted small">{timeAgo(a.since)}</span></div>
      <div className="apprmsg">{a.message || (a.step ? `“${a.step}” is waiting for your OK.` : 'This is waiting for your OK.')}</div>
      <div className="row">
        <button className="btn ok" disabled={busy} onClick={() => void act(true)}>Approve</button>
        <button className="btn" disabled={busy} onClick={() => void act(false)}>Decline</button>
        <span className="spacer" />
        <button className="linkbtn small" onClick={() => go(`/w/${encodeURIComponent(a.workflowId)}?run=${encodeURIComponent(a.runId)}`)}>See details</button>
      </div>
    </div>
  );
}

export function ApprovalsPage() {
  const list = useStore(s => s.approvals);
  useEffect(() => { void loadApprovals(); }, []);
  const sorted = (list ?? []).slice().sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
  return (
    <Page title="Needs your OK" sub="Your automations wait here until you approve or decline. Newest first.">
      <div className="apprlist">
        {list === null ? <p className="muted">Loading…</p> : !sorted.length ? <div className="empty">Nothing is waiting for you. 🎉</div> : sorted.map(a => <ApprovalCard key={a.runId} a={a} />)}
      </div>
    </Page>
  );
}

/* ------------------------------------------------------------ activity */

/** /api/activity, or the same thing built from the run list when it is not on this API yet. */
export async function loadActivity(days: number): Promise<Activity> {
  try { return await api.activity(days); }
  catch (e) {
    if (!isMissing(e)) throw e;
    const since = Date.now() - days * 86400_000;
    const runs = (await api.allRuns({ limit: 200 })).filter(r => Date.parse(r.startedAt) >= since);
    const items: ActivityItem[] = runs.map(r => ({ at: r.startedAt, runId: r.id, workflowId: r.workflowId, workflowName: r.workflowName, status: r.status, mode: r.mode, sentence: `${r.workflowName || 'An automation'}: ${(RUN_WORDS[r.status] ?? r.status).toLowerCase()}${r.status === 'failed' && r.error ? ` (${r.error.split('\n')[0].slice(0, 100)})` : ''}` }));
    const count = (st: string) => runs.filter(r => r.status === st).length;
    return { summary: { runs: runs.length, succeeded: count('success'), failed: count('failed'), waiting: count('waiting'), minutesSaved: null }, items, estimated: true };
  }
}

export function hoursSaved(min: number | null | undefined): string | null {
  if (!min || min < 1) return null;
  if (min < 60) return `about ${Math.round(min)} minutes`;
  const h = Math.round(min / 6) / 10;
  return `about ${h % 1 === 0 ? h.toFixed(0) : h} hour${h === 1 ? '' : 's'}`;
}

export function ActivityItemRow({ it }: { it: ActivityItem }) {
  const st = it.status === 'failed' ? 'error' : it.status;
  return (
    <div className={'actrow ' + it.status}>
      <button className="actline" onClick={() => go(`/w/${encodeURIComponent(it.workflowId)}?run=${encodeURIComponent(it.runId)}`)}>
        <span className={'dot ' + st} />
        <span className="acttext">{it.sentence}</span>
        <span className="muted small">{timeAgo(it.at)}</span>
      </button>
      {it.fix && <div className="actfix"><FixButton fix={it.fix} workflowId={it.workflowId} /></div>}
    </div>
  );
}

export function ActivityPage() {
  const advanced = useStore(s => s.advanced);
  const [days, setDays] = useState(7);
  const { data, error, loading, reload } = useLoad(() => loadActivity(days), [days]);
  const saved = hoursSaved(data?.summary.minutesSaved);
  return (
    <Page title="Activity" sub="What your automations did, in plain words." actions={<>
      <select className="btn" aria-label="Period" value={days} onChange={e => setDays(Number(e.target.value))}><option value={1}>Today</option><option value={7}>This week</option><option value={30}>Last 30 days</option></select>
      {advanced && <button className="btn" onClick={() => go('/runs')}>Technical run log</button>}
    </>}>
      {error ? <ErrorNote error={error} onRetry={reload} /> : !data ? <p className="muted">{loading ? 'Loading…' : ''}</p> : (
        <>
          <div className="weekcards">
            <div className="wk"><b>{data.summary.runs}</b><span>times it ran</span></div>
            <div className="wk ok"><b>{data.summary.succeeded}</b><span>went fine</span></div>
            <div className={'wk' + (data.summary.failed ? ' bad' : '')}><b>{data.summary.failed}</b><span>need a look</span></div>
            <div className={'wk' + (data.summary.waiting ? ' warn' : '')}><b>{data.summary.waiting}</b><span>waiting for your OK</span></div>
          </div>
          {saved && <p className="saved-line">EstraFlow saved you {saved}{days === 7 ? ' this week' : ''}.</p>}
          <div className="actlist">
            {data.items.map(it => <ActivityItemRow key={it.runId} it={it} />)}
            {!data.items.length && <div className="empty">Nothing ran in this period.</div>}
          </div>
        </>
      )}
    </Page>
  );
}

