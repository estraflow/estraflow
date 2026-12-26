/** Extra app connector steps. The connectors workstream adds entries here (kept apart from steps.ts to avoid edit conflicts). */
import type { StepDef } from './steps.js';

const json = (o: unknown) => JSON.stringify(o, null, 2);

// Fictional sample payloads for test runs. No real people or companies.
const SAMPLE_TYPEFORM = { formId: 'xJ2kQ9', formTitle: 'Book a demo', submittedAt: '2026-12-20T10:15:00Z', answers: { name: 'Priya Nair', email: 'priya@kaverifoods.example', company: 'Kaveri Foods', team_size: '20' } };
const SAMPLE_CALENDLY = { event: 'invitee.created', name: 'Rohan Das', email: 'rohan@lotusretail.example', eventType: 'Intro call (30 min)', startTime: '2027-01-05T05:30:00Z', endTime: '2027-01-05T06:00:00Z', answers: { 'What would you like to discuss?': 'Automating our order follow-ups' } };
const SAMPLE_META_LEAD = { leadId: '120001234567', formId: '98760001', pageId: '55550001', createdTime: '2026-12-21T08:00:00Z', fields: { full_name: 'Meera Iyer', email: 'meera@example.com', phone_number: '+91 98xxxxxx45', city: 'Pune' } };

export const APP_STEPS: Record<string, StepDef> = {
  // ---------- triggers (webhooks, signature checked) ----------
  'trigger.typeform': { cat: 'trigger', label: 'Form response (Typeform)', glyph: 'TF', color: '#262627', key: 'response', trigger: true, desc: 'Start when someone submits a Typeform',
    fields: [{ k: 'form', l: 'Form name', d: 'Book a demo', h: 'In Typeform: Connect › Webhooks, add your EstraFlow webhook address and secret.' }, { k: 'sample', l: 'Sample response (test runs)', t: 'code', rows: 7, d: json(SAMPLE_TYPEFORM) }],
    sub: c => c.form },
  'trigger.calendly': { cat: 'trigger', label: 'Meeting booked (Calendly)', glyph: 'CY', color: '#006BFF', key: 'booking', trigger: true, desc: 'Start when a meeting is booked or cancelled',
    fields: [{ k: 'event', l: 'Event', t: 'select', o: ['invitee.created', 'invitee.canceled'], d: 'invitee.created' }, { k: 'sample', l: 'Sample booking (test runs)', t: 'code', rows: 7, d: json(SAMPLE_CALENDLY) }],
    sub: c => c.event },
  'trigger.metaleads': { cat: 'trigger', label: 'New lead (Meta Lead Ads)', glyph: 'ML', color: '#0866FF', key: 'lead', trigger: true, desc: 'Start when a Facebook or Instagram lead form is filled',
    fields: [{ k: 'page', l: 'Facebook Page', d: 'Your page' }, { k: 'formId', l: 'Only this form ID (optional)', d: '' }, { k: 'sample', l: 'Sample lead (test runs)', t: 'code', rows: 7, d: json(SAMPLE_META_LEAD) }],
    sub: c => c.page },

  // ---------- Airtable ----------
  'airtable.create': { cat: 'app', group: 'Work and docs', label: 'Airtable: create record', glyph: 'AT', color: '#FCB400', key: 'record', desc: 'Add a record to a table',
    fields: [{ k: 'base', l: 'Base (name or ID)', src: 'airtableBases', d: 'CRM', req: true }, { k: 'table', l: 'Table', src: 'airtableTables', srcParent: 'base', d: 'Leads', req: true }, { k: 'fields', l: 'Fields (JSON with {{ }} values)', t: 'code', rows: 5, d: '{\n  "Name": "{{form.submission.name}}",\n  "Email": "{{form.submission.email}}"\n}', req: true }],
    sub: c => `${c.base} › ${c.table}` },
  'airtable.find': { cat: 'app', group: 'Work and docs', label: 'Airtable: find records', glyph: 'A?', color: '#FCB400', key: 'records', desc: 'Look up records by a field',
    fields: [{ k: 'base', l: 'Base (name or ID)', src: 'airtableBases', d: 'CRM', req: true }, { k: 'table', l: 'Table', src: 'airtableTables', srcParent: 'base', d: 'Leads', req: true }, { k: 'field', l: 'Where field', d: 'Email' }, { k: 'value', l: 'Equals', d: '' }, { k: 'max', l: 'At most', t: 'number', d: '20' }],
    sub: c => `${c.base} › ${c.table}` },

  // ---------- Pipedrive ----------
  'pipedrive.person': { cat: 'app', group: 'CRM and sales', label: 'Pipedrive: create person', glyph: 'PD', color: '#017737', key: 'person', desc: 'Add a contact person (skips duplicates by email)',
    fields: [{ k: 'name', l: 'Name', d: '', req: true }, { k: 'email', l: 'Email', d: '' }, { k: 'phone', l: 'Phone', d: '' }, { k: 'organization', l: 'Organization', d: '' }],
    sub: c => c.email || c.name },
  'pipedrive.deal': { cat: 'app', group: 'CRM and sales', label: 'Pipedrive: create deal', glyph: 'P$', color: '#017737', key: 'deal', desc: 'Open a deal',
    fields: [{ k: 'title', l: 'Title', d: '', req: true }, { k: 'value', l: 'Value', t: 'number', d: '' }, { k: 'currency', l: 'Currency', d: 'INR' }, { k: 'person', l: 'Person (email or name, optional)', d: '' }],
    sub: c => c.title },
};

type ConnectorDef = { name: string; glyph: string; color: string; auth: 'oauth' | 'token'; apps: string; scopes: Record<string, string>; level?: Record<string, string>; note?: string; later?: boolean };
/** Extra connectors (same shape as CONNECTORS in steps.ts). */
export const APP_CONNECTORS: Record<string, ConnectorDef> = {
  airtable: { name: 'Airtable', glyph: 'AT', color: '#FCB400', auth: 'token', apps: 'Bases and records',
    scopes: { 'data.records:write': 'Read and add records in the bases you choose' },
    note: 'Create a personal access token with data.records:read, data.records:write and schema.bases:read, limited to the bases you need.' },
  pipedrive: { name: 'Pipedrive', glyph: 'PD', color: '#017737', auth: 'token', apps: 'Persons and deals', scopes: { 'deals:write': 'Create persons, organizations and deals' } },
  typeform: { name: 'Typeform', glyph: 'TF', color: '#262627', auth: 'token', apps: 'Form responses', scopes: { webhooks: 'Receive form responses' } },
  calendly: { name: 'Calendly', glyph: 'CY', color: '#006BFF', auth: 'token', apps: 'Bookings', scopes: { webhooks: 'Receive bookings and cancellations' } },
  metaleads: { name: 'Meta Lead Ads', glyph: 'ML', color: '#0866FF', auth: 'token', apps: 'Facebook and Instagram leads', scopes: { leads_retrieval: 'Read leads from your lead forms' },
    note: 'Needs a Meta app with the leads_retrieval permission and a Page access token.' },
};

/** step type -> [connector id, permission] */
export const APP_STEP_AUTH: Record<string, [string, string]> = {
  'trigger.typeform': ['typeform', 'webhooks'], 'trigger.calendly': ['calendly', 'webhooks'], 'trigger.metaleads': ['metaleads', 'leads_retrieval'],
  'airtable.create': ['airtable', 'data.records:write'], 'airtable.find': ['airtable', 'data.records:write'],
  'pipedrive.person': ['pipedrive', 'deals:write'], 'pipedrive.deal': ['pipedrive', 'deals:write'],
};

// Connector groups (packages/core/src/apps/*) merge in here.
import { APP_GROUPS } from './apps/index.js';
for (const g of APP_GROUPS) { Object.assign(APP_STEPS, g.steps); Object.assign(APP_STEP_AUTH, g.auth); Object.assign(APP_CONNECTORS, g.connectors); }
