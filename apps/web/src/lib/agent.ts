/**
 * AI agent helpers for the web app: tool ids, config parsing, the tool catalog
 * (from GET /api/agent/tools, or built from STEPS while that endpoint is missing) and memory status.
 */
import { useEffect, useState } from 'react';
import {
  AGENT_APPROVAL_OPTS, AGENT_DEFAULT_MAX_STEPS, AGENT_MAX_STEPS_CAP, AGENT_MEMORY_OPTS, CONNECTORS, STEPS, parseMcpServers, parseToolIds, stepColor, triggerOf,
  type AgentMemoryStatus, type AgentToolInfo, type AgentToolStatus, type FlowNode, type McpServerConfig, type StepRun, type Workflow,
} from '@estraflow/core';
import { api, isMissing } from '../api';
import { useStore } from '../state/store';

// Shared contract types and helpers live in @estraflow/core (packages/core/src/agent.ts).
export type { AgentToolInfo, AgentToolKind } from '@estraflow/core';
export type MemoryStatus = AgentMemoryStatus;
export type McpServer = McpServerConfig;
export type ToolCallStatus = AgentToolStatus;
/** A tool call as shown in the UI (fields optional: live sub-steps may not have them all yet). */
export interface ToolCall { tool: string; input?: unknown; output?: unknown; status: ToolCallStatus; ms?: number }
export interface AgentOutput {
  result?: string; toolCalls?: ToolCall[]; steps?: number; stoppedBecause?: string;
  memory?: { backend?: string | null; recalled?: number; stored?: number };
}

export const APPROVAL_OPTS = AGENT_APPROVAL_OPTS;
export const MEMORY_OPTS = AGENT_MEMORY_OPTS;
export const DEFAULT_MAX_STEPS = AGENT_DEFAULT_MAX_STEPS, MAX_STEPS_CAP = AGENT_MAX_STEPS_CAP;
export const MEMORY_HELP: Record<string, string> = {
  Off: 'The agent starts fresh every time.',
  'This conversation': 'It remembers earlier messages in the same chat.',
  'Per contact': 'It remembers facts about each contact across runs.',
  'Whole workspace': 'It shares what it learns across every run in this workspace.',
};

/* ---------------------------------------------------------------- config */

/** Tool ids from node.config.tools (JSON array, or an old comma list). */
export const parseTools = (raw: string | undefined): string[] => parseToolIds(raw);
export const serializeTools = (ids: string[]): string => JSON.stringify([...new Set(ids)]);

export const parseMcp = (raw: string | undefined): McpServer[] => parseMcpServers(raw);
export const serializeMcp = (list: McpServer[]): string => JSON.stringify(list);

/* ------------------------------------------------------------- tool info */

const WRITES = /send|post|append|upsert|create|insert|update|save|delete|draft|build/;

/** Tool list built from the step catalog, used until GET /api/agent/tools is available. */
export function fallbackTools(workflows: Workflow[], activeApps: Set<string>, selfId?: string): AgentToolInfo[] {
  const out: AgentToolInfo[] = [];
  for (const [type, t] of Object.entries(STEPS)) {
    if (t.trigger || t.soon) continue;
    const isTable = type.startsWith('tables.');
    const isWeb = type === 'web.read' || type === 'http';
    if (t.cat !== 'app' && t.cat !== 'hq' && !isTable && !isWeb && type !== 'email.send' && type !== 'doc.build') continue;
    const app = t.conn ?? null;
    const available = !app || activeApps.has(app);
    out.push({
      id: 'step:' + type, label: t.label, app, kind: isTable ? 'table' : isWeb ? 'web' : 'action',
      writes: WRITES.test(type), description: t.desc, available,
      reason: available ? undefined : `Connect ${CONNECTORS[app!]?.name ?? app} first`,
    });
  }
  for (const w of workflows) {
    if (w.id === selfId || triggerOf(w.doc)?.type !== 'trigger.api') continue;
    out.push({ id: 'workflow:' + w.id, label: w.name, app: null, kind: 'workflow', writes: true, description: w.description || 'Run this workflow', available: true });
  }
  out.push(
    { id: 'memory:remember', label: 'Remember a fact', app: null, kind: 'memory', writes: false, description: 'Save something to use in later runs', available: true },
    { id: 'memory:recall', label: 'Recall facts', app: null, kind: 'memory', writes: false, description: 'Look up what it saved before', available: true },
  );
  return out;
}

let toolCache: { ws: string; p: Promise<AgentToolInfo[] | null> } | null = null;
let memCache: { ws: string; p: Promise<MemoryStatus | null> } | null = null;
/** Forget cached agent info (after connecting an app, or when the endpoints appear). */
export function resetAgentCache(): void { toolCache = null; memCache = null; }

/** Tools from the API (null while the endpoint is missing; the caller falls back to `fallbackTools`). */
export function useAgentTools(selfId?: string, nodeId?: string, mcpSig = ''): { tools: AgentToolInfo[]; live: boolean; loading: boolean } {
  const ws = useStore(s => s.me?.workspace.id ?? '');
  const conns = useStore(s => s.connections);
  const workflows = useStore(s => s.workflows);
  const [res, setRes] = useState<{ list: AgentToolInfo[] | null; done: boolean }>({ list: null, done: false });
  const active = new Set(conns.filter(c => c.status === 'active').map(c => c.app));
  // Refetch when the workspace or its connected apps change (a new connection makes tools available).
  const key = ws + '|' + [...active].sort().join(',');
  // With a node, the API also lists that agent's MCP servers (fetched per node, not cached).
  const nodeKey = nodeId ? `${selfId}|${nodeId}|${mcpSig}` : '';
  useEffect(() => {
    let p: Promise<AgentToolInfo[] | null>;
    if (nodeId && selfId) {
      p = new Promise(r => setTimeout(r, mcpSig ? 400 : 0)).then(() => api.agentTools({ workflowId: selfId, nodeId })).catch(() => null);
    } else {
      if (!toolCache || toolCache.ws !== key) toolCache = { ws: key, p: api.agentTools().catch(e => { if (!isMissing(e)) console.warn(e); return null; }) };
      p = toolCache.p;
    }
    let alive = true;
    void p.then(list => { if (alive) setRes(prev => ({ list: list ?? prev.list, done: true })); });
    return () => { alive = false; };
  }, [key, nodeKey, nodeId, selfId, mcpSig]);
  if (res.list) return { tools: res.list, live: true, loading: false };
  return { tools: fallbackTools(workflows, active, selfId), live: false, loading: !res.done };
}

export function useMemoryStatus(): { status: MemoryStatus | null; missing: boolean } {
  const ws = useStore(s => s.me?.workspace.id ?? '');
  const [st, setSt] = useState<{ status: MemoryStatus | null; done: boolean }>({ status: null, done: false });
  useEffect(() => {
    if (!memCache || memCache.ws !== ws) memCache = { ws, p: api.agentMemoryStatus().catch(() => null) };
    let alive = true;
    void memCache.p.then(status => { if (alive) setSt({ status, done: true }); });
    return () => { alive = false; };
  }, [ws]);
  return { status: st.status, missing: st.done && !st.status };
}

/** Plain words for the memory status line. */
export function memoryLine(m: MemoryStatus | null): string {
  if (!m) return 'Memory status is not available yet.';
  if (m.backend === 'graphiti') return m.healthy ? 'Using Graphiti memory.' : 'Graphiti memory is set up but not answering right now.';
  const miss = (m.missing ?? []).join(' ').toLowerCase();
  if (miss.includes('graphiti_url')) return 'Using built-in memory. Graphiti memory is not set up on this server yet.';
  if (miss.includes('openai')) return 'Using built-in memory. Add an OpenAI key to switch on Graphiti.';
  if (m.missing?.length) return `Using built-in memory. To switch on Graphiti, add: ${m.missing.join(', ')}.`;
  return 'Using built-in memory.';
}

/* ------------------------------------------------------------- display */

export interface ToolLook { glyph: string; color: string; label: string; short: string }

/** Icon, colour and names for a tool id. */
export function toolLook(id: string, info?: AgentToolInfo): ToolLook {
  const [kind, ...rest] = id.split(':');
  const tail = rest.join(':');
  if (kind === 'step' && STEPS[tail]) {
    const t = STEPS[tail];
    const label = info?.label ?? t.label;
    return { glyph: t.glyph, color: stepColor(tail), label, short: shortLabel(label) };
  }
  if (kind === 'workflow') { const label = info?.label ?? 'Workflow'; return { glyph: 'WF', color: 'var(--c-core)', label, short: shortLabel(label) }; }
  if (kind === 'mcp') {
    const [server, tool] = [rest[0] ?? '', rest.slice(1).join(':')];
    const label = info?.label ?? (tool === '*' || !tool ? `${server}: all tools` : `${server}: ${tool}`);
    return { glyph: 'MC', color: '#0E9384', label, short: tool === '*' || !tool ? server : tool };
  }
  if (kind === 'memory') { const label = info?.label ?? (tail === 'remember' ? 'Remember a fact' : 'Recall facts'); return { glyph: 'ME', color: 'var(--c-ai)', label, short: tail === 'remember' ? 'Remember' : 'Recall' }; }
  const label = info?.label ?? id;
  return { glyph: '?', color: 'var(--c-core)', label, short: shortLabel(label) };
}
/** "Slack: post message" → "Slack post"; "Data table: find rows" → "Table find". */
export function shortLabel(label: string): string {
  const m = label.match(/^(.+?):\s*(\S+)/);
  const s = m ? `${m[1].replace(/^Data table$/, 'Table').replace(/^Google /, '')} ${m[2]}` : label;
  return s.length > 18 ? s.slice(0, 17) + '…' : s;
}

/** True for the "Agent › <tool>" sub-steps an agent writes for each tool call. */
export const isAgentSub = (s: Pick<StepRun, 'label'>): boolean => /^Agent\s*[›>]/.test(s.label || '');
export const subToolName = (s: Pick<StepRun, 'label'>): string => (s.label || '').replace(/^Agent\s*[›>]\s*/, '');

/** Order steps so each agent's tool calls sit right after it. Returns [index into steps, depth]. */
export function nestSteps(steps: StepRun[]): { i: number; depth: number; subs: number }[] {
  const parentOf = new Map<string, number>();
  steps.forEach((s, i) => { if (!isAgentSub(s) && s.type === 'ai.agent') parentOf.set(s.nodeId, i); });
  const out: { i: number; depth: number; subs: number }[] = [];
  const subsOf = (nodeId: string) => steps.map((s, i) => [s, i] as const).filter(([s]) => isAgentSub(s) && s.nodeId === nodeId).map(([, i]) => i);
  steps.forEach((s, i) => {
    if (isAgentSub(s)) {
      if (!parentOf.has(s.nodeId)) out.push({ i, depth: 0, subs: 0 });
      return;
    }
    const subs = parentOf.get(s.nodeId) === i ? subsOf(s.nodeId) : [];
    out.push({ i, depth: 0, subs: subs.length });
    for (const j of subs) out.push({ i: j, depth: 1, subs: 0 });
  });
  return out;
}

export const isAgentNode = (n: Pick<FlowNode, 'type'>): boolean => n.type === 'ai.agent';
export const asAgentOutput = (o: unknown): AgentOutput | null => (o && typeof o === 'object' && !Array.isArray(o) ? (o as AgentOutput) : null);
