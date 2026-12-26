/**
 * Interpreter tests: the real workflow code (workflows.ts) on Temporal's time-skipping test server,
 * with every activity mocked. No database, no network.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, bundleWorkflowCode, Runtime, DefaultLogger, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { ApplicationFailure, Context } from '@temporalio/activity';
import type { WorkflowDoc, FlowNode, RunStatus } from '@estraflow/core';
import type { FlowInput, FlowResult } from '../src/workflows.js';

Runtime.install({ logger: new DefaultLogger('WARN') });

// ---------- recorded effects and mocked activities ----------
interface StepRec { seq: number; nodeId: string; key: string; type: string; label: string; status: string; input?: unknown; output?: unknown; error?: string }
interface RunRec { steps: Map<number, StepRec>; statuses: string[]; finished?: { status: RunStatus; error?: string } }
const runs = new Map<string, RunRec>();
const runOf = (id: string) => { let r = runs.get(id); if (!r) { r = { steps: new Map(), statuses: [] }; runs.set(id, r); } return r; };
/** Per-test behaviour of runStep, keyed by node key. Default: echo the resolved config. */
let behaviours: Record<string, (p: any, attempt: number) => unknown> = {};
const attempts = new Map<string, number>();
let subflowDocs: Record<string, { doc: WorkflowDoc; name: string } | string> = {};
let childRunSeq = 0;

const activities = {
  async recordStep(runId: string, s: StepRec) {
    const r = runOf(runId), prev = r.steps.get(s.seq);
    r.steps.set(s.seq, { ...prev, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) } as StepRec);
  },
  async setRunStatus(runId: string, status: string) { runOf(runId).statuses.push(status); },
  async finishRun(runId: string, status: RunStatus, error?: string) { runOf(runId).finished = { status, error }; },
  async previewCheck(p: any) { if (p.cfg.connection === 'c_noscope') throw ApplicationFailure.create({ type: 'StepError', message: 'WhatsApp Business needs one more permission for this step: send messages. Reconnect WhatsApp Business to allow it.', nonRetryable: true }); },
  async runStep(p: any) {
    const k = `${p.runId}:${p.base.seq}`, attempt = (attempts.get(k) ?? 0) + 1; attempts.set(k, attempt);
    await activities.recordStep(p.runId, { ...p.base, status: 'running', input: p.cfg });
    const fn = behaviours[p.node.key], deadline = Date.now() + Context.current().info.startToCloseTimeoutMs;
    try {
      const out = fn ? await fn(p, attempt) : { echo: p.cfg };
      if (Date.now() > deadline) throw new Error('late'); // same guard as the real runStep
      await activities.recordStep(p.runId, { ...p.base, status: 'success', output: out });
      return out;
    } catch (e: any) {
      if (Date.now() > deadline) throw e;
      await activities.recordStep(p.runId, { ...p.base, status: 'error', error: e.message });
      throw e;
    }
  },
  async prepareLiveRun() { return null; },
  async prepareSubflow(p: { workspaceId: string; parentRunId: string; targetId: string; mode: string; input: unknown }) {
    const t = subflowDocs[p.targetId];
    if (!t) throw ApplicationFailure.create({ type: 'StepError', message: 'The workflow to run was not found in this workspace.', nonRetryable: true });
    if (typeof t === 'string') throw ApplicationFailure.create({ type: 'StepError', message: t, nonRetryable: true });
    const runId = `child_${++childRunSeq}`;
    runOf(runId);
    return { runId, temporalId: `run-${runId}-${Date.now()}`, doc: t.doc, name: t.name, version: 1 };
  },
};
const stepError = (message: string) => ApplicationFailure.create({ type: 'StepError', message, nonRetryable: true });

// ---------- environment ----------
let env: TestWorkflowEnvironment, bundle: WorkflowBundleWithSourceMap;
const taskQueue = 'engine-tests';
before(async () => {
  env = await TestWorkflowEnvironment.createTimeSkipping();
  bundle = await bundleWorkflowCode({ workflowsPath: fileURLToPath(new URL('../src/workflows.ts', import.meta.url)), logger: new DefaultLogger('WARN') });
});
after(async () => { await env?.teardown(); });
beforeEach(() => { behaviours = {}; subflowDocs = {}; attempts.clear(); });

let runSeq = 0;
async function runFlow(doc: WorkflowDoc, opts: { triggerOutput?: unknown; mode?: 'test' | 'live'; depth?: number; preview?: boolean; during?: (h: any, runId: string) => Promise<void> } = {}): Promise<{ result: FlowResult; rec: RunRec; steps: StepRec[]; runId: string }> {
  const runId = `run_${++runSeq}`;
  const worker = await Worker.create({ connection: env.nativeConnection, taskQueue, workflowBundle: bundle, activities });
  const input: FlowInput = { runId, workspaceId: 'ws_test', workflowId: 'wf_test', doc, triggerOutput: opts.triggerOutput ?? {}, mode: opts.mode ?? 'test', depth: opts.depth, ...(opts.preview ? { preview: true, currency: 'INR' } : {}) };
  const result = await worker.runUntil(async () => {
    const h = await env.client.workflow.start('flowRun', { taskQueue, workflowId: `wf-${runId}`, args: [input] });
    if (opts.during) await opts.during(h, runId);
    return h.result() as Promise<FlowResult>;
  });
  const rec = runOf(runId);
  return { result, rec, steps: [...rec.steps.values()].sort((a, b) => a.seq - b.seq), runId };
}

// ---------- doc helpers ----------
const n = (id: string, type: string, config: Record<string, string> = {}, key = id): FlowNode => ({ id, type, key, x: 0, y: 0, config });
const e = (from: string, to: string, port = 'out') => ({ id: `${from}>${to}:${port}`, from, to, port });
const doc = (nodes: FlowNode[], edges: ReturnType<typeof e>[]): WorkflowDoc => ({ nodes: [n('t', 'trigger.manual', {}, 'trigger'), ...nodes], edges });
const labels = (steps: StepRec[]) => steps.map(s => `${s.label}:${s.status}`);

// ---------- tests ----------
test('linear flow: outputs feed later steps through {{ }} and the run succeeds', async () => {
  behaviours.a = () => ({ name: 'Asha' });
  const { result, rec, steps } = await runFlow(doc([n('a', 'transform'), n('b', 'transform', { json: 'Hi {{a.name}}' })], [e('t', 'a'), e('a', 'b')]));
  assert.equal(result.status, 'success');
  assert.deepEqual(result.output, { echo: { json: 'Hi Asha' } });
  assert.deepEqual(rec.finished, { status: 'success', error: undefined });
  assert.deepEqual(steps.map(s => s.seq), [1, 2, 3]);
});

test('switch routes to the matching case and to "other"', async () => {
  const mk = () => doc(
    [n('s', 'switch', { value: '{{trigger.tier}}', cases: 'hot, warm' }), n('h', 'transform'), n('w', 'transform'), n('o', 'transform')],
    [e('t', 's'), e('s', 'h', 'hot'), e('s', 'w', 'warm'), e('s', 'o', 'other')]);
  behaviours.s = p => ({ path: String(p.cfg.value).toLowerCase() === 'warm' ? 'warm' : String(p.cfg.value) === 'HOT' ? 'hot' : 'other' });
  const warm = await runFlow(mk(), { triggerOutput: { tier: 'warm' } });
  assert.deepEqual(warm.steps.map(s => s.nodeId), ['t', 's', 'w']);
  const other = await runFlow(mk(), { triggerOutput: { tier: 'frozen' } });
  assert.deepEqual(other.steps.map(s => s.nodeId), ['t', 's', 'o']);
});

test('switch end to end with the real executor logic in core (matchSwitch)', async () => {
  const { matchSwitch } = await import('@estraflow/core');
  behaviours.s = p => ({ path: matchSwitch(p.ctx.trigger.tier, p.cfg.cases) });
  const r = await runFlow(doc([n('s', 'switch', { value: '{{trigger.tier}}', cases: 'Hot, warm' }), n('h', 'transform')], [e('t', 's'), e('s', 'h', 'Hot')]), { triggerOutput: { tier: ' hot ' } });
  assert.deepEqual(r.steps.map(s => s.nodeId), ['t', 's', 'h']);
});

test('loop runs the "each" branch per item, collects results, then continues on "done"', async () => {
  behaviours.a = p => ({ doubled: p.ctx.loop.item * 2, index: p.ctx.loop.index, total: p.ctx.loop.total });
  behaviours.b = p => ({ last: p.ctx.a.doubled });
  behaviours.after = p => ({ count: p.ctx.loop.count, results: p.ctx.loop.results, items: p.ctx.loop.items });
  const d = doc(
    [n('l', 'loop', { list: '{{trigger.nums}}' }, 'loop'), n('a', 'transform'), n('b', 'transform'), n('after', 'transform')],
    [e('t', 'l'), e('l', 'a', 'each'), e('a', 'b'), e('b', 'l'), e('l', 'after', 'done')]); // b -> l is a back edge: ignored
  const { result, steps } = await runFlow(d, { triggerOutput: { nums: [1, 2, 3] } });
  assert.equal(result.status, 'success');
  assert.deepEqual(result.output, { count: 3, results: [{ last: 2 }, { last: 4 }, { last: 6 }], items: [1, 2, 3] });
  assert.deepEqual(labels(steps), [
    'Run by hand:success', 'For each:success',
    'Set fields (item 1):success', 'Set fields (item 1):success',
    'Set fields (item 2):success', 'Set fields (item 2):success',
    'Set fields (item 3):success', 'Set fields (item 3):success',
    'Set fields:success',
  ]);
  assert.deepEqual(steps.map(s => s.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual((steps[1].output as any).count, 3);
});

test('loop: max caps the items, a JSON string list works, and a non-list fails the run', async () => {
  behaviours.a = p => p.ctx.loop.item;
  const capped = await runFlow(doc([n('l', 'loop', { list: '{{trigger.list}}', max: '2' }, 'loop'), n('a', 'transform')], [e('t', 'l'), e('l', 'a', 'each')]), { triggerOutput: { list: '["x","y","z"]' } });
  assert.equal(capped.result.status, 'success');
  assert.deepEqual(capped.result.output, { items: ['x', 'y'], results: ['x', 'y'], count: 2, total: 3, skipped: 1 });
  const bad = await runFlow(doc([n('l', 'loop', { list: '{{trigger.nope}}' }, 'loop'), n('a', 'transform')], [e('t', 'l'), e('l', 'a', 'each')]));
  assert.equal(bad.result.status, 'failed');
  assert.match(bad.rec.finished!.error!, /^For each: “List” is not a list \(it is empty\)/);
  assert.equal(bad.steps[1].status, 'error');
});

test('loop with an empty list skips the body and continues on "done"', async () => {
  const r = await runFlow(doc([n('l', 'loop', { list: '{{trigger.list}}' }, 'loop'), n('a', 'transform'), n('z', 'transform')], [e('t', 'l'), e('l', 'a', 'each'), e('l', 'z', 'done')]), { triggerOutput: { list: [] } });
  assert.deepEqual(r.steps.map(s => s.nodeId), ['t', 'l', 'z']);
});

test('nested loops run the inner body per inner item and label both levels', async () => {
  behaviours.x = p => `${p.ctx.outer.item}${p.ctx.inner.item}`;
  const d = doc(
    [n('o', 'loop', { list: '{{trigger.a}}' }, 'outer'), n('i', 'loop', { list: '{{trigger.b}}' }, 'inner'), n('x', 'transform')],
    [e('t', 'o'), e('o', 'i', 'each'), e('i', 'x', 'each')]);
  const r = await runFlow(d, { triggerOutput: { a: ['A', 'B'], b: [1, 2] } });
  assert.deepEqual(r.steps.filter(s => s.nodeId === 'x').map(s => [s.label, s.output]), [
    ['Set fields (item 1) (item 1)', 'A1'], ['Set fields (item 1) (item 2)', 'A2'], ['Set fields (item 2) (item 1)', 'B1'], ['Set fields (item 2) (item 2)', 'B2'],
  ]);
  assert.deepEqual((r.result.output as any).results, [{ items: [1, 2], results: ['A1', 'A2'], count: 2 }, { items: [1, 2], results: ['B1', 'B2'], count: 2 }]);
});

test('on error "Stop the run" fails the run and records the error text', async () => {
  behaviours.a = () => { throw stepError('The table name is wrong.'); };
  const r = await runFlow(doc([n('a', 'transform'), n('b', 'transform')], [e('t', 'a'), e('a', 'b')]));
  assert.equal(r.result.status, 'failed');
  assert.equal(r.rec.finished!.error, 'Set fields: The table name is wrong.');
  assert.deepEqual(labels(r.steps), ['Run by hand:success', 'Set fields:error']);
  assert.equal(r.steps[1].error, 'The table name is wrong.');
});

test('on error "Continue to the next step" stores { error } and goes on along "out"', async () => {
  behaviours.a = () => { throw stepError('Bad input.'); };
  behaviours.b = p => ({ saw: p.ctx.a });
  const r = await runFlow(doc([n('a', 'transform', { _onError: 'Continue to the next step' }), n('b', 'transform')], [e('t', 'a'), e('a', 'b')]));
  assert.equal(r.result.status, 'success');
  assert.deepEqual(r.result.output, { saw: { error: 'Bad input.' } });
});

test('on error "Go to the error path" follows only the error port', async () => {
  behaviours.a = () => { throw stepError('Nope.'); };
  const d = doc([n('a', 'http', { _onError: 'Go to the error path', _retries: '0' }), n('ok', 'transform'), n('bad', 'transform')], [e('t', 'a'), e('a', 'ok'), e('a', 'bad', 'error')]);
  const r = await runFlow(d);
  assert.deepEqual(r.steps.map(s => s.nodeId), ['t', 'a', 'bad']);
  assert.equal(r.result.status, 'success');
  // Success takes "out", never "error".
  behaviours.a = () => ({ fine: true });
  const ok = await runFlow(d);
  assert.deepEqual(ok.steps.map(s => s.nodeId), ['t', 'a', 'ok']);
});

test('retries: transient errors are retried up to the step setting; StepError is not retried', async () => {
  behaviours.a = (_p, attempt) => { if (attempt < 3) throw new Error('Connection reset'); return { attempt }; };
  const ok = await runFlow(doc([n('a', 'http', { _retries: '2' })], [e('t', 'a')]));
  assert.equal(ok.result.status, 'success');
  assert.deepEqual(ok.result.output, { attempt: 3 });

  const few = await runFlow(doc([n('a', 'http', { _retries: '1' })], [e('t', 'a')]));
  assert.equal(few.result.status, 'failed');
  assert.equal(few.rec.finished!.error, 'HTTP request: Connection reset (tried 2 times)');

  let calls = 0;
  behaviours.a = () => { calls++; throw stepError('Bad URL.'); };
  const se = await runFlow(doc([n('a', 'http', { _retries: '5' })], [e('t', 'a')]));
  assert.equal(calls, 1);
  assert.equal(se.rec.finished!.error, 'HTTP request: Bad URL.');
});

test('time limit: a step slower than its timeout fails with a clear message', async () => {
  behaviours.a = () => new Promise(r => setTimeout(() => r('late'), 3000));
  const r = await runFlow(doc([n('a', 'http', { _timeout: '1', _retries: '0' })], [e('t', 'a')]));
  assert.equal(r.result.status, 'failed');
  assert.equal(r.rec.finished!.error, 'HTTP request: It took longer than the 1-second time limit.');
  await new Promise(res => setTimeout(res, 2500)); // let the late activity finish: it must not overwrite the error
  assert.equal(runOf(r.runId).steps.get(2)!.status, 'error');
  assert.equal(runOf(r.runId).steps.get(2)!.error, 'It took longer than the 1-second time limit.');
});

test('stop step ends the run as success or failed with its message', async () => {
  const mk = (outcome: string) => doc([n('s', 'stop', { outcome, message: 'Done early for {{trigger.who}}' }, 'end'), n('never', 'transform')], [e('t', 's'), e('s', 'never')]);
  const ok = await runFlow(mk('Success'), { triggerOutput: { who: 'Ravi' } });
  assert.equal(ok.result.status, 'success');
  assert.equal(ok.rec.finished!.error, 'Done early for Ravi');
  assert.deepEqual(ok.steps.map(s => s.nodeId), ['t', 's']);
  const bad = await runFlow(mk('Failed'), { triggerOutput: { who: 'Ravi' } });
  assert.equal(bad.result.status, 'failed');
  assert.equal(bad.rec.finished!.error, 'Done early for Ravi');
  assert.equal(bad.steps[1].status, 'error');
});

test('stop inside a loop ends the whole run', async () => {
  behaviours.a = p => p.ctx.loop.item;
  const d = doc([n('l', 'loop', { list: '{{trigger.l}}' }, 'loop'), n('a', 'transform'), n('s', 'stop', { outcome: 'Failed', message: 'halt' }), n('z', 'transform')],
    [e('t', 'l'), e('l', 'a', 'each'), e('a', 's'), e('l', 'z', 'done')]);
  const r = await runFlow(d, { triggerOutput: { l: [1, 2] } });
  assert.equal(r.result.status, 'failed');
  assert.deepEqual(r.steps.map(s => s.nodeId), ['t', 'l', 'a', 's']);
});

test('fan-out is sequential BFS and a step reached by two paths runs once', async () => {
  const d = doc([n('a', 'transform'), n('b', 'transform'), n('j', 'transform')], [e('t', 'a'), e('t', 'b'), e('a', 'j'), e('b', 'j')]);
  const r = await runFlow(d);
  assert.deepEqual(r.steps.map(s => s.nodeId), ['t', 'a', 'b', 'j']);
});

test('approval: the decision carries who decided; rejection stops the run', async () => {
  const d = doc([n('ap', 'approval', { message: 'OK?', timeout: '1 day' }), n('a', 'transform')], [e('t', 'ap'), e('ap', 'a')]);
  const waitForWaiting = async (runId: string) => { for (let i = 0; i < 200 && !runOf(runId).statuses.includes('waiting'); i++) await new Promise(r => setTimeout(r, 25)); };
  const yes = await runFlow(d, { during: async (h, runId) => { await waitForWaiting(runId); await h.signal('decision', { seq: 2, approved: true, by: 'priya@example.com' }); } });
  assert.equal(yes.result.status, 'success');
  assert.equal((yes.steps[1].output as any).decidedBy, 'priya@example.com');
  assert.deepEqual(yes.rec.statuses, ['waiting', 'running']);

  const no = await runFlow(d, { during: async (h, runId) => { await waitForWaiting(runId); await h.signal('decision', { seq: 2, approved: false, by: 'Priya' }); } });
  assert.equal(no.result.status, 'stopped');
  assert.equal(no.rec.finished!.error, 'Wait for approval: rejected by Priya.');
  assert.equal(no.steps[1].status, 'rejected');
});

test('approval expires (time skipping) and stops the run', async () => {
  const r = await runFlow(doc([n('ap', 'approval', { message: 'OK?', timeout: '1 hour' })], [e('t', 'ap')]));
  assert.equal(r.result.status, 'stopped');
  assert.equal((r.steps[1].output as any).decidedBy, 'Nobody (the request expired)');
});

test('subflow runs the target as a child workflow and returns its last output', async () => {
  behaviours.inner = p => ({ upper: String(p.ctx.input.text).toUpperCase() });
  subflowDocs.wf_child = { name: 'Shout', doc: { nodes: [n('ct', 'trigger.api', {}, 'input'), n('ci', 'transform', {}, 'inner')], edges: [e('ct', 'ci')] } };
  const d = doc([n('s', 'subflow', { workflowId: 'wf_child', input: '{"text": "{{trigger.msg}}"}' }, 'sub'), n('a', 'transform')], [e('t', 's'), e('s', 'a')]);
  behaviours.a = p => p.ctx.sub;
  const r = await runFlow(d, { triggerOutput: { msg: 'hello' } });
  assert.equal(r.result.status, 'success');
  const out = r.result.output as any;
  assert.match(out.runId, /^child_/);
  assert.deepEqual([out.status, out.output], ['success', { upper: 'HELLO' }]);
  const child = runOf(out.runId);
  assert.equal(child.finished!.status, 'success');
  assert.deepEqual([...child.steps.values()][0].output, { text: 'hello' }); // input became the child's trigger output
  assert.equal(r.steps[1].status, 'success');
});

test('subflow: a failing child, a bad target, bad JSON and too much depth fail the step', async () => {
  subflowDocs.wf_child = { name: 'Breaks', doc: { nodes: [n('ct', 'trigger.api', {}, 'input'), n('ci', 'transform', {}, 'boom')], edges: [e('ct', 'ci')] } };
  behaviours.boom = () => { throw stepError('kaput'); };
  const failing = await runFlow(doc([n('s', 'subflow', { workflowId: 'wf_child', input: '{}' }, 'sub')], [e('t', 's')]));
  assert.equal(failing.rec.finished!.error, 'Run another workflow: “Breaks” failed: Set fields: kaput');

  subflowDocs.wf_bad = 'must start with the “Called by AI or API” trigger';
  const wrong = await runFlow(doc([n('s', 'subflow', { workflowId: 'wf_bad', input: '' }, 'sub')], [e('t', 's')]));
  assert.match(wrong.rec.finished!.error!, /Called by AI or API/);

  const json = await runFlow(doc([n('s', 'subflow', { workflowId: 'wf_child', input: '{nope' }, 'sub')], [e('t', 's')]));
  assert.match(json.rec.finished!.error!, /“Input” is not valid JSON/);

  const deep = await runFlow(doc([n('s', 'subflow', { workflowId: 'wf_child', input: '{}' }, 'sub')], [e('t', 's')]), { depth: 5 });
  assert.match(deep.rec.finished!.error!, /at most 5 levels deep/);

  // With "Continue", the caller carries on with { error }.
  const cont = await runFlow(doc([n('s', 'subflow', { workflowId: 'wf_child', input: '{}', _onError: 'Continue to the next step' }, 'sub'), n('a', 'transform')], [e('t', 's'), e('s', 'a')]));
  assert.equal(cont.result.status, 'success');
  assert.equal(cont.steps.at(-1)!.nodeId, 'a');
});

test('a workflow that runs itself stops at the depth limit', async () => {
  const self: WorkflowDoc = { nodes: [n('ct', 'trigger.api', {}, 'input'), n('s', 'subflow', { workflowId: 'wf_self', input: '{}' }, 'sub')], edges: [e('ct', 's')] };
  subflowDocs.wf_self = { name: 'Loopy', doc: self };
  const r = await runFlow(self);
  assert.equal(r.result.status, 'failed');
  assert.match(r.rec.finished!.error!, /at most 5 levels deep/);
});

test('a workflow without a trigger fails clearly', async () => {
  const r = await runFlow({ nodes: [n('a', 'transform')], edges: [] });
  assert.deepEqual(r.rec.finished, { status: 'failed', error: 'This workflow has no trigger.' });
});

test('preview: write steps say what they would do and do not run; reads, AI and logic run; approvals pass', async () => {
  behaviours.read = () => ({ rows: [{ name: 'Priya Nair' }] });
  const d = doc([
    n('read', 'sheets.read', { spreadsheet: 'Leads' }),
    n('ai', 'ai.classify', { text: 'x', categories: 'hot, cold' }),
    n('ok', 'approval', { message: 'Send the reply to {{trigger.name}}?' }),
    n('wa', 'whatsapp.send', { to: '{{trigger.phone}}', message: 'Hi {{trigger.name}}, thanks!', connection: 'c1' }),
    n('row', 'sheets.append', { spreadsheet: 'Leads', values: '{{trigger.name}}, hot', _retries: '1' }),
    n('get', 'http', { method: 'GET', url: 'https://example.com' }),
    n('post', 'http', { method: 'POST', url: 'https://example.com/hook' }),
    n('sub', 'subflow', { workflowId: 'wf_other' }),
  ], [e('t', 'read'), e('read', 'ai'), e('ai', 'ok'), e('ok', 'wa'), e('wa', 'row'), e('row', 'get'), e('get', 'post'), e('post', 'sub')]);
  const r = await runFlow(d, { preview: true, triggerOutput: { name: 'Priya Nair', phone: '+91 98xxxxxx21' } });
  assert.equal(r.result.status, 'success');
  const by = Object.fromEntries(r.steps.map(s => [s.nodeId, s]));
  assert.deepEqual(by.read.output, { rows: [{ name: 'Priya Nair' }] }, 'read steps run');
  assert.ok(!(by.ai.output as any).preview, 'AI steps run');
  assert.ok(!(by.get.output as any).preview, 'HTTP GET runs');
  assert.equal((by.ok.output as any).approved, true);
  assert.match((by.ok.output as any).wouldDo, /^Ask you to approve: “Send the reply to Priya Nair\?”/);
  assert.deepEqual(by.wa.output, { preview: true, wouldDo: 'Send a WhatsApp to +91 98xxxxxx21: “Hi Priya Nair, thanks!”', details: { to: '+91 98xxxxxx21', message: 'Hi Priya Nair, thanks!' } });
  assert.equal((by.row.output as any).wouldDo, 'Add a row to Leads: Priya Nair, hot');
  assert.match((by.post.output as any).wouldDo, /^Send a POST request to example.com\/hook/);
  assert.match((by.sub.output as any).wouldDo, /^Run the workflow/);
  const ran = [...attempts.keys()].filter(k => k.startsWith(r.runId)).length;
  assert.equal(ran, 3, 'only read, AI and GET reached runStep');
});

test('preview checks the account and permission of write steps, so Try it catches what a live run would hit', async () => {
  const r = await runFlow(doc([n('wa', 'whatsapp.send', { to: '1', message: 'Hi', connection: 'c_noscope' })], [e('t', 'wa')]), { preview: true });
  assert.equal(r.result.status, 'failed');
  assert.match(r.steps[1].error ?? '', /needs one more permission/);
});

test('preview is ignored for live runs', async () => {
  const r = await runFlow(doc([n('wa', 'whatsapp.send', { to: '1', message: 'Hi' })], [e('t', 'wa')]), { preview: true, mode: 'live' });
  assert.ok(!(r.steps[1].output as any).preview);
  assert.deepEqual(r.steps[1].output, { echo: { to: '1', message: 'Hi' } });
});
