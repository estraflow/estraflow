import { useRef, type ReactNode } from 'react';
import { STEPS, workflowIssues } from '@estraflow/core';
import { setState, useStore } from '../state/store';
import { aiLive, useModels } from '../lib/models';
import {
  can, checkHealth, deleteWorkflow, dismissToast, duplicateWorkflow, go, onPublishClick, openCommand,
  openModal, runTest, select, setAdvanced, setMenu, setName, showEditor, showHome, tidy, toast, toggleTheme, togglePause, undo, redo,
} from '../state/actions';
import { AccountMenu, WorkspaceMenu, initials } from './Account';
import { runActive } from '../state/derive';
import { statusInfo, statusInfoAdvanced } from '../lib/util';

const svg = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };

/** The EstraFlow mark: one input branching into two outcomes. Colours follow the theme (--logo-line, --logo-dot). */
export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="logo-mark">
      <path d="M14 32 H25 C36 32 36 15 46 15 M25 32 C36 32 36 49 46 49" fill="none" stroke="var(--logo-line)" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="11" cy="32" r="8.5" fill="var(--logo-dot)" /><circle cx="51" cy="15" r="8.5" fill="var(--logo-dot)" /><circle cx="51" cy="49" r="8.5" fill="var(--logo-dot)" />
    </svg>
  );
}
/** Mark followed by the name, as in the brand guide (brand/estraflow-logo-*.svg). */
export function Wordmark({ size = 28 }: { size?: number }) {
  return <span className="wordmark" style={{ fontSize: size * 0.72 }}><Logo size={size} /><span><b>Estra</b>Flow</span></span>;
}

function RailBtn({ tip, on, cls, onClick, children }: { tip: string; on?: boolean; cls?: string; onClick: () => void; children: ReactNode }) {
  return <button className={'rbtn' + (on ? ' on' : '') + (cls ? ' ' + cls : '')} data-tip={tip} aria-label={tip} aria-current={on ? 'page' : undefined} onClick={onClick}>{children}</button>;
}

export function Rail() {
  const view = useStore(s => s.view);
  const theme = useStore(s => s.theme);
  const me = useStore(s => s.me);
  const railMenu = useStore(s => s.railMenu);
  const advanced = useStore(s => s.advanced);
  const waiting = useStore(s => s.approvals?.length ?? 0);
  const toggle = (m: 'workspace' | 'account') => setState({ railMenu: railMenu === m ? null : m });
  return (
    <nav className="rail" aria-label="Main">
      <button className="rail-ws" data-railmenu data-tip={me ? `Workspace: ${me.workspace.name}` : 'Workspace'} aria-label={`Workspace: ${me?.workspace.name ?? ''}. Switch workspace`}
        aria-haspopup="menu" aria-expanded={railMenu === 'workspace'} onClick={() => toggle('workspace')}>
        <Logo size={30} />
        <span className="ws-chip">{initials(me?.workspace.name ?? '')}</span>
      </button>
      <RailBtn tip="Home" on={view === 'home'} onClick={() => go('/')}>
        <svg {...svg}><path d="M3 11l9-7 9 7" /><path d="M5 10v10h14V10" /><path d="M10 20v-6h4v6" /></svg>
      </RailBtn>
      {advanced && <RailBtn tip="Canvas" on={view === 'editor'} onClick={showEditor}>
        <svg {...svg}><circle cx="5" cy="12" r="2" /><circle cx="19" cy="6" r="2" /><circle cx="19" cy="18" r="2" /><path d="M7 12c5 0 5-6 10-6M7 12c5 0 5 6 10 6" /></svg>
      </RailBtn>}
      <RailBtn tip="Activity" on={view === 'activity' || view === 'runs'} onClick={() => go('/activity')}>
        <svg {...svg}><path d="M3 12h4l3-8 4 16 3-8h4" /></svg>
      </RailBtn>
      <RailBtn tip="Needs your OK" on={view === 'approvals'} onClick={() => go('/approvals')}>
        <svg {...svg}><circle cx="12" cy="12" r="9" /><path d="M8 12l3 3 5-6" /></svg>
        {waiting > 0 && <span className="rbadge" aria-label={`${waiting} waiting`}>{waiting > 9 ? '9+' : waiting}</span>}
      </RailBtn>
      <RailBtn tip="Lists" on={view === 'tables'} onClick={() => go('/tables')}>
        <svg {...svg}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M3 15h18M9 10v10" /></svg>
      </RailBtn>
      <RailBtn tip="Templates" cls="hide-phone" onClick={() => openModal('templates')}>
        <svg {...svg}><path d="M4 5h16M4 12h10M4 19h7" /><path d="M17 15l2 2 3-4" /></svg>
      </RailBtn>
      <RailBtn tip="Your apps" cls="hide-phone" onClick={() => openModal('connections')}>
        <svg {...svg}><path d="M9 7H6a5 5 0 0 0 0 10h3M15 7h3a5 5 0 0 1 0 10h-3M8 12h8" /></svg>
      </RailBtn>
      <RailBtn tip="Use with AI" cls="ai hide-phone" on={view === 'ai'} onClick={() => go('/ai')}>✦</RailBtn>
      {advanced && <RailBtn tip="Command palette (⌘K)" cls="hide-phone" onClick={openCommand}>
        <svg {...svg}><path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 0 0 0-6z" /></svg>
      </RailBtn>}
      <div className="spacer" />
      <RailBtn tip={theme === 'dark' ? 'Switch to light' : 'Switch to dark'} cls="hide-phone" onClick={toggleTheme}>
        {theme === 'dark'
          ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
          : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>}
      </RailBtn>
      <RailBtn tip="Settings" on={view === 'settings'} onClick={() => go('/settings')}>
        <svg {...svg}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
      </RailBtn>
      <button className="rail-me" data-railmenu data-tip={me ? me.user.name || me.user.email : 'Account'} aria-label="Account menu" aria-haspopup="menu" aria-expanded={railMenu === 'account'} onClick={() => toggle('account')}>
        {initials(me?.user.name ?? '', me?.user.email ?? '')}
      </button>
      {railMenu === 'workspace' && <WorkspaceMenu />}
      {railMenu === 'account' && <AccountMenu />}
    </nav>
  );
}

export function Banner() {
  const reachable = useStore(s => s.reachable);
  const plan = useStore(s => s.planNotice);
  return (
    <div>
      {reachable === false && (
        <div className="banner" role="alert">
          <span>Can't reach the EstraFlow API. Check that it is running.</span>
          <span className="spacer" />
          <button className="btn small" onClick={() => void checkHealth()}>Retry</button>
        </div>
      )}
      {plan && (
        <div className="banner plan" role="status">
          <span>✦ {plan}</span>
          <span className="spacer" />
          <button className="btn small primary" onClick={() => { setState({ planNotice: null }); go('/settings/billing'); }}>See plans and upgrade</button>
          <button className="btn small" aria-label="Dismiss" onClick={() => setState({ planNotice: null })}>✕</button>
        </div>
      )}
    </div>
  );
}

function ModePill() {
  const settings = useStore(s => s.settings);
  const { models, fromApi } = useModels();
  const live = aiLive(settings, fromApi ? models : null);
  return <button className={'mode' + (live ? ' live' : '')} title={live ? 'AI steps give real answers. Click to manage AI models.' : 'AI steps give demo answers until you add an AI key. Click to set one up.'} onClick={() => go('/settings/ai')}>{live ? 'AI: live' : 'AI: demo answers'}</button>;
}

export function Header() {
  const view = useStore(s => s.view);
  const titles: Record<string, string> = { runs: 'Run log', tables: 'Lists', ai: 'Use with AI', settings: 'Settings', activity: 'Activity', approvals: 'Needs your OK' };
  return <header>{view === 'home' ? <HomeHeader /> : view === 'editor' ? <EditorHeader /> : <PageHeader title={titles[view] ?? ''} />}</header>;
}

function PageHeader({ title }: { title: string }) {
  const me = useStore(s => s.me);
  return (
    <div className="hgroup">
      <button className="crumb" onClick={() => go('/')}>{me?.workspace.name ?? 'Home'}</button><span className="slash">/</span>
      <span className="htitle">{title}</span>
      <div className="spacer" />
      <ModePill />
    </div>
  );
}

function HomeHeader() {
  const me = useStore(s => s.me);
  return (
    <div className="hgroup hg-home">
      <span className="htitle">{me?.workspace.name ?? 'Home'}</span>
      <div className="spacer" />
      <ModePill />
    </div>
  );
}

function EditorHeader() {
  const wf = useStore(s => s.wf);
  const conns = useStore(s => s.connections);
  const saveState = useStore(s => s.saveState);
  const run = useStore(s => s.run);
  const starting = useStore(s => s.starting);
  const menuOpen = useStore(s => s.menuOpen);
  const me = useStore(s => s.me);
  const editor = !!me && can('editor');
  const advanced = useStore(s => s.advanced);
  const issueIdx = useRef(0);
  if (!wf) return <div className="hgroup hg-editor"><button className="crumb" onClick={() => showHome()}>Home</button><span className="slash">/</span><span className="muted">Loading…</span></div>;
  const si = advanced ? statusInfoAdvanced(wf) : statusInfo(wf);
  const issues = workflowIssues(wf.doc, conns);
  const pubText = advanced
    ? (wf.status === 'draft' ? 'Publish' : wf.changed ? 'Publish changes' : wf.status === 'paused' ? 'Resume' : '✓ Published')
    : (wf.status === 'draft' ? 'Turn on' : wf.changed ? 'Turn on changes' : wf.status === 'paused' ? 'Turn back on' : '✓ On');
  const cycle = () => {
    const it = issues[issueIdx.current++ % issues.length];
    if (!it) return;
    const n = it.nodeId ? wf.doc.nodes.find(x => x.id === it.nodeId) : undefined;
    if (n) select({ node: n.id });
    toast(n ? `${STEPS[n.type]?.label ?? n.type}: ${it.text}.` : it.text + '.');
  };
  const item = (label: string, fn: () => void, kbd?: string, danger?: boolean) => (
    <button role="menuitem" className={danger ? 'danger' : undefined} onClick={() => { setMenu(false); fn(); }}>{label}{kbd && <kbd>{kbd}</kbd>}</button>
  );
  return (
    <div className="hgroup hg-editor">
      <button className="crumb" onClick={() => showHome()}>Home</button><span className="slash">/</span>
      <input className="wfname" aria-label="Workflow name" value={wf.name} onChange={e => setName(e.target.value)} />
      <span className={'pill status ' + si.cls}>{si.text}</span>
      <span className="saved" aria-live="polite">{saveState === 'saving' ? 'Saving…' : saveState === 'error' ? 'Not saved' : 'Saved'}</span>
      {issues.length > 0 && <button className="issues" onClick={cycle} title="Jump to each one in turn">⚠ {issues.length} to finish</button>}
      {!editor && <span className="pill" title="Your role in this workspace is viewer">View only</span>}
      <div className="spacer" />
      <AdvancedSwitch />
      {!advanced ? <>
        <button className="btn" onClick={() => openModal('tryit')} disabled={!editor}>▶ Try it</button>
        {wf.status === 'live' && !wf.changed
          ? <button className="switch on big" role="switch" aria-checked="true" disabled={!editor} onClick={togglePause}><i aria-hidden="true" /><span>On</span></button>
          : wf.status === 'paused' && !wf.changed
            ? <button className="switch big" role="switch" aria-checked="false" disabled={!editor} onClick={togglePause}><i aria-hidden="true" /><span>Off</span></button>
            : <button className="btn primary" onClick={onPublishClick} disabled={!editor}>{pubText}</button>}
      </> : <>
      <ModePill />
      {editor && <button className="btn ai" onClick={() => openModal('build')} title="Describe changes and let AI redraft this workflow">✦ Build with AI</button>}
      <button className="btn" onClick={() => void runTest()} disabled={!editor || starting || runActive(run)}>▶ Run test</button>
      <button className="btn primary" onClick={onPublishClick} disabled={!editor}>{pubText}</button>
      </>}
      <div className="menuwrap">
        <button className="btn icon" title="More" aria-label="More actions" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenu(!menuOpen)}>⋯</button>
        {menuOpen && (
          <div className="menu" role="menu">
            {advanced && item('Tidy up layout', tidy, '⇧T')}
            {item('Undo', undo, '⌘Z')}
            {item('Redo', redo, '⇧⌘Z')}
            <hr />
            {item('Earlier versions', () => openModal('versions'))}
            {advanced && item('Export JSON', () => openModal('export'))}
            {item('Make a copy', () => void duplicateWorkflow(wf.id))}
            {wf.status !== 'draft' && item(advanced ? (wf.status === 'paused' ? 'Resume' : 'Pause') : (wf.status === 'paused' ? 'Turn on' : 'Turn off'), togglePause)}
            {item('Describe changes to AI', () => openModal('build'))}
            {advanced && item('Keyboard shortcuts', () => openModal('shortcuts'), '?')}
            <hr />
            {editor && item('Delete workflow', () => void deleteWorkflow(wf.id), undefined, true)}
          </div>
        )}
      </div>
    </div>
  );
}

/** The Easy mode switch: plain steps instead of the canvas. Remembered per person. */
function AdvancedSwitch() {
  const easy = !useStore(s => s.advanced);
  return (
    <label className="advsw" title="Easy mode: your workflow as plain steps, with the technical settings hidden">
      <input type="checkbox" role="switch" checked={easy} onChange={e => setAdvanced(!e.target.checked)} /><span>Easy mode</span>
    </label>
  );
}

export function Toast() {
  const t = useStore(s => s.toast);
  const last = useRef(t);
  if (t) last.current = t;
  const shown = last.current;
  return (
    <div className={'toast' + (t ? ' on' : '') + (t?.action ? ' act' : '')} role="status" aria-live="polite">
      {shown?.msg}
      {t?.action && <button className="tbtn" onClick={() => { const fn = t.action!.fn; dismissToast(); fn(); }}>{t.action.label}</button>}
    </div>
  );
}
