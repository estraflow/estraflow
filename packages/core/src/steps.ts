/** The step catalogue: what each step type is called, its fields, ports and the account it needs.
 *  Shared by the web app (forms, palette, validation) and the engine (execution). */
import { OPS } from './expr.js';
import { SAMPLE_EMAIL, SAMPLE_LEAD, SAMPLE_RAZORPAY, SAMPLE_STRIPE, SAMPLE_WEBHOOK } from './samples.js';

export type FieldType = 'text' | 'textarea' | 'select' | 'number' | 'code';
export interface FieldDef {
  k: string; l: string; t?: FieldType; o?: readonly string[]; d?: string; ph?: string; h?: string; rows?: number; cls?: string; req?: boolean;
  /** Where a field gets its choices at runtime instead of `o`. 'workflows': workflows in the same workspace (value = workflow id).
   *  Any other value is an OptionSource: GET /api/options/:src?connectionId=…&parent=… lists real choices from the connected app
   *  (the field stays a text field, so people can still type or paste). */
  src?: 'workflows' | OptionSource;
  /** For `src` lists that depend on another field (tabs of a sheet, tables of a base): that field's key. Its value is sent as `parent`. */
  srcParent?: string;
}
/** Lists of real choices the options endpoint can fetch from a connected app. */
export type OptionSource = 'sheets' | 'sheetTabs' | 'sheetColumns' | 'slackChannels' | 'calendars' | 'teamsChannels' | 'excelFiles' | 'notionDatabases' | 'airtableBases' | 'airtableTables';
export const OPTION_SOURCES: readonly OptionSource[] = ['sheets', 'sheetTabs', 'sheetColumns', 'slackChannels', 'calendars', 'teamsChannels', 'excelFiles', 'notionDatabases', 'airtableBases', 'airtableTables'];
export type Category = 'trigger' | 'core' | 'ai' | 'app' | 'hq';
export interface StepDef {
  cat: Category; label: string; glyph: string; key: string; desc: string; fields: FieldDef[];
  color?: string; trigger?: boolean; outputs?: string[]; group?: string; soon?: boolean;
  /** Fields passed to the engine without {{ }} resolution (e.g. code). */
  raw?: string[];
  /** Connector id and permission (scope) the step needs. */
  conn?: string; scope?: string;
  /** Short summary shown on the canvas card. */
  sub?: (c: Record<string, string>) => string;
  /** Output ports that depend on the config (e.g. switch cases). Overrides `outputs`. */
  outputsFor?: (c: Record<string, string>) => string[];
  /** Steps without the common retry/timeout/on-error settings (triggers, flow control). */
  noSettings?: boolean;
}

export const CATS: Record<Category, { label: string; color: string }> = {
  trigger: { label: 'Triggers', color: 'var(--c-trigger)' },
  core: { label: 'Logic and data', color: 'var(--c-core)' },
  ai: { label: 'AI', color: 'var(--c-ai)' },
  app: { label: 'Apps', color: 'var(--c-app)' },
  hq: { label: 'EstraHQ', color: 'var(--c-hq)' },
};
/** Permissions asked for only when a step needs them (not in the one-click Connect): they need a heavier provider
 *  review, widen the consent screen, or often need an IT admin's approval. */
export const DEFERRED_SCOPES = ['gmail.readonly', 'forms', 'docs', 'contacts', 'Sites.ReadWrite.All', 'Tasks.ReadWrite'];
/** How long a Delay step waits, in seconds ("4" + "days" -> 345600). */
export function delaySeconds(c: Record<string, string | undefined>): number {
  const n = Math.max(0, Number(c.seconds) || 0);
  return n * (({ minutes: 60, hours: 3600, days: 86400 } as Record<string, number>)[c.unit ?? ''] ?? 1);
}
export const APP_GROUP_ORDER = ['Google', 'Microsoft 365', 'Messaging', 'CRM and sales', 'Email marketing', 'Customer support', 'Shops and payments', 'Accounting', 'Work and docs', 'Databases', 'Other'];

export const MODEL_OPTS = ['Default (from Settings)', 'Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Haiku 5.5', 'OpenAI GPT (own key)', 'Google Gemini (own key)', 'Any other AI (from Settings)'] as const;
/** Model labels that pick a provider (its model is chosen in Settings) rather than a model. */
export const MODEL_PROVIDER_LABELS: Record<string, 'openai' | 'gemini' | 'compatible'> = { 'OpenAI GPT (own key)': 'openai', 'Google Gemini (own key)': 'gemini', 'Any other AI (from Settings)': 'compatible' };
export const MODEL_IDS: Record<string, string> = { 'Claude Opus 5.5': 'claude-opus-5-5', 'Claude Sonnet 5.5': 'claude-sonnet-5-5', 'Claude Haiku 5.5': 'claude-haiku-5-5' };
export const DEFAULT_MODEL = 'claude-opus-5-5';
const MODEL: FieldDef = { k: 'model', l: 'Model', t: 'select', o: MODEL_OPTS, d: 'Default (from Settings)' };
const json = (o: unknown) => JSON.stringify(o, null, 2);
/** Number of tools in an agent's config (JSON list or the old comma list). Kept here to avoid an import cycle with agent.ts. */
function parseToolIdCount(s: string | undefined): number {
  const t = (s ?? '').trim(); if (!t) return 0;
  if (t.startsWith('[')) { try { const v = JSON.parse(t); if (Array.isArray(v)) return v.length; } catch { /* comma list */ } }
  return t.split(',').filter(x => x.trim()).length;
}

export const STEPS: Record<string, StepDef> = {
  // ---------- triggers ----------
  'trigger.schedule': { cat: 'trigger', label: 'Schedule', glyph: 'SC', key: 'trigger', trigger: true, desc: 'Run on a timetable',
    fields: [{ k: 'when', l: 'When', t: 'select', o: ['Every Monday at 09:00', 'Every day at 08:00', 'Every hour', 'First day of the month'], d: 'Every Monday at 09:00' }, { k: 'tz', l: 'Time zone', d: 'Asia/Kolkata' }],
    sub: c => c.when },
  'trigger.webhook': { cat: 'trigger', label: 'Webhook', glyph: 'WH', key: 'hook', trigger: true, desc: 'Start when an app calls a URL',
    fields: [{ k: 'sample', l: 'Sample payload (used in test runs)', t: 'code', rows: 6, d: json(SAMPLE_WEBHOOK) }], sub: () => 'POST /hooks/…' },
  'trigger.form': { cat: 'trigger', label: 'Form submitted', glyph: 'FM', key: 'form', trigger: true, desc: 'Start when someone fills a form',
    fields: [{ k: 'title', l: 'Form title', d: 'Contact us' }, { k: 'sample', l: 'Sample submission (test runs)', t: 'code', rows: 7, d: json(SAMPLE_LEAD) }], sub: c => c.title },
  'trigger.mailbox': { cat: 'trigger', label: 'Email to your EstraFlow address', glyph: '@', key: 'email', trigger: true, desc: 'Forward emails here; no inbox access',
    fields: [{ k: 'address', l: 'Your EstraFlow address', d: 'invoices@yourco.estraflow.com', h: 'Forward or auto-forward emails here. EstraFlow never needs access to your inbox.' }, { k: 'sample', l: 'Sample email (test runs)', t: 'code', rows: 7, d: json(SAMPLE_EMAIL) }],
    sub: c => c.address },
  'trigger.gmail': { cat: 'trigger', label: 'New email (Gmail)', glyph: 'GM', color: '#D93025', key: 'email', trigger: true, desc: "Reads your inbox: needs Google's security review",
    fields: [{ k: 'filter', l: 'Search filter', d: 'label:invoices has:attachment' }, { k: 'sample', l: 'Sample email (test runs)', t: 'code', rows: 7, d: json(SAMPLE_EMAIL) }], sub: c => c.filter },
  'trigger.outlook': { cat: 'trigger', label: 'New email (Outlook)', glyph: 'OL', color: '#0F6CBD', key: 'email', trigger: true, desc: 'Start on a matching Outlook email',
    fields: [{ k: 'folder', l: 'Folder', d: 'Inbox' }, { k: 'filter', l: 'Only emails that', t: 'select', o: ['have an attachment', 'are from a domain…', 'have a subject containing…', 'are unread'], d: 'have an attachment' }, { k: 'sample', l: 'Sample email (test runs)', t: 'code', rows: 7, d: json(SAMPLE_EMAIL) }],
    sub: c => c.folder },
  'trigger.razorpay': { cat: 'trigger', label: 'Payment event (Razorpay)', glyph: 'RZ', color: '#2B6CF6', key: 'payment', trigger: true, desc: 'Start when a payment succeeds or fails',
    fields: [{ k: 'event', l: 'Event', t: 'select', o: ['payment.captured', 'payment.failed', 'subscription.charged', 'refund.processed'], d: 'payment.captured' }, { k: 'sample', l: 'Sample event (test runs)', t: 'code', rows: 7, d: json(SAMPLE_RAZORPAY) }],
    sub: c => c.event },
  'trigger.stripe': { cat: 'trigger', label: 'Payment event (Stripe)', glyph: 'ST', color: '#635BFF', key: 'payment', trigger: true, desc: 'Start on a Stripe event',
    fields: [{ k: 'event', l: 'Event', t: 'select', o: ['checkout.session.completed', 'invoice.paid', 'invoice.payment_failed', 'customer.subscription.deleted'], d: 'invoice.paid' }, { k: 'sample', l: 'Sample event (test runs)', t: 'code', rows: 7, d: json(SAMPLE_STRIPE) }],
    sub: c => c.event },

  // ---------- logic and data ----------
  'http': { cat: 'core', label: 'HTTP request', glyph: '{ }', key: 'http', desc: 'Call any API',
    fields: [{ k: 'method', l: 'Method', t: 'select', o: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], d: 'GET' }, { k: 'url', l: 'URL', d: 'https://api.github.com/repos/xyflow/xyflow', cls: 'mono' }, { k: 'body', l: 'Body (JSON)', t: 'code', rows: 4, d: '' }],
    sub: c => `${c.method} ${(c.url || '').replace(/^https?:\/\//, '')}` },
  'branch': { cat: 'core', label: 'If / else', glyph: 'IF', key: 'check', desc: 'Go one way or another', outputs: ['true', 'false'],
    fields: [{ k: 'left', l: 'Value', d: '', ph: '{{step.field}}', cls: 'mono' }, { k: 'op', l: 'Condition', t: 'select', o: OPS, d: 'equals' }, { k: 'right', l: 'Compare with', d: '' }],
    sub: c => `${c.left || '…'} ${c.op} ${c.right || ''}`.trim() },
  'filter': { cat: 'core', label: 'Filter list', glyph: 'FL', key: 'filtered', desc: 'Keep items that match',
    fields: [{ k: 'list', l: 'List', d: '', ph: '{{sheet.rows}}', cls: 'mono' }, { k: 'field', l: 'Field', d: '' }, { k: 'op', l: 'Condition', t: 'select', o: OPS, d: 'is greater than' }, { k: 'value', l: 'Value', d: '' }],
    sub: c => c.field ? `${c.field} ${c.op} ${c.value}` : '' },
  'transform': { cat: 'core', label: 'Set fields', glyph: 'TR', key: 'data', desc: 'Build an object from earlier data',
    fields: [{ k: 'json', l: 'Output (JSON with {{ }} values)', t: 'code', rows: 6, d: '{\n  "name": "{{form.submission.name}}",\n  "source": "website"\n}' }], sub: () => 'map data' },
  'code': { cat: 'core', label: 'Code (JavaScript)', glyph: 'JS', key: 'code', desc: 'Run a small script', raw: ['code'],
    fields: [{ k: 'code', l: 'Code', t: 'code', rows: 9, d: '// earlier outputs are in ctx, e.g. ctx.trigger\nreturn { ok: true };', h: 'Runs with a time limit and no network or file access.' }], sub: () => 'custom script' },
  'delay': { cat: 'core', label: 'Delay', glyph: 'DL', key: 'wait', desc: 'Wait before the next step',
    fields: [{ k: 'seconds', l: 'Wait for', t: 'number', d: '60' }, { k: 'unit', l: 'Unit', t: 'select', o: ['seconds', 'minutes', 'hours', 'days'], d: 'seconds' }], sub: c => `${c.seconds} ${c.unit || 'seconds'}` },
  'approval': { cat: 'core', label: 'Wait for approval', glyph: 'OK', key: 'approval', desc: 'A person approves before it continues',
    fields: [{ k: 'message', l: 'What to approve', t: 'textarea', d: 'Please approve this step.' }, { k: 'notify', l: 'Ask via', t: 'select', o: ['In EstraFlow', 'Email', 'Slack #approvals', 'WhatsApp'], d: 'In EstraFlow' }, { k: 'timeout', l: 'Expires after', t: 'select', o: ['1 hour', '1 day', '2 days', '7 days'], d: '2 days' }],
    sub: c => 'via ' + c.notify },

  // ---------- more triggers ----------
  'trigger.api': { cat: 'trigger', label: 'Called by AI or API', glyph: 'API', key: 'input', trigger: true, desc: 'Start from Claude, ChatGPT, the API or another workflow',
    fields: [{ k: 'inputs', l: 'Inputs (comma separated)', d: 'text', h: 'Your AI app and the API see these as the tool’s inputs.' }, { k: 'sample', l: 'Sample input (test runs)', t: 'code', rows: 4, d: '{\n  "text": "Hello"\n}' }],
    sub: c => c.inputs },
  'trigger.chat': { cat: 'trigger', label: 'Chat message', glyph: 'CH', key: 'chat', trigger: true, desc: 'Start when someone writes in your chat widget',
    fields: [{ k: 'greeting', l: 'Greeting', d: 'Hi! How can we help?' }, { k: 'sample', l: 'Sample message (test runs)', t: 'code', rows: 4, d: '{\n  "message": "Do you have a plan for 20 users?",\n  "sessionId": "demo"\n}' }],
    sub: c => c.greeting },
  'trigger.manual': { cat: 'trigger', label: 'Run by hand', glyph: 'RUN', key: 'trigger', trigger: true, desc: 'Start only when you press Run',
    fields: [{ k: 'sample', l: 'Input (optional JSON)', t: 'code', rows: 3, d: '{}' }], sub: () => 'manual' },

  // ---------- more flow control ----------
  'switch': { cat: 'core', label: 'Switch', glyph: 'SW', key: 'route', desc: 'Go down one of several paths', noSettings: true,
    fields: [{ k: 'value', l: 'Value', d: '', ph: '{{step.field}}', cls: 'mono' }, { k: 'cases', l: 'Paths (comma separated values)', d: 'hot, warm, cold', h: 'Anything else takes the "other" path.' }],
    outputsFor: c => [...(c.cases || '').split(',').map(x => x.trim()).filter(Boolean), 'other'], sub: c => c.value || '…' },
  'loop': { cat: 'core', label: 'For each', glyph: 'FOR', key: 'loop', desc: 'Repeat steps for every item in a list', outputs: ['each', 'done'], noSettings: true,
    fields: [{ k: 'list', l: 'List', d: '', ph: '{{sheet.rows}}', cls: 'mono' }, { k: 'max', l: 'Stop after (items)', t: 'number', d: '100' }],
    sub: c => c.list || '…' },
  'subflow': { cat: 'core', label: 'Run another workflow', glyph: 'SUB', key: 'sub', desc: 'Call a workflow and use its result',
    fields: [{ k: 'workflowId', l: 'Workflow', t: 'select', o: [], src: 'workflows', d: '', h: 'The called workflow must start with "Called by AI or API".' }, { k: 'input', l: 'Input (JSON with {{ }} values)', t: 'code', rows: 4, d: '{\n  "text": "{{trigger}}"\n}' }],
    sub: () => 'sub-workflow' },
  'stop': { cat: 'core', label: 'Stop', glyph: 'END', key: 'end', desc: 'End the run here, optionally as failed', noSettings: true,
    fields: [{ k: 'outcome', l: 'End as', t: 'select', o: ['Success', 'Failed'], d: 'Success' }, { k: 'message', l: 'Message', d: '' }], sub: c => c.outcome },

  // ---------- data ----------
  'tables.insert': { cat: 'core', label: 'Data table: add row', glyph: 'T+', key: 'saved', desc: 'Remember something between runs',
    fields: [{ k: 'table', l: 'Table name', d: 'Leads' }, { k: 'row', l: 'Row (JSON with {{ }} values)', t: 'code', rows: 4, d: '{\n  "email": "{{form.submission.email}}"\n}' }], sub: c => c.table },
  'tables.find': { cat: 'core', label: 'Data table: find rows', glyph: 'T?', key: 'found', desc: 'Look up rows you saved earlier',
    fields: [{ k: 'table', l: 'Table name', d: 'Leads' }, { k: 'field', l: 'Where field', d: 'email' }, { k: 'value', l: 'Equals', d: '' }, { k: 'limit', l: 'At most', t: 'number', d: '20' }], sub: c => c.table },
  'tables.update': { cat: 'core', label: 'Data table: update rows', glyph: 'T~', key: 'updated', desc: 'Change rows that match',
    fields: [{ k: 'table', l: 'Table name', d: 'Leads' }, { k: 'field', l: 'Where field', d: 'email' }, { k: 'value', l: 'Equals', d: '' }, { k: 'set', l: 'Set (JSON)', t: 'code', rows: 3, d: '{\n  "status": "contacted"\n}' }], sub: c => c.table },
  'web.read': { cat: 'core', label: 'Read a web page', glyph: 'WEB', key: 'page', desc: 'Fetch a page as clean text',
    fields: [{ k: 'url', l: 'URL', d: 'https://example.com', cls: 'mono' }, { k: 'maxChars', l: 'Keep at most (characters)', t: 'number', d: '20000' }], sub: c => (c.url || '').replace(/^https?:\/\//, '') },
  'doc.build': { cat: 'core', label: 'Create a document', glyph: 'DOC', key: 'doc', desc: 'Make an HTML, Markdown or text file from a template',
    fields: [{ k: 'filename', l: 'File name', d: 'report.html' }, { k: 'format', l: 'Format', t: 'select', o: ['HTML', 'Markdown', 'Text', 'CSV'], d: 'HTML' }, { k: 'content', l: 'Content (with {{ }} values)', t: 'textarea', rows: 8, d: '<h1>Report</h1>\n<p>{{trigger}}</p>' }],
    sub: c => c.filename },
  'email.send': { cat: 'core', label: 'Send email (EstraFlow)', glyph: 'EM', key: 'mail', desc: 'Send from EstraFlow, no account needed',
    fields: [{ k: 'to', l: 'To', d: '' }, { k: 'subject', l: 'Subject', d: '' }, { k: 'body', l: 'Body', t: 'textarea', rows: 6, d: '' }], sub: c => c.to },

  // ---------- AI ----------
  'ai.prompt': { cat: 'ai', label: 'Ask AI', glyph: 'AI', key: 'answer', desc: 'Write, summarise, draft (Claude, GPT, Gemini…)',
    fields: [MODEL, { k: 'system', l: 'Instructions (optional)', t: 'textarea', rows: 2, d: '' }, { k: 'prompt', l: 'Prompt', t: 'textarea', rows: 7, d: 'Summarise this in three bullet points: {{trigger}}' }],
    sub: c => (c.prompt || '').replace(/\s+/g, ' ').slice(0, 40) },
  'ai.extract': { cat: 'ai', label: 'Extract fields', glyph: 'EX', key: 'fields', desc: 'Turn text into structured data',
    fields: [MODEL, { k: 'text', l: 'Text', t: 'textarea', rows: 4, d: '{{email.body}}' }, { k: 'fields', l: 'Fields to extract (comma separated)', d: 'name, amount, date' }], sub: c => c.fields },
  'ai.classify': { cat: 'ai', label: 'Classify', glyph: 'CL', key: 'category', desc: 'Sort into one of your categories',
    fields: [MODEL, { k: 'text', l: 'Text', t: 'textarea', rows: 3, d: '' }, { k: 'categories', l: 'Categories (comma separated)', d: 'hot, warm, cold' }, { k: 'guide', l: 'How to decide (optional)', t: 'textarea', rows: 2, d: '' }],
    sub: c => c.categories },
  'ai.agent': { cat: 'ai', label: 'AI agent', glyph: 'AG', key: 'agent', desc: 'The AI picks tools to reach a goal', raw: ['tools', 'mcpServers', 'toolConfig'],
    fields: [MODEL,
      { k: 'goal', l: 'Instructions', t: 'textarea', rows: 5, d: 'Find out what we know about {{form.submission.company}} and suggest the next step.', h: 'What the agent should do. Data from earlier steps can be used with {{ }}.' },
      { k: 'tools', l: 'Tools it may use', t: 'code', rows: 3, d: '["step:tables.find", "memory:recall"]', h: 'Tool ids as a JSON list. Only these tools are offered to the AI.' },
      { k: 'approval', l: 'Ask a person to approve', t: 'select', o: ['Before actions that change data', 'Before every action', 'Never (not recommended)'], d: 'Before actions that change data' },
      { k: 'maxSteps', l: 'Max tool calls', t: 'number', d: '8', h: 'At most 30. The agent stops with a message when it reaches the limit.' },
      { k: 'memory', l: 'Memory', t: 'select', o: ['Off', 'This conversation', 'Per contact', 'Whole workspace'], d: 'Off' },
      { k: 'memoryKey', l: 'Contact (memory key)', d: '{{trigger.sessionId}}', cls: 'mono', h: 'Used when memory is "Per contact", for example {{lead.submission.email}}.' },
      { k: 'mcpServers', l: 'Outside MCP servers (JSON)', t: 'code', rows: 3, d: '[]', h: 'A list like [{"name": "docs", "url": "https://…/mcp"}]. Optional "headers" for a key.' },
      { k: 'toolConfig', l: 'Fixed tool settings (JSON)', t: 'code', rows: 3, d: '{}', h: 'Optional. Settings the AI cannot change, per tool, like {"step:slack.post": {"channel": "#sales"}}.' },
    ],
    sub: c => { const n = parseToolIdCount(c.tools); return `${n} tool${n === 1 ? '' : 's'}${c.memory && c.memory !== 'Off' ? ' · memory' : ''}`; } },

  // ---------- apps ----------
  'sheets.read': { cat: 'app', group: 'Google', label: 'Google Sheets: read rows', glyph: 'SH', color: '#188038', key: 'sheet', desc: 'Read rows from a sheet',
    fields: [{ k: 'spreadsheet', l: 'Google Sheet', src: 'sheets', d: 'Sales tracker', ph: 'Paste the sheet’s link', h: 'In Google Sheets click Share → Copy link, and paste it here.' }, { k: 'range', l: 'Tab or cell range', src: 'sheetTabs', srcParent: 'spreadsheet', d: 'This week', h: 'The tab name (for example Sheet1), or a range like Sheet1!A1:F100.' }], sub: c => c.spreadsheet },
  'sheets.append': { cat: 'app', group: 'Google', label: 'Google Sheets: add row', glyph: 'S+', color: '#188038', key: 'row', desc: 'Append a row',
    fields: [{ k: 'spreadsheet', l: 'Google Sheet', src: 'sheets', d: 'Log', ph: 'Paste the sheet’s link', h: 'In Google Sheets click Share → Copy link, and paste it here.' }, { k: 'values', l: 'Values (comma separated)', t: 'textarea', rows: 2, d: '' }], sub: c => c.spreadsheet },
  'gmail.send': { cat: 'app', group: 'Google', label: 'Gmail: send email', glyph: 'GM', color: '#D93025', key: 'sent', desc: 'Send an email',
    fields: [{ k: 'to', l: 'To', d: '' }, { k: 'subject', l: 'Subject', d: '' }, { k: 'body', l: 'Body', t: 'textarea', rows: 6, d: '' }], sub: c => c.to },
  'calendar.events': { cat: 'app', group: 'Google', label: 'Google Calendar: get events', glyph: 'CA', color: '#1A73E8', key: 'meetings', desc: "List a day's meetings",
    fields: [{ k: 'calendar', l: 'Calendar', src: 'calendars', d: 'Work' }, { k: 'day', l: 'Day', t: 'select', o: ['Today', 'Tomorrow', 'This week'], d: 'Today' }], sub: c => `${c.calendar} · ${c.day}` },
  'outlook.send': { cat: 'app', group: 'Microsoft 365', label: 'Outlook: send email', glyph: 'OL', color: '#0F6CBD', key: 'sent', desc: 'Send from your Outlook mailbox',
    fields: [{ k: 'to', l: 'To', d: '' }, { k: 'subject', l: 'Subject', d: '' }, { k: 'body', l: 'Body', t: 'textarea', rows: 6, d: '' }], sub: c => c.to },
  'outlook.calendar': { cat: 'app', group: 'Microsoft 365', label: 'Outlook: get events', glyph: 'OC', color: '#0F6CBD', key: 'meetings', desc: "List a day's Outlook meetings",
    fields: [{ k: 'calendar', l: 'Calendar', src: 'calendars', d: 'Calendar' }, { k: 'day', l: 'Day', t: 'select', o: ['Today', 'Tomorrow', 'This week'], d: 'Today' }], sub: c => c.day },
  'excel.read': { cat: 'app', group: 'Microsoft 365', label: 'Excel: read rows', glyph: 'XL', color: '#107C41', key: 'sheet', desc: 'Read a table in an Excel file',
    fields: [{ k: 'workbook', l: 'Workbook', src: 'excelFiles', d: 'Sales tracker.xlsx' }, { k: 'table', l: 'Table or sheet', d: 'ThisWeek' }], sub: c => c.workbook },
  'excel.append': { cat: 'app', group: 'Microsoft 365', label: 'Excel: add row', glyph: 'X+', color: '#107C41', key: 'row', desc: 'Add a row to an Excel table',
    fields: [{ k: 'workbook', l: 'Workbook', src: 'excelFiles', d: 'Invoice register.xlsx' }, { k: 'table', l: 'Table', d: 'Invoices' }, { k: 'values', l: 'Values (comma separated)', t: 'textarea', rows: 2, d: '' }], sub: c => c.workbook },
  'teams.post': { cat: 'app', group: 'Microsoft 365', label: 'Teams: post message', glyph: 'TM', color: '#5B5FC7', key: 'teams', desc: 'Post to a Teams channel',
    fields: [{ k: 'team', l: 'Team', d: 'Finance' }, { k: 'channel', l: 'Channel', src: 'teamsChannels', srcParent: 'team', d: 'Approvals' }, { k: 'message', l: 'Message', t: 'textarea', rows: 5, d: '' }], sub: c => `${c.team} › ${c.channel}` },
  'onedrive.save': { cat: 'app', group: 'Microsoft 365', label: 'OneDrive: save file', glyph: 'OD', color: '#0364B8', key: 'file', desc: 'Save a file to OneDrive or SharePoint',
    fields: [{ k: 'folder', l: 'Folder', d: '/Reports' }, { k: 'filename', l: 'File name', d: 'report.txt' }, { k: 'content', l: 'Content', t: 'textarea', rows: 4, d: '' }], sub: c => `${c.folder}/${c.filename}` },
  'slack.post': { cat: 'app', group: 'Messaging', label: 'Slack: post message', glyph: 'SL', color: '#611F69', key: 'slack', desc: 'Post to a channel',
    fields: [{ k: 'channel', l: 'Channel', src: 'slackChannels', d: '#general' }, { k: 'message', l: 'Message', t: 'textarea', rows: 5, d: '' }], sub: c => c.channel },
  'whatsapp.send': { cat: 'app', group: 'Messaging', label: 'WhatsApp: send message', glyph: 'WA', color: '#1DA851', key: 'whatsapp', desc: 'Message via WhatsApp Business',
    fields: [{ k: 'to', l: 'To (phone)', d: '' }, { k: 'message', l: 'Message', t: 'textarea', rows: 4, d: '' }], sub: c => c.to },
  'hubspot.upsert': { cat: 'app', group: 'CRM and sales', label: 'HubSpot: create or update contact', glyph: 'HS', color: '#FF7A59', key: 'crm', desc: 'Keep your CRM current',
    fields: [{ k: 'email', l: 'Email', d: '' }, { k: 'name', l: 'Name', d: '' }, { k: 'company', l: 'Company', d: '' }, { k: 'stage', l: 'Lead status', d: '' }], sub: c => c.email },
  'zoho.upsert': { cat: 'app', group: 'CRM and sales', label: 'Zoho CRM: create or update lead', glyph: 'ZO', color: '#E42527', key: 'crm', desc: 'Keep Zoho CRM current',
    fields: [{ k: 'email', l: 'Email', d: '' }, { k: 'name', l: 'Name', d: '' }, { k: 'company', l: 'Company', d: '' }, { k: 'status', l: 'Lead status', d: '' }], sub: c => c.email },
  'notion.create': { cat: 'app', group: 'Work and docs', label: 'Notion: create page', glyph: 'NO', color: '#191919', key: 'page', desc: 'Add a page to a database',
    fields: [{ k: 'database', l: 'Database', src: 'notionDatabases', d: 'Meeting notes' }, { k: 'title', l: 'Title', d: '' }, { k: 'content', l: 'Content', t: 'textarea', rows: 5, d: '' }], sub: c => c.database },
  'estrahq.context': { cat: 'hq', label: 'EstraHQ: get context', glyph: 'HQ', key: 'context', soon: true, desc: 'Ask the company brain',
    fields: [{ k: 'entity', l: 'About (company, person or deal)', d: '' }, { k: 'question', l: 'Question', t: 'textarea', rows: 3, d: 'What do we know, and what is open?' }], sub: c => c.entity || '…' },
};

/** Connector each app step uses, and the permission it needs. */
const STEP_AUTH: Record<string, [string, string]> = {
  'trigger.gmail': ['google', 'gmail.readonly'], 'sheets.read': ['google', 'sheets'], 'sheets.append': ['google', 'sheets'], 'gmail.send': ['google', 'gmail.send'], 'calendar.events': ['google', 'calendar.readonly'],
  'trigger.outlook': ['microsoft', 'Mail.Read'], 'outlook.send': ['microsoft', 'Mail.Send'], 'outlook.calendar': ['microsoft', 'Calendars.Read'], 'excel.read': ['microsoft', 'Files.ReadWrite'], 'excel.append': ['microsoft', 'Files.ReadWrite'], 'teams.post': ['microsoft', 'ChannelMessage.Send'], 'onedrive.save': ['microsoft', 'Files.ReadWrite'],
  'slack.post': ['slack', 'chat:write'], 'whatsapp.send': ['whatsapp', 'messages'], 'hubspot.upsert': ['hubspot', 'crm.objects.contacts.write'], 'zoho.upsert': ['zoho', 'ZohoCRM.modules.leads.ALL'], 'notion.create': ['notion', 'insert_content'],
  'trigger.razorpay': ['razorpay', 'webhooks'], 'trigger.stripe': ['stripe', 'events'], 'estrahq.context': ['estrahq', 'context:read'],
};
import { APP_STEPS, APP_STEP_AUTH, APP_CONNECTORS } from './steps.apps.js';
Object.assign(STEPS, APP_STEPS);
Object.assign(STEP_AUTH, APP_STEP_AUTH);
for (const [t, [c, s]] of Object.entries(STEP_AUTH)) { STEPS[t].conn = c; STEPS[t].scope = s; }

/** Fields that must be filled before a run. */
const REQ: Record<string, string[]> = {
  'gmail.send': ['to', 'subject', 'body'], 'outlook.send': ['to', 'subject', 'body'], 'slack.post': ['channel', 'message'], 'teams.post': ['channel', 'message'], 'whatsapp.send': ['to', 'message'],
  'ai.prompt': ['prompt'], 'ai.extract': ['text', 'fields'], 'ai.classify': ['text', 'categories'], 'ai.agent': ['goal'], 'branch': ['left'], 'filter': ['list'], 'http': ['url'],
  'sheets.read': ['spreadsheet'], 'sheets.append': ['spreadsheet', 'values'], 'excel.read': ['workbook'], 'excel.append': ['workbook', 'values'], 'hubspot.upsert': ['email'], 'zoho.upsert': ['email'],
  'notion.create': ['database', 'title'], 'estrahq.context': ['entity'], 'approval': ['message'], 'onedrive.save': ['filename'],
  'switch': ['value', 'cases'], 'loop': ['list'], 'subflow': ['workflowId'], 'tables.insert': ['table', 'row'], 'tables.find': ['table'], 'tables.update': ['table', 'set'],
  'web.read': ['url'], 'doc.build': ['filename', 'content'], 'email.send': ['to', 'subject', 'body'],
};
for (const [t, keys] of Object.entries(REQ)) for (const f of STEPS[t].fields) if (keys.includes(f.k)) f.req = true;

export const CONNECTORS: Record<string, { name: string; glyph: string; color: string; auth: 'oauth' | 'token'; apps: string; scopes: Record<string, string>; level?: Record<string, string>; note?: string; later?: boolean }> = {
  google: { name: 'Google', glyph: 'G', color: '#1A73E8', auth: 'oauth', apps: 'Sheets, Gmail, Calendar, Forms, Docs, Contacts',
    scopes: { sheets: 'Read and add rows in your Google Sheets', 'drive.file': 'Save files you create with EstraFlow to your Drive', 'gmail.send': 'Send emails for you', 'calendar.readonly': 'See your calendar', 'gmail.readonly': 'Read your email',
      forms: 'See the answers to your Google Forms', docs: 'Make new Google Docs from your templates', contacts: 'See and add your Google Contacts' },
    level: { sheets: 'Sensitive', 'drive.file': 'Non-sensitive', 'gmail.send': 'Sensitive', 'calendar.readonly': 'Sensitive', 'gmail.readonly': 'Restricted', forms: 'Sensitive', docs: 'Sensitive', contacts: 'Sensitive' } },
  microsoft: { name: 'Microsoft 365', glyph: 'MS', color: '#0F6CBD', auth: 'oauth', apps: 'Outlook, Excel, Teams, OneDrive, SharePoint',
    scopes: { 'Mail.Send': 'Send emails from Outlook for you', 'Mail.Read': 'Read your Outlook email', 'Calendars.Read': 'See your Outlook calendar', 'Files.ReadWrite': 'Read and update your Excel and OneDrive files', 'ChannelMessage.Send': 'Post in your Teams channels',
      'Sites.ReadWrite.All': 'Read and add items in your SharePoint lists', 'Tasks.ReadWrite': 'Add tasks to your Microsoft To Do lists' },
    note: 'At some companies only IT can approve new apps. If yours does, send your IT admin the approval link once and everyone can connect.' },
  slack: { name: 'Slack', glyph: 'SL', color: '#611F69', auth: 'oauth', apps: 'Post messages', scopes: { 'chat:write': 'Post messages as the EstraFlow app' } },
  hubspot: { name: 'HubSpot', glyph: 'HS', color: '#FF7A59', auth: 'oauth', apps: 'Contacts and deals', scopes: { 'crm.objects.contacts.write': 'Create and update contacts' } },
  zoho: { name: 'Zoho', glyph: 'ZO', color: '#E42527', auth: 'oauth', apps: 'Zoho CRM', scopes: { 'ZohoCRM.modules.leads.ALL': 'Create and update leads' } },
  notion: { name: 'Notion', glyph: 'NO', color: '#191919', auth: 'oauth', apps: 'Pages and databases', scopes: { insert_content: 'Add pages to the databases you share' } },
  whatsapp: { name: 'WhatsApp Business', glyph: 'WA', color: '#1DA851', auth: 'token', apps: 'Send messages', scopes: { messages: 'Send messages from your business number' } },
  razorpay: { name: 'Razorpay', glyph: 'RZ', color: '#2B6CF6', auth: 'token', apps: 'Payment and subscription events', scopes: { webhooks: 'Receive payment events' } },
  stripe: { name: 'Stripe', glyph: 'ST', color: '#635BFF', auth: 'token', apps: 'Payment and subscription events', scopes: { events: 'Receive payment events' } },
  estrahq: { name: 'EstraHQ', glyph: 'HQ', color: '#0E9384', auth: 'token', later: true, apps: 'Company brain over MCP', scopes: { 'context:read': 'Read the context this token allows' } },
};

export function stepColor(type: string): string { const s = STEPS[type]; return s?.color || CATS[s?.cat ?? 'core'].color; }
export function defaults(type: string): Record<string, string> {
  const o: Record<string, string> = {}; for (const f of STEPS[type].fields) o[f.k] = f.d ?? ''; return o;
}
export function modelLabel(v: string | undefined, settingsModel: string): string {
  if (!v || v.startsWith('Default')) return Object.entries(MODEL_IDS).find(([, id]) => id === settingsModel)?.[0] || settingsModel;
  return v;
}

/** Settings every action step has (shown in a "Settings" section). Stored in node.config with a leading underscore. */
export const STEP_SETTINGS: FieldDef[] = [
  { k: '_retries', l: 'Retries if it fails', t: 'select', o: ['0', '1', '2', '3', '5'], d: '2' },
  { k: '_timeout', l: 'Time limit (seconds)', t: 'number', d: '120' },
  { k: '_onError', l: 'If it still fails', t: 'select', o: ['Stop the run', 'Continue to the next step', 'Go to the error path'], d: 'Stop the run' },
];
export type OnError = 'Stop the run' | 'Continue to the next step' | 'Go to the error path';
export const ON_ERROR: readonly OnError[] = ['Stop the run', 'Continue to the next step', 'Go to the error path'];
export const MAX_RETRIES = 10, MAX_TIMEOUT_S = 3600;
/** The retry / time limit / on-error settings of a node, with defaults applied and values clamped.
 *  Steps without settings (triggers, flow control) always get the defaults and stop the run on failure. */
export function stepSettings(type: string, config: Record<string, string | undefined>): { retries: number; timeout: number; onError: OnError } {
  const T = STEPS[type];
  if (!T || T.trigger || T.noSettings) return { retries: 2, timeout: 120, onError: 'Stop the run' };
  const r = Number.parseInt(String(config._retries ?? ''), 10), t = Number(config._timeout);
  return {
    retries: Number.isFinite(r) ? Math.min(Math.max(r, 0), MAX_RETRIES) : 2,
    timeout: Number.isFinite(t) && t > 0 ? Math.min(Math.ceil(t), MAX_TIMEOUT_S) : 120,
    onError: (ON_ERROR as readonly string[]).includes(config._onError ?? '') ? config._onError as OnError : 'Stop the run',
  };
}
/** Output ports of a node, including the "error" port when its on-error setting asks for one. */
export function portsOf(type: string, config: Record<string, string>): string[] {
  const T = STEPS[type]; if (!T) return ['out'];
  const base = T.outputsFor ? T.outputsFor(config) : T.outputs ?? ['out'];
  return config._onError === 'Go to the error path' && !T.trigger && !T.noSettings ? [...base, 'error'] : base;
}
Object.assign(CONNECTORS, APP_CONNECTORS);
