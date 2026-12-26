/** Starting runs (shared by the canvas, triggers, the public API, MCP and chat). */
import { config, createRun, finishRun } from '@estraflow/backend';
import type { WorkflowDoc } from '@estraflow/core';
import { temporal } from './temporal.js';
import { HttpError } from './context.js';
import { assertRunsLeft } from './platform/limits.js';

/** Hook for plan limits (platform workstream). 402 with { code: 'plan_limit', limit, used, max, plan } when the month's runs are used up. */
export async function checkRunAllowed(ws: string): Promise<void> {
  await assertRunsLeft(ws);
}

export async function startRun(ws: string, p: { workflowId: string; version: number; doc: WorkflowDoc; mode: 'test' | 'live'; source: string; triggerOutput: unknown; parentRunId?: string; preview?: boolean; currency?: string }) {
  await checkRunAllowed(ws);
  const run = await createRun(ws, { workflowId: p.workflowId, version: p.version, mode: p.mode, source: p.source, triggerOutput: p.triggerOutput, parentRunId: p.parentRunId });
  try {
    const c = await temporal();
    await c.workflow.start('flowRun', { taskQueue: config.taskQueue, workflowId: run.temporalId,
      args: [{ runId: run.id, workspaceId: ws, workflowId: p.workflowId, doc: p.doc, triggerOutput: p.triggerOutput, mode: p.mode, ...(p.preview && p.mode === 'test' ? { preview: true, currency: p.currency } : {}) }] });
  } catch (e: any) {
    await finishRun(run.id, 'failed', 'The workflow engine is not reachable');
    throw new HttpError(503, `Could not start the run: the workflow engine is not reachable (${e?.message || e}). Start Temporal with npm run dev:infra.`);
  }
  const { temporalId, workspaceId, parentRunId, ...pub } = run;
  return pub;
}
