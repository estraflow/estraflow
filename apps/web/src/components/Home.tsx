/** Home: your workflows first (the list), a compact "describe it" box, what needs attention, and templates. */
import { useEffect, useMemo, useState } from 'react';
import { CONNECTORS, STEPS, triggerSummary, type Workflow } from '@estraflow/core';
import type { Activity, BuildResult } from '../api';
import { useStore } from '../state/store';
import {
  can, connectDemo, createFromRecipe, deleteWorkflow, draftFromText, duplicateWorkflow, goConnectAi, go, loadApprovals, missingApps,
  newWorkflow, openConsent, openContextMenu, openFirstWorkflow, openModal, openWorkflow, pauseWorkflowById, refreshWorkflows,
  renameWorkflowById, select, visibleWorkflows, wireSaved,
} from '../state/actions';
import { BUSINESSES, onOff, profileOf, recipeApps, recipeBenefit, recipeFits, rankRecipes, sentence, triggerSentence, type Recipe } from '../lib/words';
import { orderOf, toRecipe } from '../lib/flow';
import { statusInfo, statusInfoAdvanced, timeAgo } from '../lib/util';
import { Ic, StepIc, copyText } from './common';
import { ActivityItemRow, ApprovalCard, hoursSaved, loadActivity } from './Activity';

/** Right-click menu for a workflow row. */
export function workflowMenu(w: Workflow) {
  return [
    { label: 'Open', run: () => void openWorkflow(w.id) },
    { label: 'Rename…', edit: true, run: () => { const n = window.prompt('New name for this workflow', w.name); if (n) void renameWorkflowById(w.id, n); } },
    { label: 'Duplicate', edit: true, run: () => void duplicateWorkflow(w.id) },
    ...(w.status !== 'draft' ? [{ label: w.status === 'paused' ? 'Resume' : 'Pause', edit: true, run: () => void pauseWorkflowById(w.id, w.status !== 'paused') }] : []),
    { label: 'Copy link', run: () => void copyText(`${location.origin}/#/w/${encodeURIComponent(w.id)}`, 'Link copied') },
    'sep' as const,
    { label: 'Delete', danger: true, edit: true, run: () => void deleteWorkflow(w.id) },
  ];
}

/** The On/Off switch (Easy mode). Turning on something new goes through the short summary first. */
export function OnOffSwitch({ w }: { w: Workflow }) {
  const st = onOff(w);
  const editor = useStore(s => !!s.me && can('editor', s));
  const flip = () => {
    if (w.status === 'live') void pauseWorkflowById(w.id, true);
    else if (w.status === 'paused' && !w.changed) void pauseWorkflowById(w.id, false);
    else go(`/w/${encodeURIComponent(w.id)}?publish=1`);
  };
  return (
    <button className={'switch' + (st.on ? ' on' : '')} role="switch" aria-checked={st.on} disabled={!editor} aria-label={`${w.name}: ${st.on ? 'on' : 'off'}`}
      onClick={e => { e.stopPropagation(); flip(); }} onKeyDown={e => e.stopPropagation()}>
      <i aria-hidden="true" /><span>{st.on ? 'On' : 'Off'}</span>
    </button>
  );
}

/** A template card: its name, what you get, the apps it uses. */
export function RecipeCard({ t, onUse, busy }: { t: Recipe; onUse: () => void; busy?: boolean }) {
  const apps = recipeApps(t);
  return (
    <button className="rcard" onClick={onUse} disabled={busy}>
      <h4>{t.name}</h4>
      <p>{recipeBenefit(t)}</p>
      <div className="rfoot">
        <span className="rapps">{apps.slice(0, 4).map(a => CONNECTORS[a] ? <Ic key={a} glyph={CONNECTORS[a].glyph} color={CONNECTORS[a].color} /> : null)}</span>
        <span className="ruse">{busy ? 'Adding…' : 'Use template →'}</span>
      </div>
    </button>
  );
}

function Templates({ limit }: { limit: number }) {
  const templates = useStore(s => s.templates) as Recipe[];
  const settings = useStore(s => s.settings);
  const prof = profileOf(settings);
  const [biz, setBiz] = useState(prof.businessType ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { setBiz(prof.businessType ?? ''); }, [prof.businessType]);
  if (!templates.length) return null;
  const fit = rankRecipes(templates.filter(t => recipeFits(t, prof.role, biz)), prof.role, biz);
  const shown = (fit.length ? fit : templates).slice(0, limit);
  const use = async (id: string) => { setBusy(id); await createFromRecipe(id); setBusy(null); };
  return (
    <section className="hsec" aria-label="Templates">
      <div className="hsech">
        <h2>Start from a template</h2>
        <div className="row filters-inline">
          <select className="btn small" aria-label="Type of business" value={biz} onChange={e => setBiz(e.target.value)}>
            <option value="">Any business</option>{BUSINESSES.map(b => <option key={b}>{b}</option>)}
          </select>
          <button className="linkbtn" onClick={() => openModal('templates')}>All {templates.length} templates →</button>
        </div>
      </div>
      <div className="rgrid">{shown.map(t => <RecipeCard key={t.id} t={t} busy={busy === t.id} onUse={() => void use(t.id)} />)}</div>
    </section>
  );
}

/** A one-line "describe it" box; the AI builds the workflow and says what it still needs. */
function DescribeBar() {
  const editor = useStore(s => !!s.me && can('editor', s));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [built, setBuilt] = useState<{ wf: Workflow; res: BuildResult } | null>(null);
  const wfNow = useStore(s => (built ? s.workflows.find(w => w.id === built.wf.id) : undefined));
  const conns = useStore(s => s.connections);
  if (!editor) return null;
  const make = async () => { if (!text.trim()) return; setBusy(true); setBuilt(await draftFromText(text.trim())); setBusy(false); };
  const wf = wfNow ?? built?.wf;
  const need = built && wf ? [...new Set([...missingApps(built.res), ...wf.doc.nodes.map(n => STEPS[n.type]?.conn).filter((x): x is string => !!x)])].filter(a => CONNECTORS[a] && !conns.some(c => c.app === a && c.status === 'active')) : [];
  const choose = wf ? wf.doc.nodes.filter(n => (STEPS[n.type]?.fields as { k: string; src?: string }[] | undefined)?.some(f => f.src && f.src !== 'workflows' && !n.config[f.k])) : [];
  const tryIt = async () => { if (!wf) return; await wireSaved(wf.id); await openWorkflow(wf.id); openModal('tryit'); };
  return (
    <section className="aibar" aria-label="Build a workflow with AI">
      {!built ? (
        <form className="aibar-row" onSubmit={e => { e.preventDefault(); void make(); }}>
          <span className="aibar-ic" aria-hidden="true">✦</span>
          <input value={text} onChange={e => setText(e.target.value)} aria-label="Describe a workflow"
            placeholder="Describe a workflow and AI builds it, e.g. “when someone fills my contact form, WhatsApp them and add them to my Leads sheet”" />
          <button className="btn primary" disabled={busy || !text.trim()}>{busy ? 'Building…' : 'Build'}</button>
        </form>
      ) : wf && (
        <div className="builtcard">
          <div className="row"><b className="bname">{wf.name}</b><span className="spacer" /><button className="linkbtn small" onClick={() => { setBuilt(null); setText(''); }}>Close</button></div>
          <p><b>{triggerSentence(wf.doc)}</b>, it will:</p>
          <ol>{orderOf(toRecipe(wf.doc)).filter(n => !STEPS[n.type]?.trigger).map(n => <li key={n.id}>{sentence(wf.doc, n)}</li>)}</ol>
          {(need.length > 0 || choose.length > 0) && (
            <div className="needlist">
              <b>Still needed:</b>
              {need.map(a => (
                <div key={a} className="needrow"><Ic glyph={CONNECTORS[a].glyph} color={CONNECTORS[a].color} /><span style={{ flex: 1 }}>Connect {CONNECTORS[a].name}</span>
                  <button className="btn small primary" onClick={() => openConsent(a)}>Connect</button>
                  <button className="btn small" onClick={() => void connectDemo([a]).then(() => wireSaved(wf.id))}>Use a demo</button></div>
              ))}
              {choose.map(n => (
                <div key={n.id} className="needrow"><span style={{ flex: 1 }}>{sentence(wf.doc, n)}: choose which one</span>
                  <button className="btn small" onClick={() => void openWorkflow(wf.id).then(() => select({ node: n.id }))}>Choose</button></div>
              ))}
            </div>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn primary" onClick={() => void openWorkflow(wf.id)}>Open workflow</button>
            <button className="btn" onClick={() => void tryIt()}>Try it</button>
          </div>
          {built.res.notes?.length ? <ul className="muted small">{built.res.notes.slice(0, 3).map((n, i) => <li key={i}>{n}</li>)}</ul> : null}
        </div>
      )}
    </section>
  );
}

/** Shown only when something needs you: approvals waiting and runs that failed this week. */
function Attention({ activity }: { activity: Activity | null }) {
  const approvals = useStore(s => s.approvals) ?? [];
  const failed = (activity?.items ?? []).filter(i => i.status === 'failed').slice(0, 3);
  if (!approvals.length && !failed.length) return null;
  return (
    <section className="hsec attention" aria-label="Needs your attention">
      <div className="hsech"><h2>Needs your attention <span className="count">{approvals.length + failed.length}</span></h2>
        <div className="row filters-inline">
          {approvals.length > 2 && <button className="linkbtn" onClick={() => go('/approvals')}>All approvals →</button>}
          <button className="linkbtn" onClick={() => go('/activity')}>Activity →</button>
        </div>
      </div>
      {approvals.length > 0 && <div className="apprlist">{approvals.slice().sort((x, y) => Date.parse(y.since) - Date.parse(x.since)).slice(0, 2).map(a => <ApprovalCard key={a.runId} a={a} />)}</div>}
      {failed.length > 0 && <div className="actlist">{failed.map(it => <ActivityItemRow key={it.runId} it={it} />)}</div>}
    </section>
  );
}

export function Home() {
  const s = useStore(st => st);
  const advanced = s.advanced;
  const [activity, setActivity] = useState<Activity | null>(null);
  useEffect(() => { void refreshWorkflows(); void loadApprovals(); }, []);
  useEffect(() => { let alive = true; loadActivity(7).then(d => { if (alive) setActivity(d); }).catch(() => { /* hidden */ }); return () => { alive = false; }; }, [s.me?.workspace.id]);
  const list = useMemo(() => visibleWorkflows(s).slice().sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || '')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.workflows, s.pendingDeletes]);
  const editor = !!s.me && can('editor', s);
  const checklist = [
    { done: list.some(w => w.doc.nodes.length > 1), label: 'Create a workflow', btn: 'New', act: () => void newWorkflow() },
    { done: s.connections.length > 0, label: 'Connect an app', btn: 'Connect', act: () => openModal('connections') },
    { done: list.some(w => w.lastRun), label: 'Test it', btn: 'Open', act: openFirstWorkflow },
    { done: list.some(w => w.status !== 'draft'), label: advanced ? 'Publish it' : 'Turn it on', btn: 'Open', act: openFirstWorkflow },
    { done: list.some(w => w.ai?.enabled), label: 'Connect your AI', btn: 'Set up', act: goConnectAi },
  ];
  const done = checklist.filter(c => c.done).length;
  const saved = activity ? hoursSaved(activity.summary.minutesSaved) : null;
  return (
    <div className="home">
      <div className="home-wrap">
        <div className="home-head">
          <div><h1>Workflows</h1><p className="muted">Build, run and keep an eye on your workflows.</p></div>
          {editor && (
            <div className="row gap">
              <button className="btn" onClick={() => openModal('templates')}>Templates</button>
              <button className="btn primary" onClick={() => void newWorkflow()}>+ New workflow</button>
            </div>
          )}
        </div>

        <DescribeBar />

        <div className="kpis">
          <div className="kpi"><b>{list.filter(w => w.status === 'live').length}</b><span>{advanced ? 'live' : 'on'} of {list.length} workflows</span></div>
          <div className="kpi"><b>{activity?.summary.runs ?? 0}</b><span>runs this week</span></div>
          <div className={'kpi' + (activity?.summary.failed ? ' bad' : '')}><b>{activity?.summary.failed ?? 0}</b><span>failed this week</span></div>
          <div className="kpi"><b>{saved ?? '—'}</b><span>time saved this week</span></div>
        </div>

        <Attention activity={activity} />

        {s.booted && s.reachable !== false && done < checklist.length && (
          <section className="check" aria-label="Get started">
            <h3>Get started · {done} of {checklist.length} done</h3>
            <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={checklist.length} aria-valuenow={done}><i style={{ width: `${(done / checklist.length) * 100}%` }} /></div>
            <div className="citems">
              {checklist.map(c => (
                <div key={c.label} className={'citem' + (c.done ? ' done' : '')}>
                  <span className="ck">{c.done ? '✓' : ''}</span><b>{c.label}</b>
                  {c.done ? <span className="muted small">Done</span> : <button className="btn small" onClick={c.act}>{c.btn}</button>}
                </div>
              ))}
            </div>
          </section>
        )}

        <div className="wlist" role="table" aria-label="Workflows">
          <div className="wlist-head" role="row"><span role="columnheader">Workflow</span><span role="columnheader">Status</span><span role="columnheader">Last run</span><span role="columnheader">Edited</span><span /></div>
          {list.map(w => {
            const si = advanced ? statusInfoAdvanced(w) : statusInfo(w), lr = w.lastRun;
            return (
              <div key={w.id} className="wrow" role="row" tabIndex={0} onClick={() => void openWorkflow(w.id)} onContextMenu={e => openContextMenu(e, workflowMenu(w))}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openWorkflow(w.id); } }}>
                <div>
                  <div className="wname">{w.name}{w.ai?.enabled && <span className="aibadge">✦ AI</span>}</div>
                  <div className="wsub">{advanced ? triggerSummary(w.doc) : triggerSentence(w.doc)}</div>
                  <div className="wchain">{w.doc.nodes.slice(0, 8).map(n => <StepIc key={n.id} type={n.type} />)}</div>
                </div>
                <div><span className={'pill status ' + si.cls}>{si.text}</span></div>
                <div className="small">
                  {lr ? <><span className={'dot ' + (lr.status === 'success' ? 'success' : lr.status === 'running' ? 'running' : lr.status === 'waiting' ? 'waiting' : 'error')} style={{ display: 'inline-block', marginRight: 6 }} />
                    {lr.status === 'success' ? 'Succeeded' : lr.status === 'failed' ? 'Failed' : lr.status === 'waiting' ? 'Waiting for approval' : 'Running'} · {timeAgo(lr.at)}</> : <span className="muted">No runs yet</span>}
                </div>
                <div className="small muted">{timeAgo(w.updatedAt)}</div>
                <div onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                  <button className="btn small icon" title="More" aria-label={`More actions for ${w.name}`} onClick={e => openContextMenu(e, workflowMenu(w))}>⋯</button>
                </div>
              </div>
            );
          })}
          {!list.length && (
            <div className="wrow" style={{ cursor: 'default', gridTemplateColumns: '1fr' }}>
              <span className="muted">{s.reachable === false ? 'Workflows appear here once EstraFlow is reachable.' : s.booted ? 'No workflows yet. Create one, describe it above, or start from a template below.' : 'Loading…'}</span>
            </div>
          )}
        </div>

        <Templates limit={list.length ? 3 : 6} />
      </div>
    </div>
  );
}
