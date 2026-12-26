/** Activities: everything the workflow does that touches the outside world. */
import { Context, ApplicationFailure } from '@temporalio/activity';
import { STEPS, triggerOf, type FlowNode, type RunStatus, type WorkflowDoc } from '@estraflow/core';
import { onRunFinished, onApprovalWaiting } from './hooks.js';
import { runQuotaProblem, audit, getRun, upsertStep, finishRun as dbFinishRun, setRunStatus as dbSetRunStatus, getWorkflow, getLiveDoc, createRun, sampleTriggerOutput } from '@estraflow/backend';
import { execute, checkAppAccount } from './executors.js';
import { StepError } from './errors.js';

type StepBase = { seq: number; nodeId: string; key: string; type: string; label: string };

export async function recordStep(runId: string, s: StepBase & { status: string; input?: unknown; output?: unknown; error?: string; ms?: number; meta?: Record<string, unknown> }): Promise<void> {
  await upsertStep(runId, s);
}
export async function setRunStatus(runId: string, status: RunStatus): Promise<void> {
  await dbSetRunStatus(runId, status);
  // A step started waiting for approval: tell the owners and admins (LIVE runs only, at most once an hour per run).
  if (status === 'waiting') {
    const run = await getRun(null, runId);
    if (run) await onApprovalWaiting({ workspaceId: run.workspaceId, workflowId: run.workflowId, runId, mode: run.mode }).catch(e => console.error('onApprovalWaiting hook failed', e));
  }
}
/** Mark the run finished. `error` is the plain-English reason a run failed or stopped (shown in run history). */
export async function finishRun(runId: string, status: RunStatus, error?: string): Promise<void> {
  await dbFinishRun(runId, status, error);
  const run = await getRun(null, runId);
  if (run) await onRunFinished({ workspaceId: run.workspaceId, workflowId: run.workflowId, runId, status, mode: run.mode, error }).catch(e => console.error('onRunFinished hook failed', e));
}

const nonRetryable = (e: StepError) => ApplicationFailure.create({ type: 'StepError', message: e.message, nonRetryable: true });

export async function runStep(p: { runId: string; workspaceId: string; base: StepBase; node: FlowNode; cfg: Record<string, string>; ctx: Record<string, unknown>; mode: 'test' | 'live' }): Promise<unknown> {
  const t0 = Date.now(), info = Context.current().info;
  // After the time limit the workflow has already given up on this attempt (and recorded the error);
  // a late result must not overwrite that.
  const deadline = t0 + (info.startToCloseTimeoutMs || Number.MAX_SAFE_INTEGER);
  await upsertStep(p.runId, { ...p.base, status: 'running', input: p.cfg, error: undefined });
  try {
    const { output, meta } = await execute(p.workspaceId, p.node, p.cfg, p.ctx, p.mode, p.runId);
    if (Date.now() > deadline) throw new Error('Finished after the time limit; the result was discarded.');
    await upsertStep(p.runId, { ...p.base, status: 'success', output, meta, ms: Date.now() - t0 });
    return output;
  } catch (e: any) {
    const message = String(e?.message || e);
    const attempt = info.attempt;
    if (Date.now() > deadline) throw e; // the workflow already moved on
    await upsertStep(p.runId, { ...p.base, status: 'error', error: e instanceof StepError ? message : `${message} (attempt ${attempt})`, ms: Date.now() - t0 });
    if (e instanceof StepError) throw nonRetryable(e);
    throw e;
  }
}

/** "Try it": check an app step's account and permission without sending anything. */
export async function previewCheck(p: { workspaceId: string; node: FlowNode; cfg: Record<string, string> }): Promise<void> {
  if (!STEPS[p.node.type]?.conn) return;
  try { await checkAppAccount(p.workspaceId, p.node, p.cfg); }
  catch (e) { if (e instanceof StepError) throw nonRetryable(e); throw e; }
}

/** For scheduled runs: load the live version and create the run record. */
export async function prepareLiveRun(ws: string, workflowId: string, source: string): Promise<{ runId: string; doc: WorkflowDoc; triggerOutput: unknown } | null> {
  const wf = await getWorkflow(ws, workflowId);
  if (!wf || wf.status !== 'live') return null;
  const live = await getLiveDoc(ws, workflowId);
  if (!live) return null;
  const triggerOutput = sampleTriggerOutput(live.doc);
  const quota = await runQuotaProblem(ws);
  if (quota) { await audit(ws, 'system', 'run.skipped', workflowId, { reason: quota, source }); return null; }
  const run = await createRun(ws, { workflowId, version: live.version, mode: 'live', source, triggerOutput, temporalId: Context.current().info.workflowExecution?.workflowId });
  return { runId: run.id, doc: live.doc, triggerOutput };
}

export interface SubflowPrep { runId: string; temporalId: string; doc: WorkflowDoc; name: string; version: number }
/**
 * "Run another workflow": load the called workflow (its draft in test runs, its live version in live runs),
 * check it starts with "Called by AI or API", and create its run record linked to the calling run.
 */
export async function prepareSubflow(p: { workspaceId: string; parentRunId: string; targetId: string; mode: 'test' | 'live'; input: unknown }): Promise<SubflowPrep> {
  try {
    if (!p.targetId) throw new StepError('Choose the workflow to run.');
    const wf = await getWorkflow(p.workspaceId, p.targetId);
    if (!wf) throw new StepError('The workflow to run was not found in this workspace. It may have been deleted.');
    let doc: WorkflowDoc, version: number;
    if (p.mode === 'test') { doc = wf.doc; version = wf.version; }
    else {
      if (wf.status === 'paused') throw new StepError(`“${wf.name}” is paused. Resume it to let other workflows run it.`);
      const live = await getLiveDoc(p.workspaceId, p.targetId);
      if (!live) throw new StepError(`“${wf.name}” is not live yet. Publish it first.`);
      ({ doc, version } = live);
    }
    const trig = triggerOf(doc);
    if (trig?.type !== 'trigger.api') throw new StepError(`“${wf.name}” must start with the “${STEPS['trigger.api'].label}” trigger to be run by another workflow.`);
    const quota = await runQuotaProblem(p.workspaceId); if (quota) throw new StepError(quota);
    const run = await createRun(p.workspaceId, { workflowId: wf.id, version, mode: p.mode, source: 'Workflow', triggerOutput: p.input, parentRunId: p.parentRunId });
    return { runId: run.id, temporalId: run.temporalId, doc, name: wf.name, version };
  } catch (e) {
    if (e instanceof StepError) throw nonRetryable(e);
    throw e;
  }
}

// AI agent step: planning, model turns, tool calls and memory (the loop runs in the workflow).
export { agentPrepare, agentModelTurn, agentRunTool, agentFinish } from './agent/activities.js';
