/** Simple mode: the workflow graph read as a recipe (a list with indented groups), and the "+ Add a step" slots. */
import { STEPS, portsOf, reachable, triggerOf, type FlowNode, type WorkflowDoc } from '@estraflow/core';

/** Where a new step goes: it takes over these connections (from, port) and leads to `to`. */
export interface Slot { ins: { from: string; port: string }[]; to: string[] }

export type Item =
  | { kind: 'step'; node: FlowNode; after: Slot; error?: Item[]; errorSlot?: Slot }
  | { kind: 'group'; node: FlowNode; paths: { port: string; items: Item[]; start: Slot }[]; after: Slot }
  | { kind: 'loop'; node: FlowNode; body: Item[]; start: Slot; after: Slot }
  | { kind: 'together'; lanes: Item[][]; after: Slot };

const targets = (doc: WorkflowDoc, from: string, port: string): string[] => doc.edges.filter(e => e.from === from && e.port === port).map(e => e.to);

/** First node (in order from the first start) that every start reaches. */
function joinOf(doc: WorkflowDoc, starts: string[], stop: Set<string>): string | null {
  if (starts.length < 2) return null;
  const sets = starts.map(s => new Set(reachable(doc, s)));
  const order: string[] = []; const seen = new Set<string>(); const q = [starts[0]];
  while (q.length) { const c = q.shift()!; if (seen.has(c)) continue; seen.add(c); order.push(c); for (const t of doc.edges.filter(e => e.from === c).map(e => e.to)) q.push(t); }
  return order.find(id => !stop.has(id) && sets.every(s => s.has(id))) ?? null;
}

interface Ctx { doc: WorkflowDoc; seen: Set<string> }

/** Edges inside a block that lead to the join (or the block's dead ends when there is no join). */
function exitsOf(ctx: Ctx, block: Set<string>, join: string | null, extra: { from: string; port: string }[]): { from: string; port: string }[] {
  const out: { from: string; port: string }[] = [...extra];
  for (const id of block) {
    const n = ctx.doc.nodes.find(x => x.id === id); if (!n) continue;
    if (n.type === 'stop') continue;
    for (const p of portsOf(n.type, n.config)) {
      if (p === 'error' || (n.type === 'loop' && p === 'each')) continue;
      const ts = targets(ctx.doc, id, p);
      if (join ? ts.includes(join) : !ts.length) out.push({ from: id, port: p });
    }
  }
  return out;
}

function seq(ctx: Ctx, starts: string[], stop: Set<string>, block: Set<string>): Item[] {
  if (starts.length > 1) {
    const join = joinOf(ctx.doc, starts, stop);
    const st = new Set(stop); if (join) st.add(join);
    const lanes = starts.map(s => seq(ctx, [s], st, block));
    const lb = new Set<string>(); collect(lanes.flat(), lb);
    for (const id of lb) block.add(id);
    const after: Slot = { ins: exitsOf(ctx, lb, join, []), to: join ? [join] : [] };
    const items: Item[] = [{ kind: 'together', lanes, after }];
    return join ? [...items, ...seq(ctx, [join], stop, block)] : items;
  }
  const items: Item[] = [];
  let cur: string | undefined = starts[0];
  while (cur && !stop.has(cur) && !ctx.seen.has(cur)) {
    const node = ctx.doc.nodes.find(n => n.id === cur);
    if (!node) break;
    ctx.seen.add(cur); block.add(cur);
    const ports = portsOf(node.type, node.config);
    if (node.type === 'loop') {
      const each = targets(ctx.doc, node.id, 'each'), done = targets(ctx.doc, node.id, 'done');
      const inner = new Set<string>();
      const body = seq(ctx, each, new Set([...stop, node.id, ...done]), inner);
      for (const id of inner) block.add(id);
      items.push({ kind: 'loop', node, body, start: { ins: [{ from: node.id, port: 'each' }], to: each }, after: { ins: [{ from: node.id, port: 'done' }], to: done } });
      if (done.length > 1) { items.push(...seq(ctx, done, stop, block)); break; }
      cur = done[0]; continue;
    }
    if (node.type === 'branch' || node.type === 'switch') {
      const outs = ports.map(p => ({ port: p, starts: targets(ctx.doc, node.id, p) }));
      const allStarts = [...new Set(outs.flatMap(o => o.starts))];
      const join = allStarts.length > 1 ? joinOf(ctx.doc, allStarts, stop) : null;
      const st = new Set(stop); if (join) st.add(join);
      const gb = new Set<string>();
      const paths = outs.map(o => ({ port: o.port, items: o.starts.length ? seq(ctx, o.starts, st, gb) : [], start: { ins: [{ from: node.id, port: o.port }], to: o.starts.filter(s => s !== join) } }));
      for (const id of gb) block.add(id);
      const emptyPorts = outs.filter(o => !o.starts.length || (join && o.starts.includes(join))).map(o => ({ from: node.id, port: o.port }));
      const after: Slot = { ins: exitsOf(ctx, gb, join, join ? emptyPorts.filter(e => targets(ctx.doc, e.from, e.port).includes(join)) : emptyPorts), to: join ? [join] : [] };
      items.push({ kind: 'group', node, paths, after });
      cur = join ?? undefined; continue;
    }
    const main = ports.find(p => p !== 'error') ?? 'out';
    const next = targets(ctx.doc, node.id, main);
    const item: Item = { kind: 'step', node, after: { ins: [{ from: node.id, port: main }], to: next } };
    if (ports.includes('error')) {
      const et = targets(ctx.doc, node.id, 'error');
      item.error = et.length ? seq(ctx, et, new Set([...stop, ...next]), block) : [];
      item.errorSlot = { ins: [{ from: node.id, port: 'error' }], to: et };
    }
    items.push(item);
    if (next.length > 1) { items.push(...seq(ctx, next, stop, block)); break; }
    cur = next[0];
  }
  return items;
}

function collect(items: Item[], into: Set<string>): void {
  for (const it of items) {
    if (it.kind === 'together') { it.lanes.forEach(l => collect(l, into)); continue; }
    into.add(it.node.id);
    if (it.kind === 'group') it.paths.forEach(p => collect(p.items, into));
    if (it.kind === 'loop') collect(it.body, into);
    if (it.kind === 'step' && it.error) collect(it.error, into);
  }
}

export interface Recipe { trigger: FlowNode | null; items: Item[]; first: Slot; loose: FlowNode[] }

/** Read the doc as a recipe. Steps not connected to the start are returned as `loose`. */
export function toRecipe(doc: WorkflowDoc): Recipe {
  const t = triggerOf(doc);
  const ctx: Ctx = { doc, seen: new Set() };
  if (!t) return { trigger: null, items: [], first: { ins: [], to: [] }, loose: doc.nodes.filter(n => !STEPS[n.type]?.trigger) };
  ctx.seen.add(t.id);
  const port = portsOf(t.type, t.config)[0] ?? 'out';
  const starts = targets(doc, t.id, port);
  const items = seq(ctx, starts, new Set(), new Set());
  return { trigger: t, items, first: { ins: [{ from: t.id, port }], to: starts }, loose: doc.nodes.filter(n => !ctx.seen.has(n.id) && !STEPS[n.type]?.trigger) };
}

/** Every step in recipe order (for numbering and previews). */
export function orderOf(r: Recipe): FlowNode[] {
  const out: FlowNode[] = [];
  const walk = (items: Item[]) => {
    for (const it of items) {
      if (it.kind === 'together') { it.lanes.forEach(walk); continue; }
      out.push(it.node);
      if (it.kind === 'group') it.paths.forEach(p => walk(p.items));
      if (it.kind === 'loop') walk(it.body);
      if (it.kind === 'step' && it.error) walk(it.error);
    }
  };
  if (r.trigger) out.push(r.trigger);
  walk(r.items);
  return out;
}
