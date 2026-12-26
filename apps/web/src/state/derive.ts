/** Pure helpers that derive view data from the doc, the connections and the current run. */
import { STEPS, ancestors, type Connection, type FlowNode, type StepStatus, type WorkflowDoc } from '@estraflow/core';
import type { RunWithSteps } from '../api';
import { isAgentSub } from '../lib/agent';

export type NodeRunStatus = StepStatus;
export type EdgeRunStatus = 'flow' | 'done';

export const runActive = (r: RunWithSteps | null | undefined): boolean => !!r && (r.status === 'running' || r.status === 'waiting');

/** Status of each node in a run. When the run has finished, steps it never reached are "skipped". */
export function nodeStatuses(run: RunWithSteps | null, doc: WorkflowDoc): Record<string, { status: NodeRunStatus; ms: number | null }> {
  const out: Record<string, { status: NodeRunStatus; ms: number | null }> = {};
  if (!run) return out;
  for (const s of run.steps ?? []) {
    // An agent's tool calls ("Agent › …") share its node; only a waiting approval shows on the card.
    if (isAgentSub(s)) { if (s.status === 'waiting') out[s.nodeId] = { status: 'waiting', ms: null }; continue; }
    if (out[s.nodeId]?.status === 'waiting' && s.status === 'running') continue;
    out[s.nodeId] = { status: s.status, ms: s.ms };
  }
  if (!runActive(run)) for (const n of doc.nodes) if (!out[n.id]) out[n.id] = { status: 'skipped', ms: null };
  return out;
}

/** An edge animates while data flows into a running step, and turns green once both ends ran. */
export function edgeStatuses(run: RunWithSteps | null, doc: WorkflowDoc): Record<string, EdgeRunStatus> {
  const out: Record<string, EdgeRunStatus> = {};
  if (!run) return out;
  const by = new Map<string, { status: string; output: unknown }>();
  for (const s of run.steps ?? []) if (!isAgentSub(s)) by.set(s.nodeId, { status: s.status, output: s.output });
  for (const e of doc.edges) {
    const a = by.get(e.from), b = by.get(e.to)?.status;
    if (a?.status !== 'success' || !b || b === 'skipped') continue;
    // A branch only sends data down the path it took.
    const result = a.output && typeof a.output === 'object' ? (a.output as { result?: unknown }).result : undefined;
    if ((e.port === 'true' && result !== true) || (e.port === 'false' && result !== false)) continue;
    out[e.id] = b === 'running' ? 'flow' : 'done';
  }
  return out;
}

export function statusLabel(status: NodeRunStatus | undefined, ms: number | null | undefined): string {
  switch (status) {
    case 'running': return 'Running…';
    case 'success': return '✓ ' + ((ms || 0) / 1000).toFixed(1) + 's';
    case 'error': return 'Failed';
    case 'waiting': return 'Waiting for approval';
    case 'skipped': return 'Skipped';
    case 'rejected': return 'Rejected';
    default: return '';
  }
}

/** The output a step produced in the current (or latest) run, used for data chips and {{ autocomplete. */
export function lastOutput(run: RunWithSteps | null, key: string): unknown {
  if (!run) return undefined;
  const s = (run.steps ?? []).find(x => x.key === key && !isAgentSub(x) && x.output !== undefined && x.output !== null);
  return s?.output;
}

export interface RefPath { path: string; hint: string }
export function refPaths(doc: WorkflowDoc, node: FlowNode, run: RunWithSteps | null): RefPath[] {
  const out: RefPath[] = [];
  for (const u of ancestors(doc, node.id)) {
    const o = lastOutput(run, u.key) as Record<string, unknown> | undefined;
    out.push({ path: u.key, hint: STEPS[u.type]?.label ?? u.type });
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      for (const [k, v] of Object.entries(o)) {
        out.push({ path: `${u.key}.${k}`, hint: Array.isArray(v) ? `list of ${v.length}` : v === null ? 'null' : typeof v });
        if (Array.isArray(v) && v[0] && typeof v[0] === 'object') {
          for (const j of Object.keys(v[0] as object).slice(0, 8)) out.push({ path: `${u.key}.${k}[0].${j}`, hint: 'first item' });
        } else if (v && typeof v === 'object' && !Array.isArray(v)) {
          for (const j of Object.keys(v as object).slice(0, 10)) out.push({ path: `${u.key}.${k}.${j}`, hint: typeof (v as Record<string, unknown>)[j] });
        }
      }
    }
  }
  return out;
}

export function connFor(conns: Connection[], n: FlowNode): Connection | undefined {
  return conns.find(c => c.id === n.config.connection);
}

/** First active account for a connector, used to pre-fill new app steps. */
export function autoConn(conns: Connection[], type: string): string {
  const app = STEPS[type]?.conn;
  if (!app) return '';
  return conns.find(c => c.app === app && c.status === 'active')?.id ?? '';
}

/** Connector ids used by a doc. */
export function appsUsed(doc: WorkflowDoc): string[] {
  return [...new Set(doc.nodes.map(n => STEPS[n.type]?.conn).filter((x): x is string => !!x))];
}
