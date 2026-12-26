/** Connector group A: real implementations and demo outputs. Owned by the group-a connectors engineer. */
import type { WorkerGroup } from './types.js';
import { telegramSend, discordPost, twilioSms, twilioWhatsapp, msg91Sms, exotelSms } from './a/messaging.js';
import { freshsalesContact, biginContact, biginDeal, apolloPerson, leadsquaredLead } from './a/crm.js';
import { mailchimpSubscribe, mailchimpTag, brevoContact, brevoEmail } from './a/marketing.js';
import { freshdeskTicket, freshdeskNote, zendeskTicket, zendeskComment, intercomFind, intercomNote, intercomMessage, calcomDay } from './a/support.js';

const n = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min;
const hex = (len: number) => Array.from({ length: len }, () => '0123456789abcdef'[n(0, 15)]).join('');
const now = () => new Date().toISOString();
const plus = (v: string | undefined) => { const d = String(v ?? '').replace(/[^\d]/g, ''); return d ? '+' + d : ''; };
const tagList = (s: string | undefined) => String(s ?? '').split(',').map(x => x.trim()).filter(Boolean);

/** Demo outputs: realistic, fictional, nothing is sent. */
const demo: WorkerGroup['demo'] = {
  'telegram.send': c => ({ status: 'sent', messageId: n(100, 9999), chatId: c.chat, chatTitle: String(c.chat ?? '').startsWith('@') ? c.chat.slice(1) : null, sentAt: now() }),
  'discord.post': () => ({ status: 'posted', messageId: String(n(1e9, 9e9)) + String(n(1e8, 9e8)), channelId: '1180000000000000001', postedAt: now() }),
  'twilio.sms': c => ({ status: 'queued', messageSid: 'SM' + hex(32), to: plus(c.to), from: '+14155550100' }),
  'twilio.whatsapp': c => ({ status: 'queued', messageSid: 'SM' + hex(32), to: 'whatsapp:' + plus(c.to), from: 'whatsapp:+14155238886' }),
  'msg91.sms': c => ({ status: 'sent', requestId: hex(24), to: plus(c.to), templateId: c.templateId }),
  'exotel.sms': c => ({ status: 'queued', smsSid: hex(32), to: plus(c.to), from: 'KAVERI' }),
  'freshsales.contact': c => ({ contactId: n(16000000000, 16999999999), email: c.email, name: [c.firstName, c.lastName].filter(Boolean).join(' '), url: 'https://yourco.myfreshworks.com/crm/sales/contacts/16000000001' }),
  'bigin.contact': c => ({ contactId: String(n(1e17, 9e17)), created: true, email: c.email || null, name: [c.firstName, c.lastName].filter(Boolean).join(' ') }),
  'bigin.deal': c => ({ dealId: String(n(1e17, 9e17)), title: c.title, pipeline: c.pipeline, stage: c.stage, amount: c.amount ? Number(c.amount) : null, contactId: c.contactEmail ? String(n(1e17, 9e17)) : null }),
  'apollo.person': c => ({ found: true, email: c.email, name: 'Ritika Sen', firstName: 'Ritika', lastName: 'Sen', title: 'Head of Operations', headline: 'Head of Operations at Lotus Retail', linkedinUrl: 'https://www.linkedin.com/in/example-ritika-sen',
    city: 'Bengaluru', country: 'India', seniority: 'head', company: { name: 'Lotus Retail', website: 'https://lotusretail.example', industry: 'retail', employees: 240, linkedinUrl: null } }),
  'leadsquared.lead': c => ({ leadId: `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`, created: true, email: c.email }),
  'mailchimp.subscribe': c => ({ subscriberId: hex(32), email: c.email, status: /pending/i.test(c.status ?? '') ? 'pending' : 'subscribed', audience: c.audience, audienceId: hex(10), tags: tagList(c.tags) }),
  'mailchimp.tag': c => ({ email: c.email, audience: c.audience, tags: tagList(c.tags), action: /remove/i.test(c.action ?? '') ? 'removed' : 'added' }),
  'brevo.contact': c => ({ contactId: n(100, 99999), created: true, email: c.email, listId: Number(c.listId) || 2 }),
  'brevo.email': c => ({ status: 'sent', messageId: `<${n(1e11, 9e11)}.${hex(8)}@smtp-relay.mailin.fr>`, to: c.to, from: c.from || 'hello@yourco.example' }),
  'calcom.today': c => ({ day: c.day || 'Today', date: new Date().toISOString().slice(0, 10), timezone: 'Asia/Kolkata', count: 2, bookings: [
    { id: 4410, uid: 'bk_7Hq2demo', title: 'Intro call with Vikram Shah', start: new Date(Date.now() + 2 * 3600e3).toISOString(), end: new Date(Date.now() + 2.5 * 3600e3).toISOString(), status: 'accepted', attendees: [{ name: 'Vikram Shah', email: 'vikram@northwind-tiles.example' }], attendeeNames: 'Vikram Shah', location: 'Google Meet', meetingUrl: null },
    { id: 4411, uid: 'bk_9Lm4demo', title: 'Demo for Saffron Labs', start: new Date(Date.now() + 5 * 3600e3).toISOString(), end: new Date(Date.now() + 5.75 * 3600e3).toISOString(), status: 'accepted', attendees: [{ name: 'Nisha Kulkarni', email: 'nisha@saffronlabs.example' }], attendeeNames: 'Nisha Kulkarni', location: 'Zoom', meetingUrl: null }] }),
  'freshdesk.ticket': c => { const id = n(1000, 9999); return { ticketId: id, subject: c.subject, priority: c.priority || 'Medium', status: 'Open', requesterEmail: c.email, url: `https://yourco.freshdesk.com/a/tickets/${id}` }; },
  'freshdesk.note': c => ({ noteId: n(1e10, 9e10), ticketId: Number(c.ticketId) || 1042, private: !/customer/i.test(c.visibility ?? ''), url: `https://yourco.freshdesk.com/a/tickets/${c.ticketId}` }),
  'zendesk.ticket': c => { const id = n(100, 9999); return { ticketId: id, subject: c.subject, status: 'new', priority: String(c.priority || 'normal').toLowerCase().replace('medium', 'normal'), requesterEmail: c.email, url: `https://yourco.zendesk.com/agent/tickets/${id}` }; },
  'zendesk.comment': c => ({ ticketId: Number(c.ticketId) || 101, public: /public|customer/i.test(c.visibility ?? '') && !/internal/i.test(c.visibility ?? ''), status: 'open', url: `https://yourco.zendesk.com/agent/tickets/${c.ticketId}` }),
  'intercom.find': c => ({ found: true, contactId: hex(24), email: c.email, name: 'Ananya Pillai', phone: null, role: 'user', externalId: null, createdAt: '2026-08-14T10:00:00.000Z', lastSeenAt: now(), city: 'Kochi', country: 'India', customAttributes: { plan: 'Growth' } }),
  'intercom.note': c => ({ noteId: String(n(1e7, 9e7)), contactId: hex(24), email: c.email }),
  'intercom.message': c => ({ messageId: String(n(1e8, 9e8)), channel: /in-app/i.test(c.channel ?? '') ? 'in-app' : 'email', contactId: hex(24), email: c.email }),
};

export const WORKER_A: WorkerGroup = {
  implementations: {
    'telegram.send': telegramSend, 'discord.post': discordPost, 'twilio.sms': twilioSms, 'twilio.whatsapp': twilioWhatsapp, 'msg91.sms': msg91Sms, 'exotel.sms': exotelSms,
    'freshsales.contact': freshsalesContact, 'bigin.contact': biginContact, 'bigin.deal': biginDeal, 'apollo.person': apolloPerson, 'leadsquared.lead': leadsquaredLead,
    'mailchimp.subscribe': mailchimpSubscribe, 'mailchimp.tag': mailchimpTag, 'brevo.contact': brevoContact, 'brevo.email': brevoEmail,
    'calcom.today': calcomDay, 'freshdesk.ticket': freshdeskTicket, 'freshdesk.note': freshdeskNote, 'zendesk.ticket': zendeskTicket, 'zendesk.comment': zendeskComment,
    'intercom.find': intercomFind, 'intercom.note': intercomNote, 'intercom.message': intercomMessage,
  },
  demo,
};
