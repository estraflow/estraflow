/** Plain words for Simple mode: sentences for steps, human names for data, On/Off status, schedules. */
import { delaySeconds, CONNECTORS, RECIPE_BUSINESSES, RECIPE_ROLES, STEPS, explainStep, triggerOf, type FlowNode, type Settings, type Template, type Workflow, type WorkflowDoc } from '@estraflow/core';

/* ------------------------------------------------------------- status */

export function onOff(w: Pick<Workflow, 'status' | 'changed'>): { on: boolean; text: string; cls: string } {
  if (w.status === 'live') return w.changed ? { on: true, text: 'On · new changes not on yet', cls: 'changed' } : { on: true, text: 'On', cls: 'live' };
  return { on: false, text: 'Off', cls: w.status === 'paused' ? 'paused' : 'draft' };
}

/* ----------------------------------------------------------- humanise */

const short = (s: string, n = 48): string => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/** "due_date" → "Due date", "firstName" → "First name", "[0]" → "first". */
export function humanKey(k: string): string {
  if (/^\d+$/.test(k)) return k === '0' ? 'first' : `item ${Number(k) + 1}`;
  const w = k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').trim().toLowerCase();
  const fixes: Record<string, string> = { text: 'answer', id: 'ID', url: 'link', ms: 'time taken' };
  const v = fixes[w] ?? w;
  return v.charAt(0).toUpperCase() + v.slice(1);
}

/** A short friendly name for a step, used to group data ("Contact form", "AI answer", "Leads sheet"). */
export function stepName(n: FlowNode): string {
  const c = n.config;
  const T = STEPS[n.type];
  switch (n.type) {
    case 'trigger.form': return c.title ? `${c.title} form` : 'Form';
    case 'trigger.schedule': return 'Schedule';
    case 'trigger.mailbox': case 'trigger.gmail': case 'trigger.outlook': return 'Email';
    case 'trigger.razorpay': case 'trigger.stripe': return 'Payment';
    case 'trigger.chat': return 'Chat';
    case 'ai.prompt': return 'AI writing';
    case 'ai.classify': return 'AI sorting';
    case 'ai.extract': return 'AI details';
    case 'ai.agent': return 'AI agent';
    case 'approval': return 'Your OK';
    case 'sheets.read': case 'sheets.append': return label(n, 'spreadsheet') ? `${label(n, 'spreadsheet')} sheet` : 'Google Sheet';
    case 'tables.find': case 'tables.insert': case 'tables.update': return c.table ? `${c.table} list` : 'List';
    case 'loop': return 'Each item';
    case 'code': return 'Calculation';
    case 'transform': return 'Tidied data';
  }
  if (!T) return n.type;
  return T.label.replace(/:.*$/, '');
}

/** The shown value of a picker field (pickers store the id and keep the name in _l_<field>). */
export function label(n: FlowNode, k: string): string {
  return n.config['_l_' + k] || n.config[k] || '';
}

/** Turn {{key.path}} references into human names: "Email · Contact form". */
export function refName(doc: WorkflowDoc | undefined, path: string): { field: string; step: string } {
  const parts = path.trim().replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  const node = doc?.nodes.find(n => n.key === parts[0]);
  const step = node ? stepName(node) : humanKey(parts[0] ?? '');
  let rest = parts.slice(1).filter(p => !['submission', 'body', 'fields', 'answers'].includes(p));
  if (node?.type === 'ai.prompt' && (rest[0] === 'text' || !rest.length)) return { field: 'AI answer', step };
  if (node?.type === 'ai.classify' && (rest[0] === 'category' || !rest.length)) return { field: 'AI choice', step };
  if (!rest.length) return { field: node && STEPS[node.type]?.trigger ? 'Everything' : 'Result', step };
  if (rest.length > 2) rest = rest.slice(-2);
  return { field: rest.map(humanKey).join(' '), step };
}

/** A config value in words: {{refs}} become names, long text is shortened. */
export function humanValue(doc: WorkflowDoc | undefined, v: string | undefined, n = 40, from = false): string {
  if (!v) return '';
  const s = v.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, p: string) => {
    const r = refName(doc, p);
    if (r.field === 'Everything') return r.step;
    if (r.field.startsWith('AI ')) return `the ${r.field}`;
    return from ? `the ${r.field.toLowerCase()} from ${r.step}` : r.field.toLowerCase();
  });
  return short(s, n);
}

/* ---------------------------------------------------------- schedules */

/** "Every Monday at 09:00" → "Every Monday at 9:00 am". */
export function plainSchedule(when: string | undefined): string {
  if (!when) return 'On a schedule';
  return when.replace(/(\d{1,2}):(\d{2})/, (_m, h: string, mm: string) => {
    const H = Number(h); const ap = H >= 12 ? 'pm' : 'am'; const h12 = H % 12 || 12;
    return `${h12}:${mm} ${ap}`;
  });
}

/* ---------------------------------------------------------- sentences */

const em = (s: string): string => (s ? `“${s}”` : '…');

/** One plain sentence for a step, like a line in a recipe. */
export function sentence(doc: WorkflowDoc, n: FlowNode): string {
  const c = n.config;
  const hv = (k: string, len = 40) => humanValue(doc, c[k], len, true);
  switch (n.type) {
    case 'trigger.form': return `When someone fills the ${em(c.title || 'Contact')} form`;
    case 'trigger.schedule': return plainSchedule(c.when);
    case 'trigger.mailbox': return `When an email arrives at ${c.address || 'your EstraFlow address'}`;
    case 'trigger.gmail': return 'When a matching email arrives in Gmail';
    case 'trigger.outlook': return `When an email arrives in Outlook${c.folder ? ` (${c.folder})` : ''}`;
    case 'trigger.razorpay': return /fail/.test(c.event || '') ? 'When a Razorpay payment fails' : 'When a payment comes in on Razorpay';
    case 'trigger.stripe': return /fail|deleted/.test(c.event || '') ? 'When a Stripe payment fails' : 'When a payment comes in on Stripe';
    case 'trigger.chat': return 'When someone writes in your website chat';
    case 'trigger.manual': return 'Only when you press Run';
    case 'trigger.api': return 'When your AI assistant or another automation asks for it';
    case 'trigger.webhook': return 'When another app sends data';
    case 'trigger.typeform': return `When someone answers your Typeform${c.form ? ` ${em(c.form)}` : ''}`;
    case 'trigger.calendly': return /cancel/.test(c.event || '') ? 'When someone cancels a Calendly booking' : 'When someone books a meeting on Calendly';
    case 'trigger.metaleads': return 'When a new Facebook or Instagram lead comes in';
    case 'whatsapp.send': return `Send a WhatsApp to ${hv('to', 30) || '…'}`;
    case 'gmail.send': case 'outlook.send': case 'email.send': return `Send an email to ${hv('to', 30) || '…'}${c.subject ? `: ${em(humanValue(doc, c.subject, 30))}` : ''}`;
    case 'slack.post': return `Post in Slack ${label(n, 'channel') || '…'}`;
    case 'teams.post': return `Post in Teams ${c.team || '…'} › ${c.channel || '…'}`;
    case 'sheets.append': return `Add a row to the ${em(label(n, 'spreadsheet'))} sheet`;
    case 'sheets.read': return `Look up rows in the ${em(label(n, 'spreadsheet'))} sheet`;
    case 'excel.append': return `Add a row to ${em(c.workbook)} in Excel`;
    case 'excel.read': return `Look up rows in ${em(c.workbook)} in Excel`;
    case 'tables.insert': return `Add it to your ${em(c.table)} list`;
    case 'tables.find': return `Look it up in your ${em(c.table)} list`;
    case 'tables.update': return `Update your ${em(c.table)} list`;
    case 'hubspot.upsert': return 'Save the contact in HubSpot';
    case 'zoho.upsert': return 'Save the lead in Zoho CRM';
    case 'notion.create': return `Add a page to ${em(c.database)} in Notion`;
    case 'airtable.create': return `Add a record to ${em(c.table)} in Airtable`;
    case 'airtable.find': return `Look up ${em(c.table)} in Airtable`;
    case 'calendar.events': case 'outlook.calendar': return `Get ${String(c.day || 'today').toLowerCase()}'s meetings`;
    case 'ai.prompt': return `Ask AI to write: ${em(humanValue(doc, c.prompt, 44))}`;
    case 'ai.classify': return `Ask AI whether it is ${(c.categories || '').split(',').map(s => s.trim()).filter(Boolean).join(', ') || '…'}`;
    case 'ai.extract': return `Ask AI to pull out ${c.fields || '…'}`;
    case 'ai.agent': return `Let the AI agent ${em(humanValue(doc, c.goal, 44))}`;
    case 'approval': return 'Wait for your OK';
    case 'delay': return `Wait ${plainSeconds(delaySeconds(c))}`;
    case 'branch': return `If ${humanValue(doc, c.left, 30) || '…'} ${c.op || 'equals'} ${c.right ? em(c.right) : ''}`.trim();
    case 'switch': return `Depending on ${humanValue(doc, c.value, 30) || '…'}`;
    case 'loop': return `For each item in ${humanValue(doc, c.list, 30) || '…'}`;
    case 'web.read': return `Read the web page ${short((c.url || '').replace(/^https?:\/\//, ''), 30)}`;
    case 'doc.build': return `Create the file ${c.filename || '…'}`;
    case 'stop': return 'Stop here';
    case 'subflow': return 'Run another automation';
    case 'code': return 'Work out the numbers (custom calculation)';
    case 'transform': return 'Tidy up the data';
  }
  return explainStep(doc, n) || STEPS[n.type]?.label || n.type;
}

export function plainSeconds(s: number): string {
  if (s >= 86400 && s % 86400 === 0) return s === 86400 ? '1 day' : `${s / 86400} days`;
  if (s >= 3600 && s % 3600 === 0) return s === 3600 ? '1 hour' : `${s / 3600} hours`;
  if (s >= 60 && s % 60 === 0) return s === 60 ? '1 minute' : `${s / 60} minutes`;
  return `${s} seconds`;
}

/** Label of a branch/switch/loop path: "If yes", "If hot", "Otherwise", "For each item". */
export function pathLabel(n: FlowNode, port: string): string {
  if (n.type === 'branch') return port === 'true' ? 'If yes' : 'If not';
  if (n.type === 'switch') return port === 'other' ? 'Otherwise' : `If ${port}`;
  if (port === 'error') return 'If it fails';
  return port;
}

/** Apps a doc uses, as names: "Google and WhatsApp Business". */
export function appNames(doc: WorkflowDoc): string[] {
  return [...new Set(doc.nodes.map(n => STEPS[n.type]?.conn).filter((x): x is string => !!x).map(a => CONNECTORS[a]?.name ?? a))];
}
export function andList(xs: string[]): string {
  if (xs.length <= 1) return xs[0] ?? '';
  return xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
}

/** "When someone fills Contact form, EstraFlow will: …" */
export function triggerSentence(doc: WorkflowDoc): string {
  const t = triggerOf(doc);
  return t ? sentence(doc, t) : 'When you choose';
}

/* --------------------------------------------------------- recipes */

export type Recipe = Template & { benefit?: string; roles?: string[]; businesses?: string[]; minutesSaved?: number; apps?: string[] };

export function recipeApps(t: Recipe): string[] {
  if (Array.isArray(t.apps) && t.apps.length) return t.apps;
  return [...new Set(t.nodes.map(n => STEPS[n.type]?.conn).filter((x): x is string => !!x))];
}
export function recipeBenefit(t: Recipe): string {
  return t.benefit || t.name;
}
export function recipeLine(t: Recipe): string {
  const first = (t.desc || '').split(/(?<=\.)\s/)[0];
  return first || t.desc;
}

/* ---------------------------------------------------------- profile */

export interface Profile { companyName?: string; businessType?: string; role?: string; timezone?: string; currency?: string; language?: string; whatsappNumber?: string }

/** Roles and business types use the recipe tags from core, so filtering always matches. "Owner" and "Something else" see every recipe. */
export const ROLES: string[] = ['Owner', ...RECIPE_ROLES];
export const BUSINESSES = [...RECIPE_BUSINESSES.filter(b => b !== 'Any'), 'Something else'] as string[];

export function profileOf(settings: Settings | null): Profile {
  const p = (settings as (Settings & { profile?: Profile }) | null)?.profile;
  if (p && typeof p === 'object') return p;
  try { return JSON.parse(localStorage.getItem('estraflow.profile') || '{}') as Profile; } catch { return {}; }
}

/** Does a recipe suit this role / business? Recipes without tags suit everyone. */
export function recipeFits(t: Recipe, role?: string, business?: string): boolean {
  const roleOk = !role || role === 'Owner' || role === 'Something else' || !t.roles?.length || t.roles.includes(role);
  const bizOk = !business || business === 'Something else' || !t.businesses?.length || t.businesses.includes('Any') || t.businesses.includes(business);
  return roleOk && bizOk && !usesEstraHq(t);
}
/** Recipes that need EstraHQ (a separate product) are not suggested. */
const usesEstraHq = (t: Recipe) => !!t.apps?.includes('estrahq') || (t as { nodes?: { type: string }[] }).nodes?.some(n => n.type.startsWith('estrahq.'));
/** Best first: made for this kind of business, then for this role, then the rest (as listed). */
export function rankRecipes<T extends Recipe>(list: T[], role?: string, business?: string): T[] {
  const score = (t: Recipe) => (business && t.businesses?.includes(business) ? 3 : 0) + (role && t.roles?.includes(role) ? 2 : 0);
  return list.map((t, i) => ({ t, i, s: score(t) })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.t);
}
