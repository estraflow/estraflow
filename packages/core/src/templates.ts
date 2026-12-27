import type { WorkflowDoc } from './types.js';
import { defaults, STEPS } from './steps.js';
import { SAMPLE_EMAIL, SAMPLE_LEAD, SAMPLE_RAZORPAY, SAMPLE_FEEDBACK, SAMPLE_JOINER, SAMPLE_BOOKING } from './samples.js';

export type RecipeRole = 'Sales' | 'Marketing' | 'Finance' | 'Support' | 'Operations' | 'HR';
export type RecipeBusiness = 'Any' | 'Clinic' | 'Online shop' | 'Agency' | 'Real estate' | 'Coaching' | 'Restaurant';
export const RECIPE_ROLES: readonly RecipeRole[] = ['Sales', 'Marketing', 'Finance', 'Support', 'Operations', 'HR'];
export const RECIPE_BUSINESSES: readonly RecipeBusiness[] = ['Any', 'Clinic', 'Online shop', 'Agency', 'Real estate', 'Coaching', 'Restaurant'];

/** A ready-made workflow ("recipe"). The plain fields (benefit, roles, businesses, minutesSaved, apps) are for people who do not build workflows. */
export interface Template {
  id: string; name: string; course: string; desc: string;
  /** One plain sentence: what you get. */
  benefit: string;
  roles: RecipeRole[];
  /** Kinds of business it suits; 'Any' when it suits every business. */
  businesses: RecipeBusiness[];
  /** Honest estimate of the minutes one run saves compared with doing it by hand. */
  minutesSaved: number;
  /** Connector ids (CONNECTORS keys) it uses. Empty when it needs no outside app. */
  apps: string[];
  nodes: { id: string; type: string; key: string; x: number; y: number; config: Record<string, string> }[];
  edges: [string, string, string?][];
}
const json = (o: unknown) => JSON.stringify(o, null, 2);

export const TEMPLATES: Template[] = [
  { id: 'sales', name: 'Weekly sales report', course: 'Course 2 · Automate your work',
    benefit: 'Your weekly sales update writes itself every Monday, with a Slack alert when you are behind target', roles: ['Sales'], businesses: ['Any'], minutesSaved: 30, apps: ['google', 'slack'],
    desc: 'Every Monday: read the sales sheet, total it, have AI write the update, alert Slack if behind target, otherwise email the team.',
    nodes: [
      { id: 'n1', type: 'trigger.schedule', key: 'trigger', x: 40, y: 200, config: { when: 'Every Monday at 09:00', tz: 'Asia/Kolkata' } },
      { id: 'n2', type: 'sheets.read', key: 'sales', x: 330, y: 200, config: { spreadsheet: 'Sales tracker', range: 'This week' } },
      { id: 'n3', type: 'code', key: 'totals', x: 620, y: 200, config: { code: "const rows = ctx.sales.rows;\nconst total = rows.reduce((s, r) => s + r.revenue, 0);\nconst target = 900000;\nconst top = rows.reduce((a, b) => (b.revenue > a.revenue ? b : a));\nreturn {\n  total, target,\n  vsTarget: total - target,\n  pctOfTarget: Math.round(total / target * 100),\n  shortfall: '₹' + Math.max(0, target - total).toLocaleString('en-IN'),\n  topRep: top.rep,\n  deals: rows.reduce((s, r) => s + r.deals, 0)\n};" } },
      { id: 'n4', type: 'ai.prompt', key: 'summary', x: 910, y: 200, config: { system: 'You write short, plain business updates.', prompt: 'Write a weekly sales update for the team in under 120 words.\nTotals: {{totals}}\nRows: {{sales.rows}}\nMention the total against target, the top rep, and one thing to focus on next week.' } },
      { id: 'n5', type: 'branch', key: 'behind', x: 1200, y: 200, config: { left: '{{totals.vsTarget}}', op: 'is less than', right: '0' } },
      { id: 'n6', type: 'slack.post', key: 'alert', x: 1500, y: 110, config: { channel: '#sales-leads', message: 'Behind target this week by {{totals.shortfall}}.\n\n{{summary.text}}' } },
      { id: 'n7', type: 'gmail.send', key: 'email', x: 1500, y: 300, config: { to: 'team@yourcompany.example', subject: 'Weekly sales update', body: '{{summary.text}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4'], ['n4', 'n5'], ['n5', 'n6', 'true'], ['n5', 'n7', 'false']] },
  { id: 'meeting', name: 'Meeting prep brief', course: 'Course 2 · Automate your work',
    benefit: 'Start each day with a one-page brief for your first meeting', roles: ['Sales'], businesses: ['Any', 'Agency', 'Coaching'], minutesSaved: 15, apps: ['google', 'estrahq'],
    desc: "Every morning: get today's meetings, ask EstraHQ what we know about the company, and email yourself a one-page brief.",
    nodes: [
      { id: 'n1', type: 'trigger.schedule', key: 'trigger', x: 40, y: 200, config: { when: 'Every day at 08:00', tz: 'Asia/Kolkata' } },
      { id: 'n2', type: 'calendar.events', key: 'meetings', x: 330, y: 200, config: { calendar: 'Work', day: 'Today' } },
      { id: 'n3', type: 'estrahq.context', key: 'context', x: 620, y: 200, config: { entity: '{{meetings.events[0].company}}', question: 'What do we know about this company and the people in this meeting?' } },
      { id: 'n4', type: 'ai.prompt', key: 'brief', x: 910, y: 200, config: { system: '', prompt: 'Write a one-page brief for my meeting "{{meetings.events[0].title}}" at {{meetings.events[0].time}} with {{meetings.events[0].attendees}}.\nContext: {{context}}\nInclude: who they are, history, open items, and a suggested goal for the call.' } },
      { id: 'n5', type: 'gmail.send', key: 'sent', x: 1200, y: 200, config: { to: 'me@yourcompany.example', subject: 'Brief: {{meetings.events[0].title}}', body: '{{brief.text}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4'], ['n4', 'n5']] },
  { id: 'invoice', name: 'Invoice check', course: 'Course 2 · Automate your work',
    benefit: 'Every invoice is read and logged for you; big ones wait for your OK', roles: ['Finance'], businesses: ['Any'], minutesSaved: 6, apps: ['google'],
    desc: 'When an invoice is forwarded to your EstraFlow address: AI extracts the fields, big invoices wait for approval, and every invoice is logged to a sheet.',
    nodes: [
      { id: 'n1', type: 'trigger.mailbox', key: 'email', x: 40, y: 200, config: { address: 'invoices@yourco.estraflow.com', sample: json(SAMPLE_EMAIL) } },
      { id: 'n2', type: 'ai.extract', key: 'invoice', x: 330, y: 200, config: { text: '{{email.subject}}\n{{email.body}}', fields: 'invoice_number, vendor, amount, currency, due_date' } },
      { id: 'n3', type: 'branch', key: 'big', x: 620, y: 200, config: { left: '{{invoice.amount}}', op: 'is greater than', right: '50000' } },
      { id: 'n4', type: 'approval', key: 'approve', x: 910, y: 110, config: { message: 'Invoice {{invoice.invoice_number}} from {{invoice.vendor}} for ₹{{invoice.amount}} (due {{invoice.due_date}}) is over ₹50,000. Approve to log it for payment.', notify: 'Slack #approvals', timeout: '2 days' } },
      { id: 'n5', type: 'sheets.append', key: 'logged', x: 1200, y: 200, config: { spreadsheet: 'Invoice register', values: '{{invoice.invoice_number}}, {{invoice.vendor}}, {{invoice.amount}}, {{invoice.due_date}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4', 'true'], ['n3', 'n5', 'false'], ['n4', 'n5']] },
  { id: 'invoice-ms', name: 'Invoice check (Microsoft 365)', course: 'Course 2 · Automate your work',
    benefit: 'Every invoice lands in your Excel register; big ones need approval in Teams', roles: ['Finance'], businesses: ['Any'], minutesSaved: 6, apps: ['microsoft'],
    desc: 'The same invoice check for teams on Microsoft 365: Outlook email in, AI extracts, big invoices need approval in Teams, every invoice goes into an Excel register.',
    nodes: [
      { id: 'n1', type: 'trigger.outlook', key: 'email', x: 40, y: 200, config: { folder: 'Invoices', filter: 'have an attachment', sample: json(SAMPLE_EMAIL) } },
      { id: 'n2', type: 'ai.extract', key: 'invoice', x: 330, y: 200, config: { text: '{{email.subject}}\n{{email.body}}', fields: 'invoice_number, vendor, amount, currency, due_date' } },
      { id: 'n3', type: 'branch', key: 'big', x: 620, y: 200, config: { left: '{{invoice.amount}}', op: 'is greater than', right: '50000' } },
      { id: 'n4', type: 'teams.post', key: 'ask', x: 910, y: 80, config: { team: 'Finance', channel: 'Approvals', message: 'Invoice {{invoice.invoice_number}} from {{invoice.vendor}} for ₹{{invoice.amount}} needs approval in EstraFlow.' } },
      { id: 'n5', type: 'approval', key: 'approve', x: 1200, y: 80, config: { message: 'Approve invoice {{invoice.invoice_number}} from {{invoice.vendor}} for ₹{{invoice.amount}}?', notify: 'In EstraFlow', timeout: '2 days' } },
      { id: 'n6', type: 'excel.append', key: 'logged', x: 1490, y: 200, config: { workbook: 'Invoice register.xlsx', table: 'Invoices', values: '{{invoice.invoice_number}}, {{invoice.vendor}}, {{invoice.amount}}, {{invoice.due_date}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4', 'true'], ['n4', 'n5'], ['n5', 'n6'], ['n3', 'n6', 'false']] },
  { id: 'lead', name: 'Lead follow-up', course: 'Course 4 · AI agents and automations',
    benefit: 'Every enquiry gets a scored CRM entry and a reply you approve in one click', roles: ['Sales'], businesses: ['Any', 'Agency', 'Real estate'], minutesSaved: 10, apps: ['hubspot', 'google'],
    desc: 'When a form comes in: AI scores the lead, the CRM is updated, AI drafts a reply, you approve it, then it is sent.',
    nodes: [
      { id: 'n1', type: 'trigger.form', key: 'lead', x: 40, y: 200, config: { title: 'Contact us', sample: json(SAMPLE_LEAD) } },
      { id: 'n2', type: 'ai.classify', key: 'score', x: 330, y: 200, config: { text: '{{lead.submission.message}} (company: {{lead.submission.company}})', categories: 'hot, warm, cold', guide: 'hot = asks for pricing, a demo, or mentions a deadline' } },
      { id: 'n3', type: 'hubspot.upsert', key: 'crm', x: 620, y: 200, config: { email: '{{lead.submission.email}}', name: '{{lead.submission.name}}', company: '{{lead.submission.company}}', stage: '{{score.category}} lead' } },
      { id: 'n4', type: 'ai.prompt', key: 'draft', x: 910, y: 200, config: { system: 'You write short, warm sales replies. No hype.', prompt: 'Draft a reply to {{lead.submission.name}} at {{lead.submission.company}}.\nTheir message: "{{lead.submission.message}}"\nLead score: {{score.category}}\nOffer two demo slots this week. Sign off as Sam from YourCompany. Under 100 words.' } },
      { id: 'n5', type: 'approval', key: 'review', x: 1200, y: 200, config: { message: 'Review this reply to {{lead.submission.name}} before it is sent:\n\n{{draft.text}}', notify: 'In EstraFlow', timeout: '1 day' } },
      { id: 'n6', type: 'gmail.send', key: 'sent', x: 1490, y: 200, config: { to: '{{lead.submission.email}}', subject: 'Re: your enquiry', body: '{{draft.text}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4'], ['n4', 'n5'], ['n5', 'n6']] },
  // ---------- simple recipes for everyday business owners (fictional sample data) ----------
  { id: 'lead-whatsapp', name: 'Reply to website leads on WhatsApp', course: 'Templates',
    desc: 'When someone fills your website form, send them a WhatsApp reply straight away and add them to your Leads sheet.',
    benefit: 'Never miss a lead: reply on WhatsApp within a minute', roles: ['Sales', 'Marketing'], businesses: ['Any', 'Clinic', 'Real estate', 'Coaching', 'Agency'], minutesSaved: 5, apps: ['whatsapp', 'google'],
    nodes: [
      { id: 'n1', type: 'trigger.form', key: 'lead', x: 40, y: 200, config: { title: 'Contact us', sample: json(SAMPLE_LEAD) } },
      { id: 'n2', type: 'whatsapp.send', key: 'reply', x: 330, y: 200, config: { to: '{{lead.submission.phone}}', message: 'Hi {{lead.submission.name}}, thanks for getting in touch! We got your message and will call you today. Reply here if you have any questions.' } },
      { id: 'n3', type: 'sheets.append', key: 'logged', x: 620, y: 200, config: { spreadsheet: 'Leads', values: '{{lead.submission.name}}, {{lead.submission.email}}, {{lead.submission.phone}}, {{lead.submission.message}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3']] },
  { id: 'shop-order-whatsapp', name: 'Thank shop customers on WhatsApp', course: 'Templates',
    desc: 'When your Shopify store gets an order, thank the customer on WhatsApp and add the order to your Orders sheet.',
    benefit: 'Every order gets a personal WhatsApp thank-you and lands in your Orders sheet', roles: ['Sales', 'Support', 'Operations'], businesses: ['Online shop'], minutesSaved: 4, apps: ['shopify', 'whatsapp', 'google'],
    nodes: [
      { id: 'n1', type: 'trigger.shopify', key: 'order', x: 40, y: 200, config: {} },
      { id: 'n2', type: 'whatsapp.send', key: 'thanks', x: 330, y: 200, config: { to: '{{order.phone}}', message: 'Hi {{order.customerName}}, thank you for your order {{order.orderNumber}}! We are packing it now and will send you the tracking link soon.' } },
      { id: 'n3', type: 'sheets.append', key: 'logged', x: 620, y: 200, config: { spreadsheet: 'Orders', values: '{{order.orderNumber}}, {{order.customerName}}, {{order.phone}}, {{order.total}}, {{order.shippingCity}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3']] },
  { id: 'shop-order-alert', name: 'New order alert on Telegram', course: 'Templates',
    desc: 'When your Shopify store gets an order, send yourself a Telegram message with the total and log the order in your Orders sheet.',
    benefit: 'Know about every order the moment it comes in, right on your phone', roles: ['Operations', 'Sales'], businesses: ['Online shop', 'Restaurant'], minutesSaved: 1, apps: ['shopify', 'telegram', 'google'],
    nodes: [
      { id: 'n1', type: 'trigger.shopify', key: 'order', x: 40, y: 200, config: {} },
      { id: 'n2', type: 'telegram.send', key: 'alert', x: 330, y: 200, config: { chat: '@yourchannel', message: 'New order {{order.orderNumber}} from {{order.customerName}} ({{order.shippingCity}}): {{order.currency}} {{order.total}}', format: 'Plain text' } },
      { id: 'n3', type: 'sheets.append', key: 'logged', x: 620, y: 200, config: { spreadsheet: 'Orders', values: '{{order.orderNumber}}, {{order.customerName}}, {{order.total}}, {{order.shippingCity}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3']] },
  { id: 'shop-review-request', name: 'Ask for a review after delivery', course: 'Templates',
    desc: 'Four days after a Shopify order, send the customer a friendly WhatsApp asking how it went and for a review.',
    benefit: 'More reviews without chasing anyone: a friendly WhatsApp four days after each order', roles: ['Marketing', 'Support'], businesses: ['Online shop'], minutesSaved: 3, apps: ['shopify', 'whatsapp'],
    nodes: [
      { id: 'n1', type: 'trigger.shopify', key: 'order', x: 40, y: 200, config: {} },
      { id: 'n2', type: 'delay', key: 'wait', x: 330, y: 200, config: { seconds: '4', unit: 'days' } },
      { id: 'n3', type: 'whatsapp.send', key: 'ask', x: 620, y: 200, config: { to: '{{order.phone}}', message: 'Hi {{order.customerName}}, hope you are enjoying your order {{order.orderNumber}}! If you have a minute, a short review would mean a lot to us. Just reply here if anything was not right.' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3']] },
  { id: 'daily-sales-email', name: 'Daily sales summary by email', course: 'Templates',
    desc: "Every morning, read yesterday's sales from your sheet, let AI write a short summary and email it to you.",
    benefit: "Know yesterday's sales before your first coffee, without opening a sheet", roles: ['Sales', 'Operations'], businesses: ['Any', 'Online shop', 'Restaurant'], minutesSaved: 15, apps: ['google'],
    nodes: [
      { id: 'n1', type: 'trigger.schedule', key: 'trigger', x: 40, y: 200, config: { when: 'Every day at 08:00', tz: 'Asia/Kolkata' } },
      { id: 'n2', type: 'sheets.read', key: 'sales', x: 330, y: 200, config: { spreadsheet: 'Sales tracker', range: 'Yesterday' } },
      { id: 'n3', type: 'ai.prompt', key: 'summary', x: 620, y: 200, config: { system: 'You write short, friendly business summaries in plain English.', prompt: 'Summarise these sales rows in under 80 words: total, best seller and anything unusual.\nRows: {{sales.rows}}' } },
      { id: 'n4', type: 'email.send', key: 'mail', x: 910, y: 200, config: { to: 'me@yourcompany.example', subject: "Yesterday's sales", body: '{{summary.text}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4']] },
  { id: 'invoice-to-sheet', name: 'Invoice emails into a sheet', course: 'Templates',
    desc: 'Forward invoice emails to your EstraFlow address. AI reads the invoice number, supplier, amount and due date, and adds a row to your sheet.',
    benefit: 'No more typing invoices into a sheet: forward the email and it is logged', roles: ['Finance'], businesses: ['Any'], minutesSaved: 5, apps: ['google'],
    nodes: [
      { id: 'n1', type: 'trigger.mailbox', key: 'email', x: 40, y: 200, config: { address: 'invoices@yourco.estraflow.com', sample: json(SAMPLE_EMAIL) } },
      { id: 'n2', type: 'ai.extract', key: 'invoice', x: 330, y: 200, config: { text: '{{email.subject}}\n{{email.body}}', fields: 'invoice_number, vendor, amount, due_date' } },
      { id: 'n3', type: 'sheets.append', key: 'logged', x: 620, y: 200, config: { spreadsheet: 'Invoice register', values: '{{invoice.invoice_number}}, {{invoice.vendor}}, {{invoice.amount}}, {{invoice.due_date}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3']] },
  { id: 'booking-whatsapp', name: 'Confirm bookings on WhatsApp', course: 'Templates',
    desc: 'When someone books on Calendly, send them a WhatsApp confirmation with the time, and log the booking in a sheet.',
    benefit: 'Fewer no-shows: every booking gets a WhatsApp confirmation', roles: ['Support', 'Sales', 'Operations'], businesses: ['Clinic', 'Coaching', 'Agency'], minutesSaved: 4, apps: ['calendly', 'whatsapp', 'google'],
    nodes: [
      { id: 'n1', type: 'trigger.calendly', key: 'booking', x: 40, y: 200, config: { event: 'invitee.created', sample: json(SAMPLE_BOOKING) } },
      { id: 'n2', type: 'whatsapp.send', key: 'confirm', x: 330, y: 200, config: { to: '{{booking.answers.Phone number}}', message: 'Hi {{booking.name}}, your {{booking.eventType}} is booked for {{booking.startTime}}. See you then! Need to change it? Use the link in your email.' } },
      { id: 'n3', type: 'sheets.append', key: 'logged', x: 620, y: 200, config: { spreadsheet: 'Bookings', values: '{{booking.name}}, {{booking.email}}, {{booking.eventType}}, {{booking.startTime}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3']] },
  { id: 'payment-thanks', name: 'Thank customers when they pay', course: 'Templates',
    desc: 'When a Razorpay payment comes in, send the customer a thank-you on WhatsApp and add the payment to your sheet.',
    benefit: 'Every customer hears "thank you" the moment they pay, and your payments sheet stays up to date', roles: ['Finance', 'Sales'], businesses: ['Any', 'Online shop', 'Coaching'], minutesSaved: 4, apps: ['razorpay', 'whatsapp', 'google'],
    nodes: [
      { id: 'n1', type: 'trigger.razorpay', key: 'payment', x: 40, y: 200, config: { event: 'payment.captured', sample: json(SAMPLE_RAZORPAY) } },
      { id: 'n2', type: 'whatsapp.send', key: 'thanks', x: 330, y: 200, config: { to: '{{payment.contact}}', message: 'Thank you for your payment! We have received it and will send your receipt by email. Payment reference: {{payment.id}}' } },
      { id: 'n3', type: 'sheets.append', key: 'logged', x: 620, y: 200, config: { spreadsheet: 'Payments', values: '{{payment.id}}, {{payment.email}}, {{payment.amount}}, {{payment.method}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3']] },
  { id: 'form-route', name: 'Send each enquiry to the right team', course: 'Templates',
    desc: 'When your contact form is filled, AI decides if it is about sales, support or billing, and posts it in that team’s Slack channel.',
    benefit: 'Every enquiry reaches the right person without anyone sorting the inbox', roles: ['Support', 'Operations'], businesses: ['Any'], minutesSaved: 3, apps: ['slack'],
    nodes: [
      { id: 'n1', type: 'trigger.form', key: 'enquiry', x: 40, y: 260, config: { title: 'Contact us', sample: json(SAMPLE_LEAD) } },
      { id: 'n2', type: 'ai.classify', key: 'topic', x: 330, y: 260, config: { text: '{{enquiry.submission.message}}', categories: 'sales, support, billing', guide: 'sales = pricing, demos, buying; support = something is not working; billing = invoices, refunds, payments' } },
      { id: 'n3', type: 'switch', key: 'route', x: 620, y: 260, config: { value: '{{topic.category}}', cases: 'sales, support, billing' } },
      { id: 'n4', type: 'slack.post', key: 'to_sales', x: 910, y: 100, config: { channel: '#sales', message: 'New sales enquiry from {{enquiry.submission.name}} ({{enquiry.submission.email}}):\n{{enquiry.submission.message}}' } },
      { id: 'n5', type: 'slack.post', key: 'to_support', x: 910, y: 260, config: { channel: '#support', message: 'New support request from {{enquiry.submission.name}} ({{enquiry.submission.email}}):\n{{enquiry.submission.message}}' } },
      { id: 'n6', type: 'slack.post', key: 'to_billing', x: 910, y: 420, config: { channel: '#billing', message: 'New billing question from {{enquiry.submission.name}} ({{enquiry.submission.email}}):\n{{enquiry.submission.message}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4', 'sales'], ['n3', 'n5', 'support'], ['n3', 'n6', 'billing'], ['n3', 'n5', 'other']] },
  { id: 'weekly-excel-report', name: 'Weekly report from Excel', course: 'Templates',
    desc: 'Every Monday, read your Excel tracker, let AI write a short report and email it from Outlook.',
    benefit: 'Your weekly report is in everyone’s inbox on Monday morning, written for you', roles: ['Operations', 'Finance'], businesses: ['Any'], minutesSaved: 20, apps: ['microsoft'],
    nodes: [
      { id: 'n1', type: 'trigger.schedule', key: 'trigger', x: 40, y: 200, config: { when: 'Every Monday at 09:00', tz: 'Asia/Kolkata' } },
      { id: 'n2', type: 'excel.read', key: 'tracker', x: 330, y: 200, config: { workbook: 'Sales tracker.xlsx', table: 'ThisWeek' } },
      { id: 'n3', type: 'ai.prompt', key: 'report', x: 620, y: 200, config: { system: 'You write short, clear weekly reports in plain English.', prompt: 'Write a weekly report in under 120 words from these rows: totals, the best and weakest areas, and one thing to focus on.\nRows: {{tracker.rows}}' } },
      { id: 'n4', type: 'outlook.send', key: 'sent', x: 910, y: 200, config: { to: 'team@yourcompany.example', subject: 'Weekly report', body: '{{report.text}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4']] },
  { id: 'chat-answers', name: 'Answer customer questions in chat', course: 'Templates',
    desc: 'Add a chat box to your website. AI answers questions using only your notes (opening hours, prices, policies), and every question is saved so you can see what people ask.',
    benefit: 'Customers get answers at any hour, from your own notes', roles: ['Support'], businesses: ['Any', 'Online shop', 'Clinic', 'Restaurant'], minutesSaved: 3, apps: [],
    nodes: [
      { id: 'n1', type: 'trigger.chat', key: 'chat', x: 40, y: 200, config: { greeting: 'Hi! Ask us anything.', sample: json({ message: 'Are you open on Sunday?', sessionId: 'demo-visitor-01' }) } },
      { id: 'n2', type: 'tables.insert', key: 'saved', x: 330, y: 200, config: { table: 'Chat questions', row: '{\n  "question": "{{chat.message}}",\n  "session": "{{chat.sessionId}}"\n}' } },
      { id: 'n3', type: 'ai.prompt', key: 'answer', x: 620, y: 200, config: { system: 'You answer customer questions for our business, briefly and kindly. Use ONLY these notes. If the answer is not in the notes, say you will pass the question to the team.\n\nOur notes:\n- Open Monday to Saturday, 10:00 to 19:00. Closed on Sunday.\n- Delivery within 3 working days across India.\n- Returns accepted within 7 days with the receipt.', prompt: '{{chat.message}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3']] },
  { id: 'feedback-alert', name: 'Get alerted about unhappy customers', course: 'Templates',
    desc: 'When someone fills your feedback form, AI reads the mood. Unhappy feedback is posted in Slack right away; all feedback is saved in a sheet.',
    benefit: 'Hear about an unhappy customer in minutes, not at the end of the month', roles: ['Support', 'Operations'], businesses: ['Any', 'Restaurant', 'Clinic', 'Online shop'], minutesSaved: 3, apps: ['slack', 'google'],
    nodes: [
      { id: 'n1', type: 'trigger.form', key: 'feedback', x: 40, y: 200, config: { title: 'Tell us how we did', sample: json(SAMPLE_FEEDBACK) } },
      { id: 'n2', type: 'ai.classify', key: 'mood', x: 330, y: 200, config: { text: '{{feedback.submission.message}}', categories: 'negative, neutral, positive', guide: 'negative = complaint, disappointed, wants a refund, will not come back' } },
      { id: 'n3', type: 'branch', key: 'unhappy', x: 620, y: 200, config: { left: '{{mood.category}}', op: 'equals', right: 'negative' } },
      { id: 'n4', type: 'slack.post', key: 'alert', x: 910, y: 100, config: { channel: '#customer-care', message: 'Unhappy customer: {{feedback.submission.name}} ({{feedback.submission.phone}})\n"{{feedback.submission.message}}"\nPlease call them today.' } },
      { id: 'n5', type: 'sheets.append', key: 'logged', x: 1200, y: 200, config: { spreadsheet: 'Feedback', values: '{{feedback.submission.name}}, {{mood.category}}, {{feedback.submission.message}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4', 'true'], ['n4', 'n5'], ['n3', 'n5', 'false']] },
  { id: 'meeting-reminder', name: "Tomorrow's meetings by email", course: 'Templates',
    desc: "Every morning, get one email listing tomorrow's meetings with a short note on each, so nothing catches you out.",
    benefit: "Never be surprised by a meeting: tomorrow's diary lands in your inbox every morning", roles: ['Sales', 'Operations', 'HR'], businesses: ['Any', 'Agency', 'Coaching'], minutesSaved: 5, apps: ['google'],
    nodes: [
      { id: 'n1', type: 'trigger.schedule', key: 'trigger', x: 40, y: 200, config: { when: 'Every day at 08:00', tz: 'Asia/Kolkata' } },
      { id: 'n2', type: 'calendar.events', key: 'meetings', x: 330, y: 200, config: { calendar: 'Work', day: 'Tomorrow' } },
      { id: 'n3', type: 'ai.prompt', key: 'note', x: 620, y: 200, config: { system: 'You write short, friendly reminders.', prompt: "Write a short reminder email listing tomorrow's meetings with time, title and who is coming. Under 100 words.\nMeetings: {{meetings.events}}" } },
      { id: 'n4', type: 'email.send', key: 'mail', x: 910, y: 200, config: { to: 'me@yourcompany.example', subject: "Tomorrow's meetings", body: '{{note.text}}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4']] },
  { id: 'welcome-joiner', name: 'Welcome new team members', course: 'Templates',
    desc: 'When HR fills the new-joiner form, AI writes a warm welcome email, the team hears about it on Slack, and the joiner is saved to your list.',
    benefit: 'Every new joiner gets a warm welcome on day one, without you writing it', roles: ['HR'], businesses: ['Any'], minutesSaved: 15, apps: ['slack'],
    nodes: [
      { id: 'n1', type: 'trigger.form', key: 'joiner', x: 40, y: 200, config: { title: 'New joiner', sample: json(SAMPLE_JOINER) } },
      { id: 'n2', type: 'ai.prompt', key: 'welcome', x: 330, y: 200, config: { system: 'You write warm, short welcome emails for new colleagues.', prompt: 'Write a welcome email to {{joiner.submission.name}}, who joins the {{joiner.submission.team}} team on {{joiner.submission.start_date}}. Mention their first-day plan: 10:00 welcome coffee, laptop setup, lunch with the team. Under 120 words.' } },
      { id: 'n3', type: 'email.send', key: 'mail', x: 620, y: 200, config: { to: '{{joiner.submission.email}}', subject: 'Welcome to the team, {{joiner.submission.name}}!', body: '{{welcome.text}}' } },
      { id: 'n4', type: 'slack.post', key: 'announce', x: 910, y: 200, config: { channel: '#general', message: 'Please welcome {{joiner.submission.name}}, who joins the {{joiner.submission.team}} team on {{joiner.submission.start_date}}!' } },
      { id: 'n5', type: 'tables.insert', key: 'saved', x: 1200, y: 200, config: { table: 'New joiners', row: '{\n  "name": "{{joiner.submission.name}}",\n  "email": "{{joiner.submission.email}}",\n  "team": "{{joiner.submission.team}}",\n  "start_date": "{{joiner.submission.start_date}}"\n}' } },
    ],
    edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4'], ['n4', 'n5']] },
];

let seq = 0;
const eid = () => `e${Date.now().toString(36)}${(seq++).toString(36)}`;
/** A fresh workflow document from a template, with every field defaulted. */
export function docFromTemplate(t: Template): WorkflowDoc {
  return {
    nodes: t.nodes.map(n => ({ ...n, config: { ...defaults(n.type), ...n.config, ...(STEPS[n.type].conn ? { connection: '' } : {}) } })),
    edges: t.edges.map(([from, to, port]) => ({ id: eid(), from, to, port: port || 'out' })),
  };
}
