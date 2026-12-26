import type { FlowNode, WorkflowDoc, Connection } from './types.js';
import { STEPS, CONNECTORS, portsOf, MAX_TIMEOUT_S } from './steps.js';

export const NODE_W = 232, NODE_H = 68;
export function triggerOf(doc: WorkflowDoc): FlowNode | undefined { return doc.nodes.find(n => STEPS[n.type]?.trigger); }
export function nodeById(doc: WorkflowDoc, id: string): FlowNode | undefined { return doc.nodes.find(n => n.id === id); }
/** Ids reachable from a node, including itself. */
export function reachable(doc: WorkflowDoc, id: string): string[] {
  const seen = new Set([id]), q = [id];
  while (q.length) { const c = q.shift()!; for (const e of doc.edges) if (e.from === c && !seen.has(e.to)) { seen.add(e.to); q.push(e.to); } }
  return [...seen];
}
/** Ids a run can reach from a node: like `reachable`, but only along paths the step really has
 *  (an edge from a removed switch case or an unused error path is not followed). Loop "each" paths are included. */
export function runnable(doc: WorkflowDoc, id: string): Set<string> {
  const byId = new Map(doc.nodes.map(n => [n.id, n]));
  const seen = new Set([id]), q = [id];
  while (q.length) {
    const c = q.shift()!, n = byId.get(c); if (!n) continue;
    const ports = portsOf(n.type, n.config);
    for (const e of doc.edges) if (e.from === c && ports.includes(e.port) && !seen.has(e.to)) { seen.add(e.to); q.push(e.to); }
  }
  return seen;
}
function reach(doc: WorkflowDoc, starts: string[], stop: Set<string>): Set<string> {
  const seen = new Set<string>(), q = starts.filter(s => !stop.has(s));
  for (const s of q) seen.add(s);
  while (q.length) { const c = q.shift()!; for (const e of doc.edges) if (e.from === c && !seen.has(e.to) && !stop.has(e.to)) { seen.add(e.to); q.push(e.to); } }
  return seen;
}
/** The steps a "For each" repeats: everything reachable from its "each" path that is not also reachable from its
 *  "done" path. Edges back to the loop itself are not followed. The loop node is never part of its own region. */
export function loopRegion(doc: WorkflowDoc, loopId: string): Set<string> {
  const stop = new Set([loopId]);
  const from = (port: string) => doc.edges.filter(e => e.from === loopId && e.port === port).map(e => e.to);
  const each = reach(doc, from('each'), stop), done = reach(doc, from('done'), stop);
  for (const id of done) each.delete(id);
  return each;
}
/** For every step inside a loop: the id of the innermost loop that repeats it. Steps outside every loop are absent. */
export function loopOwners(doc: WorkflowDoc): Map<string, string> {
  const regions = doc.nodes.filter(n => n.type === 'loop').map(n => ({ id: n.id, region: loopRegion(doc, n.id) }))
    .sort((a, b) => b.region.size - a.region.size); // outermost first, so inner loops overwrite
  const owner = new Map<string, string>();
  for (const { id, region } of regions) for (const n of region) owner.set(n, id);
  return owner;
}
/** Steps that run before a node (its ancestors). */
export function ancestors(doc: WorkflowDoc, id: string): FlowNode[] {
  const seen = new Set<string>(), q = [id];
  while (q.length) { const c = q.shift()!; for (const e of doc.edges) if (e.to === c && !seen.has(e.from)) { seen.add(e.from); q.push(e.from); } }
  return doc.nodes.filter(n => seen.has(n.id));
}
export function uniqueKey(doc: WorkflowDoc, base: string): string {
  let k = base, i = 2; while (doc.nodes.some(n => n.key === k)) k = `${base}_${i++}`; return k;
}
/** snake_case name an AI app sees for a workflow. */
export function toolName(name: string): string {
  return (name || 'workflow').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'workflow';
}
export function triggerSummary(doc: WorkflowDoc): string {
  const t = triggerOf(doc); if (!t) return 'No trigger yet'; const c = t.config;
  const map: Record<string, string> = {
    'trigger.schedule': `${c.when} (${c.tz})`, 'trigger.form': `When the “${c.title}” form is submitted`, 'trigger.webhook': 'When its webhook URL is called',
    'trigger.mailbox': `When an email arrives at ${c.address}`, 'trigger.gmail': 'When a matching Gmail email arrives', 'trigger.outlook': `When an email arrives in Outlook › ${c.folder}`,
    'trigger.razorpay': `On Razorpay ${c.event}`, 'trigger.stripe': `On Stripe ${c.event}`,
    'trigger.api': 'When Claude, ChatGPT, the API or another workflow calls it', 'trigger.chat': 'When someone writes in the chat widget', 'trigger.manual': 'Only when you press Run',
    'trigger.typeform': 'When a Typeform response arrives', 'trigger.calendly': 'When someone books on Calendly', 'trigger.metaleads': 'When a Facebook or Instagram lead comes in',
  };
  return map[t.type] || STEPS[t.type].label;
}
/** Apps a workflow sends to or changes. */
export function writesTo(doc: WorkflowDoc): string[] {
  return [...new Set(doc.nodes.filter(n => STEPS[n.type]?.conn && !STEPS[n.type].trigger && /send|post|append|upsert|create|save/.test(n.type)).map(n => CONNECTORS[STEPS[n.type].conn!].name))];
}

export interface Issue { nodeId: string | null; text: string; short?: string; soft?: boolean }
/** What must be fixed before a step can run. `soft` issues are warnings only. */
export function nodeIssues(doc: WorkflowDoc, n: FlowNode, conns: Connection[]): Issue[] {
  const T = STEPS[n.type], out: Issue[] = [];
  if (!T) return [{ nodeId: n.id, text: `Unknown step type “${n.type}”`, short: 'unknown step' }];
  if (T.conn) {
    const c = conns.find(x => x.id === n.config.connection);
    if (!c) out.push({ nodeId: n.id, text: `Choose a ${CONNECTORS[T.conn].name} account`, short: 'connect account' });
    else if (c.status !== 'active') out.push({ nodeId: n.id, text: `Reconnect ${CONNECTORS[T.conn].name}`, short: 'reconnect' });
  }
  for (const f of T.fields) if (f.req && !String(n.config[f.k] ?? '').trim()) out.push({ nodeId: n.id, text: `“${f.l}” is required`, short: 'needs setup' });
  if (!T.trigger && !doc.edges.some(e => e.to === n.id)) out.push({ nodeId: n.id, text: 'Not connected to the flow, so it never runs', soft: true });

  const ports = portsOf(n.type, n.config), outEdges = doc.edges.filter(e => e.from === n.id);
  const stale = [...new Set(outEdges.filter(e => !ports.includes(e.port)).map(e => e.port))];
  if (stale.length) out.push({ nodeId: n.id, text: `A connection leaves from a path this step no longer has (${stale.map(p => `“${p}”`).join(', ')}), so it never runs`, short: 'old path', soft: true });
  if (n.type === 'switch') {
    const cases = (n.config.cases || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    if (new Set(cases).size !== cases.length) out.push({ nodeId: n.id, text: 'Each path needs a different value', short: 'repeated path' });
    if (cases.includes('other')) out.push({ nodeId: n.id, text: '“other” is already the path for anything else; pick another name', short: 'repeated path' });
  }
  if (n.type === 'loop' && !outEdges.some(e => e.port === 'each')) out.push({ nodeId: n.id, text: 'Connect steps to the “each” path; nothing repeats yet', soft: true });
  if (n.type === 'loop' && n.config.max && !(Number(n.config.max) >= 1)) out.push({ nodeId: n.id, text: '“Stop after” must be a number of 1 or more', short: 'needs setup' });
  if (n.type === 'stop' && outEdges.length) out.push({ nodeId: n.id, text: 'Steps after Stop never run', soft: true });
  if (!T.trigger && !T.noSettings) {
    const t = n.config._timeout;
    if (t !== undefined && t !== '' && !(Number(t) > 0 && Number(t) <= MAX_TIMEOUT_S)) out.push({ nodeId: n.id, text: `“Time limit” must be between 1 and ${MAX_TIMEOUT_S} seconds`, short: 'needs setup' });
    if (n.config._onError === 'Go to the error path' && !outEdges.some(e => e.port === 'error')) out.push({ nodeId: n.id, text: 'Connect the error path, or a failure here ends that path quietly', soft: true });
  }
  // A connection back to an earlier step is ignored by the engine (each step runs once per run, or once per loop item).
  for (const e of outEdges) {
    if (!reachable(doc, e.to).includes(n.id)) continue;
    const intoOwnLoop = doc.nodes.find(x => x.id === e.to)?.type === 'loop' && loopRegion(doc, e.to).has(n.id);
    if (!intoOwnLoop) { out.push({ nodeId: n.id, text: 'A connection goes back to an earlier step and is ignored. Use “For each” to repeat steps.', short: 'loop back', soft: true }); break; }
  }
  return out;
}
export function workflowIssues(doc: WorkflowDoc, conns: Connection[]): Issue[] {
  const list = doc.nodes.flatMap(n => nodeIssues(doc, n, conns).filter(i => !i.soft));
  if (doc.nodes.length && !triggerOf(doc)) list.unshift({ nodeId: null, text: 'Add a trigger so the workflow knows when to start' });
  return list;
}
/** Blocking issues among steps a run would reach. */
export function runIssues(doc: WorkflowDoc, conns: Connection[]): Issue[] {
  const t = triggerOf(doc); if (!t) return [{ nodeId: null, text: 'Add a trigger first' }];
  const ids = runnable(doc, t.id);
  return doc.nodes.filter(n => ids.has(n.id)).flatMap(n => nodeIssues(doc, n, conns).filter(i => !i.soft));
}
