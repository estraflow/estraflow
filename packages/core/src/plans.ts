import type { PlanId, PlanLimits, Role } from './types.js';
/** Plan limits. Prices and numbers are hypotheses until the user confirms them. */
export const PLANS: Record<PlanId, { name: string; limits: PlanLimits }> = {
  free:     { name: 'Free',     limits: { runsPerMonth: 500,    activeWorkflows: 3,   aiCallsPerMonth: 100,   members: 1,  historyDays: 7 } },
  starter:  { name: 'Starter',  limits: { runsPerMonth: 5000,   activeWorkflows: 20,  aiCallsPerMonth: 2000,  members: 2,  historyDays: 30 } },
  team:     { name: 'Team',     limits: { runsPerMonth: 25000,  activeWorkflows: 100, aiCallsPerMonth: 10000, members: 10, historyDays: 90 } },
  business: { name: 'Business', limits: { runsPerMonth: 100000, activeWorkflows: 500, aiCallsPerMonth: 50000, members: 50, historyDays: 365 } },
};
const RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };
/** Can a member with role `have` do something that needs role `need`? */
export const canDo = (have: Role, need: Role) => RANK[have] >= RANK[need];
