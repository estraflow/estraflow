/** A tiny external store (useSyncExternalStore). One state object, replaced on every change. */
import { useSyncExternalStore } from 'react';
import type { Me, Run, Settings, Template, Workflow } from '@estraflow/core';
import type { Approval, AuthConfig, ConnectionInfo, OAuthApp, RunWithSteps } from '../api';

export type View = 'home' | 'editor' | 'runs' | 'tables' | 'ai' | 'settings' | 'activity' | 'approvals' | 'welcome';
export type AuthView = 'login' | 'signup' | 'forgot' | 'reset' | 'invite' | 'verify';
export interface AuthRoute { view: AuthView; params: Record<string, string> }
export type Sel = { node: string } | { edge: string } | null;
export type ModalName = 'templates' | 'connections' | 'publish' | 'shortcuts' | 'export' | 'versions' | 'twofactor' | 'password' | 'newworkspace' | 'build' | 'tryit' | 'turnon' | 'delete';
export type DetailTab = 'summary' | 'output' | 'input';

/** One row of a right-click menu. `edit` rows need the editor role (viewers see them disabled). */
export type MenuItem = { label: string; run: () => void; kbd?: string; danger?: boolean; disabled?: boolean; edit?: boolean } | 'sep';
export interface CtxMenuState { x: number; y: number; items: MenuItem[] }

export interface PickerItem {
  id: string; label: string; group: string;
  desc?: string; glyph?: string; color?: string; kbd?: string;
  run: () => void;
}
export interface PickerState { x: number; y: number; placeholder: string; items: PickerItem[] }
export interface ToastState { id: number; msg: string; ms: number; action?: { label: string; fn: () => void } }
export interface ConsentState {
  app: string; reconnectId?: string; scope?: string; nodeId?: string; returnToAi?: boolean;
  /** Opened by a link, not a click: show the dialog instead of opening the sign-in window straight away. */
  noAutoStart?: boolean;
  /** The sign-in window is open; waiting for the person to finish. */
  started?: boolean;
}

export interface State {
  view: View;
  /** Result of connecting the trigger's app when an automation was turned on (shown until dismissed). */
  /** The automation the delete box is asking about. */
  deleteTarget: { id: string; name: string } | null;
  triggerSetup: { workflowId: string; done: boolean; address?: string; steps: string[]; warning?: string } | null;
  /** Set while a sign-in screen is shown (login, sign-up, reset…). */
  auth: AuthRoute | null;
  /** The signed-in member and workspace. null until /api/me answers. */
  me: Me | null;
  /** /api/me has answered at least once (signed in or not). */
  authChecked: boolean;
  authConfig: AuthConfig | null;
  /** null until the first health check finishes. */
  reachable: boolean | null;
  booted: boolean;
  workflows: Workflow[];
  connections: ConnectionInfo[];
  /** Which apps have a real developer app configured. null = unknown (endpoint not available yet). */
  oauthApps: OAuthApp[] | null;
  settings: Settings | null;
  templates: Template[];
  /** The workflow open in the editor. Its doc, name, description and ai are edited locally and saved with PUT. */
  wf: Workflow | null;
  loadingWf: boolean;
  saveState: 'saved' | 'saving' | 'error';
  sel: Sel;
  runs: Run[];
  run: RunWithSteps | null;
  /** Selected step in the run panel; null follows the newest step. */
  selStep: number | null;
  detailTab: DetailTab;
  runPanelOpen: boolean;
  /** Show run states on the canvas (a run started or picked this session, not the one loaded on open). */
  showStatuses: boolean;
  starting: boolean;
  deciding: boolean;
  modal: ModalName | null;
  consent: ConsentState | null;
  picker: PickerState | null;
  menuOpen: boolean;
  /** Rail popover: workspace switcher or account menu. */
  railMenu: 'workspace' | 'account' | null;
  toast: ToastState | null;
  theme: 'dark' | 'light';
  /** Workflows deleted on the client whose DELETE is delayed so the toast can undo it. */
  pendingDeletes: string[];
  /** Message from a 402 (plan limit) response, shown as a banner with an Upgrade link. */
  planNotice: string | null;
  settingsTab: string;
  tableId: string | null;
  /** Query string of the current hash route, e.g. { connect: "notion" }. */
  routeQuery: Record<string, string>;
  /** Node id of the AI agent whose test chat drawer is open. */
  agentChat: string | null;
  /** The open right-click menu. */
  ctxMenu: CtxMenuState | null;
  /** Ask the agent inspector to scroll to a section (set when a tool chip on the canvas is clicked). */
  agentFocus: { node: string; section: 'tools' | 'memory' | 'guardrails'; n: number } | null;
  /** Advanced mode (the canvas and technical settings). On by default (Easy mode is the alternative); remembered per user. */
  advanced: boolean;
  /** Everything waiting for someone's OK. null = not loaded or not available. */
  approvals: Approval[] | null;
  /** Simple mode: open the real-data picker of this field when the step panel opens ("Choose again"). */
  focusField: { node: string; field: string; n: number } | null;
}

const initialTheme = (): 'dark' | 'light' => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

let state: State = {
  view: 'home', auth: null, me: null, authChecked: false, authConfig: null, reachable: null, booted: false,
  workflows: [], connections: [], oauthApps: null, settings: null, templates: [],
  wf: null, loadingWf: false, saveState: 'saved', sel: null,
  runs: [], run: null, selStep: null, detailTab: 'summary', runPanelOpen: false, showStatuses: false, starting: false, deciding: false,
  deleteTarget: null, triggerSetup: null, modal: null, consent: null, picker: null, menuOpen: false, railMenu: null, toast: null,
  theme: initialTheme(), pendingDeletes: [], planNotice: null, settingsTab: 'workspace', tableId: null, routeQuery: {}, agentChat: null, agentFocus: null, ctxMenu: null,
  advanced: true, approvals: null, focusField: null,
};

const listeners = new Set<() => void>();
export const getState = (): State => state;
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)): void {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  listeners.forEach(l => l());
}
function subscribe(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }

/** Select a slice. The selector must return an existing reference or a primitive (no new objects). */
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state));
}
