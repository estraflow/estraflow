/**
 * The AI agent step inside the real workflow code (workflows.ts) on Temporal's time-skipping test server:
 * model turns and tool calls as activities, approvals as signals, workflow tools as child runs. Activities are mocked.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, bundleWorkflowCode, Runtime, DefaultLogger, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import type { WorkflowDoc, FlowNode, RunStatus, AgentOutput } from '@estraflow/core';
import type { FlowInput, FlowResult } from '../src/workflows.js';
import type { AgentPlan, PlannedTool } from '../src/agent/loop.js';

Runtime.install({ logger: new DefaultLogger('WARN') });

interface StepRec { seq: number; nodeId: string; key: string; type: string; label: string; status: string; input?: any; output?: any; error?: string; meta?: any }
const runs = new Map<string, { steps: Map<number, StepRec>; statuses: string[]; finished?: { status: RunStatus; error?: string } }>();
const runOf = (id: string) => { let r = runs.get(id); if (!r) { r = { steps: new Map(), statuses: [] }; runs.set(id, r); } return r; };

const tool = (id: string, name: string, writes: boolean, exec: PlannedTool['exec'], kind: PlannedTool['kind'] = 'action'): PlannedTool =>
  ({ id, name, label: id, kind, writes, description: id, schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, strict: true, sample: {}, exec });
let script: any[] = [];
let modelCalls: any[] = [];
let toolRuns: any[] = [];
let finishCalls: any[] = [];
const childDoc: WorkflowDoc = { nodes: [{ id: 'ct', type: 'trigger.api', key: 'input', x: 0, y: 0, config: { inputs: 'email' } }, { id: 'cs', type: 'transform', key: 'data', x: 0, y: 0, config: {} }], edges: [{ id: 'x', from: 'ct', to: 'cs', port: 'out' }] };

const activities = {
  async recordStep(runId: string, s: StepRec) { const r = runOf(runId), prev = r.steps.get(s.seq); r.steps.set(s.seq, { ...prev, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) } as StepRec); },
  async setRunStatus(runId: string, status: string) { runOf(runId).statuses.push(status); },
  async finishRun(runId: string, status: RunStatus, error?: string) { runOf(runId).finished = { status, error }; },
  async runStep(p: any) { return { echo: p.cfg, trigger: p.ctx.trigger }; },
  async prepareLiveRun() { return null; },
  async prepareSubflow(p: any) { const runId = `child_${Date.now()}_${Math.random()}`; runOf(runId); return { runId, temporalId: `run-${runId}`, doc: childDoc, name: 'Enrich lead', version: 1 }; },
  async agentPrepare(p: any): Promise<AgentPlan> {
    return {
      system: 'rules', firstMessage: `go ${p.cfg.goal}`, approval: p.cfg.approval || 'Before actions that change data',
      limits: { maxSteps: 8, timeLimitMs: 300_000, maxTokens: 1000 }, model: { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      memory: { backend: 'postgres', group: 'g1', scope: 'workspace', recalled: 2 }, warnings: ['example warning'],
      tools: [
        tool('step:tables.find', 'find', false, { type: 'step', stepType: 'tables.find', pinned: {} }, 'table'),
        tool('step:slack.post', 'post', true, { type: 'step', stepType: 'slack.post', pinned: { connection: 'conn_1' } }),
        tool('workflow:wf_child', 'enrich', true, { type: 'workflow', workflowId: 'wf_child', name: 'Enrich lead' }, 'workflow'),
        tool('memory:remember', 'remember', false, { type: 'memory', op: 'remember' }, 'memory'),
      ],
    };
  },
  async agentModelTurn(p: any) { modelCalls.push(p); const t = script.shift(); if (!t) throw new Error('script ended'); return { raw: null, model: 'claude-opus-5-5', usage: null, text: '', calls: [], ...t }; },
  async agentRunTool(p: any) { toolRuns.push(p); return p.tool.exec.type === 'memory' ? { stored: 1 } : { ran: p.tool.id, input: p.input }; },
  async agentFinish(p: any) { finishCalls.push(p); return { stored: 2 }; },
};

let env: TestWorkflowEnvironment, bundle: WorkflowBundleWithSourceMap;
const taskQueue = 'agent-tests';
before(async () => {
  env = await TestWorkflowEnvironment.createTimeSkipping();
  bundle = await bundleWorkflowCode({ workflowsPath: fileURLToPath(new URL('../src/workflows.ts', import.meta.url)), logger: new DefaultLogger('WARN') });
});
after(async () => { await env?.teardown(); });
beforeEach(() => { script = []; modelCalls = []; toolRuns = []; finishCalls = []; });

let seq = 0;
async function runFlow(doc: WorkflowDoc, during?: (h: any, runId: string) => Promise<void>, extra: Partial<FlowInput> = {}) {
  const runId = `arun_${++seq}`;
  const worker = await Worker.create({ connection: env.nativeConnection, taskQueue, workflowBundle: bundle, activities });
  const input: FlowInput = { runId, workspaceId: 'ws_test', workflowId: 'wf_test', doc, triggerOutput: { message: 'Hi', sessionId: 's1' }, mode: 'test', ...extra };
  const result = await worker.runUntil(async () => {
    const h = await env.client.workflow.start('flowRun', { taskQueue, workflowId: `wf-${runId}`, args: [input] });
    if (during) await during(h, runId);
    return h.result() as Promise<FlowResult>;
  });
  return { result, steps: [...runOf(runId).steps.values()].sort((a, b) => a.seq - b.seq), run: runOf(runId) };
}
const n = (id: string, type: string, config: Record<string, string> = {}, key = id): FlowNode => ({ id, type, key, x: 0, y: 0, config });
const agentDoc = (cfg: Record<string, string> = {}): WorkflowDoc => ({
  nodes: [n('t', 'trigger.chat', {}, 'chat'), n('a', 'ai.agent', { goal: 'Help {{chat.message}} / {{trigger.sessionId}}', memory: 'Whole workspace', ...cfg }, 'agent')],
  edges: [{ id: 'e', from: 't', to: 'a', port: 'out' }],
});
async function decideWhenWaiting(h: any, runId: string, approved: boolean) {
  for (let i = 0; i < 200; i++) {
    const w = [...runOf(runId).steps.values()].find(s => s.status === 'waiting');
    if (w) { await h.signal('decision', { seq: w.seq, approved, by: 'Asha' }); return w; }
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('nothing waited');
}

test('agent in a workflow: tool calls are sub-steps, a write waits for approval and continues after approve', async () => {
  script = [
    { stop: 'tool_use', calls: [{ id: '1', name: 'find', input: { table: 'Leads' } }, { id: '2', name: 'post', input: { message: 'New lead' } }] },
    { stop: 'tool_use', calls: [{ id: '3', name: 'remember', input: { fact: 'Lead asked for pricing' } }] },
    { stop: 'end', text: 'Posted in Slack and saved the fact.' },
  ];
  let waited: StepRec | undefined;
  const { result, steps, run } = await runFlow(agentDoc(), async (h, id) => { waited = await decideWhenWaiting(h, id, true); });
  assert.equal(result.status, 'success');
  const out = result.output as AgentOutput;
  assert.equal(out.result, 'Posted in Slack and saved the fact.');
  assert.equal(out.stoppedBecause, 'done');
  assert.equal(out.steps, 3);
  assert.deepEqual(out.toolCalls.map(c => [c.tool, c.status]), [['step:tables.find', 'ok'], ['step:slack.post', 'ok'], ['memory:remember', 'ok']]);
  assert.deepEqual(out.memory, { backend: 'postgres', recalled: 2, stored: 3 });
  assert.equal(waited!.label, 'Approve: step:slack.post');
  assert.deepEqual(waited!.input.input, { message: 'New lead' });
  assert.deepEqual(steps.map(s => `${s.label}:${s.status}`), [
    'Chat message:success', 'AI agent:success',
    'Agent › step:tables.find:success', 'Approve: step:slack.post:success', 'Agent › step:slack.post:success', 'Agent › memory:remember:success',
  ]);
  assert.deepEqual(run.statuses, ['waiting', 'running']);
  assert.equal(steps[1].meta.warnings[0], 'example warning');
  // {{trigger.…}} resolves to the trigger output; all results of a turn went back together.
  assert.equal(modelCalls[0].system, 'rules');
  assert.equal(modelCalls[1].messages.at(-1).results.length, 2);
  assert.match(modelCalls[1].messages.at(-1).results[0].content, /<tool_output/);
  assert.equal(toolRuns[0].input.table, 'Leads');
  assert.equal(finishCalls[0].result, 'Posted in Slack and saved the fact.');
});

test('a rejected action is told to the model and the run goes on; a workflow tool runs as a child run', async () => {
  script = [
    { stop: 'tool_use', calls: [{ id: '1', name: 'post', input: { message: 'x' } }] },
    { stop: 'tool_use', calls: [{ id: '2', name: 'enrich', input: { email: 'priya@kaverifoods.example' } }] },
    { stop: 'end', text: 'Skipped the post.' },
  ];
  const { result, steps } = await runFlow(agentDoc({ approval: 'Before actions that change data' }), async (h, id) => {
    await decideWhenWaiting(h, id, false);
    await new Promise(r => setTimeout(r, 300));
    await decideWhenWaiting(h, id, true); // the workflow tool writes too
  });
  assert.equal(result.status, 'success');
  const out = result.output as AgentOutput;
  assert.deepEqual(out.toolCalls.map(c => c.status), ['declined', 'ok']);
  assert.match(String(modelCalls[1].messages.at(-1).results[0].content), /declined this action/);
  assert.equal((out.toolCalls[1].output as any).status, 'success');
  assert.ok(steps.some(s => s.label === 'Approve: step:slack.post' && s.status === 'rejected'));
  assert.ok(steps.some(s => s.label === 'Agent › workflow:wf_child' && s.status === 'success'));
});

test('preview: the agent reads for real, but write tools only say what they would do and need no approval', async () => {
  script = [
    { stop: 'tool_use', calls: [{ id: '1', name: 'find', input: { table: 'Leads' } }, { id: '2', name: 'post', input: { channel: '#sales', message: 'New lead' } }, { id: '3', name: 'enrich', input: { email: 'a@b.example' } }] },
    { stop: 'end', text: 'Done.' },
  ];
  const { result, steps, run } = await runFlow(agentDoc(), undefined, { preview: true });
  assert.equal(result.status, 'success');
  assert.deepEqual(toolRuns.map(t => t.tool.id), ['step:tables.find'], 'only the read tool ran');
  const post = steps.find(s => s.label === 'Agent › step:slack.post')!;
  assert.equal(post.output.preview, true);
  assert.equal(post.output.wouldDo, 'Post in Slack #sales: “New lead”');
  assert.equal(steps.find(s => s.label === 'Agent › workflow:wf_child')!.output.preview, true);
  assert.ok(!steps.some(s => s.label.startsWith('Approve:')), 'no approval waits in a preview');
  assert.deepEqual(run.statuses, []);
});
