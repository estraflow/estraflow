/**
 * Turning a workflow document written by an AI (MCP create_workflow or the in-app assistant) into a valid WorkflowDoc.
 * Checks step types, keys, edges and ports, fills defaults, lays steps out left to right, and lists what still needs a person.
 */
import { z } from 'zod';
import {
  STEPS, CONNECTORS, defaults, portsOf, nodeIssues, triggerOf,
  type WorkflowDoc, type FlowNode, type FlowEdge, type Connection,
} from '@estraflow/core';
import { webUrl } from '@estraflow/backend';

const configValue = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.unknown()), z.record(z.string(), z.unknown())]);
export const LooseNode = z.object({
  id: z.string().max(64).optional(),
  type: z.string().max(64),
  key: z.string().max(48).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  config: z.record(z.string(), configValue).optional(),
});
/** `from` and `to` may be a step id or a step key. */
export const LooseEdge = z.object({ id: z.string().max(64).optional(), from: z.string().max(64), to: z.string().max(64), port: z.string().max(64).optional() });
export const LooseDoc = z.object({ nodes: z.array(LooseNode).min(1).max(60), edges: z.array(LooseEdge).max(200).default([]) });
export type LooseDocT = z.infer<typeof LooseDoc>;

export interface Normalized { doc: WorkflowDoc; errors: string[]; notes: string[] }

const COL_W = 290, ROW_H = 150, X0 = 40, Y0 = 200;
const asConfigString = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));
const cleanKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, '_$1').slice(0, 40);

/**
 * Validate and complete a loose document. `errors` are problems that make the document unusable
 * (unknown step types, broken edges); `notes` describe what was fixed on the way.
 * With `relayout` (or when any step has no position) steps are placed left to right by depth from the trigger.
 */
export function normalizeDoc(input: LooseDocT, opts: { relayout?: boolean } = {}): Normalized {
  const errors: string[] = [], notes: string[] = [];
  const nodes: FlowNode[] = [];
  const usedIds = new Set<string>(), usedKeys = new Set<string>();
  const alias = new Map<string, string>(); // given id or key -> final id

  input.nodes.forEach((n, i) => {
    const T = STEPS[n.type];
    if (!T) { errors.push(`Step ${i + 1} has an unknown type “${n.type}”. Use list_connectors or the step catalogue for valid types.`); return; }
    if (T.soon) notes.push(`“${T.label}” is not available yet, so it will not run.`);
    let id = n.id && /^[A-Za-z0-9_-]+$/.test(n.id) && !usedIds.has(n.id) ? n.id : '';
    if (!id) { let k = nodes.length + 1; while (usedIds.has(`n${k}`)) k++; id = `n${k}`; }
    usedIds.add(id);
    let base = cleanKey(n.key || T.key) || T.key, key = base, k = 2;
    while (usedKeys.has(key)) key = `${base}_${k++}`;
    if (n.key && key !== cleanKey(n.key)) notes.push(`Step key “${n.key}” was already used or invalid, so it became “${key}”.`);
    usedKeys.add(key);
    const known = new Set(T.fields.map(f => f.k));
    const config: Record<string, string> = { ...defaults(n.type) };
    const dropped: string[] = [];
    for (const [ck, cv] of Object.entries(n.config ?? {})) {
      if (known.has(ck) || ck.startsWith('_') || ck === 'connection') config[ck] = asConfigString(cv);
      else dropped.push(ck);
    }
    if (dropped.length) notes.push(`Ignored unknown settings on “${key}”: ${dropped.join(', ')}.`);
    for (const f of T.fields) if (f.t === 'select' && f.o?.length && config[f.k] && !f.o.includes(config[f.k])) {
      notes.push(`“${f.l}” on “${key}” must be one of: ${f.o.join(', ')}. It was set to “${f.d ?? f.o[0]}”.`);
      config[f.k] = f.d ?? f.o[0];
    }
    if (T.conn && config.connection === undefined) config.connection = '';
    nodes.push({ id, type: n.type, key, x: n.x ?? NaN, y: n.y ?? NaN, config });
    if (n.id) alias.set(n.id, id);
    if (n.key && !alias.has(n.key)) alias.set(n.key, id);
    alias.set(id, id); alias.set(key, id);
  });

  const triggers = nodes.filter(n => STEPS[n.type].trigger);
  if (!triggers.length) errors.push('The workflow needs exactly one trigger step (a type starting with “trigger.”).');
  if (triggers.length > 1) errors.push(`The workflow has ${triggers.length} triggers; keep exactly one.`);

  const edges: FlowEdge[] = [], seenEdge = new Set<string>();
  input.edges.forEach((e, i) => {
    const from = alias.get(e.from), to = alias.get(e.to);
    if (!from || !to) { errors.push(`Connection ${i + 1} points to a step that does not exist (${!from ? e.from : e.to}).`); return; }
    if (from === to) { errors.push(`Connection ${i + 1} connects a step to itself.`); return; }
    const src = nodes.find(n => n.id === from)!, dst = nodes.find(n => n.id === to)!;
    if (STEPS[dst.type].trigger) { errors.push(`Connection ${i + 1} goes into the trigger “${dst.key}”. Triggers only start a flow.`); return; }
    const ports = portsOf(src.type, src.config);
    let port = e.port || 'out';
    if (!ports.includes(port)) {
      if (ports.length === 1) { notes.push(`Connection from “${src.key}” used port “${port}”; it became “${ports[0]}”.`); port = ports[0]; }
      else { errors.push(`“${src.key}” has the ports ${ports.join(', ')}; “${port}” is not one of them.`); return; }
    }
    const sig = `${from}>${to}>${port}`; if (seenEdge.has(sig)) return; seenEdge.add(sig);
    edges.push({ id: e.id && /^[A-Za-z0-9_-]+$/.test(e.id) && !edges.some(x => x.id === e.id) ? e.id : `e${edges.length + 1}`, from, to, port });
  });

  const doc: WorkflowDoc = { nodes, edges };
  if (opts.relayout || nodes.some(n => !Number.isFinite(n.x) || !Number.isFinite(n.y))) layout(doc);
  return { doc, errors, notes };
}

/** Left-to-right layout: column = longest path from the trigger, rows centred around y=200. */
export function layout(doc: WorkflowDoc): WorkflowDoc {
  const depth = new Map<string, number>();
  const start = triggerOf(doc)?.id ?? doc.nodes[0]?.id;
  if (start) {
    depth.set(start, 0);
    // Longest-path depth, bounded so cycles cannot loop forever.
    for (let pass = 0; pass < doc.nodes.length; pass++) {
      let changed = false;
      for (const e of doc.edges) {
        const d = depth.get(e.from); if (d === undefined) continue;
        if ((depth.get(e.to) ?? -1) < d + 1 && d + 1 < doc.nodes.length) { depth.set(e.to, d + 1); changed = true; }
      }
      if (!changed) break;
    }
  }
  let maxDepth = Math.max(0, ...depth.values());
  for (const n of doc.nodes) if (!depth.has(n.id)) depth.set(n.id, ++maxDepth); // unconnected steps go at the end
  const cols = new Map<number, FlowNode[]>();
  for (const n of doc.nodes) { const d = depth.get(n.id)!; cols.set(d, [...(cols.get(d) ?? []), n]); }
  for (const [d, list] of cols) list.forEach((n, i) => { n.x = X0 + d * COL_W; n.y = Math.round(Y0 + (i - (list.length - 1) / 2) * ROW_H); });
  return doc;
}

export interface MissingConnection { app: string; name: string; steps: string[]; connect_url: string }
/** Apps the document uses that have no active account in the workspace, with a one-click link to connect each. */
export function missingConnections(doc: WorkflowDoc, conns: Connection[]): MissingConnection[] {
  const out = new Map<string, MissingConnection>();
  for (const n of doc.nodes) {
    const app = STEPS[n.type]?.conn; if (!app) continue;
    const chosen = conns.find(c => c.id === n.config.connection && c.status === 'active');
    if (chosen || conns.some(c => c.app === app && c.status === 'active')) continue;
    const m = out.get(app) ?? { app, name: CONNECTORS[app]?.name ?? app, steps: [], connect_url: connectUrl(app) };
    m.steps.push(n.key); out.set(app, m);
  }
  return [...out.values()];
}
export const connectUrl = (app: string) => `${webUrl()}/#/connections?connect=${encodeURIComponent(app)}`;

export interface StepProblem { step: string | null; text: string; warning: boolean }
/** Everything a person still has to fix, per step (warnings are soft). */
export function docProblems(doc: WorkflowDoc, conns: Connection[]): StepProblem[] {
  const out: StepProblem[] = [];
  if (!triggerOf(doc)) out.push({ step: null, text: 'Add a trigger so the workflow knows when to start', warning: false });
  for (const n of doc.nodes) for (const i of nodeIssues(doc, n, conns)) out.push({ step: n.key, text: i.text, warning: !!i.soft });
  return out;
}
