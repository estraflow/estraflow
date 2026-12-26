/**
 * Step library. Built to scale to thousands of steps:
 * search first (ranked, keyboard-driven), tabs, recent + suggested steps,
 * a short grid of core blocks, and apps as tiles you open to see their triggers and actions.
 */
import { useMemo, useState, type KeyboardEvent } from 'react';
import { CONNECTORS, STEPS, STEP_HELP, stepColor, type StepDef } from '@estraflow/core';
import { addNodeNear, can, connectDemo, openConsent, toast } from '../state/actions';
import { useStore } from '../state/store';
import { DND_TYPE } from './Canvas';

export const SEARCH_ID = 'step-search';
const RECENT_KEY = 'estraflow.recentSteps';
type Tab = 'all' | 'triggers' | 'ai' | 'logic' | 'apps';
const TABS: [Tab, string][] = [['all', 'All'], ['triggers', 'Triggers'], ['ai', 'AI'], ['logic', 'Logic & data'], ['apps', 'Apps']];
const CORE = ['ai.agent', 'ai.prompt', 'ai.classify', 'ai.extract', 'branch', 'switch', 'loop', 'approval', 'http', 'code', 'tables.insert', 'delay'];
const ALL = Object.entries(STEPS);

interface AppInfo { id: string; name: string; glyph: string; color: string; steps: [string, StepDef][] }
const APPS: AppInfo[] = Object.entries(CONNECTORS)
  .map(([id, c]) => ({ id, name: c.name, glyph: c.glyph, color: c.color, steps: ALL.filter(([, t]) => t.conn === id) }))
  .filter(a => a.steps.length)
  .sort((a, b) => a.name.localeCompare(b.name));

/** Search score: label start > word start > anywhere; also matches description, app name and help text. */
function score(k: string, t: StepDef, q: string): number {
  const label = t.label.toLowerCase(), app = t.conn ? (CONNECTORS[t.conn]?.name ?? '').toLowerCase() : '';
  if (label.startsWith(q) || app.startsWith(q)) return 100;
  if (label.split(/[\s:/()-]+/).some(w => w.startsWith(q))) return 80;
  if (label.includes(q) || app.includes(q)) return 60;
  if (k.includes(q) || t.desc.toLowerCase().includes(q)) return 40;
  if ((STEP_HELP[k]?.what ?? '').toLowerCase().includes(q)) return 20;
  return 0;
}
/** Every word must match somewhere; the total score ranks results. */
function matches(k: string, t: StepDef, q: string): number {
  let total = 0;
  for (const w of q.split(/\s+/).filter(Boolean)) { const s = score(k, t, w); if (!s) return 0; total += s; }
  return total;
}
const inTab = (t: StepDef, tab: Tab) =>
  tab === 'all' || (tab === 'triggers' && !!t.trigger) || (tab === 'ai' && t.cat === 'ai') ||
  (tab === 'logic' && t.cat === 'core' && !t.trigger) || (tab === 'apps' && (t.cat === 'app' || t.cat === 'hq' || (!!t.trigger && !!t.conn)));

function recent(): string[] { try { return (JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') as string[]).filter(k => STEPS[k]); } catch { return []; } }
function remember(k: string) { localStorage.setItem(RECENT_KEY, JSON.stringify([k, ...recent().filter(x => x !== k)].slice(0, 6))); }
function add(k: string) { remember(k); addNodeNear(k); }

/** Next-step suggestions from the selected step (simple, explainable rules). */
function suggestionsFor(type: string | undefined): string[] {
  if (!type) return ['trigger.form', 'trigger.schedule', 'trigger.webhook', 'trigger.api'];
  const T = STEPS[type];
  // Chat and API triggers usually want an agent that answers and acts.
  if (type === 'trigger.chat' || type === 'trigger.api') return ['ai.agent', 'ai.classify', 'branch', 'tables.find'];
  if (T?.trigger) return ['ai.classify', 'ai.extract', 'ai.agent', 'branch'];
  if (type === 'ai.agent') return ['approval', 'slack.post', 'tables.insert', 'gmail.send'];
  if (type === 'ai.classify') return ['switch', 'branch', 'tables.insert', 'slack.post'];
  if (type === 'ai.extract') return ['branch', 'sheets.append', 'tables.insert', 'approval'];
  if (type === 'ai.prompt') return ['approval', 'gmail.send', 'slack.post', 'whatsapp.send'];
  if (type === 'branch' || type === 'switch') return ['slack.post', 'tables.insert', 'gmail.send', 'stop'];
  if (type === 'loop') return ['ai.prompt', 'whatsapp.send', 'tables.insert', 'gmail.send'];
  if (T?.cat === 'app') return ['branch', 'ai.prompt', 'slack.post', 'tables.insert'];
  return ['ai.prompt', 'branch', 'approval', 'slack.post'];
}

const startDrag = (e: React.DragEvent, k: string) => { e.dataTransfer.setData(DND_TYPE, k); e.dataTransfer.effectAllowed = 'copy'; remember(k); };

function Row({ k, t, active, onHover }: { k: string; t: StepDef; active?: boolean; onHover?: () => void }) {
  const app = t.conn ? CONNECTORS[t.conn]?.name : null;
  return (
    <div className={'prow' + (active ? ' on' : '')} draggable role="option" aria-selected={!!active} tabIndex={-1}
      title={STEP_HELP[k]?.what ?? t.desc} onMouseEnter={onHover} onDragStart={e => startDrag(e, k)} onClick={() => add(k)}>
      <span className="ic" style={{ background: stepColor(k) }} aria-hidden="true">{t.glyph}</span>
      <span className="pr-main"><span className="pr-t">{t.label}{t.soon && <span className="soon">later</span>}</span><span className="pr-d">{t.desc}</span></span>
      <span className="pr-tag">{t.trigger ? 'Trigger' : app ? '' : t.cat === 'ai' ? 'AI' : ''}</span>
    </div>
  );
}
function Tile({ k }: { k: string }) {
  const t = STEPS[k]; if (!t) return null;
  return (
    <button className="ptile" draggable title={STEP_HELP[k]?.what ?? t.desc} onDragStart={e => startDrag(e, k)} onClick={() => add(k)}>
      <span className="ic" style={{ background: stepColor(k) }} aria-hidden="true">{t.glyph}</span>
      <span>{t.label.replace(/^Data table: /, 'Table: ')}</span>
    </button>
  );
}
/** Shown for an app that is not connected: connect it (the app's own sign-in, or its key) or try it with a demo account. */
function ConnectBar({ id, name, connected }: { id: string; name: string; connected: boolean }) {
  if (connected) return null;
  if (!can('editor')) return <div className="lib-connect"><span>{name} is not connected. Ask an admin or editor to connect it.</span></div>;
  return (
    <div className="lib-connect">
      <span>{name} is not connected yet.</span>
      <div>
        <button className="btn small primary" onClick={() => openConsent(id)}>Connect {name}</button>
        <button className="linkbtn small" onClick={() => void connectDemo([id]).then(() => toast(`Demo ${name} account added. Nothing is really sent.`))}>Try with a demo</button>
      </div>
    </div>
  );
}

function AppGrid({ connected, open }: { connected: Set<string>; open: (id: string) => void }) {
  const ordered = [...APPS].sort((a, b) => Number(connected.has(b.id)) - Number(connected.has(a.id)) || a.name.localeCompare(b.name));
  return (
    <div className="appgrid">
      {ordered.map(a => (
        <button key={a.id} className="apptile" onClick={() => open(a.id)} title={`${a.name}: ${a.steps.length} steps`}>
          <span className="ic" style={{ background: a.color }}>{a.glyph}{connected.has(a.id) && <i className="conn-dot" aria-label="connected" />}</span>
          <span className="an">{a.name.replace(' Business', '')}</span>
        </button>
      ))}
    </div>
  );
}

export function Palette() {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const [openApp, setOpenApp] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const selType = useStore(s => (s.sel && 'node' in s.sel ? s.wf?.doc.nodes.find(n => n.id === (s.sel as { node: string }).node)?.type : undefined));
  const connList = useStore(s => s.connections);
  const connected = useMemo(() => new Set(connList.filter(c => c.status === 'active').map(c => c.app)), [connList]);
  const query = q.toLowerCase().trim();

  const results = useMemo(() => !query ? [] : ALL
    .map(([k, t]) => [k, t, matches(k, t, query)] as const)
    .filter(([, t, s]) => s > 0 && inTab(t, tab))
    .sort((a, b) => b[2] - a[2] || a[1].label.localeCompare(b[1].label))
    .slice(0, 80), [query, tab]);

  // The app the search is about ("shopify", "google sheets"), when the top results all belong to one app.
  const searchedApp = useMemo(() => {
    if (!query) return null;
    const named = APPS.find(a => a.name.toLowerCase().startsWith(query) || query.startsWith(a.name.toLowerCase()));
    if (named) return named;
    const top = results.slice(0, 3).map(([, t]) => t.conn).filter(Boolean);
    return top.length && top.every(c => c === top[0]) ? APPS.find(a => a.id === top[0]) ?? null : null;
  }, [query, results]);

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { if (q) setQ(''); else (e.target as HTMLInputElement).blur(); e.stopPropagation(); return; }
    if (!results.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(results.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); const r = results[idx]; if (r) { add(r[0]); setQ(''); } }
  };

  const app = openApp ? APPS.find(a => a.id === openApp) : null;
  const rec = recent();
  const sugg = suggestionsFor(selType).filter(k => STEPS[k]);
  const tabSteps = ALL.filter(([, t]) => inTab(t, tab)).sort((a, b) => a[1].label.localeCompare(b[1].label));

  return (
    <aside className="left lib" aria-label="Step library">
      <div className="lib-top">
        <label className="sr-only" htmlFor={SEARCH_ID}>Search steps and apps</label>
        <div className="lib-search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input id={SEARCH_ID} placeholder={`Search ${ALL.length} steps, ${APPS.length} apps`} value={q} autoComplete="off"
            onChange={e => { setQ(e.target.value); setIdx(0); setOpenApp(null); }} onKeyDown={onKey}
            role="combobox" aria-expanded={!!query} aria-controls="lib-results" />
          <kbd>/</kbd>
        </div>
        <div className="lib-tabs" role="tablist">
          {TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => { setTab(id); setOpenApp(null); }}>{label}</button>)}
        </div>
      </div>

      <div className="lib-body" id="lib-results" role="listbox" aria-label="Steps">
        {query ? (
          results.length ? <>
            {searchedApp && <ConnectBar id={searchedApp.id} name={searchedApp.name} connected={connected.has(searchedApp.id)} />}
            <div className="lib-h">{results.length === 80 ? 'Top 80 results' : `${results.length} result${results.length > 1 ? 's' : ''}`}</div>
            {results.map(([k, t], i) => <Row key={k} k={k} t={t} active={i === idx} onHover={() => setIdx(i)} />)}
            <p className="lib-hint">↑ ↓ to move · Enter adds it after the selected step</p>
          </> : <div className="lib-empty"><b>No steps match “{q}”.</b><span>Try an app (Gmail, Slack), an action (send, add row) or a word like “approve”. Any API works with the <a onClick={() => add('http')}>HTTP request</a> step.</span></div>
        ) : app ? (
          <>
            <button className="lib-back" onClick={() => setOpenApp(null)}>← All apps</button>
            <div className="lib-apphead"><span className="ic" style={{ background: app.color }}>{app.glyph}</span><div><b>{app.name}</b><span>{connected.has(app.id) ? '● Connected' : 'Not connected yet'} · {app.steps.length} steps</span></div></div>
            <ConnectBar id={app.id} name={app.name} connected={connected.has(app.id)} />
            {app.steps.some(([, t]) => t.trigger) && <><div className="lib-h">Triggers</div>{app.steps.filter(([, t]) => t.trigger).map(([k, t]) => <Row key={k} k={k} t={t} />)}</>}
            <div className="lib-h">Actions</div>{app.steps.filter(([, t]) => !t.trigger).map(([k, t]) => <Row key={k} k={k} t={t} />)}
          </>
        ) : tab === 'all' ? (
          <>
            <div className="lib-h">{selType ? 'Suggested next' : 'Start with a trigger'}</div>
            <div className="tiles">{sugg.map(k => <Tile key={k} k={k} />)}</div>
            {rec.length > 0 && <><div className="lib-h">Recently used</div><div className="tiles">{rec.map(k => <Tile key={k} k={k} />)}</div></>}
            <div className="lib-h">Core blocks</div>
            <div className="tiles">{CORE.map(k => <Tile key={k} k={k} />)}</div>
            <div className="lib-h">Apps <span>{APPS.length}</span></div>
            <AppGrid connected={connected} open={setOpenApp} />
          </>
        ) : tab === 'apps' ? (
          <><div className="lib-h">Apps <span>{APPS.length}</span></div><AppGrid connected={connected} open={setOpenApp} /></>
        ) : (
          <><div className="lib-h">{TABS.find(x => x[0] === tab)![1]} <span>{tabSteps.length}</span></div>{tabSteps.map(([k, t]) => <Row key={k} k={k} t={t} />)}</>
        )}
      </div>
    </aside>
  );
}
