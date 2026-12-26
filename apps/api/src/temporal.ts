import { Client, Connection, ScheduleNotFoundError } from '@temporalio/client';
import { config, getProfile } from '@estraflow/backend';
import { STEPS, triggerOf, type WorkflowDoc } from '@estraflow/core';

let client: Client | null = null;
let conn: Connection | null = null;
export async function temporal(): Promise<Client> {
  if (client) return client;
  conn = await Connection.connect({ address: config.temporalAddress, connectTimeout: 3000 });
  client = new Client({ connection: conn, namespace: config.namespace });
  return client;
}
export async function temporalOk(): Promise<boolean> {
  try { await temporal(); await conn!.healthService.check({}); return true; } catch { client = null; conn = null; return false; }
}

const CRON: Record<string, string> = {
  'Every Monday at 09:00': '0 9 * * 1', 'Every day at 08:00': '0 8 * * *', 'Every hour': '0 * * * *', 'First day of the month': '0 9 1 * *',
};
const scheduleId = (workflowId: string) => `sched-${workflowId}`;

/** Create or replace the Temporal Schedule for a live workflow with a Schedule trigger; remove it otherwise. */
export async function syncSchedule(workspaceId: string, workflowId: string, doc: WorkflowDoc, paused: boolean): Promise<string | null> {
  const c = await temporal();
  await removeSchedule(workflowId);
  const t = triggerOf(doc);
  if (!t || t.type !== 'trigger.schedule') return null;
  const cron = CRON[t.config.when] ?? CRON['Every Monday at 09:00'];
  await c.schedule.create({
    scheduleId: scheduleId(workflowId),
    spec: { cronExpressions: [cron], timezone: t.config.tz || (await getProfile(workspaceId)).timezone || 'UTC' },
    action: { type: 'startWorkflow', workflowType: 'scheduledFlow', taskQueue: config.taskQueue, args: [{ workflowId, workspaceId }] },
    state: { paused, note: `EstraFlow workflow ${workflowId}` },
  });
  return cron;
}
export async function removeSchedule(workflowId: string): Promise<void> {
  const c = await temporal();
  try { await c.schedule.getHandle(scheduleId(workflowId)).delete(); } catch (e) { if (!(e instanceof ScheduleNotFoundError)) throw e; }
}
export async function pauseSchedule(workflowId: string, pause: boolean): Promise<void> {
  const c = await temporal();
  try { const h = c.schedule.getHandle(scheduleId(workflowId)); pause ? await h.pause('Paused in EstraFlow') : await h.unpause('Resumed in EstraFlow'); }
  catch (e) { if (!(e instanceof ScheduleNotFoundError)) throw e; }
}
export const isAppTrigger = (type: string) => ['trigger.webhook', 'trigger.razorpay', 'trigger.stripe', 'trigger.mailbox'].includes(type) || !!STEPS[type]?.trigger;
