/**
 * The AI agent step ("ai.agent"): the contract shared by the web app, the API and the worker.
 *
 * Tool ids
 *  - 'step:<stepType>'            a connector action, data table, web or HTTP step (e.g. 'step:slack.post')
 *  - 'workflow:<workflowId>'      another workflow that starts with "Called by AI or API" (runs as a child run)
 *  - 'mcp:<server>:<tool>'        one tool of an outside MCP server ('mcp:<server>:*' = all its tools)
 *  - 'memory:remember' / 'memory:recall'
 *
 * HTTP (apps/api/src/routes/agent.ts)
 *  GET  /api/agent/tools?workflowId&nodeId -> AgentToolInfo[]   (with workflowId+nodeId: that agent's MCP servers are listed too)
 *  POST /api/agent/test   AgentTestBody -> { runId }            TEST run of just that agent step; poll GET /api/runs/:id
 *  GET  /api/agent/memory/status -> AgentMemoryStatus
 * Approvals of agent actions use POST /api/runs/:id/decision like any approval step.
 */
import { z } from 'zod';
import { STEPS, CONNECTORS, type FieldDef } from './steps.js';
import { toolName } from './graph.js';
import type { Connection, WorkflowDoc } from './types.js';

export type AgentToolKind = 'action' | 'table' | 'web' | 'workflow' | 'mcp' | 'memory';
export interface AgentToolInfo {
  id: string; label: string; app: string | null; kind: AgentToolKind; writes: boolean; description: string; available: boolean; reason?: string;
}
export type AgentToolStatus = 'ok' | 'error' | 'declined' | 'skipped';
export interface AgentToolCall { tool: string; input: unknown; output: unknown; status: AgentToolStatus; ms: number }
export type AgentStopReason = 'done' | 'max_steps' | 'time_limit' | 'refusal' | 'error';
export type MemoryBackend = 'graphiti' | 'postgres';
export interface AgentOutput {
  result: string; toolCalls: AgentToolCall[]; steps: number; stoppedBecause: AgentStopReason;
  memory: { backend: MemoryBackend | null; recalled: number; stored: number };
}
export interface AgentMemoryStatus { backend: MemoryBackend; healthy: boolean; missing?: string[] }
export interface McpServerConfig { name: string; url: string; headers?: Record<string, string> }

export const AGENT_APPROVAL_OPTS = ['Before actions that change data', 'Before every action', 'Never (not recommended)'] as const;
export type AgentApproval = typeof AGENT_APPROVAL_OPTS[number];
export const AGENT_MEMORY_OPTS = ['Off', 'This conversation', 'Per contact', 'Whole workspace'] as const;
export type AgentMemoryScope = typeof AGENT_MEMORY_OPTS[number];
export const AGENT_DEFAULT_MAX_STEPS = 8, AGENT_MAX_STEPS_CAP = 30;
/** Time the agent may spend working (model and tool calls). Waiting for a person to approve does not count. */
export const AGENT_TIME_LIMIT_S = 300;
export const AGENT_MAX_OUTPUT_TOKENS = 8000;

/** POST /api/agent/test. `config` (optional) is the node's unsaved draft config; otherwise the saved draft is used. */
export const AgentTestBody = z.object({
  workflowId: z.string().min(1), nodeId: z.string().min(1), message: z.string().min(1).max(20_000),
  sessionId: z.string().max(200).optional(), config: z.record(z.string(), z.string()).optional(),
});

// ---------- tool ids ----------
/** Steps an agent may call, besides connector actions. */
const CORE_TOOL_STEPS: Record<string, AgentToolKind> = { 'tables.find': 'table', 'tables.insert': 'table', 'tables.update': 'table', 'web.read': 'web', 'http': 'web' };
/** Connector actions that only read. Every other connector action sends or changes data. */
const READ_ACTION = /\.(read|find|events|calendar)$/;

/** Is this step type usable as an agent tool? */
export function isAgentStepTool(type: string): boolean {
  const T = STEPS[type]; if (!T || T.trigger || T.soon) return false;
  return !!CORE_TOOL_STEPS[type] || (!!T.conn && T.cat === 'app');
}
/** Does a step tool send or change data? HTTP counts as a write except GET (see toolWrites). */
export function stepWrites(type: string): boolean {
  if (type === 'tables.find' || type === 'web.read') return false;
  if (CORE_TOOL_STEPS[type]) return true; // tables.insert/update, http
  return !READ_ACTION.test(type);
}
/** Does this particular call write? Like stepWrites, but an HTTP GET is a read. */
export function toolWrites(info: { id: string; writes: boolean }, input: unknown): boolean {
  if (info.id === 'step:http') return String((input as any)?.method ?? 'GET').toUpperCase() !== 'GET';
  return info.writes;
}

/** Tool ids from config.tools: a JSON array of ids, or the old comma list ("slack.post, hubspot.upsert"). */
export function parseToolIds(raw: string | undefined): string[] {
  const s = (raw ?? '').trim(); if (!s) return [];
  let list: unknown[] = [];
  if (s.startsWith('[')) { try { const v = JSON.parse(s); if (Array.isArray(v)) list = v; } catch { /* fall back to the comma list */ } }
  if (!list.length) list = s.split(',');
  const out: string[] = [];
  for (const x of list) {
    const t = String(x ?? '').trim(); if (!t) continue;
    const id = /^(step|workflow|mcp|memory):/.test(t) ? t : `step:${t}`;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}
/** Outside MCP servers from config.mcpServers (JSON array of {name,url,headers?}). Bad entries are dropped. */
export function parseMcpServers(raw: string | undefined): McpServerConfig[] {
  let v: unknown; try { v = JSON.parse((raw ?? '').trim() || '[]'); } catch { return []; }
  if (!Array.isArray(v)) return [];
  const out: McpServerConfig[] = [];
  for (const s of v as any[]) {
    const name = String(s?.name ?? '').trim(), url = String(s?.url ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name) || !/^https?:\/\//i.test(url) || out.some(o => o.name === name)) continue;
    const headers: Record<string, string> = {};
    if (s.headers && typeof s.headers === 'object') for (const [k, val] of Object.entries(s.headers)) headers[String(k)] = String(val);
    out.push({ name, url, ...(Object.keys(headers).length ? { headers } : {}) });
  }
  return out;
}
/** Fixed settings per tool from config.toolConfig: {"step:slack.post": {"channel": "#sales"}}. Pinned fields are not asked of the model. */
export function parseToolConfig(raw: string | undefined): Record<string, Record<string, string>> {
  let v: unknown; try { v = JSON.parse((raw ?? '').trim() || '{}'); } catch { return {}; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, Record<string, string>> = {};
  for (const [id, cfg] of Object.entries(v as Record<string, unknown>)) {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
    out[id] = Object.fromEntries(Object.entries(cfg).map(([k, x]) => [k, typeof x === 'string' ? x : JSON.stringify(x)]));
  }
  return out;
}

export interface AgentLimits { maxSteps: number; timeLimitMs: number; maxTokens: number }
export function agentLimits(config: Record<string, string | undefined>): AgentLimits {
  const n = Number.parseInt(String(config.maxSteps ?? ''), 10);
  return { maxSteps: Number.isFinite(n) && n > 0 ? Math.min(n, AGENT_MAX_STEPS_CAP) : AGENT_DEFAULT_MAX_STEPS, timeLimitMs: AGENT_TIME_LIMIT_S * 1000, maxTokens: AGENT_MAX_OUTPUT_TOKENS };
}
export function agentApproval(config: Record<string, string | undefined>): AgentApproval {
  return (AGENT_APPROVAL_OPTS as readonly string[]).includes(config.approval ?? '') ? config.approval as AgentApproval : 'Before actions that change data';
}
export function agentMemoryScope(config: Record<string, string | undefined>): AgentMemoryScope {
  return (AGENT_MEMORY_OPTS as readonly string[]).includes(config.memory ?? '') ? config.memory as AgentMemoryScope : 'Off';
}
/** Does a call need a person's approval first? Memory tools never do. */
export function needsApproval(mode: AgentApproval, kind: AgentToolKind, writes: boolean): boolean {
  if (kind === 'memory' || mode === 'Never (not recommended)') return false;
  return mode === 'Before every action' || writes;
}

/** Name the model sees for a tool id: letters, digits, _ and -, at most 64 characters. */
export function modelToolName(id: string, label?: string): string {
  const [kind, ...rest] = id.split(':');
  const body = kind === 'workflow' && label ? toolName(label) : rest.join('_');
  return `${kind}_${body}`.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/_+/g, '_').slice(0, 64);
}

// ---------- input schemas ----------
/** JSON Schema used for every provider (mapped per provider). Strict-mode ready: every property is required,
 *  optional ones accept null, and no other properties are allowed. */
export interface ToolSchema { type: 'object'; properties: Record<string, any>; required: string[]; additionalProperties: false }

const fieldSchema = (f: FieldDef, required: boolean) => {
  const desc = [f.l, f.h, f.t === 'code' ? 'Write JSON as text.' : '', f.d ? `Example: ${String(f.d).slice(0, 120)}` : ''].filter(Boolean).join(' ');
  if (f.t === 'select' && f.o?.length) return required ? { type: 'string', enum: [...f.o], description: desc } : { type: ['string', 'null'], enum: [...f.o, null], description: desc };
  return { type: required ? 'string' : ['string', 'null'], description: desc };
};
/** Fields the model never fills: the account (chosen by EstraFlow) and HTTP auth (not supported yet). */
const HIDDEN_FIELDS = new Set(['connection', 'auth']);

/** Input schema of a step tool. Pinned fields are left out (their values are fixed). */
export function stepToolSchema(type: string, pinned: Record<string, string> = {}): ToolSchema {
  const T = STEPS[type], properties: Record<string, any> = {}, required: string[] = [];
  for (const f of T?.fields ?? []) {
    if (HIDDEN_FIELDS.has(f.k) || pinned[f.k] !== undefined) continue;
    properties[f.k] = fieldSchema(f, !!f.req); required.push(f.k);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}
/** Input schema of a workflow tool, from its "Called by AI or API" inputs list. */
export function workflowToolSchema(doc: WorkflowDoc): ToolSchema {
  const t = doc.nodes.find(n => n.type === 'trigger.api');
  const names = (t?.config.inputs ?? '').split(',').map(s => s.trim()).filter(s => /^[A-Za-z0-9_-]{1,64}$/.test(s));
  return { type: 'object', properties: Object.fromEntries(names.map(n => [n, { type: ['string', 'null'], description: `Input “${n}”` }])), required: names, additionalProperties: false };
}
export const MEMORY_TOOL_SCHEMAS: Record<string, ToolSchema> = {
  'memory:remember': { type: 'object', properties: { fact: { type: 'string', description: 'One short fact worth keeping for later, in plain words.' } }, required: ['fact'], additionalProperties: false },
  'memory:recall': { type: 'object', properties: { query: { type: 'string', description: 'What to look up in memory.' } }, required: ['query'], additionalProperties: false },
};

// ---------- the catalogue ----------
export interface CatalogueInput {
  connections: Pick<Connection, 'app' | 'status'>[];
  workflows: { id: string; name: string; description?: string; status?: string; doc: WorkflowDoc }[];
  /** The workflow the agent is in (not offered as its own tool). */
  selfWorkflowId?: string;
  /** Tools of outside MCP servers, when known (listed by the caller). */
  mcp?: { server: string; tools: { name: string; description?: string; readOnly?: boolean }[]; error?: string }[];
}
/** Every tool an agent in this workspace could use, with whether it can be used now. */
export function agentToolCatalogue(p: CatalogueInput): AgentToolInfo[] {
  const out: AgentToolInfo[] = [];
  const active = new Set(p.connections.filter(c => c.status === 'active').map(c => c.app));
  for (const [type, T] of Object.entries(STEPS)) {
    if (!isAgentStepTool(type)) continue;
    const kind: AgentToolKind = CORE_TOOL_STEPS[type] ?? 'action';
    const app = T.conn ? CONNECTORS[T.conn]?.name ?? T.conn : null;
    const ok = !T.conn || active.has(T.conn);
    out.push({ id: `step:${type}`, label: T.label, app, kind, writes: stepWrites(type),
      description: type === 'http' ? `${T.desc}. GET requests only read; other methods count as changing data.` : T.desc,
      available: ok, ...(ok ? {} : { reason: `Connect a ${app} account first.` }) });
  }
  for (const w of p.workflows) {
    if (w.id === p.selfWorkflowId) continue;
    if (!w.doc?.nodes?.some(n => n.type === 'trigger.api')) continue;
    out.push({ id: `workflow:${w.id}`, label: w.name, app: null, kind: 'workflow', writes: true,
      description: (w.description || `Runs the workflow “${w.name}”.`).slice(0, 300), available: w.status !== 'paused',
      ...(w.status === 'paused' ? { reason: 'This workflow is paused.' } : w.status !== 'live' ? { reason: 'Test runs use its draft; live runs need it published.' } : {}) });
  }
  for (const m of p.mcp ?? []) {
    out.push({ id: `mcp:${m.server}:*`, label: `${m.server}: all tools`, app: m.server, kind: 'mcp', writes: true, description: `Every tool of the MCP server “${m.server}”.`,
      available: !m.error, ...(m.error ? { reason: m.error } : {}) });
    for (const t of m.tools) out.push({ id: `mcp:${m.server}:${t.name}`, label: `${m.server}: ${t.name}`, app: m.server, kind: 'mcp', writes: !t.readOnly,
      description: (t.description ?? '').slice(0, 300), available: !m.error });
  }
  out.push({ id: 'memory:remember', label: 'Remember a fact', app: null, kind: 'memory', writes: false, description: 'Keep a short fact for later runs. Needs memory turned on.', available: true });
  out.push({ id: 'memory:recall', label: 'Look up memory', app: null, kind: 'memory', writes: false, description: 'Search facts kept from earlier runs. Needs memory turned on.', available: true });
  return out;
}
