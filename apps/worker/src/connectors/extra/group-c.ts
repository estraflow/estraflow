/** Connector group C: real implementations and demo outputs. Owned by the group-c connectors engineer. Code lives in ./c/*. */
import type { WorkerGroup } from './types.js';
import { gformsResponses, gdocsTemplate, gcontactsCreate, gcontactsFind } from './c/google.js';
import { sharepointAdd, sharepointFind, todoCreate, msformsResponses } from './c/microsoft.js';
import { salesforceLead, salesforceContact, salesforceFind } from './c/salesforce.js';
import { quickbooksCustomer, quickbooksInvoice } from './c/quickbooks.js';
import { xeroContact, xeroInvoice } from './c/xero.js';
import { zohobooksCustomer, zohobooksInvoice, zohobooksPayment } from './c/zohobooks.js';
import { dropboxSave, dropboxLink } from './c/dropbox.js';
import { zoomMeeting } from './c/zoom.js';

// Demo outputs: fictional, shaped like the real ones. Nothing is sent.
const rnd = (n = 6) => Math.random().toString(36).slice(2, 2 + n);
const num = (lo: number, hi: number) => String(Math.floor(lo + Math.random() * (hi - lo)));
const money = (v: string | undefined) => Math.round((Number(String(v ?? '').replace(/[^\d.]/g, '')) || 25000) * 100) / 100;
const todayIso = () => new Date().toISOString().slice(0, 10);
const DEMO_FORM = [
  { responseId: 'ACYDBNj' + rnd(8), submittedAt: '2026-12-21T09:12:00Z', email: 'priya@kaverifoods.example', answers: { 'Your name': 'Priya Nair', Company: 'Kaveri Foods', 'Team size': '20', 'What do you need help with?': 'Automating order follow-ups' } },
  { responseId: 'ACYDBNj' + rnd(8), submittedAt: '2026-12-21T10:40:00Z', email: 'rohan@lotusretail.example', answers: { 'Your name': 'Rohan Das', Company: 'Lotus Retail', 'Team size': '8', 'What do you need help with?': 'Invoices from email' } },
];

export const WORKER_C: WorkerGroup = {
  implementations: {
    'gforms.responses': gformsResponses, 'gdocs.template': gdocsTemplate, 'gcontacts.create': gcontactsCreate, 'gcontacts.find': gcontactsFind,
    'sharepoint.add': sharepointAdd, 'sharepoint.find': sharepointFind, 'todo.create': todoCreate, 'msforms.responses': msformsResponses,
    'salesforce.lead': salesforceLead, 'salesforce.contact': salesforceContact, 'salesforce.find': salesforceFind,
    'quickbooks.customer': quickbooksCustomer, 'quickbooks.invoice': quickbooksInvoice,
    'xero.contact': xeroContact, 'xero.invoice': xeroInvoice,
    'zohobooks.customer': zohobooksCustomer, 'zohobooks.invoice': zohobooksInvoice, 'zohobooks.payment': zohobooksPayment,
    'dropbox.save': dropboxSave, 'dropbox.link': dropboxLink,
    'zoom.meeting': zoomMeeting,
  },
  demo: {
    'gforms.responses': () => ({ responses: DEMO_FORM, count: DEMO_FORM.length, more: false, formTitle: 'Book a demo', formId: '1FAIpQLDemoForm' + rnd(10) }),
    'gdocs.template': c => { const id = '1DemoDoc' + rnd(16); const keys = Object.keys(Object.fromEntries(String(c.values ?? '').split('\n').map(l => l.split(/[=:]/)[0]?.trim()).filter(Boolean).map(k => [k, 1]))); return { documentId: id, url: `https://docs.google.com/document/d/${id}/edit`, title: c.title || 'New document', replaced: keys.length, placeholders: keys, formatting: 'all' }; },
    'gcontacts.create': c => ({ created: true, resourceName: 'people/c' + num(1e17, 9e17), name: c.name, email: c.email ?? '', phone: c.phone ?? '', company: c.company ?? '', link: 'https://contacts.google.com/' }),
    'gcontacts.find': c => ({ found: true, resourceName: 'people/c' + num(1e17, 9e17), name: 'Priya Nair', email: c.email || 'priya@kaverifoods.example', phone: '+91 98xxxxxx12', company: 'Kaveri Foods', link: 'https://contacts.google.com/' }),
    'sharepoint.add': c => { let f: unknown = {}; try { f = JSON.parse(c.fields || '{}'); } catch { f = {}; } return { itemId: num(10, 999), list: c.list, url: 'https://yourco.sharepoint.com/sites/Sales/Lists/' + encodeURIComponent(c.list || 'Leads'), fields: f }; },
    'sharepoint.find': c => ({ items: [{ id: '12', Title: 'Kaveri Foods', Email: 'priya@kaverifoods.example', [c.field || 'Title']: c.value || 'Kaveri Foods' }], count: 1, found: true, list: c.list }),
    'todo.create': c => ({ taskId: 'AAMkAD' + rnd(12), title: c.title, list: c.list || 'Tasks', due: c.due || null, importance: (c.importance || 'Normal').toLowerCase(), status: 'notStarted' }),
    'msforms.responses': c => ({ responses: [{ ID: 41, 'Start time': '2026-12-21T09:10:00.000Z', 'Completion time': '2026-12-21T09:12:00.000Z', Email: 'anonymous', Name: '', 'Your name': 'Meera Iyer', 'Which session?': 'Morning' }], count: 1, more: false, workbook: c.workbook, table: c.table || 'Table1' }),
    'salesforce.lead': c => ({ leadId: '00Q' + rnd(12).toUpperCase(), created: true, email: c.email, url: 'https://yourco.my.salesforce.com/lightning/r/Lead/00Q000000000001/view' }),
    'salesforce.contact': c => ({ contactId: '003' + rnd(12).toUpperCase(), created: true, email: c.email, url: 'https://yourco.my.salesforce.com/lightning/r/Contact/003000000000001/view' }),
    'salesforce.find': c => { const r = { Id: '003' + rnd(12).toUpperCase(), Name: 'Priya Nair', Email: 'priya@kaverifoods.example', Phone: '+91 98xxxxxx12', [c.field || 'Email']: c.value }; return { records: [r], count: 1, found: true, object: c.object || 'Contact', first: r }; },
    'quickbooks.customer': c => ({ customerId: num(50, 400), created: true, name: c.name, email: c.email ?? '', url: 'https://app.qbo.intuit.com/app/customers' }),
    'quickbooks.invoice': c => { const id = num(100, 999); return { invoiceId: id, number: String(1000 + Number(id)), total: money(c.amount), balance: money(c.amount), dueDate: c.due || null, customer: c.customer, url: `https://app.qbo.intuit.com/app/invoice?txnId=${id}` }; },
    'xero.contact': c => ({ contactId: crypto.randomUUID(), created: true, name: c.name, email: c.email ?? '', url: 'https://go.xero.com/Contacts/' }),
    'xero.invoice': c => { const id = crypto.randomUUID(); return { invoiceId: id, number: 'INV-' + num(1000, 9999), status: 'DRAFT', total: money(c.amount), contact: c.contact, url: `https://go.xero.com/AccountsReceivable/Edit.aspx?InvoiceID=${id}` }; },
    'zohobooks.customer': c => ({ customerId: num(1e15, 9e15), created: true, name: c.name, email: c.email ?? '', company: c.company ?? '' }),
    'zohobooks.invoice': c => ({ invoiceId: num(1e15, 9e15), number: 'INV-' + num(100000, 999999), status: 'draft', total: money(c.amount), customer: c.customer, url: 'https://books.zoho.in/' }),
    'zohobooks.payment': c => ({ paymentId: num(1e15, 9e15), invoice: c.invoice, amount: money(c.amount), date: c.date || todayIso(), customer: 'Kaveri Foods', balanceBefore: money(c.amount) }),
    'dropbox.save': c => { const p = `/${[c.folder, c.filename].join('/').split('/').filter(Boolean).join('/')}`; return { saved: true, from: c.url ? 'link' : 'text', name: c.filename, path: p, id: 'id:' + rnd(16), size: (c.content ?? '').length || 48213, modifiedAt: new Date().toISOString() }; },
    'dropbox.link': c => ({ url: `https://www.dropbox.com/scl/fi/${rnd(16)}/${encodeURIComponent(String(c.path || '').split('/').pop() || 'file')}?dl=0`, path: c.path, created: true }),
    'zoom.meeting': c => ({ meetingId: num(8e10, 9e10), joinUrl: `https://zoom.us/j/${num(8e10, 9e10)}?pwd=${rnd(20)}`, password: rnd(6), topic: c.topic, startTime: c.start || null, timezone: 'Asia/Kolkata', duration: Number(c.duration) || 30 }),
  },
};
