/** Everything that changes state: data loading, navigation, editing, saving, undo, runs, connections and UI. */
import { setUpTrigger, setupApp } from '../lib/triggerSetup';
import {
  CATS, CONNECTORS, DEFERRED_SCOPES, NODE_H, NODE_W, STEPS, TEMPLATES,
  canDo, defaults, portsOf, reachable, runIssues, stepColor, triggerSummary, uniqueKey,
  type AiAccess, type FlowNode, type Me, type Role, type Workflow, type WorkflowDoc,
} from '@estraflow/core';
import { api, ApiError, isMissing, setApiHooks, type BuildResult, type ConnectionInfo, type RunWithSteps, type SettingsPatch } from '../api';
import { authClient } from '../lib/auth';
import { rid } from '../lib/util';
import { autoConn, runActive } from './derive';
import { getState, setState, type AuthView, type ConsentState, type MenuItem, type ModalName, type PickerItem, type PickerState, type Sel, type State, type View } from './store';

/* ------------------------------------------------------------------ UI */

let toastSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string, ms = 2600, action?: { label: string; fn: () => void }): void {
  const id = ++toastSeq;
  setState({ toast: { id, msg, ms, action } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (getState().toast?.id === id) setState({ toast: null }); }, action ? Math.max(ms, 5000) : ms);
}
export function dismissToast(): void { clearTimeout(toastTimer); setState({ toast: null }); }

export const UNREACHABLE_MSG = "Can't reach the EstraFlow API. Check that it is running, then try again.";
export function errMsg(e: unknown): string {
  if (e instanceof ApiError) return e.unreachable ? UNREACHABLE_MSG : e.message;
  return e instanceof Error ? e.message : String(e);
}

export function openModal(modal: ModalName): void { setState({ modal, menuOpen: false, picker: null, railMenu: null }); }
export function closeModal(): void { setState({ modal: null }); }
export function setMenu(open: boolean): void { setState({ menuOpen: open }); }
export function openPicker(p: PickerState): void { setState({ picker: p, menuOpen: false }); }
export function closePicker(): void { setState({ picker: null }); }

export function toggleTheme(): void {
  const theme = getState().theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('estraflow.theme', theme); } catch { /* private mode */ }
  setState({ theme });
}

/** Escape: close whatever is open, then deselect. */
export function escape(): void {
  const s = getState();
  if (s.consent) return setState({ consent: null });
  if (s.modal) return setState({ modal: null });
  if (s.ctxMenu) return setState({ ctxMenu: null });
  if (s.menuOpen || s.picker || s.railMenu) return setState({ menuOpen: false, picker: null, railMenu: null });
  if (s.sel) setState({ sel: null });
}

/* ------------------------------------------------- canvas bridge (set by Canvas) */

export interface FlowApi {
  fit(): void;
  zoomIn(): void;
  zoomOut(): void;
  /** Centre of the visible canvas, in flow coordinates. */
  center(): { x: number; y: number };
  setViewport(v: { x: number; y: number; zoom: number }): void;
  height(): number;
}
export const flowApi: { current: FlowApi | null } = { current: null };
export const fitView = (): void => flowApi.current?.fit();

/* ---------------------------------------------------------- boot + health */

let healthTimer: ReturnType<typeof setInterval> | undefined;
let bootStarted = false;
export async function boot(): Promise<void> {
  if (bootStarted) return; // StrictMode runs effects twice in development
  bootStarted = true;
  setApiHooks({
    reachability: ok => {
      const prev = getState().reachable;
      if (prev === ok) return;
      setState({ reachable: ok });
      if (ok && prev === false && getState().me) void loadAll();
    },
    unauthorized: onUnauthorized,
    planLimit: msg => setState({ planNotice: msg }),
  });
  window.addEventListener('hashchange', onHash);
  window.addEventListener('pagehide', flushPendingDeletes);
  window.addEventListener('message', onWindowMessage);
  await checkHealth();
  let me: Me | null = null;
  try { me = await api.me(true); } catch { me = null; }
  setState({ me, authChecked: true });
  if (me) { loadPrefs(me); await loadAll(); }
  setState({ booted: true });
  if (me && needsOnboarding() && !/^#\/(w|welcome|settings|connections)/.test(location.hash)) { go('/welcome', true); }
  onHash();
  startApprovalsPoll();
  clearInterval(healthTimer);
  healthTimer = setInterval(() => { if (getState().reachable === false) void checkHealth(); }, 5000);
}

export async function checkHealth(): Promise<void> {
  try { await api.health(); setState({ reachable: true }); }
  catch (e) { setState({ reachable: !(e instanceof ApiError && e.unreachable) }); }
}

export async function loadAll(): Promise<void> {
  const [w, c, s, t, o] = await Promise.allSettled([api.listWorkflows(), api.listConnections(), api.getSettings(), api.templates(), api.oauthApps()]);
  setState(st => ({
    workflows: w.status === 'fulfilled' ? w.value : st.workflows,
    connections: c.status === 'fulfilled' ? c.value : st.connections,
    settings: s.status === 'fulfilled' ? s.value : st.settings,
    templates: t.status === 'fulfilled' && t.value.length ? t.value : TEMPLATES,
    oauthApps: o.status === 'fulfilled' && Array.isArray(o.value) ? o.value : null,
  }));
}

export async function refreshWorkflows(): Promise<void> {
  try { const workflows = await api.listWorkflows(); setState({ workflows }); } catch { /* banner covers it */ }
}
export async function refreshConnections(): Promise<ConnectionInfo[]> {
  try { const connections = await api.listConnections(); setState({ connections }); return connections; } catch { return getState().connections; }
}

/* ------------------------------------------------------------- accounts */

/** The role of the signed-in member in the current workspace. */
export const myRole = (s: State = getState()): Role => s.me?.role ?? 'viewer';
export const can = (need: Role, s: State = getState()): boolean => !!s.me && canDo(s.me.role, need);
let viewerToastAt = 0;
/** Editors and up can change workflows. Viewers get a gentle note instead. */
function guardEdit(): boolean {
  if (can('editor')) return true;
  if (Date.now() - viewerToastAt > 4000) { viewerToastAt = Date.now(); toast('You have view access in this workspace, so changes are not saved. Ask an admin for the editor role.', 4200); }
  return false;
}

/** Everything that belongs to one workspace, cleared when the workspace or the user changes. */
function clearWorkspaceState(): void {
  stopPolling();
  dirty = false;
  clearTimeout(saveTimer);
  try { localStorage.removeItem('estraflow.current'); } catch { /* ignore */ }
  setState({
    workflows: [], connections: [], settings: null, oauthApps: null, wf: null, run: null, runs: [], sel: null, selStep: null,
    modal: null, consent: null, picker: null, menuOpen: false, railMenu: null, planNotice: null, tableId: null, booted: false, approvals: null,
  });
}

let handling401 = false;
function onUnauthorized(): void {
  const s = getState();
  if (s.auth || handling401) return;
  handling401 = true;
  clearWorkspaceState();
  setState({ me: null });
  const next = location.hash && !/^#\/?$/.test(location.hash) ? location.hash.slice(1) : '';
  go('/login' + (next ? '?next=' + encodeURIComponent(next) : ''), true);
  toast('Please log in to continue.');
  handling401 = false;
}

/** After any successful sign-in: load the member, their workspace data, then go where they were heading. */
export async function afterSignIn(next?: string): Promise<boolean> {
  try {
    const me = await api.me(true);
    setState({ me, authChecked: true });
    loadPrefs(me);
    await loadAll();
    setState({ booted: true });
    startApprovalsPoll();
    if (needsOnboarding() && (!next || next === '/')) { go('/welcome', true); return true; }
    goNext(next);
    return true;
  } catch (e) {
    toast(errMsg(e));
    return false;
  }
}

export async function signOut(): Promise<void> {
  setState({ railMenu: null });
  await flushSave();
  try { await authClient.signOut(); } catch { /* the session may already be gone */ }
  clearWorkspaceState();
  setState({ me: null });
  go('/login', true);
  toast('Signed out.');
}

export async function refreshMe(): Promise<void> {
  try { setState({ me: await api.me() }); } catch { /* 401 handled globally */ }
}

export async function switchWorkspace(id: string): Promise<void> {
  setState({ railMenu: null });
  if (getState().me?.workspace.id === id) return;
  await flushSave();
  try {
    const me = await api.switchWorkspace(id);
    clearWorkspaceState();
    setState({ me });
    await loadAll();
    setState({ booted: true });
    go('/', true);
    toast(`Switched to ${me.workspace.name}.`);
  } catch (e) { toast(errMsg(e)); }
}

export async function createWorkspace(name: string): Promise<boolean> {
  await flushSave();
  try {
    const me = await api.createWorkspace(name);
    clearWorkspaceState();
    setState({ me });
    await loadAll();
    setState({ booted: true });
    go('/', true);
    toast(`Created ${me.workspace.name}. You are its owner.`);
    return true;
  } catch (e) { toast(errMsg(e)); return false; }
}

/* ------------------------------------------------------------ navigation */

/**
 * Where to go after sign-in. `next` is a hash path ("/w/abc") or an absolute URL on this origin
 * (the MCP OAuth consent page sends people here with ?next=<absolute URL>). Other origins are ignored.
 */
export function resolveNext(next?: string): { hash?: string; href?: string } {
  if (!next) return { hash: '/' };
  if (next.startsWith('/') && !next.startsWith('//')) return { hash: next };
  try {
    const u = new URL(next);
    if (u.origin !== location.origin) return { hash: '/' };
    if ((u.pathname === '/' || u.pathname === '') && u.hash.startsWith('#/')) return { hash: u.hash.slice(1) };
    return { href: u.href };
  } catch { return { hash: '/' }; }
}
export function goNext(next?: string): void {
  const r = resolveNext(next);
  if (r.href) { location.href = r.href; return; }
  go(r.hash ?? '/', true);
}

const AUTH_VIEWS: AuthView[] = ['login', 'signup', 'forgot', 'reset', 'invite', 'verify'];
const PAGE_VIEWS: View[] = ['runs', 'tables', 'ai', 'settings', 'activity', 'approvals', 'welcome'];
const ROUTE_MODALS: ModalName[] = ['connections', 'templates'];

export function parseHash(hash = location.hash): { path: string[]; query: Record<string, string> } {
  const h = hash.replace(/^#\/?/, '');
  const qi = h.indexOf('?');
  const p = qi >= 0 ? h.slice(0, qi) : h;
  const q = qi >= 0 ? h.slice(qi + 1) : '';
  const path = p.split('/').filter(Boolean).map(x => { try { return decodeURIComponent(x); } catch { return x; } });
  return { path, query: Object.fromEntries(new URLSearchParams(q)) };
}

/** Navigate to a hash route ("/runs", "/w/abc", "/settings/members"). */
export function go(path: string, replace = false): void {
  const h = '#' + (path.startsWith('/') ? path : '/' + path);
  if (location.hash !== h) {
    if (replace) history.replaceState(null, '', h); else history.pushState(null, '', h);
  }
  onHash();
}

function onHash(): void {
  const { path, query } = parseHash();
  const s = getState();
  const head = path[0] ?? '';
  if (AUTH_VIEWS.includes(head as AuthView)) {
    const params: Record<string, string> = { ...query };
    if (head === 'invite' && path[1]) params.token = path[1];
    // Better Auth puts ?token= / ?error= before the hash when it redirects back here.
    const search = new URLSearchParams(location.search);
    for (const k of ['token', 'error']) if (!params[k] && search.get(k)) params[k] = search.get(k)!;
    if (s.me && (head === 'login' || head === 'signup')) { goNext(params.next); return; }
    setState({ auth: { view: head as AuthView, params }, modal: null, consent: null, picker: null, railMenu: null });
    return;
  }
  if (!s.authChecked) return;
  if (!s.me) {
    const next = path.length ? '/' + path.join('/') + (Object.keys(query).length ? '?' + new URLSearchParams(query).toString() : '') : '';
    go('/login' + (next ? '?next=' + encodeURIComponent(next) : ''), true);
    return;
  }
  // A sign-in link (magic link, verification) can land here with ?error= in the real query string.
  if (location.search) history.replaceState(null, '', location.pathname + location.hash);
  setState({ auth: null, routeQuery: query, railMenu: null, ctxMenu: null });
  // Modals opened by a route (#/connections, #/templates) close when the route moves to a page that doesn't own them.
  const routeModal: Partial<Record<string, ModalName>> = { connections: 'connections', templates: 'templates' };
  if (s.modal && ROUTE_MODALS.includes(s.modal) && routeModal[head] !== s.modal) setState({ modal: null, consent: null });
  if (head === 'w' && path[1]) {
    const id = path[1];
    if (s.wf?.id !== id) void openWorkflow(id, undefined, query.run).then(() => { if (query.publish && getState().wf?.id === id) onPublishClick(); });
    else {
      if (query.publish) onPublishClick();
      if (s.view !== 'editor') setState({ view: 'editor' });
      if (query.run && s.run?.id !== query.run) { void selectHistoryRun(query.run); setState({ runPanelOpen: true }); }
    }
    return;
  }
  if (s.view === 'editor') void flushSave();
  if (PAGE_VIEWS.includes(head as View)) {
    const patch: Partial<State> = { view: head as View, menuOpen: false, picker: null };
    if (head === 'settings') patch.settingsTab = path[1] || 'workspace';
    if (head === 'tables') patch.tableId = path[1] ?? null;
    setState(patch);
    return;
  }
  if (head === 'connections') {
    if (s.view === 'editor' && !s.wf) setState({ view: 'home' });
    setState({ modal: 'connections' });
    if (query.connect && CONNECTORS[query.connect]) openConsent(query.connect, { returnToAi: query.return === 'ai', noAutoStart: true });
    return;
  }
  if (head === 'templates') { setState({ modal: 'templates' }); return; }
  if (s.view !== 'home') { setState({ view: 'home', menuOpen: false, picker: null }); void refreshWorkflows(); }
}
function pushHash(h: string): void { if (location.hash !== h) history.pushState(null, '', h); }

export function showHome(push = true): void {
  void flushSave();
  setState({ view: 'home', menuOpen: false, picker: null });
  if (push) pushHash('#/');
  void refreshWorkflows();
}

export function showEditor(): void {
  const s = getState();
  if (s.wf) { setState({ view: 'editor' }); pushHash('#/w/' + encodeURIComponent(s.wf.id)); return; }
  let last: string | null = null;
  try { last = localStorage.getItem('estraflow.current'); } catch { /* ignore */ }
  const list = visibleWorkflows();
  const id = (last && list.some(w => w.id === last) ? last : list[0]?.id) ?? null;
  if (id) void openWorkflow(id); else toast('Create an automation first.');
}

export function visibleWorkflows(s: State = getState()): Workflow[] {
  return s.workflows.filter(w => !s.pendingDeletes.includes(w.id));
}

export async function openWorkflow(id: string, fresh?: Workflow, runId?: string): Promise<void> {
  const s = getState();
  if (s.wf && s.wf.id !== id) await flushSave();
  stopPolling();
  setState({ picker: null, menuOpen: false });
  let wf = fresh;
  if (!wf) {
    setState({ loadingWf: true, view: 'editor' });
    try { wf = await api.getWorkflow(id); }
    catch (e) {
      setState({ loadingWf: false });
      toast(e instanceof ApiError && e.status === 404 ? 'That automation no longer exists.' : errMsg(e));
      if (!getState().wf || getState().wf?.id === id) { setState({ wf: null }); showHome(); }
      return;
    }
  }
  setState({
    wf, view: 'editor', loadingWf: false, sel: null, run: null, runs: [], selStep: null, showStatuses: false,
    detailTab: 'summary', saveState: 'saved', runPanelOpen: !!runId, starting: false,
  });
  dirty = false;
  resetHistory();
  try { localStorage.setItem('estraflow.current', id); } catch { /* ignore */ }
  pushHash('#/w/' + encodeURIComponent(id));
  if (runId) { void selectHistoryRun(runId); void loadRuns(id, false); }
  else void loadRuns(id, true);
}

/* ---------------------------------------------------------- workflows CRUD */

function wireConnections(w: Workflow): { wf: Workflow; changed: boolean } {
  const conns = getState().connections;
  let changed = false;
  const nodes = w.doc.nodes.map(n => {
    if (!STEPS[n.type]?.conn || conns.some(c => c.id === n.config.connection)) return n;
    const id = autoConn(conns, n.type);
    if (!id) return n;
    changed = true;
    return { ...n, config: { ...n.config, connection: id } };
  });
  return { wf: changed ? { ...w, doc: { ...w.doc, nodes } } : w, changed };
}

export async function newWorkflow(templateId?: string): Promise<void> {
  closeModal();
  try {
    const created = await api.createWorkflow(templateId ? { templateId } : {});
    const { wf, changed } = wireConnections(created);
    setState(s => ({ workflows: [wf, ...s.workflows.filter(x => x.id !== wf.id)] }));
    await openWorkflow(wf.id, wf);
    if (changed) scheduleSave();
    toast(templateId ? `Added “${wf.name}”. Press Try it to see what it would do.` : 'New automation. Choose when it starts.');
  } catch (e) { toast(errMsg(e)); }
}

export async function duplicateWorkflow(id: string): Promise<void> {
  setState({ menuOpen: false });
  try {
    if (getState().wf?.id === id) await flushSave();
    const copy = await api.duplicateWorkflow(id);
    setState(s => ({ workflows: [copy, ...s.workflows.filter(x => x.id !== copy.id)] }));
    if (getState().view === 'editor') await openWorkflow(copy.id, copy);
    toast('Copied. The copy stays off until you turn it on.');
  } catch (e) { toast(errMsg(e)); }
}

const deleteTimers = new Map<string, ReturnType<typeof setTimeout>>();
async function reallyDelete(id: string): Promise<void> {
  deleteTimers.delete(id);
  try { await api.deleteWorkflow(id); }
  catch (e) { if (!(e instanceof ApiError && e.status === 404)) toast(errMsg(e)); }
  setState(s => ({ pendingDeletes: s.pendingDeletes.filter(x => x !== id), workflows: s.workflows.filter(w => w.id !== id) }));
}
function flushPendingDeletes(): void {
  for (const [id, t] of deleteTimers) {
    clearTimeout(t);
    try { void fetch(`/api/workflows/${encodeURIComponent(id)}`, { method: 'DELETE', keepalive: true }); } catch { /* ignore */ }
  }
  deleteTimers.clear();
}

/** Deletes after the Undo toast expires, so an accidental delete costs nothing. */
export async function deleteWorkflow(id: string): Promise<void> {
  setState({ menuOpen: false });
  const s = getState();
  const name = (s.wf?.id === id ? s.wf.name : s.workflows.find(w => w.id === id)?.name) ?? 'automation';
  if (s.wf?.id === id) {
    await flushSave();
    stopPolling();
    setState({ wf: null, run: null, runs: [], sel: null });
    try { localStorage.removeItem('estraflow.current'); } catch { /* ignore */ }
  }
  setState(st => ({ pendingDeletes: [...st.pendingDeletes, id] }));
  showHome();
  deleteTimers.set(id, setTimeout(() => void reallyDelete(id), 6000));
  toast(`Deleted “${name}”.`, 6000, {
    label: 'Undo', fn: () => {
      clearTimeout(deleteTimers.get(id));
      deleteTimers.delete(id);
      setState(st => ({ pendingDeletes: st.pendingDeletes.filter(x => x !== id) }));
      void openWorkflow(id);
    },
  });
}

/** Copy server-owned fields (status, versions, lastRun) without touching the locally edited doc. */
function mergeMeta(res: Workflow): void {
  setState(s => {
    const lastRun = res.lastRun !== undefined ? res.lastRun : s.wf?.lastRun;
    const meta = { status: res.status, version: res.version, liveVersion: res.liveVersion, changed: res.changed, updatedAt: res.updatedAt, lastRun };
    const listed = s.workflows.some(w => w.id === res.id);
    return {
      wf: s.wf && s.wf.id === res.id ? { ...s.wf, ...meta } : s.wf,
      workflows: listed ? s.workflows.map(w => (w.id === res.id ? { ...res, lastRun } : w)) : [res, ...s.workflows],
    };
  });
}

function issueToast(nodeId: string | null, text: string): void {
  const wf = getState().wf;
  const n = nodeId ? wf?.doc.nodes.find(x => x.id === nodeId) : undefined;
  if (n) setState({ sel: { node: n.id } });
  toast(n ? `${STEPS[n.type]?.label ?? n.type}: ${text}` : text, 4500);
}
function handleApiError(e: unknown): void {
  if (e instanceof ApiError && e.issues.length) { closeModal(); issueToast(e.issues[0].nodeId, e.issues[0].text); }
  else toast(errMsg(e), 4500);
}

export function onPublishClick(): void {
  const wf = getState().wf;
  if (!wf) return;
  if (wf.status === 'live' && !wf.changed) return toast('This automation is on. Use the switch to turn it off.');
  if (wf.status === 'paused' && !wf.changed) { void setPaused(false); return; }
  openModal(getState().advanced ? 'publish' : 'turnon');
}

export async function publish(keepOpen = false): Promise<boolean> {
  const wf = getState().wf;
  if (!wf) return false;
  if (!(await flushSave())) return false;
  try {
    const res = await api.publish(wf.id);
    mergeMeta(res);
    if (!keepOpen) { closeModal(); toast(`It's on. EstraFlow now runs it: ${triggerSummary(res.doc ?? wf.doc)}.`, 5200); }
    void connectTriggerApp(wf.id, res.doc ?? wf.doc);
    return true;
  } catch (e) { handleApiError(e); return false; }
}

/** Tell the trigger's app (Shopify, Telegram, Trello…) where to send events; show only what the person must still do. */
export async function connectTriggerApp(workflowId: string, doc: WorkflowDoc): Promise<void> {
  if (!setupApp(doc)) return;
  // Demo accounts have nothing to connect: their events are simulated.
  const t = doc.nodes.find(n => STEPS[n.type]?.trigger);
  const conn = getState().connections.find(c => c.id === t?.config.connection);
  if (!conn?.real) return;
  const r = await setUpTrigger(workflowId, doc).catch(() => null);
  if (!r) return;
  setState({ triggerSetup: { workflowId, ...r } });
  if (r.done && !r.warning) toast(r.steps[0] ?? 'Connected: the app now starts this automation.', 5200);
}

export async function setPaused(paused: boolean): Promise<void> {
  setState({ menuOpen: false });
  const wf = getState().wf;
  if (!wf || wf.status === 'draft') return;
  try {
    const res = paused ? await api.pause(wf.id) : await api.resume(wf.id);
    mergeMeta(res);
    toast(paused ? 'Turned off. Nothing runs until you turn it back on.' : 'Turned back on.');
  } catch (e) { toast(errMsg(e)); }
}
export function togglePause(): void { const wf = getState().wf; if (wf) void setPaused(wf.status !== 'paused'); }

/* -------------------------------------------------------------- saving */

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let dirty = false;
let inflight: Promise<void> | null = null;

export function scheduleSave(): void {
  dirty = true;
  setState({ saveState: 'saving' });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushSave(), 500);
}

/** Save now if there are unsaved changes. Resolves true when everything is saved. */
export async function flushSave(): Promise<boolean> {
  clearTimeout(saveTimer);
  snapshot();
  if (inflight) await inflight;
  if (!dirty) return true;
  const wf = getState().wf;
  if (!wf) { dirty = false; return true; }
  dirty = false;
  let ok = true;
  const p = api.updateWorkflow(wf.id, { name: wf.name, description: wf.description, doc: wf.doc, ai: wf.ai })
    .then(res => { mergeMeta(res); if (!dirty) setState({ saveState: 'saved' }); })
    .catch(e => {
      ok = false;
      if (getState().wf?.id === wf.id) { dirty = true; setState({ saveState: 'error' }); }
      toast(`Not saved: ${errMsg(e)}`, 4500);
    });
  inflight = p;
  await p;
  inflight = null;
  return ok;
}

export function setName(name: string): void {
  const wf = getState().wf; if (!wf || !guardEdit()) return;
  setState({ wf: { ...wf, name } }); scheduleSave();
}
export function setDescription(description: string): void {
  const wf = getState().wf; if (!wf || !guardEdit()) return;
  setState({ wf: { ...wf, description } }); scheduleSave();
}
export function setAi(patch: Partial<AiAccess>): void {
  const wf = getState().wf; if (!wf || !guardEdit()) return;
  setState({ wf: { ...wf, ai: { ...wf.ai, ...patch } } }); scheduleSave();
}

/* ---------------------------------------------------------- undo / redo */

let undoStack: string[] = [], redoStack: string[] = [], lastSnap: string | null = null;
function snapOf(wf: Workflow): string { return JSON.stringify({ doc: wf.doc, name: wf.name, description: wf.description }); }
function resetHistory(): void { undoStack = []; redoStack = []; const wf = getState().wf; lastSnap = wf ? snapOf(wf) : null; }
function snapshot(): void {
  const wf = getState().wf; if (!wf) return;
  const cur = snapOf(wf);
  if (cur === lastSnap) return;
  if (lastSnap !== null) { undoStack.push(lastSnap); if (undoStack.length > 100) undoStack.shift(); }
  redoStack = []; lastSnap = cur;
}
function applySnap(sn: string): void {
  const wf = getState().wf; if (!wf) return;
  const o = JSON.parse(sn) as { doc: WorkflowDoc; name: string; description: string };
  let sel = getState().sel;
  if (sel && 'node' in sel && !o.doc.nodes.some(n => n.id === (sel as { node: string }).node)) sel = null;
  if (sel && 'edge' in sel && !o.doc.edges.some(e => e.id === (sel as { edge: string }).edge)) sel = null;
  setState({ wf: { ...wf, ...o }, sel });
  dirty = true; setState({ saveState: 'saving' });
  clearTimeout(saveTimer); saveTimer = setTimeout(() => void flushSave(), 500);
}
export function undo(): void {
  if (!getState().wf) return;
  snapshot();
  if (!undoStack.length || lastSnap === null) return toast('Nothing to undo.');
  redoStack.push(lastSnap); lastSnap = undoStack.pop()!; applySnap(lastSnap); toast('Undone.');
}
export function redo(): void {
  if (!getState().wf) return;
  snapshot();
  if (!redoStack.length || lastSnap === null) return toast('Nothing to redo.');
  undoStack.push(lastSnap); lastSnap = redoStack.pop()!; applySnap(lastSnap); toast('Redone.');
}

/* -------------------------------------------------------------- editing */

const ABORT = Symbol('abort');
/** Apply a change to a copy of the doc, then save (debounced). Return ABORT to cancel. */
function mutateDoc<R>(fn: (doc: WorkflowDoc) => R | typeof ABORT): R | undefined {
  const wf = getState().wf;
  if (!wf || !guardEdit()) return undefined;
  const doc = structuredClone(wf.doc);
  const r = fn(doc);
  if (r === ABORT) return undefined;
  setState({ wf: { ...wf, doc } });
  scheduleSave();
  return r;
}

export function select(sel: Sel): void { setState({ sel }); }
const getNode = (id: string): FlowNode | undefined => getState().wf?.doc.nodes.find(n => n.id === id);
/** The first output port of a node that has no connection yet (or its first port). */
function firstFreePort(doc: WorkflowDoc, n: FlowNode): string {
  const ports = portsOf(n.type, n.config);
  return ports.find(pt => !doc.edges.some(e => e.from === n.id && e.port === pt)) ?? ports[0] ?? 'out';
}
const snap10 = (v: number): number => Math.round(v / 10) * 10;

function makeNode(doc: WorkflowDoc, type: string, x: number, y: number): FlowNode | null {
  const T = STEPS[type];
  if (!T) return null;
  if (T.trigger && doc.nodes.some(n => STEPS[n.type]?.trigger)) { toast('A workflow has one trigger. Delete the current one first.'); return null; }
  const config = { ...defaults(type) };
  if (T.conn) config.connection = autoConn(getState().connections, type);
  if ('tz' in config && profileNow().timezone) config.tz = profileNow().timezone!;
  const n: FlowNode = { id: rid('n'), type, key: uniqueKey(doc, T.key), x: snap10(x), y: snap10(y), config };
  doc.nodes.push(n);
  return n;
}

export function addNodeAt(type: string, x: number, y: number): void {
  const n = mutateDoc(doc => makeNode(doc, type, x, y) ?? ABORT);
  if (n) select({ node: n.id });
}

/** Palette click / command palette: add after the selected step, or in the middle of the view. */
export function addNodeNear(type: string): void {
  const s = getState(); const wf = s.wf; if (!wf) return;
  const from = s.sel && 'node' in s.sel ? getNode(s.sel.node) : undefined;
  let x: number, y: number;
  if (from) {
    x = from.x + 290; y = from.y;
    while (wf.doc.nodes.some(n => Math.abs(n.x - x) < 40 && Math.abs(n.y - y) < 40)) y += 100;
  } else {
    const c = flowApi.current?.center() ?? { x: 300, y: 220 };
    x = c.x - NODE_W / 2; y = c.y - NODE_H / 2;
  }
  const n = mutateDoc(doc => {
    const created = makeNode(doc, type, x, y);
    if (!created) return ABORT;
    if (from && !STEPS[type].trigger) doc.edges.push({ id: rid('e'), from: from.id, to: created.id, port: firstFreePort(doc, from) });
    return created;
  });
  if (n) select({ node: n.id });
}

export function addAfter(fromId: string, port: string, type: string): void {
  const n = mutateDoc(doc => {
    const a = doc.nodes.find(x => x.id === fromId);
    if (!a) return ABORT;
    const ports = portsOf(a.type, a.config);
    const pi = Math.max(0, ports.indexOf(port));
    const x = a.x + 290; let y = a.y + (ports.length > 1 ? Math.round((pi - (ports.length - 1) / 2) * 110) : 0);
    while (doc.nodes.some(m => Math.abs(m.x - x) < 60 && Math.abs(m.y - y) < 60)) y += 100;
    const created = makeNode(doc, type, x, y);
    if (!created) return ABORT;
    doc.edges.push({ id: rid('e'), from: fromId, to: created.id, port });
    return created;
  });
  if (n) select({ node: n.id });
}

/** Insert a step on a connection and move everything downstream one column right. */
export function insertOnEdge(edgeId: string, type: string): void {
  const n = mutateDoc(doc => {
    const e = doc.edges.find(x => x.id === edgeId);
    const b = e && doc.nodes.find(x => x.id === e.to);
    if (!e || !b) return ABORT;
    if (STEPS[type]?.trigger) { toast('A trigger always comes first. Pick a step instead.'); return ABORT; }
    const bx = b.x, by = b.y;
    const down = new Set(reachable(doc, b.id));
    for (const m of doc.nodes) if (down.has(m.id)) m.x += 290;
    const created = makeNode(doc, type, bx, by);
    if (!created) return ABORT;
    const oldTo = e.to; e.to = created.id;
    doc.edges.push({ id: rid('e'), from: created.id, to: oldTo, port: portsOf(type, created.config)[0] ?? 'out' });
    return created;
  });
  if (n) select({ node: n.id });
}

export function canConnect(from: string, port: string, to: string): boolean {
  const wf = getState().wf; if (!wf || from === to) return false;
  const target = wf.doc.nodes.find(n => n.id === to);
  if (!target || STEPS[target.type]?.trigger) return false;
  return !wf.doc.edges.some(e => e.from === from && e.to === to && e.port === port);
}
export function connect(from: string, port: string, to: string): void {
  if (!canConnect(from, port, to)) return;
  mutateDoc(doc => { doc.edges.push({ id: rid('e'), from, to, port }); });
}

export function moveNodes(pos: { id: string; x: number; y: number }[]): void {
  const wf = getState().wf; if (!wf || !pos.length) return;
  if (!can('editor')) return;
  const m = new Map(pos.map(p => [p.id, p]));
  const nodes = wf.doc.nodes.map(n => { const p = m.get(n.id); return p ? { ...n, x: Math.round(p.x), y: Math.round(p.y) } : n; });
  setState({ wf: { ...wf, doc: { ...wf.doc, nodes } } });
  scheduleSave();
}

export function deleteSelected(): void {
  const s = getState(); if (!s.wf || !s.sel) return;
  const sel = s.sel;
  if ('node' in sel) mutateDoc(doc => { doc.nodes = doc.nodes.filter(n => n.id !== sel.node); doc.edges = doc.edges.filter(e => e.from !== sel.node && e.to !== sel.node); });
  else mutateDoc(doc => { doc.edges = doc.edges.filter(e => e.id !== sel.edge); });
  select(null);
  toast('Deleted.', 5000, { label: 'Undo', fn: undo });
}

export function duplicateSelected(): void {
  const s = getState(); if (!s.sel || !('node' in s.sel)) return;
  const src = getNode(s.sel.node); if (!src) return;
  const T = STEPS[src.type];
  if (T?.trigger) return toast('Only one trigger per workflow.');
  const n = mutateDoc(doc => {
    const c: FlowNode = { ...structuredClone(src), id: rid('n'), key: uniqueKey(doc, T?.key ?? src.key), x: src.x + 30, y: src.y + 90 };
    doc.nodes.push(c);
    return c;
  });
  if (n) select({ node: n.id });
}

export function setConfig(nodeId: string, k: string, v: string): void {
  const wf = getState().wf; if (!wf || !guardEdit()) return;
  const nodes = wf.doc.nodes.map(n => (n.id === nodeId ? { ...n, config: { ...n.config, [k]: v } } : n));
  setState({ wf: { ...wf, doc: { ...wf.doc, nodes } } });
  scheduleSave();
}

/** Rename a step's key and rewrite {{old…}} references in every step. Returns the key now in effect. */
export function renameKey(nodeId: string, raw: string): string {
  const n = getNode(nodeId); if (!n) return raw;
  const T = STEPS[n.type];
  const k = raw.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '') || T?.key || n.key;
  if (k === n.key) return k;
  if (getState().wf?.doc.nodes.some(x => x.key === k)) { toast('That name is taken.'); return n.key; }
  const old = n.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('\\{\\{\\s*' + old + '(?=[.\\[\\s}])', 'g');
  mutateDoc(doc => {
    for (const x of doc.nodes) {
      if (x.id === nodeId) x.key = k;
      for (const f of Object.keys(x.config)) if (typeof x.config[f] === 'string') x.config[f] = x.config[f].replace(re, '{{' + k);
    }
  });
  return k;
}

export function tidy(): void {
  const wf = getState().wf; if (!wf || !wf.doc.nodes.length) return;
  mutateDoc(doc => {
    const trig = doc.nodes.find(n => STEPS[n.type]?.trigger);
    const level: Record<string, number> = {};
    if (trig) {
      level[trig.id] = 0;
      const q = [trig.id]; let guard = 0;
      while (q.length && guard++ < 2000) {
        const id = q.shift()!;
        for (const e of doc.edges.filter(x => x.from === id)) {
          const l = level[id] + 1;
          if (l < doc.nodes.length && (level[e.to] === undefined || level[e.to] < l)) { level[e.to] = l; q.push(e.to); }
        }
      }
    }
    const cols: Record<number, FlowNode[]> = {};
    for (const n of doc.nodes) if (level[n.id] !== undefined) (cols[level[n.id]] ??= []).push(n);
    const portRank = (n: FlowNode): number => {
      const e = doc.edges.find(x => x.to === n.id); if (!e) return 1;
      const src = doc.nodes.find(m => m.id === e.from);
      const ports = src ? portsOf(src.type, src.config) : ['out'];
      if (ports.length < 2) return 1;
      const i = ports.indexOf(e.port); return i < 0 ? ports.length : i * (2 / (ports.length - 1));
    };
    for (const [l, list] of Object.entries(cols)) {
      list.sort((a, b) => portRank(a) - portRank(b) || a.y - b.y);
      list.forEach((n, i) => { n.x = 40 + Number(l) * 290; n.y = Math.round(220 + (i - (list.length - 1) / 2) * 120); });
    }
    doc.nodes.filter(n => level[n.id] === undefined).forEach((n, i) => { n.x = 40 + i * 290; n.y = 520; });
  });
  requestAnimationFrame(() => requestAnimationFrame(fitView));
  toast('Tidied up.');
}

/** Empty canvas: add the chosen trigger and put it on the left of the view. */
export function startWith(type: string): void {
  const n = mutateDoc(doc => makeNode(doc, type, 0, 200) ?? ABORT);
  if (!n) return;
  select({ node: n.id });
  const h = flowApi.current?.height() ?? 600;
  flowApi.current?.setViewport({ x: 80, y: h / 2 - NODE_H / 2 - 200, zoom: 1 });
  toast('Trigger added. Press + on it to add the next step.');
}

/* ----------------------------------------------------------------- runs */

let pollTimer: ReturnType<typeof setTimeout> | undefined;
let pollingRunId: string | null = null;
export function stopPolling(): void { clearTimeout(pollTimer); pollingRunId = null; }
function schedulePoll(runId: string, delay = 700): void {
  pollingRunId = runId;
  clearTimeout(pollTimer);
  pollTimer = setTimeout(() => void pollOnce(runId), delay);
}
async function pollOnce(runId: string): Promise<void> {
  if (pollingRunId !== runId) return;
  try {
    const r = await api.getRun(runId);
    if (pollingRunId !== runId) return;
    applyRun(r);
    if (runActive(r)) schedulePoll(runId);
    else { pollingRunId = null; onRunFinished(r); }
  } catch (e) {
    if (pollingRunId !== runId) return;
    if (e instanceof ApiError && e.unreachable) schedulePoll(runId, 2500);
    else { pollingRunId = null; toast(errMsg(e)); }
  }
}
function applyRun(r: RunWithSteps): void {
  setState(s => {
    if (!s.wf || s.wf.id !== r.workflowId) return {};
    const { steps: _steps, ...summary } = r;
    void _steps;
    const runs = s.runs.some(x => x.id === r.id) ? s.runs.map(x => (x.id === r.id ? summary : x)) : [summary, ...s.runs];
    return { run: s.run && s.run.id !== r.id && runActive(s.run) ? s.run : r, runs };
  });
}
function onRunFinished(r: RunWithSteps): void {
  const secs = ((r.ms ?? 0) / 1000).toFixed(1);
  toast(r.status === 'success' ? `Finished in ${secs}s` : r.status === 'failed' ? 'Something went wrong. See the red step.' : 'Stopped at “Wait for your OK”.');
  api.getWorkflow(r.workflowId).then(mergeMeta).catch(() => { /* ignore */ });
}

export async function loadRuns(wfId: string, loadLatest: boolean): Promise<void> {
  try {
    const runs = await api.listRuns(wfId);
    if (getState().wf?.id !== wfId) return;
    setState({ runs });
    if (!loadLatest || !runs[0] || getState().run) return;
    const r = await api.getRun(runs[0].id);
    if (getState().wf?.id !== wfId || getState().run) return;
    const active = runActive(r);
    setState({ run: r, showStatuses: active, runPanelOpen: active || getState().runPanelOpen });
    if (active) schedulePoll(r.id);
  } catch { /* no runs yet, or API down */ }
}

export async function runTest(): Promise<void> {
  const s = getState(); const wf = s.wf; if (!wf) return;
  if (s.view !== 'editor') showEditor();
  if (runActive(s.run) || s.starting) return toast('A test run is already in progress.');
  const blocking = runIssues(wf.doc, s.connections);
  if (blocking.length) {
    const f = blocking[0];
    const n = f.nodeId ? getNode(f.nodeId) : undefined;
    if (n) select({ node: n.id });
    return toast(`${blocking.length} thing${blocking.length > 1 ? 's' : ''} to fix first. ${n ? (STEPS[n.type]?.label ?? n.type) + ': ' : ''}${f.text}.`, 4500);
  }
  setState({ starting: true, runPanelOpen: true });
  if (!(await flushSave())) { setState({ starting: false }); return; }
  try {
    const run = await api.startRun(wf.id);
    const r: RunWithSteps = { ...run, steps: (run as Partial<RunWithSteps>).steps ?? [] };
    if (getState().wf?.id !== wf.id) return;
    setState(st => ({ run: r, selStep: null, starting: false, showStatuses: true, runs: [run, ...st.runs.filter(x => x.id !== run.id)] }));
    schedulePoll(r.id, 300);
  } catch (e) {
    setState({ starting: false });
    handleApiError(e);
  }
}

export async function selectHistoryRun(runId: string): Promise<void> {
  try {
    const r = await api.getRun(runId);
    setState({ run: r, selStep: null, showStatuses: true });
    if (runActive(r)) schedulePoll(r.id); else if (pollingRunId && pollingRunId !== r.id) stopPolling();
  } catch (e) { toast(errMsg(e)); }
}

export async function decide(approved: boolean): Promise<void> {
  const r = getState().run; if (!r) return;
  setState({ deciding: true });
  try { await api.decide(r.id, approved); schedulePoll(r.id, 150); }
  catch (e) { toast(errMsg(e)); }
  finally { setState({ deciding: false }); }
}

export async function cancelRun(): Promise<void> {
  const r = getState().run; if (!r || !runActive(r)) return;
  try {
    await api.cancelRun(r.id);
    toast('Run cancelled.');
    schedulePoll(r.id, 150);
  } catch (e) { toast(isMissing(e) ? 'Cancelling runs is not available yet.' : errMsg(e)); }
}

export function selectStep(i: number): void {
  const r = getState().run; const st = r?.steps?.[i];
  setState({ selStep: i });
  if (st && getNode(st.nodeId)) select({ node: st.nodeId });
}

/* ------------------------------------------------------------- versions */

/** Put a published version back into the draft. The current draft can be brought back with Undo. */
export async function restoreVersion(v: number): Promise<boolean> {
  const wf = getState().wf; if (!wf || !guardEdit()) return false;
  if (!(await flushSave())) return false;
  try {
    const res = await api.restoreVersion(wf.id, v);
    snapshot();
    const cur = getState().wf;
    if (!cur || cur.id !== res.id) return false;
    setState({ wf: { ...cur, ...res, doc: res.doc ?? cur.doc }, sel: null });
    snapshot();
    mergeMeta(res);
    toast(`Version ${v} is back in your draft. Publish to make it live.`, 4200, { label: 'Undo', fn: undo });
    return true;
  } catch (e) { toast(isMissing(e) ? 'Version history is not available yet.' : errMsg(e)); return false; }
}

/* ------------------------------------------------------------ AI build */

/** Ask the assistant to draft a workflow. In the editor it replaces the open draft (undoable); elsewhere it creates a new workflow. */
export async function buildWithAi(prompt: string, workflowId?: string): Promise<BuildResult | null> {
  if (!can('editor')) { toast('You need the editor role to build workflows.'); return null; }
  let res: BuildResult;
  try {
    if (workflowId) await flushSave();
    res = await api.assistantBuild(prompt, workflowId);
  } catch (e) {
    toast(isMissing(e) ? 'The AI builder is not available yet.' : errMsg(e), 4200);
    return null;
  }
  if (!res?.doc || !Array.isArray(res.doc.nodes)) { toast('The AI did not return a workflow. Try describing it in more detail.'); return null; }
  try {
    const cur = getState().wf;
    if (workflowId && cur?.id === workflowId) {
      snapshot();
      const doc = wireDoc(res.doc);
      setState({ wf: { ...cur, doc, name: res.name || cur.name, description: res.description || cur.description }, sel: null });
      scheduleSave();
      requestAnimationFrame(() => requestAnimationFrame(fitView));
      toast("The AI changed this automation. Press Undo to go back.", 5000, { label: 'Undo', fn: undo });
    } else {
      const created = await api.createWorkflow({ name: res.name || 'New workflow' });
      const saved = await api.updateWorkflow(created.id, { doc: wireDoc(res.doc), name: res.name || created.name, description: res.description || '' });
      setState(s => ({ workflows: [saved, ...s.workflows.filter(x => x.id !== saved.id)] }));
      await openWorkflow(saved.id, saved);
      requestAnimationFrame(() => requestAnimationFrame(fitView));
      toast(`Made “${saved.name}”. Check each step, then press Try it.`, 4500);
    }
    return res;
  } catch (e) { toast(errMsg(e)); return null; }
}
/** Give app steps the first active account for their app. */
function wireDoc(doc: WorkflowDoc): WorkflowDoc {
  const conns = getState().connections;
  return { ...doc, nodes: doc.nodes.map(n => (STEPS[n.type]?.conn && !conns.some(c => c.id === n.config?.connection) ? { ...n, config: { ...n.config, connection: autoConn(conns, n.type) } } : n)) };
}
/** Apps a build result says still need connecting, as connector ids. */
export function missingApps(res: BuildResult): string[] {
  const list = res.missingConnections ?? res.missing_connections ?? [];
  return [...new Set(list.map(m => (typeof m === 'string' ? m : m.app)).filter(Boolean))];
}

/* ----------------------------------------------------------- connections */

export function openConsent(app: string, opts: Omit<ConsentState, 'app'> = {}): void {
  if (!can('editor')) { toast('You need the editor role to connect apps.'); return; }
  setState({ consent: { app, ...opts }, railMenu: null });
  // Apps with real sign-in go straight to the app's own sign-in window, like "Connect Google" in Claude.
  if (!opts.noAutoStart && connectMode(app) === 'oauth') void startOAuth();
}

/** How an app connects right now: a real OAuth sign-in, a real API-key form, or the simulated sign-in. */
export function connectMode(app: string, oauthApps: State['oauthApps'] = getState().oauthApps): 'oauth' | 'token' | 'simulated' {
  const C = CONNECTORS[app];
  const info = oauthApps?.find(a => a.app === app);
  if (!C || !info || !info.configured) return 'simulated';
  return (info.auth ?? C.auth) === 'token' ? 'token' : 'oauth';
}

/** Permissions the current workflow needs from a connector. */
export function scopesNeeded(app: string): string[] {
  const wf = getState().wf;
  const st = new Set((wf?.doc.nodes ?? []).filter(n => STEPS[n.type]?.conn === app).map(n => STEPS[n.type].scope!).filter(Boolean));
  if (!st.size) st.add(Object.keys(CONNECTORS[app]?.scopes ?? {})[0]);
  return [...st].filter(Boolean);
}
export function consentScopes(c: ConsentState): string[] {
  const C = CONNECTORS[c.app]; if (!C) return [];
  const re = c.reconnectId ? getState().connections.find(x => x.id === c.reconnectId) : undefined;
  // One sign-in asks for everything EstraFlow can do with the app, except the few permissions asked for only when a
  // step in this automation needs them (DEFERRED_SCOPES: reading the inbox, Forms, Docs, Contacts, SharePoint, To Do).
  const all = C.auth === 'token' ? Object.keys(C.scopes)
    : [...Object.keys(C.scopes).filter(x => !DEFERRED_SCOPES.includes(x)), ...(re?.scopes ?? []), ...scopesNeeded(c.app), ...(c.scope ? [c.scope] : [])];
  return [...new Set(all)].filter(x => C.scopes[x]);
}

/** A connection was added or reconnected: wire it into the open workflow and tell the person. */
function onConnected(c: ConsentState, conn: ConnectionInfo, conns: ConnectionInfo[]): void {
  const C = CONNECTORS[c.app];
  setState({ connections: conns, consent: null });
  const wf = getState().wf;
  if (wf && can('editor')) {
    let changed = false;
    const nodes = wf.doc.nodes.map(n => {
      if (STEPS[n.type]?.conn !== c.app) return n;
      const cur = conns.find(x => x.id === n.config.connection);
      if (n.id !== c.nodeId && cur && cur.status === 'active') return n;
      changed = true;
      return { ...n, config: { ...n.config, connection: conn.id } };
    });
    if (changed) { setState({ wf: { ...wf, doc: { ...wf.doc, nodes } } }); scheduleSave(); }
  }
  toast(c.returnToAi ? `${C?.name ?? c.app} connected. You can go back to your AI app now.` : `${C?.name ?? c.app} connected as ${conn.account}.`, c.returnToAi ? 6000 : 2600);
}

/** Simulated sign-in (no developer app configured). */
export async function submitConsent(account: string): Promise<void> {
  const c = getState().consent; if (!c) return;
  try {
    // Reconnecting keeps the same connection id, so every workflow using it keeps working.
    const conn = c.reconnectId
      ? await api.reconnectConnection(c.reconnectId, consentScopes(c))
      : await api.createConnection({ app: c.app, account, scopes: consentScopes(c) });
    onConnected(c, conn, [...getState().connections.filter(x => x.id !== conn.id), conn]);
  } catch (e) { toast(errMsg(e)); }
}

/** Real API-key apps: the secret goes to the server once and is stored encrypted. */
export async function submitTokenConnection(account: string, secret: Record<string, string>): Promise<boolean> {
  const c = getState().consent; if (!c) return false;
  try {
    const conn = await api.tokenConnection({ app: c.app, account, secret });
    onConnected(c, conn, [...getState().connections.filter(x => x.id !== conn.id), conn]);
    return true;
  } catch (e) { toast(isMissing(e) ? 'Saving real API keys is not available yet.' : errMsg(e)); return false; }
}

let oauthWatch: { app: string; consent: ConsentState; before: Map<string, string>; timer: ReturnType<typeof setInterval>; popup: Window | null; started: number } | null = null;
function stopOAuthWatch(): void { if (oauthWatch) clearInterval(oauthWatch.timer); oauthWatch = null; }
const connSig = (c: ConnectionInfo): string => `${c.status}|${c.account}|${c.scopes.join(',')}|${c.tokenExpiresAt ?? ''}`;

/** Look for the new (or reconnected) account; finish when it shows up. */
async function checkOAuthDone(force = false): Promise<void> {
  const w = oauthWatch; if (!w) return;
  const conns = await refreshConnections();
  if (oauthWatch !== w) return;
  const found = w.consent.reconnectId
    ? conns.find(x => x.id === w.consent.reconnectId && (force || connSig(x) !== w.before.get(x.id)) && x.status === 'active')
    : conns.find(x => x.app === w.app && !w.before.has(x.id));
  if (found) { stopOAuthWatch(); onConnected(w.consent, found, conns); return; }
  const closed = !!w.popup && w.popup.closed;
  if (closed && !force) { setTimeout(() => void checkOAuthDone(true), 800); return; }
  if (closed || Date.now() - w.started > 5 * 60_000) {
    stopOAuthWatch();
    setState(s => (s.consent?.started ? { consent: { ...s.consent, started: false } } : {}));
    toast(`${CONNECTORS[w.app]?.name ?? w.app} was not connected. Try again when you are ready.`);
  }
}

function onWindowMessage(e: MessageEvent): void {
  const d = e.data as { type?: string } | null;
  if (d && typeof d === 'object' && d.type === 'estraflow:connected' && oauthWatch) void checkOAuthDone(true);
}

/** Real OAuth: open the provider's sign-in in a popup. The popup is opened first, in the click, so browsers allow it. */
export async function startOAuth(): Promise<void> {
  const c = getState().consent; if (!c) return;
  const popup = window.open('', 'estraflow-connect', 'width=520,height=680');
  if (popup) {
    try { popup.document.title = 'Connecting…'; popup.document.body.innerHTML = '<p style="font:14px system-ui;padding:24px;color:#555">Opening the sign-in page…</p>'; } catch { /* cross-origin */ }
  }
  try {
    const { url } = await api.oauthStart(c.app, { scopes: consentScopes(c), reconnectId: c.reconnectId, returnTo: location.origin + '/#/connections' });
    if (popup && !popup.closed) popup.location.href = url;
    else { const w = window.open(url, '_blank'); if (!w) { toast('Allow pop-ups for this site, then try again.'); return; } }
    stopOAuthWatch();
    oauthWatch = {
      app: c.app, consent: c, popup, started: Date.now(),
      before: new Map(getState().connections.map(x => [x.id, connSig(x)])),
      timer: setInterval(() => void checkOAuthDone(), 2500),
    };
    setState(s => (s.consent && s.consent.app === c.app ? { consent: { ...s.consent, started: true } } : {}));
  } catch (e) {
    popup?.close();
    toast(isMissing(e) ? 'Sign-in is not switched on yet. Try a demo account for now.' : errMsg(e), 4200);
  }
}

export async function revokeConnection(id: string): Promise<void> {
  try {
    const conn = await api.revokeConnection(id);
    setState(s => ({ connections: s.connections.map(x => (x.id === id ? { ...x, ...conn } : x)) }));
    const C = CONNECTORS[conn.app];
    toast(`Access removed. Steps using ${C?.name ?? conn.app} stop working until you reconnect.`, 3800);
  } catch (e) { toast(errMsg(e)); }
}

export async function removeConnection(id: string): Promise<void> {
  try {
    await api.deleteConnection(id);
    setState(s => ({ connections: s.connections.filter(x => x.id !== id) }));
    const wf = getState().wf;
    if (wf && can('editor') && wf.doc.nodes.some(n => n.config.connection === id)) {
      const nodes = wf.doc.nodes.map(n => (n.config.connection === id ? { ...n, config: { ...n.config, connection: '' } } : n));
      setState({ wf: { ...wf, doc: { ...wf.doc, nodes } } });
      scheduleSave();
    }
    toast('Connection removed.');
  } catch (e) { toast(errMsg(e)); }
}

export async function testConnection(id: string): Promise<void> {
  const c = getState().connections.find(x => x.id === id); if (!c) return;
  const name = CONNECTORS[c.app]?.name ?? c.app;
  try {
    const r = await api.testConnection(id);
    toast(r.ok ? `${name}: the connection works${r.detail ? ` (${r.detail})` : ''}.` : `${name}: the test failed. ${r.detail ?? ''}`, 4200);
  } catch (e) {
    toast(isMissing(e) ? `${name}: testing is not available yet.` : `${name}: ${errMsg(e)}`, 4200);
  }
}

export function setConnection(nodeId: string, connId: string): void { setConfig(nodeId, 'connection', connId); }

/* -------------------------------------------------------------- settings */

export async function saveSettings(body: SettingsPatch): Promise<boolean> {
  try {
    const settings = await api.putSettings(body);
    setState({ settings });
    return true;
  } catch (e) { toast(errMsg(e)); return false; }
}

/* ------------------------------------------------------- pickers / palette */

export function stepItems(noTrigger: boolean, onPick: (type: string) => void): PickerItem[] {
  return Object.entries(STEPS).filter(([, t]) => !(noTrigger && t.trigger)).map(([k, t]) => ({
    id: k, label: t.label, desc: t.desc, glyph: t.glyph, color: stepColor(k),
    group: t.cat === 'app' ? (t.group || 'Apps') : CATS[t.cat].label,
    run: () => onPick(k),
  }));
}

export function openAddPicker(nodeId: string, port: string, rect: DOMRect): void {
  openPicker({ x: rect.right + 8, y: rect.top - 20, placeholder: 'Add the next step…', items: stepItems(true, t => addAfter(nodeId, port, t)) });
}
export function openInsertPicker(edgeId: string, x: number, y: number): void {
  openPicker({ x: x + 10, y: y - 20, placeholder: 'Insert a step here…', items: stepItems(true, t => insertOnEdge(edgeId, t)) });
}

export function openCommand(): void {
  const s = getState();
  const inEditor = s.view === 'editor' && !!s.wf;
  const acts: [string, string, string, () => void, boolean][] = [
    ['Run test', '▶', '⌘↵', () => void runTest(), true],
    ['Publish…', '⬆', '', onPublishClick, true],
    ['Tidy up layout', '⇄', '⇧T', tidy, true],
    ['Undo', '↶', '⌘Z', undo, true],
    ['Redo', '↷', '⇧⌘Z', redo, true],
    ['Version history', '⟲', '', () => openModal('versions'), true],
    ['Build with AI…', '✦', '', () => openModal('build'), true],
    ['Go to workflows', '▦', '', () => go('/'), false],
    ['Go to runs', '≡', '', () => go('/runs'), false],
    ['Go to data tables', '▤', '', () => go('/tables'), false],
    ['New workflow', '+', '', () => void newWorkflow(), false],
    ['Templates', '☰', '', () => openModal('templates'), false],
    ['Connections', '⛓', '', () => openModal('connections'), false],
    ['Settings', '⚙', '', () => go('/settings'), false],
    ['Use with AI', '✦', '', () => go('/ai'), false],
    ['Switch light / dark', '◐', '', toggleTheme, false],
    ['Export JSON', '{}', '', () => openModal('export'), true],
    ['Keyboard shortcuts', '?', '?', () => openModal('shortcuts'), false],
  ];
  const actions: PickerItem[] = acts.filter(a => inEditor || !a[4]).map(([label, glyph, kbd, run]) => ({ id: 'act:' + label, label, glyph, kbd, color: 'var(--c-core)', group: 'Actions', run }));
  const steps = inEditor ? stepItems(false, t => addNodeNear(t)).map(it => ({ ...it, group: 'Add a step · ' + it.group })) : [];
  const flows: PickerItem[] = visibleWorkflows(s).map(w => ({ id: 'wf:' + w.id, label: w.name, desc: triggerSummary(w.doc), glyph: 'WF', color: 'var(--accent)', group: 'Open a workflow', run: () => void openWorkflow(w.id) }));
  openPicker({ x: window.innerWidth / 2 - 180, y: 110, placeholder: 'Type a command, a step or a workflow…', items: [...actions, ...steps, ...flows] });
}

/** Get-started item "Connect your AI": the Use with AI page explains every client. */
export function goConnectAi(): void { go('/ai'); }

/** Get-started items that need a workflow: open the newest one. */
export function openFirstWorkflow(): void {
  const list = visibleWorkflows();
  if (list[0]) void openWorkflow(list[0].id); else void newWorkflow();
}

/* ------------------------------------------------------ right-click menus */

/** Open a right-click menu at the pointer. Text fields keep the browser's own menu. */
export function openContextMenu(e: { clientX: number; clientY: number; preventDefault: () => void; target: EventTarget | null }, items: MenuItem[]): void {
  const t = e.target as HTMLElement | null;
  if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
  e.preventDefault();
  setState({ ctxMenu: { x: e.clientX, y: e.clientY, items }, picker: null, menuOpen: false });
}
export const closeContextMenu = (): void => setState({ ctxMenu: null });

/* ----------------------------------------------------- copy / paste steps */

const CLIP_KEY = 'estraflow.clipboard';
interface Clip { nodes: FlowNode[]; edges: { from: string; to: string; port: string }[] }
function readClip(): Clip | null {
  try { const c = JSON.parse(localStorage.getItem(CLIP_KEY) || 'null') as Clip | null; return c && Array.isArray(c.nodes) && c.nodes.length ? c : null; } catch { return null; }
}
export const hasClipboard = (): boolean => !!readClip();

/** Copy steps (and the connections between them) to the in-app clipboard. Works across workflows and tabs. */
export function copyNodes(ids: string[]): void {
  const wf = getState().wf; if (!wf || !ids.length) return;
  const set = new Set(ids);
  const nodes = wf.doc.nodes.filter(n => set.has(n.id));
  if (!nodes.length) return;
  const edges = wf.doc.edges.filter(e => set.has(e.from) && set.has(e.to)).map(e => ({ from: e.from, to: e.to, port: e.port }));
  try { localStorage.setItem(CLIP_KEY, JSON.stringify({ nodes, edges })); } catch { /* storage full */ }
  toast(nodes.length === 1 ? `Copied “${STEPS[nodes[0].type]?.label ?? nodes[0].type}”.` : `Copied ${nodes.length} steps.`);
}

/** Paste copied steps with new ids and names. `at` is a canvas position (top-left of the pasted group). */
export function pasteNodes(at?: { x: number; y: number }): void {
  const clip = readClip(); if (!clip) return toast('Nothing to paste. Copy a step first.');
  const first = mutateDoc(doc => {
    const hasTrigger = doc.nodes.some(n => STEPS[n.type]?.trigger);
    const src = clip.nodes.filter(n => !(STEPS[n.type]?.trigger && hasTrigger));
    if (!src.length) { toast('A workflow has one trigger, so it was not pasted.'); return ABORT; }
    const minX = Math.min(...src.map(n => n.x)), minY = Math.min(...src.map(n => n.y));
    const c = at ?? { x: minX + 40, y: minY + 90 };
    const ids = new Map<string, string>(), keys = new Map<string, string>();
    const made: FlowNode[] = [];
    for (const n of src) {
      const key = uniqueKey(doc, n.key);
      const m: FlowNode = { ...structuredClone(n), id: rid('n'), key, x: snap10(c.x + n.x - minX), y: snap10(c.y + n.y - minY) };
      ids.set(n.id, m.id); keys.set(n.key, key);
      if (STEPS[m.type]?.conn && !getState().connections.some(x => x.id === m.config.connection)) m.config.connection = autoConn(getState().connections, m.type);
      doc.nodes.push(m); made.push(m);
    }
    // Pasted steps that refer to each other keep pointing at the pasted copies.
    for (const m of made) for (const [k, v] of Object.entries(m.config)) {
      if (typeof v !== 'string') continue;
      let out = v;
      for (const [a, b] of keys) if (a !== b) out = out.replace(new RegExp('\\{\\{\\s*' + a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[.\\[\\s}])', 'g'), '{{' + b);
      m.config[k] = out;
    }
    for (const e of clip.edges) if (ids.has(e.from) && ids.has(e.to)) doc.edges.push({ id: rid('e'), from: ids.get(e.from)!, to: ids.get(e.to)!, port: e.port });
    toast(made.length === 1 ? 'Pasted.' : `Pasted ${made.length} steps.`);
    return made[0];
  });
  if (first) select({ node: first.id });
}

/** Remove a step's incoming or outgoing connections. */
export function disconnectNode(id: string, which: 'in' | 'out'): void {
  mutateDoc(doc => { doc.edges = doc.edges.filter(e => (which === 'in' ? e.to !== id : e.from !== id)); });
}

/** Step picker at a canvas position (right-click on the background). */
export function openAddAtPicker(screen: { x: number; y: number }, flow: { x: number; y: number }): void {
  openPicker({ x: screen.x, y: screen.y, placeholder: 'Add a step here…', items: stepItems(false, t => addNodeAt(t, flow.x - NODE_W / 2, flow.y - NODE_H / 2)) });
}

/** Select a step and put the cursor in its "Name in later steps" field. */
export function focusRename(id: string): void {
  select({ node: id });
  setTimeout(() => { const el = document.getElementById('keyfield-' + id) as HTMLInputElement | null; el?.focus(); el?.select(); }, 60);
}

export async function renameWorkflowById(id: string, name: string): Promise<void> {
  if (!name.trim()) return;
  if (getState().wf?.id === id) { setName(name.trim()); return; }
  try { const w = await api.updateWorkflow(id, { name: name.trim() }); setState(s => ({ workflows: s.workflows.map(x => (x.id === id ? { ...x, ...w } : x)) })); toast('Renamed.'); }
  catch (e) { toast(errMsg(e)); }
}
export async function pauseWorkflowById(id: string, paused: boolean): Promise<void> {
  if (getState().wf?.id === id) { await setPaused(paused); return; }
  try { const w = await (paused ? api.pause(id) : api.resume(id)); setState(s => ({ workflows: s.workflows.map(x => (x.id === id ? { ...x, ...w } : x)) })); toast(paused ? 'Turned off.' : 'Turned back on.'); }
  catch (e) { toast(errMsg(e)); }
}

/* ------------------------------------------------------------ simple mode */

const modeKey = (me: Me): string => 'estraflow.mode.' + me.user.id;
/** Advanced (the canvas) is the default; Easy mode is one switch away. On a phone, Easy mode is the default. */
function loadPrefs(me: Me): void {
  let mode: string | null = null;
  try { mode = localStorage.getItem(modeKey(me)); } catch { /* ignore */ }
  const phone = typeof window !== 'undefined' && window.innerWidth < 720;
  setState({ advanced: mode ? mode === 'advanced' : !phone });
}
/** Advanced shows the canvas and technical settings; Easy mode shows plain steps. Remembered per person. */
export function setAdvanced(on: boolean): void {
  const me = getState().me;
  try { if (me) localStorage.setItem(modeKey(me), on ? 'advanced' : 'easy'); } catch { /* ignore */ }
  setState({ advanced: on, picker: null, menuOpen: false });
  if (on) requestAnimationFrame(() => requestAnimationFrame(fitView));
}

const onboardKey = (): string => 'estraflow.onboarded.' + (getState().me?.user.id ?? '');
/** New people (no automations, onboarding not done or skipped) get the 3-minute welcome. */
export function needsOnboarding(): boolean {
  const s = getState();
  if (!s.me || !canDo(s.me.role, 'editor')) return false;
  try { if (localStorage.getItem(onboardKey())) return false; } catch { return false; }
  const prof = (s.settings as { profile?: { role?: string } } | null)?.profile;
  return !s.workflows.length && !prof?.role;
}
export function finishOnboarding(goHome = true): void {
  try { localStorage.setItem(onboardKey(), '1'); } catch { /* ignore */ }
  if (goHome) go('/', true);
}

/** Put a new step into a slot of the recipe (between steps, at the start of a path, or after a group). */
export function insertAt(slot: { ins: { from: string; port: string }[]; to: string[] }, type: string): string | null {
  const n = mutateDoc(doc => {
    const src = doc.nodes.find(x => x.id === slot.ins[0]?.from);
    const nextNode = doc.nodes.find(x => x.id === slot.to[0]);
    const x = nextNode ? nextNode.x : (src ? src.x + 290 : 300), y = nextNode ? nextNode.y : (src?.y ?? 200);
    if (nextNode) { const down = new Set(slot.to.flatMap(t => reachable(doc, t))); for (const m of doc.nodes) if (down.has(m.id)) m.x += 290; }
    const created = makeNode(doc, type, x, y);
    if (!created) return ABORT;
    const ins = new Set(slot.ins.map(i => i.from + '|' + i.port)), to = new Set(slot.to);
    doc.edges = doc.edges.filter(e => !(ins.has(e.from + '|' + e.port) && to.has(e.to)));
    for (const i of slot.ins) doc.edges.push({ id: rid('e'), from: i.from, to: created.id, port: i.port });
    const port = portsOf(type, created.config)[0] ?? 'out';
    for (const t of slot.to) doc.edges.push({ id: rid('e'), from: created.id, to: t, port });
    return created;
  });
  if (n) { select({ node: n.id }); return n.id; }
  return null;
}

/** Remove a step and join what came before it to what came after it. */
export function removeStep(id: string): void {
  mutateDoc(doc => {
    const n = doc.nodes.find(x => x.id === id); if (!n) return ABORT;
    const ports = portsOf(n.type, n.config);
    const keep = n.type === 'loop' ? 'done' : ports[0];
    const nexts = doc.edges.filter(e => e.from === id && e.port === keep).map(e => e.to);
    const ins = doc.edges.filter(e => e.to === id);
    doc.nodes = doc.nodes.filter(x => x.id !== id);
    doc.edges = doc.edges.filter(e => e.from !== id && e.to !== id);
    for (const i of ins) for (const t of nexts) if (!doc.edges.some(e => e.from === i.from && e.port === i.port && e.to === t)) doc.edges.push({ id: rid('e'), from: i.from, to: t, port: i.port });
  });
  select(null);
  toast('Removed.', 5000, { label: 'Undo', fn: undo });
}

/** Change how the automation starts, keeping everything after it. */
export function setTrigger(type: string): void {
  const n = mutateDoc(doc => {
    const old = doc.nodes.find(x => STEPS[x.type]?.trigger);
    const T = STEPS[type]; if (!T) return ABORT;
    const config = { ...defaults(type) };
    if (T.conn) config.connection = autoConn(getState().connections, type);
    if ('tz' in config && profileNow().timezone) config.tz = profileNow().timezone!;
    const n: FlowNode = { id: rid('n'), type, key: old?.key ?? uniqueKey(doc, T.key), x: old?.x ?? 40, y: old?.y ?? 200, config };
    if (old) {
      doc.nodes = doc.nodes.map(x => (x.id === old.id ? n : x));
      doc.edges = doc.edges.map(e => (e.from === old.id ? { ...e, from: n.id, port: portsOf(type, config)[0] ?? 'out' } : e));
    } else doc.nodes.push(n);
    return n;
  });
  if (n) select({ node: n.id });
}

/** Set several fields at once (a picker value and its name). */
export function setConfigMany(nodeId: string, patch: Record<string, string>): void {
  const wf = getState().wf; if (!wf || !guardEdit()) return;
  const nodes = wf.doc.nodes.map(n => (n.id === nodeId ? { ...n, config: { ...n.config, ...patch } } : n));
  setState({ wf: { ...wf, doc: { ...wf.doc, nodes } } });
  scheduleSave();
}

/* ------------------------------------------------------------ approvals */

let approvalsTimer: ReturnType<typeof setInterval> | undefined;
export async function loadApprovals(): Promise<void> {
  if (!getState().me) return;
  try { setState({ approvals: await api.approvals() }); }
  catch (e) {
    if (!isMissing(e)) return;
    // Not on this API yet: build the list from waiting runs.
    try {
      const runs = await api.allRuns({ status: 'waiting', limit: 50 });
      setState({ approvals: runs.map(r => ({ runId: r.id, workflowId: r.workflowId, workflowName: r.workflowName, step: '', message: '', since: r.startedAt })) });
    } catch { setState({ approvals: null }); }
  }
}
function startApprovalsPoll(): void {
  clearInterval(approvalsTimer);
  void loadApprovals();
  approvalsTimer = setInterval(() => { if (getState().me && document.visibilityState === 'visible') void loadApprovals(); }, 45_000);
}
export async function decideRun(runId: string, approved: boolean): Promise<boolean> {
  try {
    await api.decide(runId, approved);
    setState(s => ({ approvals: s.approvals?.filter(a => a.runId !== runId) ?? null }));
    toast(approved ? 'Approved. It carries on now.' : 'Declined. It stops here.');
    if (getState().run?.id === runId) schedulePoll(runId, 150);
    return true;
  } catch (e) { toast(errMsg(e)); return false; }
}

/* ------------------------------------------------------- recipes, describe */

interface ProfileLike { companyName?: string; timezone?: string; whatsappNumber?: string }
function profileNow(): ProfileLike {
  const p = (getState().settings as { profile?: ProfileLike } | null)?.profile;
  if (p) return p;
  try { return JSON.parse(localStorage.getItem('estraflow.profile') || '{}') as ProfileLike; } catch { return {}; }
}
/** Fill a recipe with what we know: company name, time zone, your email. */
function prefill(doc: WorkflowDoc): WorkflowDoc {
  const p = profileNow(), me = getState().me;
  const co = p.companyName?.trim();
  return {
    ...doc,
    nodes: doc.nodes.map(n => {
      const config: Record<string, string> = {};
      for (const [k, v] of Object.entries(n.config)) {
        let out = v;
        if (typeof out === 'string') {
          if (co) out = out.replace(/YourCompany/g, co);
          if (me?.user.email) out = out.replace(/\b(me|you)@yourcompany\.example\b/g, me.user.email);
          if (k === 'tz' && p.timezone) out = p.timezone;
        }
        config[k] = out;
      }
      return { ...n, config };
    }),
  };
}

/** Create an automation from a recipe. Returns it (opened in the editor when `open`). */
export async function createFromRecipe(templateId: string, open = true): Promise<Workflow | null> {
  closeModal();
  try {
    const created = await api.createWorkflow({ templateId });
    const doc = wireDoc(prefill(created.doc));
    const saved = JSON.stringify(doc) !== JSON.stringify(created.doc) ? await api.updateWorkflow(created.id, { doc }) : created;
    setState(s => ({ workflows: [saved, ...s.workflows.filter(x => x.id !== saved.id)] }));
    if (open) { await openWorkflow(saved.id, saved); toast(`Added “${saved.name}”. Press Try it to see what it would do.`, 4200); }
    return saved;
  } catch (e) { toast(errMsg(e)); return null; }
}

/** "What should EstraFlow do for you?": the AI drafts an automation; it is saved but not opened. */
export async function draftFromText(prompt: string): Promise<{ wf: Workflow; res: BuildResult } | null> {
  if (!can('editor')) { toast('You need the editor role to create automations.'); return null; }
  try {
    const res = await api.assistantBuild(prompt);
    if (!res?.doc || !Array.isArray(res.doc.nodes)) { toast('That did not work. Try saying it another way.'); return null; }
    const created = await api.createWorkflow({ name: res.name || 'New automation' });
    const wf = await api.updateWorkflow(created.id, { doc: wireDoc(prefill(res.doc)), name: res.name || created.name, description: res.description || '' });
    setState(s => ({ workflows: [wf, ...s.workflows.filter(x => x.id !== wf.id)] }));
    return { wf, res };
  } catch (e) { toast(isMissing(e) ? 'Describing an automation is not available yet. Pick a recipe instead.' : errMsg(e), 4200); return null; }
}

/** Give every app step of a saved automation the first connected account for its app. */
export async function wireSaved(id: string): Promise<Workflow | null> {
  try {
    const wf = await api.getWorkflow(id);
    const doc = wireDoc(wf.doc);
    const out = JSON.stringify(doc) === JSON.stringify(wf.doc) ? wf : await api.updateWorkflow(id, { doc });
    setState(s => ({ workflows: s.workflows.map(x => (x.id === id ? out : x)) }));
    return out;
  } catch (e) { toast(errMsg(e)); return null; }
}

/** Connect demo accounts for these apps (nothing is really sent). */
export async function connectDemo(apps: string[]): Promise<void> {
  for (const app of apps) {
    if (getState().connections.some(c => c.app === app && c.status === 'active')) continue;
    try {
      const C = CONNECTORS[app];
      const conn = await api.createConnection({ app, account: `Demo ${C?.name ?? app} account`, scopes: Object.keys(C?.scopes ?? {}) }); // demo accounts can do everything
      setState(s => ({ connections: [...s.connections.filter(x => x.id !== conn.id), conn] }));
    } catch (e) { toast(errMsg(e)); }
  }
}

/** The one-click fix offered with a plain failure message. */
export function applyFix(fix: { action: string; app?: string; label?: string; nodeId?: string; field?: string }, nodeId?: string): void {
  const node = fix.nodeId ?? nodeId;
  switch (fix.action) {
    case 'reconnect': {
      const app = fix.app ?? '';
      const c = getState().connections.find(x => x.app === app);
      if (app) openConsent(app, c ? { reconnectId: c.id } : {});
      return;
    }
    case 'upgrade': go('/settings/billing'); return;
    case 'add-ai-key': go('/settings/ai'); return;
    case 'choose-again': case 'open-step':
      if (node && getState().wf?.doc.nodes.some(n => n.id === node)) {
        setState({ sel: { node }, runPanelOpen: false, focusField: fix.action === 'choose-again' ? { node, field: fix.field ?? '', n: Date.now() } : null });
      } else toast('Open the automation and click the step to fix it.');
  }
}

export { getState };
