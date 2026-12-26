/** Small helpers shared by route modules. */
import * as db from '@estraflow/backend';
import { PLANS, STEPS, type WorkflowDoc } from '@estraflow/core';
import type { AuthContext } from '@estraflow/backend';
import { HttpError } from '../context.js';

const UPGRADE = { action: 'upgrade', label: 'See plans' } as const;
export const audit = (c: AuthContext, action: string, target?: string | null, detail?: unknown) => db.audit(c.workspaceId, c.actor, action, target, detail);

/** Give app steps the first active account for their app, when none is chosen. */
export async function assignConnections(ws: string, doc: WorkflowDoc): Promise<WorkflowDoc> {
  const conns = (await db.listConnections(ws)).filter(c => c.status === 'active');
  for (const n of doc.nodes) {
    const app = STEPS[n.type]?.conn;
    if (app && !n.config.connection) n.config.connection = conns.find(c => c.app === app)?.id ?? '';
  }
  return doc;
}
export async function PLANS_LIMIT_MEMBERS(ws: string): Promise<void> {
  const w = await db.getWorkspace(ws); const limit = PLANS[w?.plan ?? 'free'].limits.members;
  if ((await db.listMembers(ws)).length >= limit) throw new HttpError(402, `The ${PLANS[w?.plan ?? 'free'].name} plan allows ${limit} member${limit > 1 ? 's' : ''}. Upgrade to invite more people.`, { fix: UPGRADE });
}
export async function PLANS_LIMIT_LIVE(ws: string, alreadyLive: boolean): Promise<void> {
  if (alreadyLive) return;
  const w = await db.getWorkspace(ws); const limit = PLANS[w?.plan ?? 'free'].limits.activeWorkflows;
  if ((await db.countLive(ws)) >= limit) throw new HttpError(402, `The ${PLANS[w?.plan ?? 'free'].name} plan allows ${limit} live workflows. Pause one or upgrade.`, { fix: UPGRADE });
}
