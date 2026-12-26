/**
 * Connector group C: catalogue entries (steps, connectors, permissions, help). Owned by the group-c connectors engineer.
 * Google extras (Forms, Docs, Contacts), Microsoft extras (SharePoint lists, To Do, Forms), Salesforce, QuickBooks, Xero,
 * Zoho Books, Dropbox and Zoom. Every app connects with one "Connect" sign-in.
 */
import type { AppGroup } from './types.js';

const json = (o: unknown) => JSON.stringify(o, null, 2);

// Fictional sample payloads for test runs. No real people or companies.
const SAMPLE_QBO = { event: 'Invoice created', entity: 'Invoice', id: '1042', operation: 'Create', realmId: '9130350000000001', invoice: { DocNumber: '1042', TotalAmt: 25000, Balance: 25000, CustomerRef: { name: 'Kaveri Foods' }, DueDate: '2027-01-15' } };
const SAMPLE_XERO = { event: 'Invoice created', category: 'INVOICE', type: 'CREATE', resourceId: '6f3b2c1a-0000-4000-8000-000000000001', tenantId: '00000000-0000-4000-8000-00000000000a', invoice: { InvoiceNumber: 'INV-0042', Total: 18000, Status: 'AUTHORISED', Contact: { Name: 'Lotus Retail' } } };
const SAMPLE_DROPBOX = { name: 'Purchase order 118.pdf', path: '/Invoices/Purchase order 118.pdf', id: 'id:a4ayc_80_OEAAAAAAAAAXw', size: 48213, modifiedAt: '2026-12-21T09:30:00Z', folder: '/Invoices' };
const SAMPLE_ZOOM = { event: 'recording.completed', topic: 'Weekly sales review', meetingId: '81234567890', startTime: '2026-12-21T05:30:00Z', endTime: '2026-12-21T06:05:00Z', host: 'host@example.com', recordingLink: 'https://zoom.us/rec/share/example', files: [{ type: 'MP4', link: 'https://zoom.us/rec/play/example' }] };

const MS = 'Microsoft 365', G = 'Google', CRM = 'CRM and sales', DOCS = 'Work and docs', MONEY = 'Accounting';

export const GROUP_C: AppGroup = {
  steps: {
    // ---------- triggers (app webhooks, signature checked) ----------
    'trigger.quickbooks': { cat: 'trigger', label: 'New invoice or payment (QuickBooks)', glyph: 'QB', color: '#2CA01C', key: 'qbo', trigger: true, desc: 'Start when an invoice or payment is added in QuickBooks',
      fields: [{ k: 'event', l: 'Start when', t: 'select', o: ['A new invoice is created', 'A new payment is received', 'Either of these'], d: 'A new invoice is created' },
        { k: 'sample', l: 'Sample event (test runs)', t: 'code', rows: 7, d: json(SAMPLE_QBO) }],
      sub: c => c.event },
    'trigger.xero': { cat: 'trigger', label: 'New invoice or contact (Xero)', glyph: 'XE', color: '#13B5EA', key: 'xero', trigger: true, desc: 'Start when an invoice or contact is added or changed in Xero',
      fields: [{ k: 'event', l: 'Start when', t: 'select', o: ['A new invoice is created', 'An invoice changes', 'A new contact is created', 'Any invoice or contact change'], d: 'A new invoice is created' },
        { k: 'sample', l: 'Sample event (test runs)', t: 'code', rows: 7, d: json(SAMPLE_XERO) }],
      sub: c => c.event },
    'trigger.dropbox': { cat: 'trigger', label: 'New file in folder (Dropbox)', glyph: 'DB', color: '#0061FE', key: 'file', trigger: true, desc: 'Start when a file is added to a Dropbox folder',
      fields: [{ k: 'folder', l: 'Folder', d: '/Invoices', h: 'The folder path as shown in Dropbox, for example /Invoices. Files in sub-folders count too.' },
        { k: 'sample', l: 'Sample file (test runs)', t: 'code', rows: 7, d: json(SAMPLE_DROPBOX) }],
      sub: c => c.folder },
    'trigger.zoom': { cat: 'trigger', label: 'Meeting ended or recording ready (Zoom)', glyph: 'ZM', color: '#0B5CFF', key: 'meeting', trigger: true, desc: 'Start when a Zoom meeting ends or its recording is ready',
      fields: [{ k: 'event', l: 'Start when', t: 'select', o: ['A recording is ready', 'A meeting ends'], d: 'A recording is ready' },
        { k: 'sample', l: 'Sample meeting (test runs)', t: 'code', rows: 7, d: json(SAMPLE_ZOOM) }],
      sub: c => c.event },

    // ---------- Google ----------
    'gforms.responses': { cat: 'app', group: G, label: 'Google Forms: get new responses', glyph: 'GF', color: '#7248B9', key: 'responses', desc: 'New answers since the last run (use after a Schedule)',
      fields: [{ k: 'form', l: 'Google Form', d: '', req: true, ph: 'Paste the form’s link', h: 'Open the form in Google Forms (the edit page) and copy the link from the address bar.' },
        { k: 'max', l: 'At most (per run)', t: 'number', d: '50' }],
      sub: c => (c.form ? 'new responses' : '…') },
    'gdocs.template': { cat: 'app', group: G, label: 'Google Docs: create from template', glyph: 'GD', color: '#4285F4', key: 'doc', desc: 'Copy a template and fill in {{placeholders}}',
      fields: [{ k: 'template', l: 'Template document', d: '', req: true, ph: 'Paste the Google Doc’s link', h: 'Write {{name}}, {{amount}} and so on in your template where values go.' },
        { k: 'title', l: 'New document name', d: 'Proposal for {{trigger.company}}', req: true },
        { k: 'values', l: 'Values (one per line: placeholder = value)', t: 'textarea', rows: 5, d: 'name = {{trigger.name}}\ncompany = {{trigger.company}}', h: 'Each line fills one placeholder. “name = Priya” replaces {{name}} with Priya.' }],
      sub: c => c.title },
    'gcontacts.create': { cat: 'app', group: G, label: 'Google Contacts: create contact', glyph: 'GC', color: '#1A73E8', key: 'contact', desc: 'Add a person to your Google Contacts',
      fields: [{ k: 'name', l: 'Name', d: '', req: true }, { k: 'email', l: 'Email', d: '' }, { k: 'phone', l: 'Phone', d: '' }, { k: 'company', l: 'Company', d: '' }],
      sub: c => c.email || c.name },
    'gcontacts.find': { cat: 'app', group: G, label: 'Google Contacts: find by email', glyph: 'G?', color: '#1A73E8', key: 'contact', desc: 'Look up a person in your Google Contacts',
      fields: [{ k: 'email', l: 'Email', d: '', req: true }], sub: c => c.email },

    // ---------- Microsoft 365 ----------
    'sharepoint.add': { cat: 'app', group: MS, label: 'SharePoint: add list item', glyph: 'SP', color: '#036C70', key: 'item', desc: 'Add an item to a SharePoint list',
      fields: [{ k: 'site', l: 'SharePoint site', d: '', req: true, ph: 'Paste the site’s link', h: 'Open the site in your browser and copy the address, for example https://yourco.sharepoint.com/sites/Sales.' },
        { k: 'list', l: 'List name', d: 'Leads', req: true },
        { k: 'fields', l: 'Columns (JSON with {{ }} values)', t: 'code', rows: 5, d: '{\n  "Title": "{{trigger.name}}",\n  "Email": "{{trigger.email}}"\n}', req: true, h: 'Use the column names from the list. Title is the main column.' }],
      sub: c => c.list },
    'sharepoint.find': { cat: 'app', group: MS, label: 'SharePoint: find list items', glyph: 'S?', color: '#036C70', key: 'items', desc: 'Look up items in a SharePoint list',
      fields: [{ k: 'site', l: 'SharePoint site', d: '', req: true, ph: 'Paste the site’s link' }, { k: 'list', l: 'List name', d: 'Leads', req: true },
        { k: 'field', l: 'Where column', d: 'Title' }, { k: 'value', l: 'Equals', d: '' }, { k: 'max', l: 'At most', t: 'number', d: '20' }],
      sub: c => c.list },
    'todo.create': { cat: 'app', group: MS, label: 'Microsoft To Do: create task', glyph: 'TD', color: '#2564CF', key: 'task', desc: 'Add a task to a To Do list',
      fields: [{ k: 'title', l: 'Task', d: '', req: true }, { k: 'list', l: 'List', d: 'Tasks', h: 'The name of the To Do list. “Tasks” is your default list.' },
        { k: 'notes', l: 'Notes', t: 'textarea', rows: 3, d: '' }, { k: 'due', l: 'Due date', d: '', ph: '2027-01-15', h: 'A date like 2027-01-15. Leave empty for no due date.' },
        { k: 'importance', l: 'Importance', t: 'select', o: ['Normal', 'High', 'Low'], d: 'Normal' }],
      sub: c => c.title },
    'msforms.responses': { cat: 'app', group: MS, label: 'Microsoft Forms: get new responses', glyph: 'MF', color: '#008272', key: 'responses', desc: 'New answers since the last run, from the form’s Excel file',
      fields: [{ k: 'workbook', l: 'The form’s Excel file', src: 'excelFiles', d: '', req: true, h: 'In Microsoft Forms open Responses › Open results in Excel. Pick that file here (it updates by itself).' },
        { k: 'table', l: 'Table (optional)', d: '', h: 'Leave empty: EstraFlow uses the table Forms writes to.' },
        { k: 'max', l: 'At most (per run)', t: 'number', d: '50' }],
      sub: c => c.workbook },

    // ---------- Salesforce ----------
    'salesforce.lead': { cat: 'app', group: CRM, label: 'Salesforce: create or update lead', glyph: 'SF', color: '#00A1E0', key: 'crm', desc: 'Add a lead, or update it if the email exists',
      fields: [{ k: 'email', l: 'Email', d: '', req: true }, { k: 'name', l: 'Name', d: '' }, { k: 'company', l: 'Company', d: '' }, { k: 'phone', l: 'Phone', d: '' },
        { k: 'status', l: 'Lead status (optional)', d: '', h: 'One of the lead statuses in your Salesforce, for example “Open - Not Contacted”.' }],
      sub: c => c.email },
    'salesforce.contact': { cat: 'app', group: CRM, label: 'Salesforce: create or update contact', glyph: 'SC', color: '#00A1E0', key: 'crm', desc: 'Add a contact, or update it if the email exists',
      fields: [{ k: 'email', l: 'Email', d: '', req: true }, { k: 'name', l: 'Name', d: '' }, { k: 'phone', l: 'Phone', d: '' }, { k: 'title', l: 'Job title', d: '' }],
      sub: c => c.email },
    'salesforce.find': { cat: 'app', group: CRM, label: 'Salesforce: find record', glyph: 'S?', color: '#00A1E0', key: 'records', desc: 'Look up leads, contacts, accounts or opportunities',
      fields: [{ k: 'object', l: 'Look in', t: 'select', o: ['Contact', 'Lead', 'Account', 'Opportunity'], d: 'Contact' },
        { k: 'field', l: 'Where field', d: 'Email', h: 'The field name in Salesforce, for example Email, Name or Phone.' }, { k: 'value', l: 'Equals', d: '', req: true }, { k: 'max', l: 'At most', t: 'number', d: '10' }],
      sub: c => `${c.object}: ${c.value || '…'}` },

    // ---------- QuickBooks ----------
    'quickbooks.customer': { cat: 'app', group: MONEY, label: 'QuickBooks: create customer', glyph: 'QB', color: '#2CA01C', key: 'customer', desc: 'Add a customer (uses the existing one if the email matches)',
      fields: [{ k: 'name', l: 'Customer name', d: '', req: true }, { k: 'email', l: 'Email', d: '' }, { k: 'company', l: 'Company', d: '' }, { k: 'phone', l: 'Phone', d: '' }],
      sub: c => c.name },
    'quickbooks.invoice': { cat: 'app', group: MONEY, label: 'QuickBooks: create invoice', glyph: 'Q$', color: '#2CA01C', key: 'invoice', desc: 'Make an invoice for a customer',
      fields: [{ k: 'customer', l: 'Customer (email or name)', d: '', req: true, h: 'An existing QuickBooks customer. Add a “create customer” step first for new ones.' },
        { k: 'description', l: 'What it is for', d: 'Consulting services', req: true }, { k: 'amount', l: 'Amount', t: 'number', d: '', req: true },
        { k: 'due', l: 'Due date (optional)', d: '', ph: '2027-01-31' }, { k: 'item', l: 'Product or service (optional)', d: '', h: 'The name of a product or service in QuickBooks. Leave empty to use your first service.' }],
      sub: c => c.customer },

    // ---------- Xero ----------
    'xero.contact': { cat: 'app', group: MONEY, label: 'Xero: create contact', glyph: 'XE', color: '#13B5EA', key: 'contact', desc: 'Add a contact (uses the existing one if the email matches)',
      fields: [{ k: 'name', l: 'Contact name', d: '', req: true }, { k: 'email', l: 'Email', d: '' }, { k: 'phone', l: 'Phone', d: '' }],
      sub: c => c.name },
    'xero.invoice': { cat: 'app', group: MONEY, label: 'Xero: create draft invoice', glyph: 'X$', color: '#13B5EA', key: 'invoice', desc: 'Make a draft invoice to check and send from Xero',
      fields: [{ k: 'contact', l: 'Contact (email or name)', d: '', req: true }, { k: 'description', l: 'What it is for', d: 'Consulting services', req: true },
        { k: 'amount', l: 'Amount', t: 'number', d: '', req: true }, { k: 'due', l: 'Due date (optional)', d: '', ph: '2027-01-31' },
        { k: 'account', l: 'Account code (optional)', d: '', h: 'The sales account in your chart of accounts, for example 200. Needed before you approve the invoice.' },
        { k: 'reference', l: 'Reference (optional)', d: '' }],
      sub: c => c.contact },

    // ---------- Zoho Books ----------
    'zohobooks.customer': { cat: 'app', group: MONEY, label: 'Zoho Books: create customer', glyph: 'ZB', color: '#E42527', key: 'customer', desc: 'Add a customer (uses the existing one if the email matches)',
      fields: [{ k: 'name', l: 'Customer name', d: '', req: true }, { k: 'email', l: 'Email', d: '' }, { k: 'company', l: 'Company', d: '' }, { k: 'phone', l: 'Phone', d: '' }],
      sub: c => c.name },
    'zohobooks.invoice': { cat: 'app', group: MONEY, label: 'Zoho Books: create invoice', glyph: 'Z$', color: '#E42527', key: 'invoice', desc: 'Make an invoice for a customer',
      fields: [{ k: 'customer', l: 'Customer (email or name)', d: '', req: true }, { k: 'description', l: 'What it is for', d: 'Consulting services', req: true },
        { k: 'amount', l: 'Amount', t: 'number', d: '', req: true }, { k: 'due', l: 'Due date (optional)', d: '', ph: '2027-01-31' }, { k: 'reference', l: 'Reference (optional)', d: '' }],
      sub: c => c.customer },
    'zohobooks.payment': { cat: 'app', group: MONEY, label: 'Zoho Books: record payment', glyph: 'ZP', color: '#E42527', key: 'payment', desc: 'Mark an invoice as paid (fully or in part)',
      fields: [{ k: 'invoice', l: 'Invoice number', d: '', req: true, ph: 'INV-000042' }, { k: 'amount', l: 'Amount received', t: 'number', d: '', req: true },
        { k: 'mode', l: 'Paid by', t: 'select', o: ['Bank transfer', 'Cash', 'Cheque', 'Credit card', 'UPI', 'Other'], d: 'Bank transfer' }, { k: 'date', l: 'Date (optional)', d: '', ph: '2027-01-10' }],
      sub: c => c.invoice },

    // ---------- Dropbox ----------
    'dropbox.save': { cat: 'app', group: DOCS, label: 'Dropbox: save file', glyph: 'DB', color: '#0061FE', key: 'file', desc: 'Save text, or a file from a link, to Dropbox',
      fields: [{ k: 'folder', l: 'Folder', d: '/EstraFlow' }, { k: 'filename', l: 'File name', d: 'notes.txt', req: true },
        { k: 'content', l: 'Text to save', t: 'textarea', rows: 4, d: '', h: 'Leave empty if you give a link below.' },
        { k: 'url', l: 'Or a link to a file to copy', d: '', ph: 'https://…', h: 'Dropbox downloads the file from this link and saves it.' }],
      sub: c => `${c.folder}/${c.filename}` },
    'dropbox.link': { cat: 'app', group: DOCS, label: 'Dropbox: get a share link', glyph: 'DL', color: '#0061FE', key: 'link', desc: 'A link to a file or folder that you can send to people',
      fields: [{ k: 'path', l: 'File or folder', d: '/EstraFlow/notes.txt', req: true }], sub: c => c.path },

    // ---------- Zoom ----------
    'zoom.meeting': { cat: 'app', group: DOCS, label: 'Zoom: create meeting', glyph: 'ZM', color: '#0B5CFF', key: 'meeting', desc: 'Schedule a meeting and get its join link',
      fields: [{ k: 'topic', l: 'Topic', d: 'Intro call', req: true }, { k: 'start', l: 'Starts at', d: '', ph: '2027-01-12 15:00', h: 'Date and time in your workspace time zone, like 2027-01-12 15:00. Leave empty for a meeting that starts now.' },
        { k: 'duration', l: 'Length (minutes)', t: 'number', d: '30' }, { k: 'agenda', l: 'Agenda (optional)', t: 'textarea', rows: 3, d: '' }],
      sub: c => c.topic },
  },

  connectors: {
    salesforce: { name: 'Salesforce', glyph: 'SF', color: '#00A1E0', auth: 'oauth', apps: 'Leads, contacts and accounts',
      scopes: { api: 'Read and update your Salesforce records (leads, contacts, accounts)' },
      note: 'Your Salesforce admin may need to allow EstraFlow once for your company.' },
    quickbooks: { name: 'QuickBooks', glyph: 'QB', color: '#2CA01C', auth: 'oauth', apps: 'Customers, invoices and payments',
      scopes: { accounting: 'See and add customers, invoices and payments in your company' } },
    xero: { name: 'Xero', glyph: 'XE', color: '#13B5EA', auth: 'oauth', apps: 'Contacts and invoices',
      scopes: { accounting: 'See and add contacts and invoices in your organisation' } },
    zohobooks: { name: 'Zoho Books', glyph: 'ZB', color: '#E42527', auth: 'oauth', apps: 'Customers, invoices and payments',
      scopes: { books: 'See and add customers, invoices and payments' } },
    dropbox: { name: 'Dropbox', glyph: 'DB', color: '#0061FE', auth: 'oauth', apps: 'Files, folders and share links',
      scopes: { files: 'See, save and share files in your Dropbox' } },
    zoom: { name: 'Zoom', glyph: 'ZM', color: '#0B5CFF', auth: 'oauth', apps: 'Meetings and recordings',
      scopes: { meetings: 'Create meetings for you', recordings: 'Know when your meetings end and recordings are ready' } },
  },

  auth: {
    'gforms.responses': ['google', 'forms'], 'gdocs.template': ['google', 'docs'], 'gcontacts.create': ['google', 'contacts'], 'gcontacts.find': ['google', 'contacts'],
    'sharepoint.add': ['microsoft', 'Sites.ReadWrite.All'], 'sharepoint.find': ['microsoft', 'Sites.ReadWrite.All'], 'todo.create': ['microsoft', 'Tasks.ReadWrite'], 'msforms.responses': ['microsoft', 'Files.ReadWrite'],
    'salesforce.lead': ['salesforce', 'api'], 'salesforce.contact': ['salesforce', 'api'], 'salesforce.find': ['salesforce', 'api'],
    'trigger.quickbooks': ['quickbooks', 'accounting'], 'quickbooks.customer': ['quickbooks', 'accounting'], 'quickbooks.invoice': ['quickbooks', 'accounting'],
    'trigger.xero': ['xero', 'accounting'], 'xero.contact': ['xero', 'accounting'], 'xero.invoice': ['xero', 'accounting'],
    'zohobooks.customer': ['zohobooks', 'books'], 'zohobooks.invoice': ['zohobooks', 'books'], 'zohobooks.payment': ['zohobooks', 'books'],
    'trigger.dropbox': ['dropbox', 'files'], 'dropbox.save': ['dropbox', 'files'], 'dropbox.link': ['dropbox', 'files'],
    'trigger.zoom': ['zoom', 'recordings'], 'zoom.meeting': ['zoom', 'meetings'],
  },

  help: {
    'trigger.quickbooks': { what: 'Starts when a new invoice or payment is added in your QuickBooks company. Its details are available to later steps.', example: 'A new invoice is created → post the amount and customer in Slack.' },
    'trigger.xero': { what: 'Starts when an invoice or contact is added or changed in your Xero organisation.', example: 'A new invoice is created → add a row to the revenue sheet.' },
    'trigger.dropbox': { what: 'Starts when a file is added to a Dropbox folder (or one of its sub-folders).', example: 'A purchase order lands in /Orders → AI reads it and adds a row to the orders sheet.' },
    'trigger.zoom': { what: 'Starts when one of your Zoom meetings ends, or when its cloud recording is ready.', example: 'Recording ready → email the recording link to everyone who was invited.' },
    'gforms.responses': { what: 'Gets the answers sent to a Google Form since the last run. Put it after a Schedule trigger (for example every hour), then use “For each” on the responses. Test runs show the latest answers and do not move the bookmark.', example: 'Every hour: new course sign-ups → add each one to the CRM.' },
    'gdocs.template': { what: 'Copies a Google Doc template, fills in every {{placeholder}} with your values, and gives you the new document’s link.', example: 'A new deal → a proposal named “Proposal for Kaveri Foods” with the price filled in.' },
    'gcontacts.create': { what: 'Adds a person to your Google Contacts with their name, email, phone and company.', example: 'Each new form lead becomes a Google contact on your phone.' },
    'gcontacts.find': { what: 'Looks up a person in your Google Contacts by email. Gives found (true or false) and their details.', example: 'Before adding a lead, check if they are already a contact.' },
    'sharepoint.add': { what: 'Adds an item to a SharePoint list, filling the columns you name.', example: 'Each new enquiry becomes an item in the “Leads” list on the Sales site.' },
    'sharepoint.find': { what: 'Finds items in a SharePoint list where a column equals a value.', example: 'Look up the customer’s item in the “Accounts” list by email.' },
    'todo.create': { what: 'Adds a task to one of your Microsoft To Do lists, with notes, a due date and importance.', example: 'An urgent support email → a high-importance task due today.' },
    'msforms.responses': { what: 'Gets new Microsoft Forms answers since the last run, from the Excel file the form fills in. Put it after a Schedule trigger. Test runs show the latest answers and do not move the bookmark.', example: 'Every 30 minutes: new event registrations → send each person a welcome email.' },
    'salesforce.lead': { what: 'Finds a Salesforce lead by email and updates it, or creates a new lead if there is none.', example: 'A website form fill → a lead with name, company and phone.' },
    'salesforce.contact': { what: 'Finds a Salesforce contact by email and updates it, or creates a new contact if there is none.', example: 'A new customer from Stripe → a Salesforce contact.' },
    'salesforce.find': { what: 'Looks up Salesforce records where a field equals a value, and gives you the matches.', example: 'Find the contact with email {{trigger.email}} and use their phone number.' },
    'quickbooks.customer': { what: 'Adds a customer in QuickBooks. If a customer with the same email exists, it uses that one instead.', example: 'A signed proposal → a QuickBooks customer, ready to invoice.' },
    'quickbooks.invoice': { what: 'Creates an invoice in QuickBooks for an existing customer, with one line for the amount.', example: 'Project finished → an invoice for ₹50,000 due in 15 days.' },
    'xero.contact': { what: 'Adds a contact in Xero. If a contact with the same email exists, it uses that one instead.', example: 'A new client from your form → a Xero contact.' },
    'xero.invoice': { what: 'Creates a draft sales invoice in Xero for a contact. You check and approve it in Xero.', example: 'Monthly retainer → a draft invoice for each client on the 1st.' },
    'zohobooks.customer': { what: 'Adds a customer in Zoho Books. If one with the same email exists, it uses that one instead.', example: 'A won deal → a Zoho Books customer.' },
    'zohobooks.invoice': { what: 'Creates an invoice in Zoho Books for a customer, with one line for the amount.', example: 'Order confirmed → an invoice with the order number as the reference.' },
    'zohobooks.payment': { what: 'Records a payment against a Zoho Books invoice, so it shows as paid.', example: 'A Razorpay payment arrives → mark invoice INV-000042 as paid.' },
    'dropbox.save': { what: 'Saves a file to a Dropbox folder: either text you write here, or a file copied from a link. If the name is taken, Dropbox adds a number.', example: 'Save each AI meeting summary as a text file in /Meeting notes.' },
    'dropbox.link': { what: 'Makes a share link for a Dropbox file or folder, or gives the one that already exists.', example: 'Send the signed contract’s link to the client by email.' },
    'zoom.meeting': { what: 'Schedules a Zoom meeting and gives you the join link to send to people.', example: 'A demo is booked → a Zoom meeting, and the link goes out by email.' },
  },
};
