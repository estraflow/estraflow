/** When an automation that starts from another app is turned on, tell that app where to send its events.
 *  Telegram, Jotform, Tally, Cal.com, Freshdesk, Trello, Asana, ClickUp, monday.com, Jira, GitHub, Shopify,
 *  WooCommerce, Cashfree and PayPal. QuickBooks, Xero, Dropbox and Zoom use one address per EstraFlow and need nothing here. */
import { triggerOf, type WorkflowDoc } from '@estraflow/core';

const GROUP_A = ['telegram', 'jotform', 'tally', 'calcom', 'freshdesk'];
const GROUP_B = ['trello', 'asana', 'clickup', 'monday', 'jira', 'github', 'shopify', 'woocommerce', 'cashfree', 'paypal'];

export interface TriggerSetup { done: boolean; address?: string; steps: string[]; warning?: string }

/** The app this automation starts from, when it needs setting up. */
export function setupApp(doc: WorkflowDoc): string | null {
  const kind = triggerOf(doc)?.type.replace(/^trigger\./, '') ?? '';
  return GROUP_A.includes(kind) || GROUP_B.includes(kind) ? kind : null;
}

export async function setUpTrigger(workflowId: string, doc: WorkflowDoc): Promise<TriggerSetup | null> {
  const kind = setupApp(doc); if (!kind) return null;
  const path = GROUP_A.includes(kind) ? `/api/connectors-a/setup/${workflowId}` : `/api/connectors-b/hooks/${workflowId}`;
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
  const b: any = await res.json().catch(() => ({}));
  if (!res.ok) return { done: false, steps: [], warning: b?.error || 'The app could not be set up. Try again from the automation.' };
  const steps: string[] = [...(Array.isArray(b.steps) ? b.steps : []), ...(b.howTo ? [b.howTo] : []), ...(b.detail ? [b.detail] : [])];
  return { done: !!(b.registered ?? b.added), address: b.address, steps, warning: b.warning || undefined };
}
