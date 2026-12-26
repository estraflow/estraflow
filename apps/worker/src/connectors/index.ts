/**
 * Real connectors. Owned by the connectors workstream.
 * runRealConnector returns null when the connection is simulated, so the executor falls back to simulated output.
 * For real connections it calls the app and returns { output, meta: { auth: { connector, account, permission, token: 'live' } } }.
 */
import { STEPS, CONNECTORS, type FlowNode } from '@estraflow/core';
import { getConnectionSecret, getSetting, q } from '@estraflow/backend';
import type { StepResult } from '../executors.js';
import { StepError } from '../errors.js';
import { getAccessToken, ConnectorAuthError } from './backend.js';
import type { ConnCtx } from './http.js';
import { sheetsRead, sheetsAppend, gmailSend, calendarEvents } from './google.js';
import { outlookSend, outlookCalendar, excelRead, excelAppend, teamsPost, onedriveSave } from './microsoft.js';
import { slackPost } from './slack.js';
import { notionCreate } from './notion.js';
import { hubspotUpsert } from './hubspot.js';
import { zohoUpsert } from './zoho.js';
import { whatsappSend } from './whatsapp.js';
import { airtableCreate, airtableFind } from './airtable.js';
import { pipedrivePerson, pipedriveDeal } from './pipedrive.js';

export interface RealConnection { id: string; app: string; account: string; scopes: string[]; real: boolean }

import { EXTRA_IMPLEMENTATIONS } from './extra/index.js';
type Impl = (ctx: ConnCtx, cfg: Record<string, string>) => Promise<unknown>;
/** Step type -> real implementation. */
export const IMPLEMENTATIONS: Record<string, Impl> = {
  'sheets.read': sheetsRead, 'sheets.append': sheetsAppend, 'gmail.send': gmailSend, 'calendar.events': calendarEvents,
  'outlook.send': outlookSend, 'outlook.calendar': outlookCalendar, 'excel.read': excelRead, 'excel.append': excelAppend, 'teams.post': teamsPost, 'onedrive.save': onedriveSave,
  'slack.post': slackPost, 'notion.create': notionCreate, 'hubspot.upsert': hubspotUpsert, 'zoho.upsert': zohoUpsert, 'whatsapp.send': whatsappSend,
  'airtable.create': airtableCreate, 'airtable.find': airtableFind, 'pipedrive.person': pipedrivePerson, 'pipedrive.deal': pipedriveDeal,
};

/** Token problems become StepErrors (not retried) or plain Errors (retried). */
function authError(e: unknown): Error {
  if (e instanceof ConnectorAuthError) return e.retryable ? new Error(e.message) : new StepError(e.message);
  return e as Error;
}

/** Builds the context a connector implementation uses. */
export async function buildContext(ws: string, conn: RealConnection): Promise<ConnCtx> {
  const C = CONNECTORS[conn.app];
  const row = await getConnectionSecret<any>(ws, conn.id);
  if (!row) throw new StepError(`The ${C?.name ?? conn.app} connection was deleted. Choose another account for this step.`);
  const oauth = C?.auth === 'oauth';
  const meta = (await q(`select meta from connections where workspace_id=$1 and id=$2`, [ws, conn.id])).rows[0]?.meta ?? {};
  let tz: string | undefined;
  try { tz = (await getSetting<string>(ws, 'timezone')) ?? (await getSetting<{ timezone?: string }>(ws, 'profile'))?.timezone ?? undefined; } catch { tz = undefined; }
  return {
    ws, connectionId: conn.id, app: conn.app, name: C?.name ?? conn.app, account: conn.account, meta,
    secret: oauth ? {} : (row.secret ?? {}), timezone: tz,
    token: oauth ? () => getAccessToken(ws, conn.id).catch(e => { throw authError(e); })
      : async () => String(row.secret?.accessToken ?? row.secret?.token ?? ''),
    refresh: oauth ? (stale: string) => getAccessToken(ws, conn.id, { stale }).catch(e => { throw authError(e); }) : undefined,
  };
}

export async function runRealConnector(ws: string, node: FlowNode, cfg: Record<string, string>, conn: RealConnection): Promise<StepResult | null> {
  if (!conn.real) return null;
  const T = STEPS[node.type], C = CONNECTORS[conn.app];
  const impl = IMPLEMENTATIONS[node.type] ?? EXTRA_IMPLEMENTATIONS[node.type];
  if (!impl) throw new StepError(`“${T?.label ?? node.type}” cannot run with a real ${C?.name ?? conn.app} account yet. Use a simulated account for now.`);
  const ctx = await buildContext(ws, conn);
  const output = await impl(ctx, cfg);
  return { output, meta: { auth: { connector: C?.name ?? conn.app, account: conn.account, permission: T?.scope, token: 'live' } } };
}
