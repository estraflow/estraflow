/** Typed client for the EstraFlow HTTP API (see packages/core/src/api.ts). All requests go through the Vite proxy with the session cookie. */
import type {
  AgentMemoryStatus as MemoryStatus, AgentToolInfo, AiAccess, ApiToken, AuditEntry, Connection, DataRow, DataTable, Me, Member, PlanId, Role, Run, Settings, StepRun, Template, Usage,
  Workflow, WorkflowDoc, Workspace,
} from '@estraflow/core';
import type { ModelInfo } from './lib/models';

export type RunWithSteps = Run & { steps: StepRun[] };
export type ConnectionInfo = Connection & { real?: boolean; tokenExpiresAt?: string | null };
export interface ApiIssue { nodeId: string | null; text: string }
export interface Health { ok: boolean; temporal: boolean; db: boolean }
export interface AuthConfig { google: boolean; microsoft: boolean; email: boolean }
export interface OAuthApp { app: string; configured: boolean; auth: 'oauth' | 'token'; fields?: { k: string; label?: string; l?: string; secret?: boolean; required?: boolean }[]; redirectUri?: string }
export interface Billing { plan: PlanId; subscription: Record<string, unknown> | null; providers: { razorpay: boolean; stripe: boolean } }
export interface McpInfo { url: string; tools: { name: string; description: string; enabled: boolean }[] }
export type MissingConnection = string | { app: string; url?: string; name?: string; link?: string };
export interface BuildResult { doc: WorkflowDoc; name: string; description: string; notes?: string[]; missingConnections?: MissingConnection[]; missing_connections?: MissingConnection[] }
export interface FixResult { explanation: string; suggestion?: string }
export interface VersionInfo { version: number; publishedAt: string; publishedBy: string | null }
export type RunListItem = Run & { workflowName: string };
export interface OptionItem { value: string; label: string; hint?: string }
export interface Fix { action: 'reconnect' | 'choose-again' | 'upgrade' | 'add-ai-key' | 'open-step'; app?: string; label: string; nodeId?: string }
export interface ActivityItem { at: string; runId: string; workflowId: string; workflowName: string; status: string; sentence: string; mode?: string; fix?: Fix }
export interface Activity { summary: { runs: number; succeeded: number; failed: number; waiting: number; minutesSaved: number | null }; byDay?: { day: string; runs: number }[]; items: ActivityItem[]; estimated?: boolean }
export interface Approval { runId: string; workflowId: string; workflowName: string; step: string; message: string; since: string }

export class ApiError extends Error {
  status: number;
  issues: ApiIssue[];
  /** The route does not exist on this API yet (another workstream is still building it). */
  routeMissing: boolean;
  constructor(message: string, status: number, issues: ApiIssue[] = [], routeMissing = false) {
    super(message);
    this.status = status;
    this.issues = issues;
    this.routeMissing = routeMissing;
  }
  /** True when the API could not be reached at all (server down, proxy error). */
  get unreachable(): boolean { return this.status === 0; }
}
/** "Not available yet": the endpoint is missing (404 route) or not implemented (501). */
export const isMissing = (e: unknown): boolean => e instanceof ApiError && (e.routeMissing || e.status === 501);

interface Hooks {
  reachability?: (reachable: boolean) => void;
  /** A request came back 401: the session ended. */
  unauthorized?: () => void;
  /** A request hit a plan limit (402). */
  planLimit?: (message: string) => void;
}
const hooks: Hooks = {};
/** The store registers here to learn when the API goes away, the session ends, or a plan limit is hit. */
export function setApiHooks(h: Hooks): void { Object.assign(hooks, h); }

interface ReqOpts { quiet401?: boolean }

async function req<T>(method: string, path: string, body?: unknown, opts: ReqOpts = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    hooks.reachability?.(false);
    throw new ApiError("Can't reach the EstraFlow API", 0);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (!res.ok) {
    // The Vite proxy answers 500/502/504 with a non-JSON body when the API is not running.
    if (data === null && res.status >= 500) {
      hooks.reachability?.(false);
      throw new ApiError("Can't reach the EstraFlow API", 0);
    }
    hooks.reachability?.(true);
    const d = (data ?? {}) as { error?: string; message?: string; issues?: ApiIssue[] };
    const routeMissing = res.status === 404 && typeof d.message === 'string' && /^Route .* not found$/.test(d.message);
    const msg = routeMissing ? 'Not available yet' : d.error && d.error !== 'Not Found' ? d.error : d.message || d.error || `Request failed (${res.status})`;
    if (res.status === 401 && !opts.quiet401) hooks.unauthorized?.();
    if (res.status === 402) hooks.planLimit?.(msg);
    throw new ApiError(msg, res.status, Array.isArray(d.issues) ? d.issues : [], routeMissing);
  }
  hooks.reachability?.(true);
  return data as T;
}

const e = encodeURIComponent;
const qs = (o: Record<string, string | number | undefined | null>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? '?' + s : '';
};

export interface WorkflowPatch { name?: string; description?: string; doc?: WorkflowDoc; ai?: AiAccess }
export interface SettingsPatch {
  anthropicKey?: string; openaiKey?: string; geminiKey?: string; defaultModel?: string;
  alerts?: { onFailure: boolean; email: string; slackWebhookUrl: string };
  [k: string]: unknown;
}

export const api = {
  health: () => req<Health>('GET', '/api/health'),
  templates: () => req<Template[]>('GET', '/api/templates'),

  // accounts
  authConfig: () => req<AuthConfig>('GET', '/api/auth-config'),
  me: (quiet401 = false) => req<Me>('GET', '/api/me', undefined, { quiet401 }),
  switchWorkspace: (workspaceId: string) => req<Me>('POST', '/api/session/workspace', { workspaceId }),
  createWorkspace: (name: string) => req<Me>('POST', '/api/workspaces', { name }),
  renameWorkspace: (name: string) => req<Workspace>('PATCH', '/api/workspace', { name }),
  members: () => req<Member[]>('GET', '/api/members'),
  setRole: (userId: string, role: Role) => req<Member[]>('PATCH', `/api/members/${e(userId)}`, { role }),
  removeMember: (userId: string) => req<{ ok: true }>('DELETE', `/api/members/${e(userId)}`),
  invite: (email: string, role: Role) => req<{ link: string; expiresInDays: number }>('POST', '/api/invites', { email, role }),
  inviteInfo: (token: string) => req<{ workspaceName: string; email: string; role: Role }>('GET', `/api/invites/${e(token)}`, undefined, { quiet401: true }),
  acceptInvite: (token: string) => req<Me>('POST', `/api/invites/${e(token)}/accept`),
  tokens: () => req<ApiToken[]>('GET', '/api/tokens'),
  createToken: (name: string, scopes: ('run' | 'build')[]) => req<{ token: string; info: ApiToken }>('POST', '/api/tokens', { name, scopes }),
  revokeToken: (id: string) => req<{ ok: true }>('DELETE', `/api/tokens/${e(id)}`),

  // workflows
  listWorkflows: () => req<Workflow[]>('GET', '/api/workflows'),
  createWorkflow: (body: { templateId?: string; name?: string }) => req<Workflow>('POST', '/api/workflows', body),
  getWorkflow: (id: string) => req<Workflow>('GET', `/api/workflows/${e(id)}`),
  updateWorkflow: (id: string, body: WorkflowPatch) => req<Workflow>('PUT', `/api/workflows/${e(id)}`, body),
  deleteWorkflow: (id: string, confirm: { password?: string; confirmName?: string }) => req<{ ok: true }>('DELETE', `/api/workflows/${e(id)}`, confirm),
  hasPassword: () => req<{ hasPassword: boolean }>('GET', '/api/account/has-password'),
  duplicateWorkflow: (id: string) => req<Workflow>('POST', `/api/workflows/${e(id)}/duplicate`),
  publish: (id: string) => req<Workflow>('POST', `/api/workflows/${e(id)}/publish`),
  pause: (id: string) => req<Workflow>('POST', `/api/workflows/${e(id)}/pause`),
  resume: (id: string) => req<Workflow>('POST', `/api/workflows/${e(id)}/resume`),
  versions: (id: string) => req<VersionInfo[]>('GET', `/api/workflows/${e(id)}/versions`),
  version: (id: string, v: number) => req<{ version: number; doc: WorkflowDoc }>('GET', `/api/workflows/${e(id)}/versions/${v}`),
  restoreVersion: (id: string, v: number) => req<Workflow>('POST', `/api/workflows/${e(id)}/versions/${v}/restore`),

  // runs
  startRun: (workflowId: string, body?: { preview?: boolean; useLatest?: boolean }) => req<Run>('POST', `/api/workflows/${e(workflowId)}/runs`, body ?? {}),
  listRuns: (workflowId: string) => req<Run[]>('GET', `/api/workflows/${e(workflowId)}/runs`),
  allRuns: (f: { status?: string; workflowId?: string; q?: string; mode?: string; limit?: number; before?: string }) => req<RunListItem[]>('GET', '/api/runs' + qs({ ...f })),
  getRun: (id: string) => req<RunWithSteps>('GET', `/api/runs/${e(id)}`),
  decide: (id: string, approved: boolean) => req<{ ok: true }>('POST', `/api/runs/${e(id)}/decision`, { approved }),
  cancelRun: (id: string) => req<{ ok: true }>('POST', `/api/runs/${e(id)}/cancel`),

  // connections
  listConnections: () => req<ConnectionInfo[]>('GET', '/api/connections'),
  createConnection: (body: { app: string; account: string; scopes: string[] }) => req<ConnectionInfo>('POST', '/api/connections', body),
  deleteConnection: (id: string) => req<{ ok: true }>('DELETE', `/api/connections/${e(id)}`),
  reconnectConnection: (id: string, scopes: string[]) => req<ConnectionInfo>('POST', `/api/connections/${e(id)}/reconnect`, { scopes }),
  revokeConnection: (id: string) => req<ConnectionInfo>('POST', `/api/connections/${e(id)}/revoke`),
  oauthApps: () => req<OAuthApp[]>('GET', '/api/oauth/apps'),
  oauthStart: (app: string, body: { scopes: string[]; reconnectId?: string; returnTo?: string }) => req<{ url: string }>('POST', `/api/oauth/${e(app)}/start`, body),
  tokenConnection: (body: { app: string; account: string; secret: Record<string, string> }) => req<ConnectionInfo>('POST', '/api/connections/token', body),
  microsoftAdminLink: () => req<{ url: string | null }>('GET', '/api/oauth/microsoft/admin-link'),
  testConnection: (id: string) => req<{ ok: boolean; detail?: string }>('POST', `/api/connections/${e(id)}/test`),

  // settings
  getSettings: () => req<Settings>('GET', '/api/settings'),
  putSettings: (body: SettingsPatch) => req<Settings>('PUT', '/api/settings', body),

  // platform
  usage: () => req<Usage>('GET', '/api/usage'),
  billing: () => req<Billing>('GET', '/api/billing'),
  checkout: (plan: PlanId, provider: string) => req<{ url?: string; simulated?: boolean }>('POST', '/api/billing/checkout', { plan, provider }),
  audit: (limit: number, before?: string | number) => req<AuditEntry[]>('GET', '/api/audit' + qs({ limit, before })),
  tables: () => req<DataTable[]>('GET', '/api/tables'),
  createTable: (name: string, columns?: string[]) => req<DataTable>('POST', '/api/tables', { name, columns }),
  deleteTable: (id: string) => req<{ ok: true }>('DELETE', `/api/tables/${e(id)}`),
  rows: (id: string) => req<DataRow[] | { rows: DataRow[]; table?: DataTable }>('GET', `/api/tables/${e(id)}/rows`),
  addRow: (id: string, data: Record<string, unknown>) => req<DataRow>('POST', `/api/tables/${e(id)}/rows`, { data }),
  updateRow: (id: string, rowId: number, data: Record<string, unknown>) => req<DataRow>('PATCH', `/api/tables/${e(id)}/rows/${rowId}`, { data }),
  deleteRow: (id: string, rowId: number) => req<{ ok: true }>('DELETE', `/api/tables/${e(id)}/rows/${rowId}`),

  // AI
  mcpInfo: () => req<McpInfo>('GET', '/api/mcp/info'),
  assistantBuild: (prompt: string, workflowId?: string) => req<BuildResult>('POST', '/api/assistant/build', { prompt, workflowId }),
  assistantFix: (runId: string) => req<FixResult>('POST', '/api/assistant/fix', { runId }),

  models: () => req<ModelInfo[]>('GET', '/api/models'),
  assistantWrite: (body: { workflowId: string; nodeId: string; field: string; instructions?: string }) => req<{ text: string; note?: string }>('POST', '/api/assistant/write', body),

  // simple mode
  options: (src: string, q: { connectionId?: string; parent?: string; tab?: string } = {}) => req<OptionItem[] | { options: OptionItem[]; demo?: boolean; hint?: string }>('GET', `/api/options/${e(src)}` + qs(q)),
  activity: (days = 7) => req<Activity>('GET', '/api/activity' + qs({ days })),
  approvals: () => req<Approval[]>('GET', '/api/approvals'),

  // AI agents
  agentTools: (q: { workflowId?: string; nodeId?: string } = {}) => req<AgentToolInfo[]>('GET', '/api/agent/tools' + qs(q)),
  agentMemoryStatus: () => req<MemoryStatus>('GET', '/api/agent/memory/status'),
  agentTest: (body: { workflowId: string; nodeId: string; message: string; sessionId?: string; config?: Record<string, string> }) => req<{ runId: string }>('POST', '/api/agent/test', body),
};
