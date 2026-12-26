/**
 * Connector group A: catalogue entries (steps, connectors, permissions, help). Owned by the group-a connectors engineer.
 * Messaging (Telegram, Discord, Twilio, MSG91, Exotel), CRM (Freshsales, Zoho Bigin, Apollo, LeadSquared),
 * email marketing (Mailchimp, Brevo), forms and bookings (Jotform, Tally, Cal.com) and support desks (Freshdesk, Zendesk, Intercom).
 * All of them connect with an API key or token (auth 'token').
 */
import type { AppGroup, ConnectorDef } from './types.js';
import type { StepDef, FieldDef } from '../steps.js';
import type { StepHelp } from '../help.js';

const json = (o: unknown) => JSON.stringify(o, null, 2);
const sample = (l: string, d: unknown): FieldDef => ({ k: 'sample', l, t: 'code', rows: 7, d: json(d) });
const PHONE_H = 'The full number with country code, like +91 98765 43210.';

// Fictional sample payloads for test runs. No real people or companies.
export const SAMPLE_TELEGRAM = { updateId: 50001, messageId: 812, chatId: 7001234567, chatType: 'private', chatTitle: null, from: { id: 7001234567, name: 'Kavya Menon', username: 'kavya_m' }, text: 'Hi, is my order #4417 shipped?', date: '2026-12-20T09:12:00Z' };
export const SAMPLE_JOTFORM = { formId: '240001112223334', formTitle: 'Service request', submissionId: '5900001112223334455', answers: { name: 'Arjun Rao', email: 'arjun@tealbay.example', phone: '+91 98450 00012', message: 'AC not cooling in room 2' } };
export const SAMPLE_TALLY = { eventId: 'a1b2c3d4-0000-4000-8000-000000000001', formId: 'mVxQ8d', formName: 'Workshop sign-up', responseId: 'Zr0Qx1', submittedAt: '2026-12-21T11:30:00Z', answers: { 'Your name': 'Nisha Kulkarni', 'Email': 'nisha@saffronlabs.example', 'Which batch?': 'Saturday morning' } };
export const SAMPLE_CALCOM = { event: 'BOOKING_CREATED', bookingId: 4410, uid: 'bk_7Hq2demo', title: 'Intro call between Asha and Vikram Shah', startTime: '2027-01-06T05:30:00Z', endTime: '2027-01-06T06:00:00Z', attendeeName: 'Vikram Shah', attendeeEmail: 'vikram@northwind-tiles.example', organizer: 'Asha', location: 'Google Meet', cancellationReason: null, answers: { notes: 'Want to automate quotes' } };
export const SAMPLE_FRESHDESK = { ticketId: 1042, subject: 'Refund not received', description: 'I returned the item last week but have not got my refund.', status: 'Open', priority: 'Medium', requesterName: 'Farah Siddiqui', requesterEmail: 'farah@example.com', url: 'https://yourco.freshdesk.com/a/tickets/1042' };

const PRIORITY = ['Low', 'Medium', 'High', 'Urgent'] as const;

export const steps: Record<string, StepDef> = {
  // ---------------------------------------------------------------- triggers
  'trigger.telegram': { cat: 'trigger', label: 'New Telegram message', glyph: 'TG', color: '#229ED9', key: 'telegram', trigger: true, desc: 'Start when someone messages your Telegram bot',
    fields: [sample('Sample message (test runs)', SAMPLE_TELEGRAM)], sub: () => 'messages to your bot' },
  'trigger.jotform': { cat: 'trigger', label: 'New Jotform submission', glyph: 'JF', color: '#FF6100', key: 'submission', trigger: true, desc: 'Start when someone fills your Jotform',
    fields: [{ k: 'formId', l: 'Form ID', d: '', req: true, ph: '240001112223334', h: 'Open the form in Jotform. The long number at the end of its web address is the form ID.' }, sample('Sample submission (test runs)', SAMPLE_JOTFORM)],
    sub: c => c.formId ? `form ${c.formId}` : 'choose a form' },
  'trigger.tally': { cat: 'trigger', label: 'New Tally response', glyph: 'TY', color: '#000000', key: 'response', trigger: true, desc: 'Start when someone fills your Tally form',
    fields: [{ k: 'form', l: 'Form name (for your reference)', d: 'Workshop sign-up' }, sample('Sample response (test runs)', SAMPLE_TALLY)], sub: c => c.form },
  'trigger.calcom': { cat: 'trigger', label: 'Booking on Cal.com', glyph: 'CAL', color: '#111827', key: 'booking', trigger: true, desc: 'Start when a meeting is booked, cancelled or moved',
    fields: [{ k: 'event', l: 'Start when a booking is', t: 'select', o: ['created', 'cancelled', 'rescheduled'], d: 'created' }, sample('Sample booking (test runs)', SAMPLE_CALCOM)],
    sub: c => `booking ${c.event || 'created'}` },
  'trigger.freshdesk': { cat: 'trigger', label: 'New Freshdesk ticket', glyph: 'FD', color: '#25C16F', key: 'ticket', trigger: true, desc: 'Start when a new support ticket comes in',
    fields: [sample('Sample ticket (test runs)', SAMPLE_FRESHDESK)], sub: () => 'new tickets' },

  // ---------------------------------------------------------------- messaging
  'telegram.send': { cat: 'app', group: 'Messaging', label: 'Telegram: send message', glyph: 'TG', color: '#229ED9', key: 'sent', desc: 'Send a message from your bot',
    fields: [{ k: 'chat', l: 'Send to (chat ID or @channel)', d: '', req: true, ph: '@yourchannel', h: 'For a channel, add your bot as an admin and use @channelname. For a person or group, use the chat ID from “New Telegram message” ({{telegram.chatId}}).' },
      { k: 'message', l: 'Message', t: 'textarea', d: '', req: true }, { k: 'format', l: 'Formatting', t: 'select', o: ['Plain text', 'Bold, italics and links'], d: 'Plain text', h: '“Bold, italics and links” lets you use <b>bold</b>, <i>italics</i> and <a href="…">links</a>.' }],
    sub: c => c.chat },
  'discord.post': { cat: 'app', group: 'Messaging', label: 'Discord: post message', glyph: 'DC', color: '#5865F2', key: 'discord', desc: 'Post in a Discord channel',
    fields: [{ k: 'message', l: 'Message', t: 'textarea', d: '', req: true, h: 'Up to 2,000 characters.' }, { k: 'username', l: 'Post as (name, optional)', d: '', ph: 'EstraFlow' }],
    sub: c => (c.message || '').slice(0, 40) },
  'twilio.sms': { cat: 'app', group: 'Messaging', label: 'Twilio: send SMS', glyph: 'TW', color: '#F22F46', key: 'sms', desc: 'Send a text message',
    fields: [{ k: 'to', l: 'To (phone number)', d: '', req: true, ph: '+91 98765 43210', h: PHONE_H }, { k: 'message', l: 'Message', t: 'textarea', d: '', req: true }],
    sub: c => c.to },
  'twilio.whatsapp': { cat: 'app', group: 'Messaging', label: 'Twilio: send WhatsApp', glyph: 'TW', color: '#25D366', key: 'whatsapp', desc: 'Send a WhatsApp message through Twilio',
    fields: [{ k: 'to', l: 'To (WhatsApp number)', d: '', req: true, ph: '+91 98765 43210', h: PHONE_H }, { k: 'message', l: 'Message', t: 'textarea', d: '', req: true, h: 'WhatsApp only allows a free-form message within 24 hours of the customer’s last message.' }],
    sub: c => c.to },
  'msg91.sms': { cat: 'app', group: 'Messaging', label: 'MSG91: send SMS', glyph: 'M91', color: '#1D4ED8', key: 'sms', desc: 'Send an approved SMS template in India',
    fields: [{ k: 'to', l: 'To (phone number)', d: '', req: true, ph: '+91 98765 43210', h: PHONE_H }, { k: 'templateId', l: 'Template ID', d: '', req: true, h: 'In MSG91: SMS › Templates. Copy the ID of an approved template.' },
      { k: 'values', l: 'Template values (JSON)', t: 'code', rows: 4, d: '{\n  "var1": "{{form.submission.name}}"\n}', h: 'One entry for each ##variable## in the template, using the same names.' }],
    sub: c => c.to },
  'exotel.sms': { cat: 'app', group: 'Messaging', label: 'Exotel: send SMS', glyph: 'EX', color: '#0B8BD9', key: 'sms', desc: 'Send an SMS from your Exotel sender ID',
    fields: [{ k: 'to', l: 'To (phone number)', d: '', req: true, ph: '+91 98765 43210', h: PHONE_H }, { k: 'message', l: 'Message', t: 'textarea', d: '', req: true, h: 'In India the text must match a template you registered on DLT, word for word.' },
      { k: 'templateId', l: 'DLT template ID (India)', d: '', h: 'The template ID from your DLT portal. Needed for numbers in India.' }],
    sub: c => c.to },

  // ---------------------------------------------------------------- CRM and sales
  'freshsales.contact': { cat: 'app', group: 'CRM and sales', label: 'Freshsales: create or update contact', glyph: 'FS', color: '#FF5F4B', key: 'contact', desc: 'Add a contact, or update it if the email exists',
    fields: [{ k: 'email', l: 'Email', d: '', req: true }, { k: 'firstName', l: 'First name', d: '' }, { k: 'lastName', l: 'Last name', d: '' }, { k: 'phone', l: 'Phone', d: '' }, { k: 'company', l: 'Company', d: '' }, { k: 'jobTitle', l: 'Job title', d: '' }],
    sub: c => c.email },
  'bigin.contact': { cat: 'app', group: 'CRM and sales', label: 'Zoho Bigin: create or update contact', glyph: 'BG', color: '#E42527', key: 'contact', desc: 'Add a contact, or update it if the email exists',
    fields: [{ k: 'lastName', l: 'Last name', d: '', req: true }, { k: 'firstName', l: 'First name', d: '' }, { k: 'email', l: 'Email', d: '' }, { k: 'phone', l: 'Mobile', d: '' }, { k: 'title', l: 'Job title', d: '' }],
    sub: c => c.email || c.lastName },
  'bigin.deal': { cat: 'app', group: 'CRM and sales', label: 'Zoho Bigin: create deal', glyph: 'BG', color: '#E42527', key: 'deal', desc: 'Add a deal to a pipeline',
    fields: [{ k: 'title', l: 'Deal name', d: '', req: true }, { k: 'pipeline', l: 'Pipeline', d: 'Sales Pipeline Standard', req: true, h: 'The pipeline name as it appears in Bigin.' },
      { k: 'stage', l: 'Stage', d: 'Qualification', req: true, h: 'A stage that exists in that pipeline, spelled the same way.' }, { k: 'amount', l: 'Amount', t: 'number', d: '' }, { k: 'closingDate', l: 'Expected closing date (YYYY-MM-DD)', d: '' },
      { k: 'contactEmail', l: 'Contact email (optional)', d: '', h: 'Links the deal to the contact with this email.' }],
    sub: c => c.title },
  'apollo.person': { cat: 'app', group: 'CRM and sales', label: 'Apollo: find person by email', glyph: 'AP', color: '#F7C948', key: 'person', desc: 'Look up job title, company and LinkedIn from an email',
    fields: [{ k: 'email', l: 'Email', d: '', req: true }], sub: c => c.email },
  'leadsquared.lead': { cat: 'app', group: 'CRM and sales', label: 'LeadSquared: create or update lead', glyph: 'LS', color: '#1F8AC0', key: 'lead', desc: 'Add a lead, or update it if the email exists',
    fields: [{ k: 'email', l: 'Email', d: '', req: true }, { k: 'firstName', l: 'First name', d: '' }, { k: 'lastName', l: 'Last name', d: '' }, { k: 'phone', l: 'Phone', d: '' }, { k: 'source', l: 'Lead source', d: 'Website' },
      { k: 'extra', l: 'Other fields (JSON, optional)', t: 'code', rows: 3, d: '', ph: '{"mx_City": "Pune"}', h: 'LeadSquared field names, like mx_City. Leave empty if you do not need more.' }],
    sub: c => c.email },

  // ---------------------------------------------------------------- email marketing
  'mailchimp.subscribe': { cat: 'app', group: 'Email marketing', label: 'Mailchimp: add or update subscriber', glyph: 'MC', color: '#FFE01B', key: 'subscriber', desc: 'Add someone to an audience',
    fields: [{ k: 'audience', l: 'Audience (name or ID)', d: '', req: true, h: 'In Mailchimp: Audience › All contacts. Its name is at the top.' }, { k: 'email', l: 'Email', d: '', req: true }, { k: 'firstName', l: 'First name', d: '' }, { k: 'lastName', l: 'Last name', d: '' },
      { k: 'status', l: 'Subscribe them as', t: 'select', o: ['Subscribed', 'Pending (they confirm by email first)'], d: 'Subscribed' }, { k: 'tags', l: 'Tags (comma separated, optional)', d: '' }],
    sub: c => `${c.email || '…'} › ${c.audience || '…'}` },
  'mailchimp.tag': { cat: 'app', group: 'Email marketing', label: 'Mailchimp: add or remove tag', glyph: 'MC', color: '#FFE01B', key: 'tagged', desc: 'Tag a subscriber',
    fields: [{ k: 'audience', l: 'Audience (name or ID)', d: '', req: true }, { k: 'email', l: 'Email', d: '', req: true }, { k: 'tags', l: 'Tags (comma separated)', d: '', req: true }, { k: 'action', l: 'Add or remove', t: 'select', o: ['Add', 'Remove'], d: 'Add' }],
    sub: c => `${c.action || 'Add'} ${c.tags || '…'}` },
  'brevo.contact': { cat: 'app', group: 'Email marketing', label: 'Brevo: add contact to list', glyph: 'BV', color: '#0B996E', key: 'contact', desc: 'Add or update a contact and put it in a list',
    fields: [{ k: 'email', l: 'Email', d: '', req: true }, { k: 'listId', l: 'List ID (a number)', d: '', req: true, h: 'In Brevo: Contacts › Lists. The ID is the number next to the list name.' }, { k: 'firstName', l: 'First name', d: '' }, { k: 'lastName', l: 'Last name', d: '' }],
    sub: c => `${c.email || '…'} › list ${c.listId || '…'}` },
  'brevo.email': { cat: 'app', group: 'Email marketing', label: 'Brevo: send email', glyph: 'BV', color: '#0B996E', key: 'email', desc: 'Send one email from your Brevo sender',
    fields: [{ k: 'to', l: 'To (email)', d: '', req: true }, { k: 'toName', l: 'Their name (optional)', d: '' }, { k: 'subject', l: 'Subject', d: '', req: true }, { k: 'body', l: 'Message', t: 'textarea', d: '', req: true },
      { k: 'from', l: 'From (optional)', d: '', h: 'A sender you added in Brevo. Leave empty to use the one saved with the connection.' }],
    sub: c => c.to },

  // ---------------------------------------------------------------- bookings
  'calcom.today': { cat: 'app', group: 'Work and docs', label: 'Cal.com: list bookings for a day', glyph: 'CAL', color: '#111827', key: 'bookings', desc: 'Get today’s or tomorrow’s meetings',
    fields: [{ k: 'day', l: 'Which day', t: 'select', o: ['Today', 'Tomorrow'], d: 'Today' }], sub: c => c.day || 'Today' },

  // ---------------------------------------------------------------- support desks
  'freshdesk.ticket': { cat: 'app', group: 'Customer support', label: 'Freshdesk: create ticket', glyph: 'FD', color: '#25C16F', key: 'ticket', desc: 'Open a support ticket',
    fields: [{ k: 'email', l: 'Customer email', d: '', req: true }, { k: 'subject', l: 'Subject', d: '', req: true }, { k: 'description', l: 'Description', t: 'textarea', d: '', req: true }, { k: 'priority', l: 'Priority', t: 'select', o: PRIORITY, d: 'Medium' }],
    sub: c => c.subject },
  'freshdesk.note': { cat: 'app', group: 'Customer support', label: 'Freshdesk: add note', glyph: 'FD', color: '#25C16F', key: 'note', desc: 'Add a note to a ticket',
    fields: [{ k: 'ticketId', l: 'Ticket number', d: '', req: true, ph: '{{ticket.ticketId}}' }, { k: 'note', l: 'Note', t: 'textarea', d: '', req: true }, { k: 'visibility', l: 'Who can see it', t: 'select', o: ['Only agents', 'The customer too'], d: 'Only agents' }],
    sub: c => `ticket ${c.ticketId || '…'}` },
  'zendesk.ticket': { cat: 'app', group: 'Customer support', label: 'Zendesk: create ticket', glyph: 'ZD', color: '#03363D', key: 'ticket', desc: 'Open a support ticket',
    fields: [{ k: 'email', l: 'Customer email', d: '', req: true }, { k: 'name', l: 'Customer name', d: '' }, { k: 'subject', l: 'Subject', d: '', req: true }, { k: 'description', l: 'Description', t: 'textarea', d: '', req: true }, { k: 'priority', l: 'Priority', t: 'select', o: PRIORITY, d: 'Medium' }],
    sub: c => c.subject },
  'zendesk.comment': { cat: 'app', group: 'Customer support', label: 'Zendesk: add comment', glyph: 'ZD', color: '#03363D', key: 'comment', desc: 'Reply on a ticket or add an internal note',
    fields: [{ k: 'ticketId', l: 'Ticket number', d: '', req: true }, { k: 'comment', l: 'Comment', t: 'textarea', d: '', req: true }, { k: 'visibility', l: 'Who can see it', t: 'select', o: ['The customer (public reply)', 'Only agents (internal note)'], d: 'Only agents (internal note)' }],
    sub: c => `ticket ${c.ticketId || '…'}` },
  'intercom.find': { cat: 'app', group: 'Customer support', label: 'Intercom: find contact by email', glyph: 'IC', color: '#1F8DED', key: 'contact', desc: 'Look up a customer in Intercom',
    fields: [{ k: 'email', l: 'Email', d: '', req: true }], sub: c => c.email },
  'intercom.note': { cat: 'app', group: 'Customer support', label: 'Intercom: add note to contact', glyph: 'IC', color: '#1F8DED', key: 'note', desc: 'Add a private note your team can see',
    fields: [{ k: 'email', l: 'Contact email', d: '', req: true }, { k: 'note', l: 'Note', t: 'textarea', d: '', req: true }], sub: c => c.email },
  'intercom.message': { cat: 'app', group: 'Customer support', label: 'Intercom: send message', glyph: 'IC', color: '#1F8DED', key: 'message', desc: 'Send an email or in-app message to a contact',
    fields: [{ k: 'email', l: 'Contact email', d: '', req: true }, { k: 'channel', l: 'Send as', t: 'select', o: ['Email', 'In-app message'], d: 'Email' }, { k: 'subject', l: 'Subject (email only)', d: '' }, { k: 'message', l: 'Message', t: 'textarea', d: '', req: true }],
    sub: c => c.email },
};

export const connectors: Record<string, ConnectorDef> = {
  telegram: { name: 'Telegram', glyph: 'TG', color: '#229ED9', auth: 'token', apps: 'Send messages from your bot, and start workflows from messages to it',
    scopes: { messages: 'Send messages from your bot and read the messages people send to it' },
    note: 'One bot can start one workflow. Starting from messages needs EstraFlow to be reachable on the internet.' },
  discord: { name: 'Discord', glyph: 'DC', color: '#5865F2', auth: 'token', apps: 'Post messages in a channel', scopes: { post: 'Post messages in the one channel you choose' } },
  twilio: { name: 'Twilio', glyph: 'TW', color: '#F22F46', auth: 'token', apps: 'Send SMS and WhatsApp messages', scopes: { messages: 'Send SMS and WhatsApp messages from your Twilio number' } },
  msg91: { name: 'MSG91', glyph: 'M91', color: '#1D4ED8', auth: 'token', apps: 'Send SMS in India using approved templates', scopes: { sms: 'Send SMS using your approved templates' } },
  exotel: { name: 'Exotel', glyph: 'EX', color: '#0B8BD9', auth: 'token', apps: 'Send SMS from your Exotel sender ID', scopes: { sms: 'Send SMS from your Exotel account' } },
  freshsales: { name: 'Freshsales', glyph: 'FS', color: '#FF5F4B', auth: 'token', apps: 'Create and update contacts', scopes: { contacts: 'Create and update contacts' } },
  bigin: { name: 'Zoho Bigin', glyph: 'BG', color: '#E42527', auth: 'token', apps: 'Create contacts and deals', scopes: { 'ZohoBigin.modules.ALL': 'Create and update contacts and deals' },
    note: 'Bigin connects with a “self client” from the Zoho API console. The connect form explains each step.' },
  apollo: { name: 'Apollo', glyph: 'AP', color: '#F7C948', auth: 'token', apps: 'Look up people by email', scopes: { enrich: 'Look up public work details of people by email (uses Apollo credits)' } },
  leadsquared: { name: 'LeadSquared', glyph: 'LS', color: '#1F8AC0', auth: 'token', apps: 'Create and update leads', scopes: { leads: 'Create and update leads' } },
  mailchimp: { name: 'Mailchimp', glyph: 'MC', color: '#FFE01B', auth: 'token', apps: 'Add subscribers and tags', scopes: { audience: 'Add and update subscribers and their tags' } },
  brevo: { name: 'Brevo', glyph: 'BV', color: '#0B996E', auth: 'token', apps: 'Add contacts to lists and send emails', scopes: { contacts: 'Add and update contacts in your lists', email: 'Send emails from your verified sender' } },
  jotform: { name: 'Jotform', glyph: 'JF', color: '#FF6100', auth: 'token', apps: 'Start workflows from form submissions', scopes: { webhooks: 'Receive new submissions of the forms you choose' },
    note: 'Needs EstraFlow to be reachable on the internet so Jotform can send submissions.' },
  tally: { name: 'Tally', glyph: 'TY', color: '#000000', auth: 'token', apps: 'Start workflows from form responses', scopes: { webhooks: 'Receive new responses of the forms you choose' } },
  calcom: { name: 'Cal.com', glyph: 'CAL', color: '#111827', auth: 'token', apps: 'Bookings', scopes: { bookings: 'See your bookings and receive new, cancelled and moved bookings' } },
  freshdesk: { name: 'Freshdesk', glyph: 'FD', color: '#25C16F', auth: 'token', apps: 'Tickets and notes', scopes: { tickets: 'Create tickets, add notes and receive new tickets' } },
  zendesk: { name: 'Zendesk', glyph: 'ZD', color: '#03363D', auth: 'token', apps: 'Tickets and comments', scopes: { tickets: 'Create tickets and add comments' } },
  intercom: { name: 'Intercom', glyph: 'IC', color: '#1F8DED', auth: 'token', apps: 'Contacts, notes and messages', scopes: { contacts: 'Find contacts, add notes and send messages as your team' } },
};

export const auth: Record<string, [string, string]> = {
  'trigger.telegram': ['telegram', 'messages'], 'telegram.send': ['telegram', 'messages'],
  'discord.post': ['discord', 'post'],
  'twilio.sms': ['twilio', 'messages'], 'twilio.whatsapp': ['twilio', 'messages'],
  'msg91.sms': ['msg91', 'sms'], 'exotel.sms': ['exotel', 'sms'],
  'freshsales.contact': ['freshsales', 'contacts'],
  'bigin.contact': ['bigin', 'ZohoBigin.modules.ALL'], 'bigin.deal': ['bigin', 'ZohoBigin.modules.ALL'],
  'apollo.person': ['apollo', 'enrich'], 'leadsquared.lead': ['leadsquared', 'leads'],
  'mailchimp.subscribe': ['mailchimp', 'audience'], 'mailchimp.tag': ['mailchimp', 'audience'],
  'brevo.contact': ['brevo', 'contacts'], 'brevo.email': ['brevo', 'email'],
  'trigger.jotform': ['jotform', 'webhooks'], 'trigger.tally': ['tally', 'webhooks'],
  'trigger.calcom': ['calcom', 'bookings'], 'calcom.today': ['calcom', 'bookings'],
  'trigger.freshdesk': ['freshdesk', 'tickets'], 'freshdesk.ticket': ['freshdesk', 'tickets'], 'freshdesk.note': ['freshdesk', 'tickets'],
  'zendesk.ticket': ['zendesk', 'tickets'], 'zendesk.comment': ['zendesk', 'tickets'],
  'intercom.find': ['intercom', 'contacts'], 'intercom.note': ['intercom', 'contacts'], 'intercom.message': ['intercom', 'contacts'],
};

export const help: Record<string, StepHelp> = {
  'trigger.telegram': { what: 'Starts when someone sends a message to your Telegram bot. Later steps can read the text and reply to the same chat.', example: 'A customer asks “Where is my order?”; AI drafts the answer and Telegram sends it back to {{telegram.chatId}}.' },
  'trigger.jotform': { what: 'Starts when someone submits the Jotform you choose. The answers are available to later steps.', example: 'A new service request is added to your sheet and the team is told on Slack.' },
  'trigger.tally': { what: 'Starts when someone fills your Tally form. Each answer is available by its question.', example: 'A workshop sign-up gets a welcome email with {{response.answers.Email}}.' },
  'trigger.calcom': { what: 'Starts when a meeting on your Cal.com page is booked, cancelled or moved.', example: 'A new booking adds the guest to your CRM and sends you a prep note.' },
  'trigger.freshdesk': { what: 'Starts when a new ticket comes into Freshdesk.', example: 'AI reads each new ticket and marks urgent ones for a call back.' },
  'telegram.send': { what: 'Sends a message from your Telegram bot to a person, group or channel.', example: 'Post “New order from {{order.name}}” in your @shop_orders channel.' },
  'discord.post': { what: 'Posts a message in the Discord channel you connected.', example: 'Tell #sales when a big deal is won.' },
  'twilio.sms': { what: 'Sends a text message from your Twilio number.', example: 'Text the customer “Your table for 4 is confirmed for 8 pm.”' },
  'twilio.whatsapp': { what: 'Sends a WhatsApp message from your Twilio WhatsApp number. Free-form messages only work within 24 hours of the customer’s last message.', example: 'Reply on WhatsApp with the delivery time.' },
  'msg91.sms': { what: 'Sends an SMS in India using a template approved in MSG91, filling in its blanks.', example: 'Send “Hi ##var1##, your appointment is at ##var2##” with the name and time.' },
  'exotel.sms': { what: 'Sends an SMS from your Exotel sender ID. In India the text must match a DLT-registered template.', example: 'Send the delivery OTP text to the customer.' },
  'freshsales.contact': { what: 'Adds a contact to Freshsales, or updates them if the email is already there.', example: 'Every new form lead becomes a Freshsales contact.' },
  'bigin.contact': { what: 'Adds a contact to Zoho Bigin, or updates them if the email is already there.', example: 'Save each new enquiry as a Bigin contact.' },
  'bigin.deal': { what: 'Adds a deal to a Bigin pipeline at the stage you choose.', example: 'A demo booking opens a deal at “Qualification”.' },
  'apollo.person': { what: 'Looks up a person in Apollo by work email: name, job title, company and LinkedIn. Each lookup can use an Apollo credit.', example: 'Before a sales call, find the job title of {{booking.attendeeEmail}}.' },
  'leadsquared.lead': { what: 'Adds a lead to LeadSquared, or updates them if the email is already there.', example: 'Website enquiries go straight into LeadSquared with source “Website”.' },
  'mailchimp.subscribe': { what: 'Adds someone to a Mailchimp audience, or updates them if they are already there.', example: 'New customers join your “Monthly newsletter” audience.' },
  'mailchimp.tag': { what: 'Adds or removes tags on a Mailchimp subscriber.', example: 'Tag buyers “Purchased” so they stop getting offers.' },
  'brevo.contact': { what: 'Adds a contact to Brevo, or updates them, and puts them in a list.', example: 'Webinar sign-ups go into the “Webinar Jan” list.' },
  'brevo.email': { what: 'Sends one email through Brevo from a sender you verified there.', example: 'Send the brochure link to each new lead.' },
  'calcom.today': { what: 'Lists the meetings booked on your Cal.com for today or tomorrow, with guest names and times.', example: 'Every morning at 8, post today’s meetings in Slack.' },
  'freshdesk.ticket': { what: 'Opens a ticket in Freshdesk for the customer’s email.', example: 'A WhatsApp complaint becomes a Freshdesk ticket.' },
  'freshdesk.note': { what: 'Adds a note to a Freshdesk ticket, for agents only or for the customer too.', example: 'Add the AI summary of the order history as a private note.' },
  'zendesk.ticket': { what: 'Opens a ticket in Zendesk for the customer’s email.', example: 'A bad review opens a high-priority Zendesk ticket.' },
  'zendesk.comment': { what: 'Adds a public reply or an internal note to a Zendesk ticket.', example: 'Add “Refund approved by finance” as an internal note.' },
  'intercom.find': { what: 'Finds a contact in Intercom by email and returns their details.', example: 'Check if {{form.submission.email}} is already a customer.' },
  'intercom.note': { what: 'Adds a private note to a contact in Intercom. Only your team sees it.', example: 'Add “Asked about the annual plan” after a call.' },
  'intercom.message': { what: 'Sends an email or in-app message to a contact from your Intercom team.', example: 'Send a welcome message to each new sign-up.' },
};

export const GROUP_A: AppGroup = { steps, auth, connectors, help };
