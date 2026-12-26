/** Home: "What should EstraFlow do for you?", what needs your OK, this week, your automations and recipes. */
import { useEffect, useMemo, useState } from 'react';
import { CONNECTORS, STEPS, type Workflow } from '@estraflow/core';
import type { Activity, BuildResult } from '../api';
import { useStore } from '../state/store';
import {
  can, connectDemo, createFromRecipe, deleteWorkflow, draftFromText, duplicateWorkflow, go, missingApps, openConsent, openContextMenu,
  loadApprovals, openModal, openWorkflow, pauseWorkflowById, refreshWorkflows, renameWorkflowById, select, visibleWorkflows, wireSaved,
} from '../state/actions';
import { BUSINESSES, ROLES, appNames, onOff, profileOf, recipeApps, recipeBenefit, recipeFits, rankRecipes, recipeLine, sentence, triggerSentence, type Recipe } from '../lib/words';
import { orderOf, toRecipe } from '../lib/flow';
import { timeAgo } from '../lib/util';
import { Ic, copyText } from './common';
import { ActivityItemRow, ApprovalCard, hoursSaved, loadActivity } from './Activity';

/** Right-click menu for an automation card. */
export function workflowMenu(w: Workflow) {
  return [
    { label: 'Open', run: () => void openWorkflow(w.id) },
    { label: 'Rename…', edit: true, run: () => { const n = window.prompt('New name', w.name); if (n) void renameWorkflowById(w.id, n); } },
    { label: 'Make a copy', edit: true, run: () => void duplicateWorkflow(w.id) },
    { label: 'Copy link', run: () => void copyText(`${location.origin}/#/w/${encodeURIComponent(w.id)}`, 'Link copied') },
    'sep' as const,
    { label: 'Delete', danger: true, edit: true, run: () => void deleteWorkflow(w.id) },
  ];
}

/** The On/Off switch. Turning on something new goes through the short "Turn on" summary. */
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

export function RecipeCard({ t, onUse, busy }: { t: Recipe; onUse: () => void; busy?: boolean }) {
  const apps = recipeApps(t);
  return (
    <button className="rcard" onClick={onUse} disabled={busy}>
      <h4>{recipeBenefit(t)}</h4>
      <p>{recipeLine(t)}</p>
      <div className="rfoot">
        <span className="rapps">{apps.slice(0, 4).map(a => CONNECTORS[a] ? <Ic key={a} glyph={CONNECTORS[a].glyph} color={CONNECTORS[a].color} /> : null)}</span>
        {t.minutesSaved ? <span className="rsave">Saves ~{t.minutesSaved >= 60 ? `${Math.round(t.minutesSaved / 60)} h` : `${t.minutesSaved} min`} a week</span> : null}
        <span className="ruse">{busy ? 'Adding…' : 'Use this →'}</span>
      </div>
    </button>
  );
}

export function Recipes({ limit }: { limit?: number }) {
  const templates = useStore(s => s.templates) as Recipe[];
  const settings = useStore(s => s.settings);
  const prof = profileOf(settings);
  const [role, setRole] = useState(prof.role ?? '');
  const [biz, setBiz] = useState(prof.businessType ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { setRole(prof.role ?? ''); setBiz(prof.businessType ?? ''); }, [prof.role, prof.businessType]);
  const tagged = templates.some(t => t.roles?.length || t.businesses?.length);
  const list = rankRecipes(templates.filter(t => recipeFits(t, role, biz)), role, biz);
  const shown = (list.length ? list : templates).slice(0, limit ?? 99);
  const use = async (id: string) => { setBusy(id); await createFromRecipe(id); setBusy(null); };
  return (
    <section className="hsec" aria-label="Recipes">
      <div className="hsech">
        <h2>Recipes</h2>
        {tagged && (
          <div className="row filters-inline">
            <select className="btn small" aria-label="Your role" value={role} onChange={e => setRole(e.target.value)}><option value="">Any role</option>{ROLES.map(r => <option key={r}>{r}</option>)}</select>
            <select className="btn small" aria-label="Your business" value={biz} onChange={e => setBiz(e.target.value)}><option value="">Any business</option>{BUSINESSES.map(r => <option key={r}>{r}</option>)}</select>
          </div>
        )}
      </div>
      {!list.length && (role || biz) && <p className="muted small">No recipes made just for that yet. Here are all of them.</p>}
      <div className="rgrid">{shown.map(t => <RecipeCard key={t.id} t={t} busy={busy === t.id} onUse={() => void use(t.id)} />)}</div>
      {limit && templates.length > limit && <button className="linkbtn" onClick={() => openModal('templates')}>See all {templates.length} recipes</button>}
    </section>
  );
}

/** The big text box and what it built. */
function Describe() {
  const editor = useStore(s => !!s.me && can('editor', s));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [built, setBuilt] = useState<{ wf: Workflow; res: BuildResult } | null>(null);
  const wfNow = useStore(s => (built ? s.workflows.find(w => w.id === built.wf.id) : undefined));
  const conns = useStore(s => s.connections);
  const make = async () => {
    if (!text.trim()) return;
    setBusy(true); setBuilt(await draftFromText(text.trim())); setBusy(false);
  };
  if (!editor) return null;
  const wf = wfNow ?? built?.wf;
  const need = built && wf ? [...new Set([...missingApps(built.res), ...wf.doc.nodes.map(n => STEPS[n.type]?.conn).filter((x): x is string => !!x)])].filter(a => CONNECTORS[a] && !conns.some(c => c.app === a && c.status === 'active')) : [];
  const choose = wf ? wf.doc.nodes.filter(n => (STEPS[n.type]?.fields as { k: string; src?: string }[] | undefined)?.some(f => f.src && f.src !== 'workflows' && !n.config[f.k])) : [];
  const tryIt = async () => { if (!wf) return; await wireSaved(wf.id); await openWorkflow(wf.id); openModal('tryit'); };
  return (
    <section className="describe" aria-label="Describe an automation">
      <h1>What should EstraFlow do for you?</h1>
      {!built ? (
        <>
          <textarea rows={3} value={text} onChange={e => setText(e.target.value)} placeholder="For example: when someone fills my contact form, send them a WhatsApp thank-you and add them to my Leads sheet."
            onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void make(); }} aria-label="Describe what you want" />
          <div className="row">
            <button className="btn primary big" disabled={busy || !text.trim()} onClick={() => void make()}>{busy ? 'Making it…' : '✦ Make it'}</button>
            <span className="muted small">Or pick a recipe below.</span>
          </div>
        </>
      ) : wf && (
        <div className="builtcard">
          <div className="row"><b className="bname">{wf.name}</b><span className="spacer" /><button className="linkbtn small" onClick={() => { setBuilt(null); setText(''); }}>Start over</button></div>
          <p><b>{triggerSentence(wf.doc)}</b>, EstraFlow will:</p>
          <ol>{orderOf(toRecipe(wf.doc)).filter(n => !STEPS[n.type]?.trigger).map(n => <li key={n.id}>{sentence(wf.doc, n)}</li>)}</ol>
          {(need.length > 0 || choose.length > 0) && (
            <div className="needlist">
              <b>Just {need.length + choose.length === 1 ? 'one thing' : 'a few things'} from you:</b>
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
            <button className="btn primary" onClick={() => void tryIt()}>Try it</button>
            <button className="btn" onClick={() => void openWorkflow(wf.id)}>Open it</button>
          </div>
          {built.res.notes?.length ? <ul className="muted small">{built.res.notes.slice(0, 3).map((n, i) => <li key={i}>{n}</li>)}</ul> : null}
        </div>
      )}
    </section>
  );
}

function ThisWeek() {
  const ws = useStore(s => s.me?.workspace.id);
  const [data, setData] = useState<Activity | null>(null);
  useEffect(() => { let alive = true; loadActivity(7).then(d => { if (alive) setData(d); }).catch(() => { /* hidden */ }); return () => { alive = false; }; }, [ws]);
  if (!data || !data.summary.runs) return null;
  const saved = hoursSaved(data.summary.minutesSaved);
  return (
    <section className="hsec" aria-label="This week">
      <div className="hsech"><h2>This week</h2><button className="linkbtn" onClick={() => go('/activity')}>See all activity →</button></div>
      {saved && <p className="saved-line">EstraFlow saved you {saved} this week.</p>}
      <div className="weekcards">
        <div className="wk"><b>{data.summary.runs}</b><span>times it ran</span></div>
        <div className="wk ok"><b>{data.summary.succeeded}</b><span>went fine</span></div>
        <div className={'wk' + (data.summary.failed ? ' bad' : '')}><b>{data.summary.failed}</b><span>need a look</span></div>
      </div>
      <div className="actlist">{data.items.slice(0, 4).map(it => <ActivityItemRow key={it.runId} it={it} />)}</div>
    </section>
  );
}

function NeedsOk() {
  const list = useStore(s => s.approvals);
  if (!list?.length) return null;
  return (
    <section className="hsec" aria-label="Needs your OK">
      <div className="hsech"><h2>Needs your OK <span className="count">{list.length}</span></h2>{list.length > 3 && <button className="linkbtn" onClick={() => go('/approvals')}>See all →</button>}</div>
      <div className="apprlist">{list.slice().sort((x, y) => Date.parse(y.since) - Date.parse(x.since)).slice(0, 3).map(a => <ApprovalCard key={a.runId} a={a} />)}</div>
    </section>
  );
}

function Automations({ list }: { list: Workflow[] }) {
  if (!list.length) return null;
  return (
    <section className="hsec" aria-label="Your automations">
      <div className="hsech"><h2>Your automations</h2></div>
      <div className="acards">
        {list.map(w => {
          const lr = w.lastRun;
          const apps = appNames(w.doc);
          return (
            <div key={w.id} className="acard" role="button" tabIndex={0} onClick={() => void openWorkflow(w.id)} onContextMenu={e => openContextMenu(e, workflowMenu(w))}
              onKeyDown={e => { if (e.key === 'Enter') void openWorkflow(w.id); }}>
              <div className="acmain">
                <b>{w.name}</b>
                <span className="muted small">{triggerSentence(w.doc)}{apps.length ? ` · ${apps.join(', ')}` : ''}</span>
                <span className="small">{lr ? <>{lr.status === 'success' ? 'Last ran fine' : lr.status === 'failed' ? 'Last run needs a look' : lr.status === 'waiting' ? 'Waiting for your OK' : 'Running'} · {timeAgo(lr.at)}</> : <span className="muted">Not run yet</span>}</span>
              </div>
              <OnOffSwitch w={w} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function Home() {
  const workflows = useStore(s => s.workflows);
  const pending = useStore(s => s.pendingDeletes);
  const reachable = useStore(s => s.reachable);
  useEffect(() => { void refreshWorkflows(); void loadApprovals(); }, []);
  const list = useMemo(() => visibleWorkflows().slice().sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || '')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workflows, pending]);
  return (
    <div className="home">
      <div className="home-wrap simplehome">
        <Describe />
        <NeedsOk />
        <ThisWeek />
        <Automations list={list} />
        <Recipes limit={list.length ? 6 : 9} />
        {reachable === false && <p className="muted">Your automations appear here once EstraFlow is reachable again.</p>}
      </div>
    </div>
  );
}
