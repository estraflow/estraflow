import type { Fix } from './simple.js';
/** A step on the canvas. `key` is how later steps refer to its output: {{key.field}}. */
export interface FlowNode {
  id: string;
  type: string;
  key: string;
  x: number;
  y: number;
  config: Record<string, string>;
}
/** A connection between steps. `port` is "out", or "true"/"false" for branches. */
export interface FlowEdge {
  id: string;
  from: string;
  to: string;
  port: string;
}
/** The versioned document that the engine runs. */
export interface WorkflowDoc {
  nodes: FlowNode[];
  edges: FlowEdge[];
}
export interface AiAccess {
  enabled: boolean;
  allowBuild: boolean;
  confirm: boolean;
}
export type WorkflowStatus = 'draft' | 'live' | 'paused';
export interface Workflow {
  id: string;
  name: string;
  description: string;
  status: WorkflowStatus;
  version: number;
  liveVersion: number | null;
  changed: boolean;
  ai: AiAccess;
  doc: WorkflowDoc;
  createdAt: string;
  updatedAt: string;
  lastRun?: { status: RunStatus; at: string; ms: number | null; version: number } | null;
}
export type RunStatus = 'running' | 'waiting' | 'success' | 'failed' | 'stopped';
export type StepStatus = 'running' | 'waiting' | 'success' | 'error' | 'rejected' | 'skipped';
export interface StepRun {
  seq: number;
  nodeId: string;
  key: string;
  type: string;
  label: string;
  status: StepStatus;
  input: unknown;
  output: unknown;
  error: string | null;
  ms: number | null;
  /** Extra facts about the step. On errors: meta.fix is the Fix button. In preview runs: meta.preview = true for steps that did not run. */
  meta: Record<string, unknown> | null;
}
export interface Run {
  id: string;
  workflowId: string;
  version: number;
  mode: 'test' | 'live';
  source: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  ms: number | null;
  /** Why a run failed or stopped (null when it succeeded without a message). */
  error?: string | null;
  /** Set when another workflow started this run (sub-workflow). */
  parentRunId?: string | null;
  /** For a failed or stopped run: the button that helps fix it (reconnect, choose again, see plans…). */
  fix?: Fix | null;
  steps?: StepRun[];
}
export interface Connection {
  id: string;
  app: string;
  account: string;
  scopes: string[];
  status: 'active' | 'revoked';
}

// ---------- accounts and workspaces ----------
export type Role = 'owner' | 'admin' | 'editor' | 'viewer';
export interface User { id: string; email: string; name: string }
export interface Workspace { id: string; name: string; plan: PlanId }
export interface Member { userId: string; email: string; name: string; role: Role; joinedAt: string }
export interface Me { user: User; workspace: Workspace; role: Role; workspaces: (Workspace & { role: Role })[] }
export interface ApiToken { id: string; name: string; prefix: string; scopes: ('run' | 'build')[]; createdAt: string; lastUsedAt: string | null }
export interface AuditEntry { id: number; actor: string; action: string; target: string | null; detail: unknown; at: string }
export interface DataTable { id: string; name: string; columns: string[]; rows?: number; createdAt: string }
export interface DataRow { id: number; data: Record<string, unknown>; createdAt: string; updatedAt: string }
export type PlanId = 'free' | 'starter' | 'team' | 'business';
export interface Usage { month: string; runs: number; aiCalls: number; plan: PlanId; limits: PlanLimits }
export interface PlanLimits { runsPerMonth: number; activeWorkflows: number; aiCallsPerMonth: number; members: number; historyDays: number }
