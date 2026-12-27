#!/usr/bin/env node
/**
 * Builds src/lib/icons.generated.ts: only the icons EstraFlow uses, taken from
 *   - @iconify-json/logos (CC0-1.0): full-colour brand logos
 *   - @iconify-json/vscode-icons (MIT): Outlook and Excel
 *   - simple-icons (CC0-1.0): single-colour brand logos for the rest
 *   - @iconify-json/lucide (ISC): icons for built-in steps
 *   - src/assets/logos/*.png: each brand's own site icon, where no library has one
 * Run: npm run icons -w @estraflow/web   (re-run after adding an app or step)
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const set = name => JSON.parse(readFileSync(require.resolve(`@iconify-json/${name}/icons.json`), 'utf8'));
const LOGOS = set('logos'), VSC = set('vscode-icons'), LUCIDE = set('lucide');
const SIMPLE = require('simple-icons');

/** An iconify icon → { body, w, h }, following aliases. */
function iconify(s, name) {
  let n = name, guard = 0;
  while (!s.icons[n] && s.aliases?.[n] && guard++ < 5) n = s.aliases[n].parent;
  const i = s.icons[n];
  if (!i) throw new Error(`icon not found: ${name}`);
  return { body: i.body, w: i.width ?? s.width ?? 24, h: i.height ?? s.height ?? 24 };
}
const simple = slug => {
  const k = 'si' + slug.charAt(0).toUpperCase() + slug.slice(1);
  const i = SIMPLE[k]; if (!i) throw new Error(`simple icon not found: ${slug}`);
  return { body: `<path fill="#${i.hex}" d="${i.path}"/>`, w: 24, h: 24 };
};
const png = file => ({ img: 'data:image/png;base64,' + readFileSync(join(here, '../src/assets/logos', file)).toString('base64') });
const lucide = name => { const i = iconify(LUCIDE, name); return { body: i.body.replaceAll('currentColor', '#fff'), w: i.w, h: i.h, mono: true }; };

/** Connector id → logo. */
const APPS = {
  google: () => iconify(LOGOS, 'google-icon'), microsoft: () => iconify(LOGOS, 'microsoft-icon'), slack: () => iconify(LOGOS, 'slack-icon'),
  notion: () => iconify(LOGOS, 'notion-icon'), hubspot: () => iconify(LOGOS, 'hubspot'), zoho: () => iconify(LOGOS, 'zoho'),
  bigin: () => iconify(LOGOS, 'zoho'), zohobooks: () => iconify(LOGOS, 'zoho'), whatsapp: () => iconify(LOGOS, 'whatsapp-icon'),
  airtable: () => iconify(LOGOS, 'airtable'), pipedrive: () => iconify(LOGOS, 'pipedrive'), stripe: () => iconify(LOGOS, 'stripe'),
  typeform: () => iconify(LOGOS, 'typeform-icon'), metaleads: () => iconify(LOGOS, 'meta-icon'), telegram: () => iconify(LOGOS, 'telegram'),
  discord: () => iconify(LOGOS, 'discord-icon'), twilio: () => iconify(LOGOS, 'twilio-icon'), mailchimp: () => iconify(LOGOS, 'mailchimp-freddie'),
  zendesk: () => iconify(LOGOS, 'zendesk-icon'), intercom: () => iconify(LOGOS, 'intercom-icon'), trello: () => iconify(LOGOS, 'trello'),
  asana: () => iconify(LOGOS, 'asana-icon'), clickup: () => iconify(LOGOS, 'clickup-icon'), monday: () => iconify(LOGOS, 'monday-icon'),
  jira: () => iconify(LOGOS, 'jira'), github: () => iconify(LOGOS, 'github-icon'), shopify: () => iconify(LOGOS, 'shopify'),
  woocommerce: () => iconify(LOGOS, 'woocommerce-icon'), paypal: () => iconify(LOGOS, 'paypal'), supabase: () => iconify(LOGOS, 'supabase-icon'),
  postgres: () => iconify(LOGOS, 'postgresql'), mysql: () => iconify(LOGOS, 'mysql-icon'), salesforce: () => iconify(LOGOS, 'salesforce'),
  xero: () => iconify(LOGOS, 'xero'), dropbox: () => iconify(LOGOS, 'dropbox'), zoom: () => iconify(LOGOS, 'zoom-icon'),
  razorpay: () => simple('razorpay'), calendly: () => simple('calendly'), brevo: () => simple('brevo'), calcom: () => simple('caldotcom'),
  quickbooks: () => simple('quickbooks'),
  msg91: () => png('msg91.png'), exotel: () => png('exotel.png'), freshsales: () => png('freshsales.png'), leadsquared: () => png('leadsquared.png'),
  jotform: () => png('jotform.png'), tally: () => png('tally.png'), freshdesk: () => png('freshdesk.png'), cashfree: () => png('cashfree.png'),
  shiprocket: () => png('shiprocket.png'), apollo: () => png('apollo.png'), estrahq: () => lucide('brain'),
};
/** Step types that show their product's own logo rather than the app's. */
const PRODUCTS = {
  'trigger.gmail': () => iconify(LOGOS, 'google-gmail'), 'gmail.send': () => iconify(LOGOS, 'google-gmail'),
  'sheets.read': () => simple('googlesheets'), 'sheets.append': () => simple('googlesheets'),
  'calendar.events': () => iconify(LOGOS, 'google-calendar'), 'gforms.responses': () => simple('googleforms'),
  'gdocs.template': () => simple('googledocs'), 'gcontacts.create': () => png('gcontacts.png'), 'gcontacts.find': () => png('gcontacts.png'),
  'trigger.outlook': () => iconify(VSC, 'file-type-outlook'), 'outlook.send': () => iconify(VSC, 'file-type-outlook'),
  'outlook.calendar': () => iconify(VSC, 'file-type-outlook'), 'excel.read': () => iconify(VSC, 'file-type-excel'),
  'excel.append': () => iconify(VSC, 'file-type-excel'), 'teams.post': () => iconify(LOGOS, 'microsoft-teams'),
  'onedrive.save': () => iconify(LOGOS, 'microsoft-onedrive'), 'todo.create': () => png('todo.png'),
};
/** Built-in steps → Lucide icon (white on the step's colour tile). */
const CORE = {
  'trigger.schedule': 'clock', 'trigger.webhook': 'webhook', 'trigger.form': 'clipboard-list', 'trigger.mailbox': 'mail', http: 'globe',
  branch: 'split', filter: 'filter', transform: 'pencil-line', code: 'code-xml', delay: 'hourglass', approval: 'user-check',
  'trigger.api': 'plug', 'trigger.chat': 'message-circle', 'trigger.manual': 'play', switch: 'route', loop: 'repeat', subflow: 'workflow',
  stop: 'circle-stop', 'tables.insert': 'table', 'tables.find': 'table-properties', 'tables.update': 'square-pen', 'web.read': 'book-open',
  'doc.build': 'file-text', 'email.send': 'send', 'ai.prompt': 'sparkles', 'ai.extract': 'scan-text', 'ai.classify': 'tags', 'ai.agent': 'bot',
};

/** AI model providers (Settings → AI). */
const AI = {
  anthropic: () => iconify(LOGOS, 'claude-icon'), openai: () => iconify(LOGOS, 'openai-icon'), gemini: () => iconify(LOGOS, 'google-gemini-icon'),
  compatible: () => lucide('cpu'),
};

const out = { apps: {}, steps: {}, ai: {} };
for (const [k, f] of Object.entries(AI)) out.ai[k] = f();
for (const [k, f] of Object.entries(APPS)) out.apps[k] = f();
for (const [k, f] of Object.entries(PRODUCTS)) out.steps[k] = f();
for (const [k, n] of Object.entries(CORE)) out.steps[k] = lucide(n);

const header = `/* Generated by scripts/build-icons.mjs — do not edit. Sources: @iconify-json/logos (CC0-1.0), @iconify-json/vscode-icons (MIT),
   simple-icons (CC0-1.0), @iconify-json/lucide (ISC), and brands' own site icons (src/assets/logos). Brand logos belong to their owners
   and are shown only to identify the app being connected. */\n`;
writeFileSync(join(here, '../src/lib/icons.generated.ts'),
  header + `export interface IconData { body?: string; w?: number; h?: number; img?: string; mono?: boolean }\n` +
  `export const APP_ICONS: Record<string, IconData> = ${JSON.stringify(out.apps)};\n` +
  `export const STEP_ICONS: Record<string, IconData> = ${JSON.stringify(out.steps)};\n` +
  `export const AI_ICONS: Record<string, IconData> = ${JSON.stringify(out.ai)};\n`);
const unused = readdirSync(join(here, '../src/assets/logos')).filter(f => !JSON.stringify({ APPS: String(Object.values(APPS)), P: String(Object.values(PRODUCTS)) }).includes(f));
console.log(`icons: ${Object.keys(out.apps).length} apps, ${Object.keys(out.steps).length} steps${unused.length ? `; unused files: ${unused.join(', ')}` : ''}`);
