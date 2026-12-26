/**
 * Temporal workflow code: the interpreter that walks a workflow document.
 * Must stay deterministic: no I/O, no network, no real clocks or randomness deciding the path. Every side effect
 * happens in an activity (activities.ts). Helpers imported from @estraflow/core are pure functions.
 *
 * How a run walks the graph
 * - From the trigger, steps run one at a time in breadth-first order (fan-out is sequential, not parallel).
 * - A step reached by several paths runs once per run (or once per loop item): the first arrival runs it and later
 *   arrivals are ignored. There is no "wait for all inputs" join.
 * - Edges that go back to an earlier step are ignored for the same reason; "For each" is the only way to repeat.
 * - Each step's output is stored in ctx[step.key], so later steps can use {{key.field}}.
 */
import {
  proxyActivities, sleep, defineSignal, setHandler, condition, executeChild, workflowInfo, isCancellation,
  ActivityFailure, ApplicationFailure, ChildWorkflowFailure, TimeoutFailure,
} from '@temporalio/workflow';
import type * as activities from './activities.js';
import {
  STEPS, delaySeconds, resolveStr, resolveValue, portsOf, stepSettings, loopOwners, loopRegion, parseToolIds, isWriteStep, previewSentence, previewDetails, toolWrites,
  type WorkflowDoc, type FlowNode, type RunStatus, type OnError, type AgentOutput,
} from '@estraflow/core';
import { runAgentLoop, type LoopEnv, type PlannedTool } from './agent/loop.js';

type Acts = typeof activities;
const bookkeeping = proxyActivities<Acts>({ startToCloseTimeout: '30 seconds', retry: { maximumAttempts: 10 } });

/** Activity proxies for a step's retry and time-limit settings, one per combination. StepError is never retried. */
const proxies = new Map<string, Acts>();
function stepActivities(retries: number, timeoutSeconds: number): Acts {
  const k = `${retries}:${timeoutSeconds}`;
  let p = proxies.get(k);
  if (!p) {
    p = proxyActivities<Acts>({
      startToCloseTimeout: `${timeoutSeconds} seconds`,
      retry: { maximumAttempts: retries + 1, initialInterval: '2s', backoffCoefficient: 2, maximumInterval: '1 minute', nonRetryableErrorTypes: ['StepError'] },
    });
    proxies.set(k, p);
  }
  return p;
}

/** A person approved or rejected an approval step. `by` is who decided (name or email). */
export const decisionSignal = defineSignal<[{ seq: number; approved: boolean; by?: string }]>('decision');

export interface FlowInput {
  runId: string; workspaceId: string; workflowId: string; doc: WorkflowDoc; triggerOutput: unknown; mode: 'test' | 'live';
  /** How many workflows up the chain called this one ("Run another workflow"). 0 or absent for a normal run. */
  depth?: number;
  /** A preview ("Try it") run: steps that send or change data do not run; they say what they would do. Test runs only. */
  preview?: boolean;
  /** Workspace currency for preview sentences (from the profile). */
  currency?: string;
}
/** What a run ends with. `output` is the output of the last step that ran. */
export interface FlowResult { status: RunStatus; output: unknown; error?: string }

export const MAX_SUBFLOW_DEPTH = 5;
export const MAX_LOOP_ITEMS = 1000;
const APPROVAL_TIMEOUT: Record<string, number> = { '1 hour': 3_600_000, '1 day': 86_400_000, '2 days': 172_800_000, '7 days': 604_800_000 };

/** Approval requests from an AI agent expire after this long (the agent then continues without the action). */
const AGENT_APPROVAL_TIMEOUT = APPROVAL_TIMEOUT['2 days'];

function resolveConfig(node: FlowNode, ctx: Record<string, unknown>): Record<string, string> {
  const raw = STEPS[node.type]?.raw ?? [], out: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.config)) out[k] = raw.includes(k) ? v : String(resolveStr(v, ctx));
  return out;
}

/** Ends the whole run (Stop step, a failed step that stops the run, a rejected approval). */
class EndRun { constructor(readonly status: RunStatus, readonly error?: string) {} }
/** A step problem found by the interpreter itself (bad subflow input, too deep). Not retried, like StepError. */
class StepProblem extends Error {}

/** Plain-English text of an activity or child-workflow failure, and whether it was the retryable kind. */
function failureText(e: unknown, timeoutSeconds: number): { text: string; retryable: boolean } {
  let err: any = e;
  if (err instanceof ActivityFailure || err instanceof ChildWorkflowFailure) err = err.cause ?? err;
  if (err instanceof TimeoutFailure) return { text: `It took longer than the ${timeoutSeconds}-second time limit.`, retryable: true };
  if (err instanceof ApplicationFailure) return { text: err.message || 'The step failed.', retryable: err.type !== 'StepError' && !err.nonRetryable };
  if (err instanceof StepProblem) return { text: err.message, retryable: false };
  return { text: String(err?.message ?? err ?? 'The step failed.'), retryable: true };
}

interface StepOutcome { output: unknown; ports: string[] }
type Base = { seq: number; nodeId: string; key: string; type: string; label: string };

class Interpreter {
  private readonly ctx: Record<string, unknown> = {};
  private readonly decisions = new Map<number, { approved: boolean; by?: string }>();
  private readonly byId: Map<string, FlowNode>;
  /** Steps inside a "For each" mapped to the innermost loop that repeats them. They run only inside that loop. */
  private readonly owner: Map<string, string>;
  private seq = 0;
  private last: unknown = null;

  constructor(private readonly input: FlowInput) {
    this.byId = new Map(input.doc.nodes.map(n => [n.id, n]));
    this.owner = loopOwners(input.doc);
    setHandler(decisionSignal, d => { this.decisions.set(d.seq, { approved: d.approved, by: d.by }); });
  }

  async run(): Promise<FlowResult> {
    const { runId, doc } = this.input;
    const trig = doc.nodes.find(n => STEPS[n.type]?.trigger);
    try {
      if (!trig) throw new EndRun('failed', 'This workflow has no trigger.');
      await this.walk([trig.id], null, '');
      await bookkeeping.finishRun(runId, 'success');
      return { status: 'success', output: this.last };
    } catch (e) {
      if (e instanceof EndRun) {
        await bookkeeping.finishRun(runId, e.status, e.error);
        return { status: e.status, output: this.last, ...(e.error ? { error: e.error } : {}) };
      }
      if (isCancellation(e)) throw e; // cancelled from the API, which records the run as stopped
      // Unexpected (e.g. the database stayed unreachable): try to record it so the run does not look stuck.
      const text = `The run hit an internal problem: ${String((e as any)?.message ?? e)}`;
      try { await bookkeeping.finishRun(runId, 'failed', text); } catch { /* nothing more we can do */ }
      return { status: 'failed', output: this.last, error: text };
    }
  }

  /**
   * Run steps breadth-first from `starts`. `loopId` is the loop whose body is being walked (null for the main flow):
   * only steps owned by that loop run here, so a loop body never leaks into the main flow, edges back to the loop
   * are not followed, and the body ends where it has no further edges inside its region.
   * Returns the output of the last step that ran.
   */
  private async walk(starts: string[], loopId: string | null, suffix: string): Promise<unknown> {
    const queue = [...starts], visited = new Set<string>();
    let last: unknown = null;
    while (queue.length) {
      const id = queue.shift()!;
      if (visited.has(id)) continue; // reached by another path already: runs once (see top of file)
      const node = this.byId.get(id);
      if (!node || (this.owner.get(id) ?? null) !== loopId) continue;
      visited.add(id);
      const { output, ports } = await this.runNode(node, suffix);
      this.ctx[node.key] = output;
      this.last = last = output;
      for (const e of this.input.doc.edges) if (e.from === id && ports.includes(e.port) && !visited.has(e.to)) queue.push(e.to);
    }
    return last;
  }

  private base(node: FlowNode, suffix: string): Base {
    return { seq: ++this.seq, nodeId: node.id, key: node.key, type: node.type, label: (STEPS[node.type]?.label ?? node.type) + suffix };
  }

  private async runNode(node: FlowNode, suffix: string): Promise<StepOutcome> {
    const T = STEPS[node.type], base = this.base(node, suffix), { runId } = this.input;
    if (T?.trigger) {
      await bookkeeping.recordStep(runId, { ...base, status: 'success', output: this.input.triggerOutput, ms: 0 });
      return { output: this.input.triggerOutput, ports: ['out'] };
    }
    if (this.input.preview && this.input.mode === 'test') {
      if (node.type === 'approval') return this.previewStep(node, base, { approved: true, decidedBy: 'Preview (approved on its own)' });
      if (node.type === 'subflow') return this.previewStep(node, base);
      if (node.type !== 'ai.agent' && isWriteStep(node.type, resolveConfig(node, this.ctx))) {
        // Nothing is sent, but the account and its permissions are checked, so "Try it" catches what a live run would hit.
        const failed = await this.guarded(node, base, s => stepActivities(0, s.timeout).previewCheck({ workspaceId: this.input.workspaceId, node, cfg: resolveConfig(node, this.ctx) }));
        if ((failed.output as any)?.error !== undefined) return failed;
        return this.previewStep(node, base);
      }
    }
    switch (node.type) {
      case 'approval': return this.approval(node, base);
      case 'delay': return this.delay(node, base);
      case 'stop': return this.stop(node, base);
      case 'loop': return this.loop(node, base, suffix);
      case 'subflow': return this.guarded(node, base, s => this.subflow(node, base, s.retries, s.timeout));
      case 'ai.agent': return this.guarded(node, base, s => this.agent(node, base, s.retries, s.timeout));
      default: return this.guarded(node, base, s => stepActivities(s.retries, s.timeout).runStep({
        runId, workspaceId: this.input.workspaceId, base, node, cfg: resolveConfig(node, this.ctx), ctx: this.ctx, mode: this.input.mode,
      }));
    }
  }

  /** Preview runs: record what a step would do instead of doing it. */
  private async previewStep(node: FlowNode, base: Base, extra: Record<string, unknown> = {}): Promise<StepOutcome> {
    const cfg = resolveConfig(node, this.ctx);
    const output = { preview: true, wouldDo: previewSentence(node.type, cfg, { currency: this.input.currency }), details: previewDetails(cfg), ...extra };
    await bookkeeping.recordStep(this.input.runId, { ...base, status: 'success', input: cfg, output, ms: 0, meta: { preview: true } });
    return { output, ports: [this.portFor(node, output)] };
  }

  /** Run a step with its retry / time-limit / on-error settings and pick the ports to follow. */
  private async guarded(node: FlowNode, base: Base, fn: (s: { retries: number; timeout: number }) => Promise<unknown>): Promise<StepOutcome> {
    const s = stepSettings(node.type, node.config);
    let output: unknown;
    try {
      output = await fn(s);
    } catch (e) {
      if (e instanceof EndRun || isCancellation(e)) throw e;
      const f = failureText(e, s.timeout);
      const text = f.retryable && s.retries > 0 ? `${f.text} (tried ${s.retries + 1} times)` : f.text;
      await bookkeeping.recordStep(this.input.runId, { ...base, status: 'error', error: text });
      return this.onFailure(s.onError, node, base, text);
    }
    return { output, ports: [this.portFor(node, output)] };
  }

  private onFailure(onError: OnError, node: FlowNode, base: Base, text: string): StepOutcome {
    switch (onError) {
      // A failed If / else has no "out" path; continuing takes its "false" path.
      case 'Continue to the next step': return { output: { error: text }, ports: [node.type === 'branch' ? 'false' : 'out'] };
      case 'Go to the error path': return { output: { error: text }, ports: ['error'] };
      default: throw new EndRun('failed', `${base.label}: ${text}`);
    }
  }

  private portFor(node: FlowNode, out: any): string {
    if (node.type === 'branch') return out?.result ? 'true' : 'false';
    if (node.type === 'switch') return typeof out?.path === 'string' ? out.path : 'other';
    // Steps with several outputs (e.g. connector steps) may name the port in their output.
    const ports = portsOf(node.type, node.config).filter(p => p !== 'error');
    if (ports.length > 1 && typeof out?.port === 'string' && ports.includes(out.port)) return out.port;
    return ports.includes('out') ? 'out' : ports[0] ?? 'out';
  }

  private async approval(node: FlowNode, base: Base): Promise<StepOutcome> {
    const { runId } = this.input, cfg = resolveConfig(node, this.ctx);
    await bookkeeping.recordStep(runId, { ...base, status: 'waiting', input: cfg });
    await bookkeeping.setRunStatus(runId, 'waiting');
    const mySeq = base.seq;
    const answered = await condition(() => this.decisions.has(mySeq), APPROVAL_TIMEOUT[cfg.timeout] ?? APPROVAL_TIMEOUT['2 days']);
    const d = answered ? this.decisions.get(mySeq)! : { approved: false, by: undefined };
    const out = { approved: d.approved, decidedBy: answered ? (d.by || 'A person in EstraFlow') : 'Nobody (the request expired)', decidedAt: new Date().toISOString() };
    await bookkeeping.setRunStatus(runId, 'running');
    if (!d.approved) {
      await bookkeeping.recordStep(runId, { ...base, status: 'rejected', output: out });
      this.last = out;
      throw new EndRun('stopped', answered ? `${base.label}: rejected by ${out.decidedBy}.` : `${base.label}: nobody answered in time.`);
    }
    await bookkeeping.recordStep(runId, { ...base, status: 'success', output: out });
    return { output: out, ports: ['out'] };
  }

  private async delay(node: FlowNode, base: Base): Promise<StepOutcome> {
    const requested = delaySeconds({ seconds: String(resolveStr(node.config.seconds, this.ctx) ?? ''), unit: node.config.unit });
    const wait = this.input.mode === 'test' ? Math.min(requested, 5) : requested;
    await bookkeeping.recordStep(this.input.runId, { ...base, status: 'running', input: { seconds: requested } });
    await sleep(wait * 1000);
    const out = { waitedSeconds: wait, requestedSeconds: requested, ...(wait < requested ? { note: 'Test runs wait at most 5 seconds.' } : {}) };
    await bookkeeping.recordStep(this.input.runId, { ...base, status: 'success', output: out, ms: wait * 1000 });
    return { output: out, ports: ['out'] };
  }

  private async stop(node: FlowNode, base: Base): Promise<StepOutcome> {
    const cfg = resolveConfig(node, this.ctx), failed = cfg.outcome === 'Failed', message = (cfg.message ?? '').trim();
    const out = { outcome: failed ? 'Failed' : 'Success', message };
    await bookkeeping.recordStep(this.input.runId, { ...base, status: failed ? 'error' : 'success', input: cfg, output: out, ms: 0, ...(failed ? { error: message || 'Stopped as failed.' } : {}) });
    this.ctx[node.key] = out;
    this.last = out;
    throw new EndRun(failed ? 'failed' : 'success', failed ? (message || `${base.label}: stopped as failed.`) : (message || undefined));
  }

  /** "For each": run the loop body once per item, then continue on "done" with every iteration's last output. */
  private async loop(node: FlowNode, base: Base, suffix: string): Promise<StepOutcome> {
    const { runId, doc } = this.input, cfg = resolveConfig(node, this.ctx);
    let list = resolveValue(node.config.list, this.ctx);
    if (typeof list === 'string') { try { const v = JSON.parse(list); if (Array.isArray(v)) list = v; } catch { /* not JSON */ } }
    if (!Array.isArray(list)) {
      const text = `“List” is not a list (it is ${list === undefined || list === null || list === '' ? 'empty' : typeof list}). Point it at an array, like {{sheet.rows}}.`;
      await bookkeeping.recordStep(runId, { ...base, status: 'error', input: cfg, error: text });
      throw new EndRun('failed', `${base.label}: ${text}`);
    }
    const n = Number.parseInt(cfg.max ?? '', 10), max = Math.min(Number.isFinite(n) && n > 0 ? n : 100, MAX_LOOP_ITEMS);
    const items = list.slice(0, max), total = items.length, skipped = list.length - total;
    await bookkeeping.recordStep(runId, { ...base, status: 'running', input: { items: list.length, max } });

    const region = loopRegion(doc, node.id);
    const starts = doc.edges.filter(e => e.from === node.id && e.port === 'each' && region.has(e.to)).map(e => e.to);
    const results: unknown[] = [];
    for (let index = 0; index < total; index++) {
      this.ctx[node.key] = { item: items[index], index, total };
      results.push((await this.walk(starts, node.id, `${suffix} (item ${index + 1})`)) ?? null);
    }
    const out = { items, results, count: total, ...(skipped ? { total: list.length, skipped } : {}) };
    await bookkeeping.recordStep(runId, { ...base, status: 'success', output: { count: total, results, ...(skipped ? { skipped } : {}) } });
    return { output: out, ports: ['done'] };
  }

  /** "Run another workflow" as a Temporal child workflow. The child keeps its own run record and history. */
  private async subflow(node: FlowNode, base: Base, retries: number, timeout: number): Promise<unknown> {
    const { runId, workspaceId, mode } = this.input, depth = this.input.depth ?? 0;
    const cfg = resolveConfig(node, this.ctx);
    await bookkeeping.recordStep(runId, { ...base, status: 'running', input: cfg });
    if (depth + 1 > MAX_SUBFLOW_DEPTH) throw new StepProblem(`Workflows can run other workflows at most ${MAX_SUBFLOW_DEPTH} levels deep. Check for a workflow that runs itself.`);
    let input: unknown = {};
    if ((cfg.input ?? '').trim()) {
      try { input = JSON.parse(cfg.input); } catch { throw new StepProblem('“Input” is not valid JSON. Write it like {"text": "{{trigger.text}}"} and put text values inside quotes.'); }
    }
    const prep = await stepActivities(retries, timeout).prepareSubflow({ workspaceId, parentRunId: runId, targetId: cfg.workflowId, mode, input });
    // The child is not retried and not bound by this step's time limit: it is a full run (it may wait for an
    // approval) with its own per-step retries and limits, and retrying it could repeat its side effects.
    const res = await executeChild(flowRun, {
      workflowId: prep.temporalId, taskQueue: workflowInfo().taskQueue,
      args: [{ runId: prep.runId, workspaceId, workflowId: cfg.workflowId, doc: prep.doc, triggerOutput: input, mode, depth: depth + 1 }],
    });
    if (res.status === 'failed') throw new StepProblem(`“${prep.name}” failed: ${res.error ?? 'see its run for details'}`);
    const out = { runId: prep.runId, status: res.status, output: res.output ?? null };
    await bookkeeping.recordStep(runId, { ...base, status: 'success', output: out, meta: { workflow: prep.name, version: prep.version } });
    return out;
  }

  /**
   * "AI agent": a tool-calling loop (agent/loop.ts). Each model turn and each tool call is its own activity (or child
   * workflow for workflow tools), recorded as a sub-step "Agent › <tool>". Actions that need approval wait here like an
   * approval step ("Approve: <tool>", status waiting, decision signal); a rejection is told to the model, not the run.
   */
  private async agent(node: FlowNode, base: Base, retries: number, timeout: number): Promise<AgentOutput> {
    const { runId, workspaceId, mode, workflowId } = this.input, preview = !!this.input.preview && mode === 'test';
    // {{trigger.…}} always means the trigger output, whatever the trigger step's key is.
    const actx: Record<string, unknown> = { trigger: this.input.triggerOutput, ...this.ctx };
    const cfg = resolveConfig(node, actx), acts = stepActivities(retries, timeout), t0 = Date.now();
    await bookkeeping.recordStep(runId, { ...base, status: 'running', input: { instructions: cfg.goal, tools: parseToolIds(node.config.tools), approval: cfg.approval, memory: cfg.memory, maxSteps: cfg.maxSteps } });
    const plan = await acts.agentPrepare({ workspaceId, runId, workflowId, node, cfg, ctx: actx, triggerOutput: this.input.triggerOutput, mode });
    const memRef = plan.memory ? { backend: plan.memory.backend, group: plan.memory.group } : null;
    let stored = 0;
    const sub = (label: string): Base => ({ seq: ++this.seq, nodeId: node.id, key: node.key, type: node.type, label });
    const env: LoopEnv = {
      now: () => Date.now(),
      modelTurn: (messages, tools) => acts.agentModelTurn({ workspaceId, modelId: plan.model!.id, system: plan.system, messages, tools, maxTokens: plan.limits.maxTokens }),
      runTool: async (tool, input) => {
        const b = sub(`Agent › ${tool.label}`), s0 = Date.now();
        const meta = { agentTool: { id: tool.id, kind: tool.kind, writes: tool.writes, parentSeq: base.seq } };
        if (preview && toolWrites(tool, input)) {
          const type = tool.id.startsWith('step:') ? tool.id.slice(5) : '';
          const strs = Object.fromEntries(Object.entries(input ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
          const output = { preview: true, wouldDo: type && STEPS[type] ? previewSentence(type, strs, { currency: this.input.currency }) : `Use “${tool.label}”`, details: strs };
          await bookkeeping.recordStep(runId, { ...b, status: 'success', input, output, ms: 0, meta: { ...meta, preview: true } });
          return { output, status: 'ok', ms: 0 };
        }
        await bookkeeping.recordStep(runId, { ...b, status: 'running', input, meta });
        try {
          const output: any = tool.exec.type === 'workflow'
            ? await this.agentWorkflowTool(tool, input, retries, timeout)
            : await acts.agentRunTool({ workspaceId, runId, mode, tool: { id: tool.id, exec: tool.exec }, input, memory: memRef });
          if (tool.exec.type === 'memory' && tool.exec.op === 'remember') stored += Number(output?.stored ?? 0);
          await bookkeeping.recordStep(runId, { ...b, status: 'success', output, ms: Date.now() - s0 });
          return { output, status: 'ok', ms: Date.now() - s0 };
        } catch (e) {
          if (isCancellation(e)) throw e;
          const f = failureText(e, timeout);
          await bookkeeping.recordStep(runId, { ...b, status: 'error', error: f.text, ms: Date.now() - s0 });
          return { output: null, status: 'error', error: f.text, ms: Date.now() - s0 };
        }
      },
      approve: async (tool, input) => {
        if (preview) return { approved: true, by: 'Preview (nothing was done)' };
        const b = sub(`Approve: ${tool.label}`);
        await bookkeeping.recordStep(runId, { ...b, status: 'waiting',
          input: { message: `The AI agent wants to run “${tool.label}” with this input. Approve to let it run, or reject to skip it.`, tool: tool.id, input },
          meta: { agentApproval: { id: tool.id, kind: tool.kind, parentSeq: base.seq } } });
        await bookkeeping.setRunStatus(runId, 'waiting');
        const answered = await condition(() => this.decisions.has(b.seq), AGENT_APPROVAL_TIMEOUT);
        const d = answered ? this.decisions.get(b.seq)! : { approved: false, by: undefined };
        await bookkeeping.setRunStatus(runId, 'running');
        const by = answered ? (d.by || 'A person in EstraFlow') : undefined;
        await bookkeeping.recordStep(runId, { ...b, status: d.approved ? 'success' : 'rejected',
          output: { approved: d.approved, decidedBy: by ?? 'Nobody (the request expired)', decidedAt: new Date().toISOString() } });
        return { approved: d.approved, by };
      },
      skipped: async (tool, name, input, why) => {
        const b = sub(`Agent › ${tool?.label ?? name}`);
        await bookkeeping.recordStep(runId, { ...b, status: 'skipped', input, output: { note: why }, ms: 0 });
      },
    };
    const r = await runAgentLoop(plan, env);
    const warnings = [...plan.warnings];
    if (memRef) {
      const request = [String((this.input.triggerOutput as any)?.message ?? ''), cfg.goal].filter(Boolean).join('\n\n');
      try { stored += (await acts.agentFinish({ workspaceId, runId, memory: memRef, request, result: r.result })).stored; }
      catch (e) { if (isCancellation(e)) throw e; warnings.push(`Could not save memory: ${failureText(e, timeout).text}`); }
    }
    const out: AgentOutput = {
      result: r.result, toolCalls: r.toolCalls, steps: r.steps, stoppedBecause: r.stoppedBecause,
      memory: { backend: plan.memory?.backend ?? null, recalled: plan.memory?.recalled ?? 0, stored },
    };
    await bookkeeping.recordStep(runId, { ...base, status: 'success', output: out, ms: Date.now() - t0,
      meta: { ai: { model: plan.model?.label ?? 'simulated', live: !!plan.model, ...(r.model ? { modelId: r.model } : {}) }, ...(warnings.length ? { warnings } : {}) } });
    return out;
  }

  /** A workflow tool of an agent: a child run, like "Run another workflow". */
  private async agentWorkflowTool(tool: PlannedTool, input: Record<string, unknown>, retries: number, timeout: number): Promise<unknown> {
    if (tool.exec.type !== 'workflow') throw new StepProblem('Not a workflow tool.');
    const { runId, workspaceId, mode } = this.input, depth = this.input.depth ?? 0, targetId = tool.exec.workflowId;
    if (depth + 1 > MAX_SUBFLOW_DEPTH) throw new StepProblem(`Workflows can run other workflows at most ${MAX_SUBFLOW_DEPTH} levels deep.`);
    const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null && v !== undefined));
    const prep = await stepActivities(retries, timeout).prepareSubflow({ workspaceId, parentRunId: runId, targetId, mode, input: clean });
    const res = await executeChild(flowRun, {
      workflowId: prep.temporalId, taskQueue: workflowInfo().taskQueue,
      args: [{ runId: prep.runId, workspaceId, workflowId: targetId, doc: prep.doc, triggerOutput: clean, mode, depth: depth + 1 }],
    });
    if (res.status === 'failed') throw new StepProblem(`“${prep.name}” failed: ${res.error ?? 'see its run for details'}`);
    return { runId: prep.runId, status: res.status, output: res.output ?? null };
  }
}

export async function flowRun(input: FlowInput): Promise<FlowResult> {
  return new Interpreter(input).run();
}

/** Started by a Temporal Schedule for a live workflow with a Schedule trigger. */
export async function scheduledFlow(p: { workflowId: string; workspaceId: string }): Promise<FlowResult | 'skipped'> {
  const prep = await bookkeeping.prepareLiveRun(p.workspaceId, p.workflowId, 'Schedule');
  if (!prep) return 'skipped';
  return flowRun({ ...prep, workspaceId: p.workspaceId, workflowId: p.workflowId, mode: 'live' });
}
