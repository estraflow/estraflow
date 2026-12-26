/** Hooks around runs. Owned by the platform workstream (failure alerts, AI usage limits). */
import { PLANS } from '@estraflow/core';
import { pool, q, getSetting, getUsage, getWorkspace, getWorkflow, listMembers, sendMail, webUrl } from '@estraflow/backend';
// Until index.ts exports it, import the backend module by path. It takes the pool as an argument, so no second pool is opened.
import { claimAlertSlot } from '../../../packages/backend/src/alerts.js';
import { StepError } from './errors.js';

interface Alerts { onFailure: boolean; email: string; slackWebhookUrl: string }
const DEFAULT_ALERTS: Alerts = { onFailure: true, email: '', slackWebhookUrl: '' };

/** Throw to block an AI call (the plan's monthly AI limit is used up). Call it before counting the call. */
export async function beforeAiCall(workspaceId: string): Promise<void> {
  const w = await getWorkspace(workspaceId), u = await getUsage(workspaceId);
  const plan = PLANS[w?.plan ?? 'free'] ?? PLANS.free;
  const limit = plan.limits.aiCallsPerMonth;
  if (u.aiCalls >= limit) {
    throw new StepError(`This workspace has used its ${limit.toLocaleString('en-IN')} AI calls for ${u.month} on the ${plan.name} plan. Upgrade the plan or wait until next month.`);
  }
}

export interface RunFinished { workspaceId: string; workflowId: string; runId: string; status: string; mode: 'test' | 'live'; error?: string }

/** Only Slack incoming-webhook addresses are called, so a saved URL cannot point the worker at internal hosts. */
export function isSlackWebhookUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && ['hooks.slack.com', 'hooks.slack-gov.com'].includes(u.hostname) && u.pathname.startsWith('/services/');
  } catch { return false; }
}

export interface AlertMessage { subject: string; text: string; link: string }
export function alertMessage(p: { workflowName: string; workflowId: string; runId: string; step: string | null; error: string | null }): AlertMessage {
  const link = `${webUrl().replace(/\/$/, '')}/#/w/${encodeURIComponent(p.workflowId)}?run=${encodeURIComponent(p.runId)}`;
  const error = (p.error || 'No error message was recorded.').slice(0, 1000);
  const text = [
    `The live workflow "${p.workflowName}" failed.`,
    '',
    `Step: ${p.step ?? 'unknown'}`,
    `Error: ${error}`,
    '',
    `See the run: ${link}`,
    '',
    'You get at most one alert per workflow every 10 minutes. You can change alerts in Settings.',
  ].join('\n');
  return { subject: `EstraFlow: "${p.workflowName}" failed`, text, link };
}

/** Send a failure alert for LIVE runs that failed, when the workspace has alerts on. Never throws. */
export async function onRunFinished(p: RunFinished): Promise<void> {
  if (p.mode !== 'live' || p.status !== 'failed') return;
  try {
    const alerts = { ...DEFAULT_ALERTS, ...((await getSetting<Partial<Alerts>>(p.workspaceId, 'alerts')) ?? {}) };
    if (!alerts.onFailure) return;
    const email = (alerts.email ?? '').trim(), slack = (alerts.slackWebhookUrl ?? '').trim();
    if (!(await claimAlertSlot(pool, p.workspaceId, p.workflowId))) {
      console.log(`[alerts] skipped for workflow ${p.workflowId}: an alert was sent less than 10 minutes ago`);
      return;
    }
    const wf = await getWorkflow(p.workspaceId, p.workflowId);
    const failed = (await q(`select label, key, error from step_runs where run_id=$1 and status='error' order by seq desc limit 1`, [p.runId])).rows[0];
    const runError = (await q(`select error from runs where id=$1`, [p.runId])).rows[0]?.error ?? null;
    const msg = alertMessage({
      workflowName: wf?.name ?? p.workflowId, workflowId: p.workflowId, runId: p.runId,
      step: failed ? `${failed.label} (${failed.key})` : null, error: failed?.error ?? p.error ?? runError,
    });

    const to = email
      ? email.split(/[,;\s]+/).filter(Boolean).join(', ')
      : (await listMembers(p.workspaceId)).filter(m => m.role === 'owner').map(m => m.email).join(', ');
    const jobs: Promise<unknown>[] = [];
    if (to) jobs.push(sendMail({ to, subject: msg.subject, text: msg.text }));
    if (slack) {
      if (isSlackWebhookUrl(slack)) {
        jobs.push(fetch(slack, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: msg.text }), signal: AbortSignal.timeout(5000),
        }).then(r => { if (!r.ok) throw new Error(`Slack answered ${r.status}`); }));
      } else console.warn(`[alerts] the Slack webhook for workspace ${p.workspaceId} is not a hooks.slack.com address; skipped`);
    }
    for (const r of await Promise.allSettled(jobs)) {
      if (r.status === 'rejected') console.error('[alerts] could not send an alert:', String(r.reason?.message || r.reason));
    }
  } catch (e: any) {
    console.error('[alerts] failed:', String(e?.message || e));
  }
}

export interface ApprovalWaiting { workspaceId: string; workflowId: string; runId: string; mode: 'test' | 'live' }
export const APPROVAL_EMAIL_WINDOW_SECONDS = 3600;
/** The approval email: what is waiting and a link to the approvals inbox. */
export function approvalMessage(p: { workflowName: string; message: string }): AlertMessage {
  const link = `${webUrl().replace(/\/$/, '')}/#/approvals`;
  const text = [
    `"${p.workflowName}" is waiting for your OK.`,
    '',
    (p.message || 'A step needs approval.').slice(0, 1500),
    '',
    `Approve or reject it here: ${link}`,
    '',
    'Nothing happens until someone decides. You get at most one email per run every hour.',
  ].join('\n');
  return { subject: `EstraFlow: "${p.workflowName}" needs your OK`, text, link };
}
/**
 * Email the workspace owners and admins when a step in a LIVE run starts waiting for approval. Never throws.
 * TODO(later phase): also ask on WhatsApp (profile.whatsappNumber) with approve/reject buttons.
 */
export async function onApprovalWaiting(p: ApprovalWaiting): Promise<void> {
  if (p.mode !== 'live') return;
  try {
    if (!(await claimAlertSlot(pool, p.workspaceId, `approval:${p.runId}`, APPROVAL_EMAIL_WINDOW_SECONDS))) return;
    const wf = await getWorkflow(p.workspaceId, p.workflowId);
    const step = (await q(`select input from step_runs where run_id=$1 and status='waiting' order by seq desc limit 1`, [p.runId])).rows[0];
    const to = (await listMembers(p.workspaceId)).filter(m => m.role === 'owner' || m.role === 'admin').map(m => m.email).join(', ');
    if (!to) return;
    const msg = approvalMessage({ workflowName: wf?.name ?? 'A workflow', message: String(step?.input?.message ?? '') });
    await sendMail({ to, subject: msg.subject, text: msg.text });
  } catch (e: any) {
    console.error('[approvals] could not send the approval email:', String(e?.message || e));
  }
}
