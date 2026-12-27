import { useEffect } from 'react';
import { getState, useStore } from './state/store';
import {
  boot, closePicker, copyNodes, deleteSelected, duplicateSelected, escape, fitView, openCommand, openModal, pasteNodes, redo, runTest, setMenu, tidy, undo,
} from './state/actions';
import { isTyping } from './lib/util';
import { Banner, Header, Rail, Toast } from './components/Shell';
import { Home } from './components/Home';
import { Editor } from './components/Editor';
import { Picker } from './components/Picker';
import { ContextMenu } from './components/ContextMenu';
import { Modals } from './components/Modals';
import { SEARCH_ID } from './components/Palette';
import { AuthScreens } from './components/Auth';
import { SettingsPage } from './components/Settings';
import { RunsPage } from './components/Runs';
import { TablesPage } from './components/Tables';
import { AiPage } from './components/AiPage';
import { ActivityPage, ApprovalsPage } from './components/Activity';
import { Onboarding } from './components/Onboarding';
import { Wordmark } from './components/Shell';

function onKey(e: KeyboardEvent): void {
  const s = getState();
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (s.auth || !s.me) return;
  if (mod && k === 'k') { e.preventDefault(); if (s.picker) closePicker(); else openCommand(); return; }
  if (s.ctxMenu) { if (e.key === 'Escape') { e.preventDefault(); escape(); } return; } // the menu handles its own keys
  if (s.picker) return; // the picker handles its own keys
  if (e.key === 'Escape') { escape(); return; }
  if (s.modal || s.consent) return;
  const editing = s.view === 'editor' && !!s.wf;
  const canvas = editing && s.advanced;
  if (mod && e.key === 'Enter') { if (editing) { e.preventDefault(); void runTest(); } return; }
  if (isTyping()) return;
  if (e.key === '?' ) { openModal('shortcuts'); return; }
  if (!editing) return;
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (!canvas) return;
  if (mod && k === 'c') { if (s.sel && 'node' in s.sel && !window.getSelection()?.toString()) { e.preventDefault(); copyNodes([s.sel.node]); } return; }
  if (mod && k === 'v') { e.preventDefault(); pasteNodes(); return; }
  if (mod && k === 'd') { if (s.sel && 'node' in s.sel) { e.preventDefault(); duplicateSelected(); } return; }
  if (mod || e.altKey) return;
  if (e.key === 'Delete' || e.key === 'Backspace') { if (s.sel) { e.preventDefault(); deleteSelected(); } return; }
  if (e.key === '/') { e.preventDefault(); document.getElementById(SEARCH_ID)?.focus(); return; }
  if (e.shiftKey && e.key === 'T') { tidy(); return; }
  if (e.shiftKey && (e.key === '!' || e.code === 'Digit1')) { fitView(); }
}

function onMouseDown(e: MouseEvent): void {
  if (getState().menuOpen && !(e.target as HTMLElement).closest('.menuwrap')) setMenu(false);
}

/** Set at build time (e.g. "Staging"); empty in production. */
const ENV_LABEL = ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_ENV_LABEL ?? '').trim();

export function App() {
  const view = useStore(s => s.view);
  const auth = useStore(s => s.auth);
  const me = useStore(s => s.me);
  const checked = useStore(s => s.authChecked);
  useEffect(() => {
    void boot();
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onMouseDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onMouseDown); };
  }, []);
  if (auth) return <><AuthScreens /><Toast /></>;
  if (!checked || !me) {
    return <div className="splash"><Wordmark size={44} /><span className="muted">Loading…</span><Toast /></div>;
  }
  if (view === 'welcome') return <><Onboarding /><Modals /><Toast /></>;
  const pages: Partial<Record<typeof view, JSX.Element>> = { home: <Home />, editor: <Editor />, runs: <RunsPage />, tables: <TablesPage />, ai: <AiPage />, activity: <ActivityPage />, approvals: <ApprovalsPage /> };
  const page = pages[view] ?? <SettingsPage />;
  return (
    <>
      <div className="shell">
        <Rail />
        <div className="app">
          {/* One grid row (the layout is banner / header / page), so the staging bar sits above the banners. */}
          <div>
            {ENV_LABEL && <div className="envbar" role="note">{ENV_LABEL}: test environment. Data here may be wiped.</div>}
            <Banner />
          </div>
          <Header />
          {page}
        </div>
      </div>
      <Modals />
      <Picker />
      <ContextMenu />
      <Toast />
    </>
  );
}
