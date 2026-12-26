/** Plan limits checked by the API. Numbers come from PLANS in @estraflow/core. */
import { countLive, getUsage, getWorkspace, listMembers } from '@estraflow/backend';
import { PLANS, type PlanId, type Usage } from '@estraflow/core';
import { HttpError } from '../context.js';

export const planOf = async (ws: string): Promise<PlanId> => {
  const p = (await getWorkspace(ws))?.plan;
  return p && p in PLANS ? p : 'free';
};

/** 402 when the month's runs are used up. */
export async function assertRunsLeft(ws: string): Promise<void> {
  const plan = await planOf(ws), u = await getUsage(ws), limit = PLANS[plan].limits.runsPerMonth;
  if (u.runs >= limit) {
    throw new HttpError(402, `This workspace has used its ${limit.toLocaleString('en-IN')} runs for ${u.month} on the ${PLANS[plan].name} plan. Upgrade the plan to keep running.`,
      { code: 'plan_limit', limit: 'runsPerMonth', used: u.runs, max: limit, plan, fix: { action: 'upgrade', label: 'See plans' } });
  }
}

/** 402 when the month's AI calls are used up. For API-side AI features (assistant, MCP build tools). */
export async function assertAiCallsLeft(ws: string): Promise<void> {
  const plan = await planOf(ws), u = await getUsage(ws), limit = PLANS[plan].limits.aiCallsPerMonth;
  if (u.aiCalls >= limit) {
    throw new HttpError(402, `This workspace has used its ${limit.toLocaleString('en-IN')} AI calls for ${u.month} on the ${PLANS[plan].name} plan. Upgrade the plan or wait until next month.`,
      { code: 'plan_limit', limit: 'aiCallsPerMonth', used: u.aiCalls, max: limit, plan, fix: { action: 'upgrade', label: 'See plans' } });
  }
}

export async function usageFor(ws: string): Promise<Usage & { liveWorkflows: number; members: number }> {
  const plan = await planOf(ws), u = await getUsage(ws);
  return { ...u, plan, limits: PLANS[plan].limits, liveWorkflows: await countLive(ws), members: (await listMembers(ws)).length };
}
