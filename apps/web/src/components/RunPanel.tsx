import { useEffect, useState, type ReactNode } from 'react';
import { STEPS, type StepRun } from '@estraflow/core';
import { useStore, setState, type DetailTab } from '../state/store';
import { can, cancelRun, decide, errMsg, flowApi, openContextMenu, selectHistoryRun, selectStep, toast } from '../state/actions';
import { runActive } from '../state/derive';
import { api, isMissing, type FixResult } from '../api';
import { JsonView, copyText } from './common';
import { aiLive } from '../lib/models';
import { asAgentOutput, isAgentSub, nestSteps, subToolName, toolLook } from '../lib/agent';
import { AgentFooter, ToolCalls } from './AgentChat';

const PILL: Record<string, string> = { running: 'Running', waiting: 'Waiting for approval', success: 'Succeeded', failed: 'Failed', stopped: 'Stopped (rejected)' };
const TABS: [DetailTab, string][] = [['summary', 'Summary'], ['output', 'Output JSON'], ['input', 'Input (resolved)']];
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function RunPanel() {
  const run = useStore(s => s.run);
  const runs = useStore(s => s.runs);
  const open = useStore(s => s.runPanelOpen);
  const starting = useStore(s => s.starting);
  const selStep = useStore(s => s.selStep);
  const tab = useStore(s => s.detailTab);
  const deciding = useStore(s => s.deciding);
  const settings = useStore(s => s.settings);
  const editor = useStore(s => !!s.me && can('editor', s));
  const aiMode = aiLive(settings) ? 'live AI' : 'demo AI answers';
  const steps = run?.steps ?? [];
  const idx = selStep ?? steps.length - 1;
  const step = steps[idx];
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const rows = nestSteps(steps);

  let pill = <span className="pill">No runs yet</span>;
  let meta: ReactNode = 'Click “Run test”. Test runs never really send anything.';
  if (starting && !run) { pill = <span className="pill running">Starting…</span>; meta = 'Saving and starting a test run…'; }
  else if (run) {
    pill = <span className={'pill ' + run.status}>{PILL[run.status] ?? run.status}</span>;
    meta = `${steps.length} steps · ${run.ms ? (run.ms / 1000).toFixed(1) + 's' : '…'} · started by ${run.source || 'Canvas test'} · ${run.mode === 'live' ? 'live run' : 'test run, nothing really sent'} · ${aiMode}`;
  }

  return (
    <section className={'runpanel' + (open ? '' : ' collapsed')} aria-label="Test run">
      <div className="runhead">
        <h4>{run?.mode === 'live' ? 'Live run' : 'Test run'}</h4>
        {pill}
        <span className="runmeta">{meta}</span>
        {run?.parentRunId && <a className="chip" href={`#/runs?run=${encodeURIComponent(run.parentRunId)}`} onClick={e => { e.preventDefault(); void openParent(run.parentRunId!); }} title="This run was started by another workflow">started by another workflow ↗</a>}
        <div className="spacer" />
        {run && runActive(run) && editor && <button className="btn small danger" onClick={() => void cancelRun()}>Cancel run</button>}
        <select className="btn small" aria-label="Earlier runs" title="Earlier runs" value={run?.id ?? ''} disabled={!runs.length}
          onChange={e => { if (e.target.value) void selectHistoryRun(e.target.value); }}>
          {!runs.length && <option value="">History</option>}
          {run && !runs.some(r => r.id === run.id) && <option value={run.id}>{new Date(run.startedAt).toLocaleTimeString()} · {run.status}</option>}
          {runs.map(r => <option key={r.id} value={r.id}>{new Date(r.startedAt).toLocaleTimeString()} · {r.status}</option>)}
        </select>
        <button className="btn small" aria-expanded={open} onClick={() => setState({ runPanelOpen: !open })}>{open ? 'Hide' : 'Show'}</button>
      </div>
      <div className="runbody">
        <div className="steps" role="list">
          {rows.map(({ i, depth, subs }) => {
            const s = steps[i];
            const parent = depth ? undefined : s;
            if (depth && folded.has(s.nodeId)) return null;
            const fk = parent?.nodeId ?? '';
            return (
              <button key={s.seq ?? i} role="listitem" className={'steprow' + (i === idx ? ' sel' : '') + (depth ? ' sub' : '')} onClick={() => selectStep(i)}
                onContextMenu={e => openContextMenu(e, [
                  { label: 'Copy output JSON', disabled: s.output == null, run: () => void copyText(JSON.stringify(s.output, null, 2), 'Output copied') },
                  { label: 'Show step on canvas', run: () => { selectStep(i); flowApi.current?.fit(); } },
                  ...(s.status === 'error' && run ? [{ label: 'Explain this failure', run: () => { selectStep(i); setState({ detailTab: 'summary' }); setTimeout(() => (document.querySelector('.detail .btn.ai') as HTMLButtonElement | null)?.click(), 80); } }] : []),
                ])}>
                {subs > 0
                  ? <span className="fold" role="button" aria-label={folded.has(fk) ? 'Show tool calls' : 'Hide tool calls'}
                      onClick={e => { e.stopPropagation(); setFolded(f => { const n = new Set(f); if (n.has(fk)) n.delete(fk); else n.add(fk); return n; }); }}>{folded.has(fk) ? '▸' : '▾'}</span>
                  : null}
                <span className={'dot ' + s.status} /><span>{depth ? subToolName(s) : s.label}</span>
                {depth ? null : <span className="k">{s.key}</span>}
                {subs > 0 && <span className="subn">{subs} tool{subs > 1 ? 's' : ''}</span>}
                <span className="ms">{s.status === 'running' ? '…' : s.status === 'waiting' ? 'waiting' : s.ms ? s.ms + 'ms' : ''}</span>
              </button>
            );
          })}
        </div>
        <div className="detail">
          {!run ? <p className="muted">Run a test to see each step here.</p> : !step ? (run.status === 'running' ? <p className="muted">Starting…</p> : null) : (
            <>
              {step.status === 'waiting' && run.status === 'waiting' && (
                <div className="approvebox">
                  <b>Approval needed</b>
                  <p>{isAgentSub(step) ? `The agent wants to use ${toolLook(subToolName(step).includes(':') ? subToolName(step) : 'step:' + subToolName(step)).label}. Check the input below.` : isObj(step.input) && typeof step.input.message === 'string' ? step.input.message : 'Please approve this step.'}</p>
                  <div className="row">
                    <button className="btn ok small" disabled={deciding} onClick={() => void decide(true)}>Approve</button>
                    <button className="btn danger small" disabled={deciding} onClick={() => void decide(false)}>Reject</button>
                  </div>
                </div>
              )}
              {run.error && (run.status === 'failed' || run.status === 'stopped') && !step.error && <div className="errbox"><b>{run.status === 'stopped' ? 'Stopped:' : 'Failed:'}</b> {run.error}</div>}
              {step.error && <div className="errbox"><b>Error:</b> {step.error}</div>}
              {(step.status === 'error' || (run.status === 'failed' && step.error)) && <Explain key={run.id + ':' + step.seq} runId={run.id} />}
              <MetaLines step={step} />
              <div className="tabs" role="tablist">
                {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={'tab' + (tab === k ? ' on' : '')} onClick={() => setState({ detailTab: k })}>{l}</button>)}
              </div>
              {tab === 'summary'
                ? (step.output == null ? <p className="muted">{step.status === 'running' ? 'Running…' : step.status === 'waiting' ? 'Waiting for a person to approve.' : 'No output.'}</p> : <Summary step={step} />)
                : (() => {
                    const val = tab === 'output' ? step.output : step.input;
                    return val == null ? <p className="muted">{tab === 'output' ? (step.status === 'running' ? 'Running…' : 'No output.') : 'No input.'}</p> : <JsonView value={val} />;
                  })()}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** Open the run that started this one (a "Run another workflow" step), in its own workflow. */
async function openParent(id: string): Promise<void> {
  try { const r = await api.getRun(id); location.hash = `#/w/${encodeURIComponent(r.workflowId)}?run=${encodeURIComponent(id)}`; }
  catch (e) { toast(errMsg(e)); }
}

/** "Explain this failure": the AI reads the failed run and suggests a fix. */
function Explain({ runId }: { runId: string }) {
  const [state, setS] = useState<'idle' | 'busy' | 'missing'>('idle');
  const [res, setRes] = useState<FixResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setRes(null); setErr(null); setS('idle'); }, [runId]);
  const go = async () => {
    setS('busy'); setErr(null);
    try { setRes(await api.assistantFix(runId)); setS('idle'); }
    catch (e) { if (isMissing(e)) setS('missing'); else { setErr(errMsg(e)); setS('idle'); } }
  };
  if (state === 'missing') return <div className="explain muted small">Explaining failures with AI is not available yet.</div>;
  if (res) return (
    <div className="explain">
      <b>✦ What went wrong</b>
      <div className="prose" style={{ margin: '6px 0' }}>{res.explanation}</div>
      {res.suggestion && <><b>Suggested fix</b><div className="prose" style={{ margin: '6px 0 0' }}>{res.suggestion}</div></>}
    </div>
  );
  return (
    <div className="row" style={{ marginBottom: 8, alignItems: 'center' }}>
      <button className="btn small ai" disabled={state === 'busy'} onClick={() => void go()}>{state === 'busy' ? 'Thinking…' : '✦ Explain this failure'}</button>
      {err && <span className="small" style={{ color: 'var(--err)' }}>{err}</span>}
    </div>
  );
}

/** Files a step produced (Create a document, OneDrive…), as download links. */
function fileLinks(o: unknown): { name: string; href: string }[] {
  const out: { name: string; href: string }[] = [];
  const visit = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 3) return;
    if (Array.isArray(v)) { v.slice(0, 20).forEach(x => visit(x, depth + 1)); return; }
    const r = v as Obj;
    const name = [r.filename, r.fileName, r.name].find(x => typeof x === 'string') as string | undefined;
    const fileId = [r.fileId, r.file_id].find(x => typeof x === 'string') as string | undefined;
    const url = [r.downloadUrl, r.publicUrl, r.url, r.link].find(x => typeof x === 'string' && /^(https?:|\/)/.test(x as string)) as string | undefined;
    if (fileId) out.push({ name: name ?? 'Download file', href: url ?? `/api/files/${encodeURIComponent(fileId)}` });
    else if (url && (name || /\/files\//.test(url))) out.push({ name: name ?? url.split('/').pop() ?? 'Download file', href: url });
    for (const [k, x] of Object.entries(r)) if (k !== 'input' && x && typeof x === 'object') visit(x, depth + 1);
  };
  visit(o, 0);
  return out.filter((f, i, a) => a.findIndex(y => y.href === f.href) === i);
}

/** Model and account lines from step.meta. Accepts flat keys or the prototype's { ai, auth } shape. */
function MetaLines({ step }: { step: StepRun }) {
  const m = (step.meta ?? {}) as Obj;
  const ai = isObj(m.ai) ? m.ai : m;
  const auth = isObj(m.auth) ? m.auth : m;
  const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  const model = str(ai.model);
  const account = str(auth.account);
  const token = str(auth.token);
  const connector = str(auth.connector ?? auth.app);
  const demo = auth.real === false || auth.simulated === true || (!!token && token !== 'live');
  return (
    <>
      {model && (
        <div className="authline">{ai.live === false ? <>AI: demo answer. Add an AI key in Settings for real answers.</> : <>AI: <b>{model}</b></>}</div>
      )}
      {Array.isArray(m.warnings) && m.warnings.length > 0 && (
        <div className="warnbox"><b>Worth a look</b><ul>{(m.warnings as unknown[]).slice(0, 8).map((w, i) => <li key={i}>{String(w)}</li>)}</ul></div>
      )}
      {account && (
        <div className="authline">{demo
          ? <>Ran with a demo {connector || 'app'} account — nothing was sent.</>
          : <>Ran as <b>{account}</b>{connector && <> ({connector})</>}</>}</div>
      )}
    </>
  );
}

function Table({ rows }: { rows: Obj[] }) {
  const cols = [...new Set(rows.slice(0, 20).flatMap(r => Object.keys(r)))].slice(0, 6);
  const cell = (v: unknown) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));
  return (
    <div className="tablewrap">
      <table className="otable">
        <thead><tr>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.slice(0, 8).map((r, i) => <tr key={i}>{cols.map(c => <td key={c}>{cell(r[c])}</td>)}</tr>)}</tbody>
      </table>
      {rows.length > 8 && <div className="muted small">and {rows.length - 8} more</div>}
    </div>
  );
}

/** Plain-words result: tables for lists, prose for AI text, the branch decision in a sentence. */
function Summary({ step }: { step: StepRun }) {
  const o = step.output;
  if (!isObj(o)) {
    if (Array.isArray(o) && o.length && isObj(o[0])) return <Table rows={o as Obj[]} />;
    if (typeof o === 'string') return <div className="prose">{o}</div>;
    return <JsonView value={o} />;
  }
  const type = step.type || '';
  if (type === 'ai.agent' && !isAgentSub(step)) {
    const a = asAgentOutput(o)!;
    return (
      <>
        {typeof a.result === 'string' && <div className="prose">{a.result}</div>}
        {a.toolCalls && a.toolCalls.length > 0 && <ToolCalls calls={a.toolCalls} open />}
        <AgentFooter out={a} />
      </>
    );
  }
  if (isAgentSub(step)) {
    return (
      <>
        <p className="muted" style={{ margin: '0 0 6px' }}>Tool call by the agent: <b>{subToolName(step)}</b></p>
        {step.input != null && <><div className="tlabel">Input</div><JsonView value={step.input} /></>}
        <div className="tlabel">Output</div><JsonView value={o} />
      </>
    );
  }
  const parts: ReactNode[] = [];
  const files = fileLinks(o);
  if (files.length) parts.push(<div key="f" className="files">{files.map(f => <a key={f.href} className="btn small" href={f.href} target="_blank" rel="noreferrer" download>⬇ {f.name}</a>)}</div>);
  if (o.simulated && !STEPS[type]?.trigger && /send|post|append|upsert|create|save/.test(type)) parts.push(<div key="t" className="testnote">Test mode: nothing was really sent or saved.</div>);
  if (type === 'branch') parts.push(
    <p key="b">The value <b>{JSON.stringify(o.value)}</b> {String(o.condition ?? '')} <b>{String(o.compareWith ?? '')}</b>, so the run took the{' '}
      <b style={{ color: o.result ? 'var(--ok)' : 'var(--err)' }}>{o.result ? 'YES' : 'NO'}</b> path.</p>,
  );
  if (type === 'approval') parts.push(<p key="a">{o.approved ? '✓ Approved' : '✕ Rejected'}{o.decidedBy ? ` by ${String(o.decidedBy)}` : ''}.</p>);
  if (typeof o.text === 'string') parts.push(<div key="tx" className="prose">{o.text}</div>);
  if (typeof o.result === 'string') parts.push(<div key="rs" className="prose">{o.result}</div>);
  if (typeof o.body === 'string' && type.includes('send')) parts.push(<div key="bd" className="prose">{o.body}</div>);
  for (const [k, v] of Object.entries(o)) {
    if (Array.isArray(v) && v.length && isObj(v[0])) parts.push(<div key={'l' + k}><div className="tlabel">{k} · {v.length}</div><Table rows={v as Obj[]} /></div>);
  }
  const skip = new Set(['text', 'simulated', 'body', 'result', 'value', 'condition', 'compareWith']);
  const kv = Object.entries(o).filter(([k, v]) => v !== null && v !== undefined && typeof v !== 'object' && !skip.has(k));
  if (kv.length) parts.push(<dl key="kv" className="kv">{kv.slice(0, 14).map(([k, v]) => [<dt key={'t' + k}>{k}</dt>, <dd key={'d' + k}>{String(v).slice(0, 240)}</dd>])}</dl>);
  return parts.length ? <>{parts}</> : <JsonView value={o} />;
}
