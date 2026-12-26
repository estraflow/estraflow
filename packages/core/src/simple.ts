/**
 * Helpers for the simple, non-technical experience: plain sentences for what a step would do (preview runs),
 * one sentence per run (activity feed), minutes saved, and a "fix" button for every error.
 * Pure functions only: used by the API, the worker and the workflow interpreter.
 */
import { STEPS, CONNECTORS } from './steps.js';
import { stepWrites } from './agent.js';
import type { Run, StepRun } from './types.js';

// ---------- workspace profile ----------
export interface Profile {
  companyName: string; businessType: string; role: string; timezone: string; currency: string; language: string; whatsappNumber: string;
}
export const DEFAULT_PROFILE: Profile = { companyName: '', businessType: '', role: '', timezone: 'Asia/Kolkata', currency: 'INR', language: 'English', whatsappNumber: '' };

// ---------- fix buttons ----------
export type FixAction = 'reconnect' | 'choose-again' | 'upgrade' | 'add-ai-key' | 'open-step';
/** A machine-readable next step for an error. `app` is a connector id (for reconnect). */
export interface Fix { action: FixAction; app?: string; label: string }

const WHAT: Record<string, string> = {
  'sheets.read': 'sheet', 'sheets.append': 'sheet', 'excel.read': 'file', 'excel.append': 'file', 'onedrive.save': 'folder',
  'slack.post': 'channel', 'teams.post': 'channel', 'calendar.events': 'calendar', 'outlook.calendar': 'calendar',
  'notion.create': 'database', 'airtable.create': 'table', 'airtable.find': 'table', subflow: 'workflow',
};
/** Connector id named in a text ("Google access for … was revoked"), when the step type does not say. */
function appIn(text: string): string | undefined {
  for (const [id, c] of Object.entries(CONNECTORS)) if (text.includes(c.name) || text.toLowerCase().includes(`${id} `)) return id;
  return undefined;
}
/** The fix button for an error message. `type` is the step type, when known. Always returns a fix for a non-empty error. */
export function fixFor(error: string | null | undefined, type?: string): Fix | null {
  const e = String(error ?? '').trim(); if (!e) return null;
  const app = (type && STEPS[type]?.conn) || appIn(e);
  const name = app ? CONNECTORS[app]?.name ?? app : 'the app';
  if (/used its .*(runs|AI calls)|upgrade the plan|plan allows|plan_limit/i.test(e)) return { action: 'upgrade', label: 'See plans' };
  if (/no key for this model|add (it|a|an|your)? ?(claude |ai |model )?key|add your .{1,30} key|no (claude|openai|google gemini|ai) key|api key in settings|rejected the workspace key/i.test(e)) return { action: 'add-ai-key', label: 'Add an AI key' };
  if (/revoked|refused access|reconnect|was removed from the workspace|token (expired|revoked)|sign in again|does not allow “|needs one more permission/i.test(e) && app) return { action: 'reconnect', app, label: `Reconnect ${name}` };
  if (/no .* account is chosen|choose an? .* account|connection was deleted|connect account/i.test(e)) return { action: 'open-step', ...(app ? { app } : {}), label: `Choose a ${name} account` };
  if (/could not find|couldn’t find|couldn't find|not found|does not exist|no channel|no calendar called|is archived/i.test(e)) {
    const what = (type && WHAT[type]) || 'it';
    return { action: 'choose-again', ...(app ? { app } : {}), label: what === 'it' ? 'Choose it again' : `Choose the ${what} again` };
  }
  if (/is required|is empty|choose a |give at least|fill /i.test(e)) return { action: 'open-step', label: 'Fill in the missing field' };
  return { action: 'open-step', label: 'Open the step' };
}

// ---------- preview runs ----------
/** Does this step send or change data in an outside app or in EstraFlow? Such steps do not run in a preview. */
export function isWriteStep(type: string, cfg: Record<string, string | undefined> = {}): boolean {
  const T = STEPS[type]; if (!T || T.trigger) return false;
  if (type === 'http') return String(cfg.method || 'GET').toUpperCase() !== 'GET';
  if (type === 'email.send' || type === 'tables.insert' || type === 'tables.update' || type === 'subflow') return true;
  if (T.conn && T.cat === 'app') return stepWrites(type);
  return false;
}
const clip = (s: unknown, n = 80) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const quote = (s: unknown, n = 80) => `“${clip(s, n)}”`;
/** A sheet link or long id reads badly: say "your Google Sheet" instead. */
const sheetName = (v: string | undefined, fallback = 'your Google Sheet') => { const t = (v ?? '').trim(); return !t || /^https?:|^[A-Za-z0-9_-]{30,}$/.test(t) ? fallback : t; };
const money = (v: string | undefined, currency: string | undefined) => {
  const n = Number(String(v ?? '').replace(/,/g, '')); if (!Number.isFinite(n) || !String(v ?? '').trim()) return '';
  try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: currency || 'INR', minimumFractionDigits: 0, maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n); } catch { return `${currency ?? ''} ${n}`.trim(); }
};
/** One plain sentence for what a write step would do with these (resolved) settings. */
export function previewSentence(type: string, c: Record<string, string | undefined>, opts: { currency?: string; workflowName?: string } = {}): string {
  const to = clip(c.to, 60) || 'nobody yet';
  switch (type) {
    case 'whatsapp.send': return `Send a WhatsApp to ${to}: ${quote(c.message)}`;
    case 'gmail.send': case 'outlook.send': case 'email.send': return `Send an email to ${to}: ${quote(c.subject || c.body)}`;
    case 'slack.post': return `Post in Slack ${clip(c.channel, 40) || 'a channel'}: ${quote(c.message)}`;
    case 'teams.post': return `Post in Teams ${[c.team, c.channel].filter(Boolean).map(x => clip(x, 30)).join(' › ') || 'a channel'}: ${quote(c.message)}`;
    case 'sheets.append': return `Add a row to ${sheetName(c.spreadsheet)}: ${clip(c.values, 100)}`;
    case 'excel.append': return `Add a row to ${clip(c.workbook, 40) || 'your Excel file'}${c.table ? ` › ${clip(c.table, 30)}` : ''}: ${clip(c.values, 100)}`;
    case 'hubspot.upsert': return `Create or update ${clip(c.name || c.email, 50) || 'a contact'} in HubSpot${c.stage ? ` (status: ${clip(c.stage, 30)})` : ''}`;
    case 'zoho.upsert': return `Create or update ${clip(c.name || c.email, 50) || 'a lead'} in Zoho CRM${c.status ? ` (status: ${clip(c.status, 30)})` : ''}`;
    case 'notion.create': return `Add a page ${quote(c.title, 60)} to the Notion database ${clip(c.database, 40)}`;
    case 'airtable.create': return `Add a record to Airtable ${[c.base, c.table].filter(Boolean).map(x => clip(x, 30)).join(' › ')}`;
    case 'pipedrive.person': return `Add ${clip(c.name || c.email, 50) || 'a person'} to Pipedrive`;
    case 'pipedrive.deal': { const m = money(c.value, c.currency || opts.currency); return `Open a Pipedrive deal ${quote(c.title, 60)}${m ? ` worth ${m}` : ''}`; }
    case 'onedrive.save': return `Save the file ${clip(`${c.folder ?? ''}/${c.filename ?? ''}`.replace(/\/+/g, '/'), 60)} to OneDrive`;
    case 'tables.insert': return `Add a row to the ${clip(c.table, 40)} table`;
    case 'tables.update': return `Update rows in the ${clip(c.table, 40)} table where ${clip(c.field, 30)} is ${quote(c.value, 40)}`;
    case 'http': return `Send a ${String(c.method || 'POST').toUpperCase()} request to ${clip(String(c.url ?? '').replace(/^https?:\/\//, ''), 60)}`;
    case 'subflow': return `Run the workflow ${opts.workflowName ? quote(opts.workflowName, 60) : 'you chose'}`;
    case 'approval': return `Ask you to approve: ${quote(c.message, 100)}`;
  }
  return genericSentence(type, c);
}

/** Any app step without its own sentence: "Telegram: send message" -> "Send message with Telegram — to @shop: “Hi…”". */
function splitLabel(type: string): { app: string; action: string } {
  const T = STEPS[type]; const label = T?.label ?? type;
  const m = label.match(/^([^:]+):\s*(.+)$/);
  const app = T?.conn ? (CONNECTORS[T.conn]?.name ?? m?.[1] ?? '') : (m?.[1] ?? '');
  return { app: m ? m[1].trim() : app, action: (m ? m[2] : label).trim() };
}
function genericSentence(type: string, c: Record<string, string | undefined>): string {
  const { app, action } = splitLabel(type);
  const who = clip(c.to || c.email || c.name || c.title || c.subject || c.customer, 50);
  const what = c.message || c.text || c.body || c.description || c.note || c.comment;
  const head = `${action.charAt(0).toUpperCase()}${action.slice(1)}${app ? ` in ${app}` : ''}`;
  return `${head}${who ? ` — ${who}` : ''}${what ? `: ${quote(what)}` : ''}`;
}
const PAST: Record<string, string> = { send: 'sent', post: 'posted', add: 'added', create: 'created', update: 'updated', save: 'saved', move: 'moved', change: 'changed', record: 'recorded', comment: 'commented', make: 'made', run: 'ran', find: 'found', get: 'got', list: 'listed', track: 'tracked' };
function genericPast(type: string): string | null {
  const T = STEPS[type]; if (!T?.conn) return null;
  const { app, action } = splitLabel(type);
  const [verb, ...rest] = action.split(' ');
  const past = PAST[verb.toLowerCase()];
  return past ? `${past} ${rest.join(' ')}${app ? ` in ${app}` : ''}`.replace(/\s+/g, ' ').trim() : `used ${app || T.label}`;
}
/** The settings a preview shows: resolved values without the account id and step settings. */
export function previewDetails(c: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(c)) if (k !== 'connection' && !k.startsWith('_') && v !== undefined && v !== '') out[k] = String(v);
  return out;
}

// ---------- minutes saved ----------
/** An honest estimate of the minutes a person would spend doing this step by hand. */
export function minutesFor(type: string): number {
  const T = STEPS[type]; if (!T || T.trigger) return 0;
  if (type === 'ai.prompt' || type === 'ai.agent') return 4;
  if (type === 'ai.extract') return 3;
  if (type === 'ai.classify') return 1;
  if (type === 'doc.build') return 3;
  if (type === 'email.send' || type === 'web.read') return 2;
  if (T.conn && T.cat === 'app') return stepWrites(type) ? (/send|post/.test(type) ? 2 : 1) : 1;
  return 0; // logic, waiting, data tables
}

// ---------- one sentence per run ----------
const firstName = (s: string) => s.trim();
/** Who or what started a run, from its trigger output ("a new form entry from Priya Nair"). */
export function triggerPhrase(type: string, out: any, currency = 'INR'): string {
  const o = out && typeof out === 'object' ? out : {};
  const who = (...vals: unknown[]) => { const v = vals.find(x => typeof x === 'string' && x.trim()); return v ? ` from ${clip(firstName(String(v)), 40)}` : ''; };
  switch (type) {
    case 'trigger.form': return `a new form entry${who(o.submission?.name, o.submission?.email)}`;
    case 'trigger.typeform': return `a new form response${who(o.answers?.name, o.answers?.email)}`;
    case 'trigger.metaleads': return `a new lead${who(o.fields?.full_name, o.fields?.email)}`;
    case 'trigger.calendly': return `a booking${who(o.name, o.email)}`;
    case 'trigger.razorpay': { const m = money(o.amount != null ? String(Number(o.amount) / 100) : '', String(o.currency || currency).toUpperCase()); return `a payment${m ? ` of ${m}` : ''}${who(o.email, o.contact)}`; }
    case 'trigger.stripe': { const m = money(o.amount_paid != null ? String(Number(o.amount_paid) / 100) : '', String(o.currency || 'usd').toUpperCase()); return `a payment${m ? ` of ${m}` : ''}${who(o.customer_email)}`; }
    case 'trigger.mailbox': case 'trigger.gmail': case 'trigger.outlook': return o.subject ? `an email: ${quote(o.subject, 60)}` : `an email${who(o.from)}`;
    case 'trigger.chat': return o.message ? `a chat question: ${quote(o.message, 60)}` : 'a chat message';
    case 'trigger.webhook': return `a new event${who(o.body?.customer, o.body?.name, o.body?.email)}`;
    case 'trigger.schedule': return 'the scheduled run';
    case 'trigger.api': return 'a request from an AI app or the API';
    case 'trigger.manual': return 'a run you started';
  }
  return 'a new event';
}
/** Short past-tense phrase for a write step that ran ("sent a WhatsApp", "added a row to Leads"). */
export function actionPhrase(type: string, input: any): string | null {
  const c = input && typeof input === 'object' ? input : {};
  switch (type) {
    case 'whatsapp.send': return 'sent a WhatsApp';
    case 'gmail.send': case 'outlook.send': case 'email.send': return 'sent an email';
    case 'slack.post': return 'posted in Slack';
    case 'teams.post': return 'posted in Teams';
    case 'sheets.append': return `added a row to ${sheetName(c.spreadsheet, 'your sheet')}`;
    case 'excel.append': return `added a row to ${clip(c.workbook, 40) || 'your Excel file'}`;
    case 'hubspot.upsert': return 'updated HubSpot';
    case 'zoho.upsert': return 'updated Zoho CRM';
    case 'notion.create': return 'added a page to Notion';
    case 'airtable.create': return 'added a record to Airtable';
    case 'pipedrive.person': case 'pipedrive.deal': return 'updated Pipedrive';
    case 'onedrive.save': return 'saved a file to OneDrive';
    case 'tables.insert': return `saved a row in ${clip(c.table, 30) || 'a table'}`;
    case 'tables.update': return `updated ${clip(c.table, 30) || 'a table'}`;
    case 'subflow': return 'ran another workflow';
    case 'http': return 'called a web service';
    case 'doc.build': return 'made a document';
  }
  return isWriteStep(type, c) ? genericPast(type) : null;
}
const join = (xs: string[]) => xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
const firstSentence = (s: unknown) => { const t = clip(s, 200); const m = t.match(/^(.+?[.?!])(\s|$)/); return clip(m ? m[1].replace(/[.]$/, '') : t, 90); };

/** One plain sentence about a run, for the activity feed. `steps` in order; the trigger step first. */
export function describeRun(run: Pick<Run, 'status' | 'error' | 'source'> & { mode?: string }, steps: Pick<StepRun, 'type' | 'label' | 'status' | 'input' | 'output' | 'error' | 'meta'>[], opts: { currency?: string; workflowName?: string } = {}): string {
  const trig = steps.find(s => STEPS[s.type]?.trigger);
  const subject = trig ? triggerPhrase(trig.type, trig.output, opts.currency) : 'a run';
  const preview = steps.some(s => (s.output as any)?.preview === true);
  if (run.status === 'waiting') {
    const w = [...steps].reverse().find(s => s.status === 'waiting');
    const ag = (w?.meta as any)?.agentApproval;
    const msg = ag ? `the AI agent wants to ${clip(String(w!.label).replace(/^Approve:\s*/, ''), 50).toLowerCase()}` : firstSentence((w?.input as any)?.message ?? w?.label ?? '');
    return `Waiting for your OK: ${msg || 'a step needs approval'}`;
  }
  if (run.status === 'running') return `Working on ${subject}${opts.workflowName ? ` (${opts.workflowName})` : ''}`;
  if (run.status === 'failed' || run.status === 'stopped') {
    const rejected = [...steps].reverse().find(s => s.status === 'rejected');
    if (rejected) { const by = (rejected.output as any)?.decidedBy; return /expired|Nobody/i.test(String(by)) ? `Stopped: nobody approved in time (${subject})` : `Stopped: not approved${by ? ` by ${clip(by, 40)}` : ''} (${subject})`; }
    const bad = [...steps].reverse().find(s => s.status === 'error');
    const err = bad?.error ?? run.error ?? '';
    const fix = (bad?.meta as any)?.fix as Fix | undefined ?? fixFor(err, bad?.type);
    if (fix?.action === 'reconnect' && fix.app) return `Stopped: ${CONNECTORS[fix.app]?.name ?? fix.app} needs reconnecting`;
    if (fix?.action === 'upgrade') return 'Stopped: this month’s plan limit is used up';
    if (run.status === 'stopped' && !bad) return `Stopped: ${clip(run.error || 'cancelled', 80)}`;
    return `Stopped at “${clip(String(bad?.label ?? 'a step'), 40)}”: ${firstSentence(err) || 'something went wrong'}`;
  }
  // success
  const done: string[] = [];
  for (const s of steps) {
    if (s.status !== 'success') continue;
    const out = s.output as any;
    const phrase = actionPhrase(s.type, s.input);
    if (!phrase || (out?.preview && !preview)) continue;
    if (!done.includes(phrase)) done.push(phrase);
  }
  if (preview) {
    const would = steps.filter(s => (s.output as any)?.preview && (s.output as any)?.wouldDo).map(s => String((s.output as any).wouldDo));
    return would.length ? `Preview of ${subject}: would ${clip(would[0].charAt(0).toLowerCase() + would[0].slice(1), 100)}${would.length > 1 ? ` and ${would.length - 1} more` : ''}` : `Preview of ${subject}: nothing would be sent`;
  }
  const ai = steps.some(s => s.status === 'success' && STEPS[s.type]?.cat === 'ai');
  if (!done.length) return `Handled ${subject}${ai ? ' with AI' : ''}${trig?.type === 'trigger.chat' ? ' and replied' : ''}`;
  return `Handled ${subject} — ${join(done)}`;
}
/** Minutes a successful run saved: the recipe's estimate when given, otherwise the sum of its steps' estimates. */
export function minutesForRun(steps: Pick<StepRun, 'type' | 'status'>[], recipeMinutes?: number | null): number {
  if (recipeMinutes && recipeMinutes > 0) return recipeMinutes;
  return steps.filter(s => s.status === 'success').reduce((m, s) => m + minutesFor(s.type), 0);
}
