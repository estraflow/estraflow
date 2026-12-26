/**
 * Plain-language help for every step type, and a one-line explanation of what a step
 * does in a specific workflow (shown under each step on the canvas and in its settings).
 */
import type { FlowNode, WorkflowDoc } from './types.js';
import { STEPS, portsOf } from './steps.js';
import { triggerSummary } from './graph.js';
import { parseToolIds } from './agent.js';

export interface StepHelp { what: string; example: string }

export const STEP_HELP: Record<string, StepHelp> = {
  // triggers
  'trigger.schedule': { what: 'Starts the workflow on a timetable, in the time zone you choose.', example: 'Every Monday at 09:00 IST, build the weekly sales report.' },
  'trigger.webhook': { what: 'Starts when another app or script sends data to this workflow’s web address. The data it sends is available to later steps.', example: 'Your shop sends each new order; later steps use {{hook.body.order_id}}.' },
  'trigger.form': { what: 'Gives you a hosted web form. Each submission starts the workflow with the answers.', example: 'A "Contact us" form; later steps use {{lead.submission.email}}.' },
  'trigger.mailbox': { what: 'Starts when an email arrives at your EstraFlow address. Forward emails there; no inbox access needed.', example: 'Forward invoices to invoices@yourco.estraflow.com; later steps read {{email.body}}.' },
  'trigger.gmail': { what: 'Starts when a matching email arrives in Gmail. Needs Google’s security review before launch.', example: 'Emails with label "invoices" and an attachment.' },
  'trigger.outlook': { what: 'Starts when a matching email arrives in an Outlook folder.', example: 'New emails with an attachment in the "Invoices" folder.' },
  'trigger.razorpay': { what: 'Starts when Razorpay reports a payment event, such as a payment captured or failed.', example: 'On payment.captured, send a thank-you on WhatsApp.' },
  'trigger.stripe': { what: 'Starts when Stripe reports an event, such as an invoice paid.', example: 'On invoice.paid, add a row to the revenue sheet.' },
  'trigger.api': { what: 'Starts when Claude, ChatGPT, the EstraFlow API or another workflow calls it, with the inputs you list.', example: 'Inputs "name, email"; Claude runs it as a tool with those values.' },
  'trigger.chat': { what: 'Starts when someone writes in the chat widget on your website. The last step’s text is sent back as the reply.', example: 'A visitor asks about pricing; an AI step answers from your notes.' },
  'trigger.manual': { what: 'Starts only when you press Run. Good for one-off jobs and testing.', example: 'Clean up the leads table whenever you choose.' },
  'trigger.typeform': { what: 'Starts when someone submits your Typeform.', example: 'A new survey response is scored by AI.' },
  'trigger.calendly': { what: 'Starts when someone books or cancels on Calendly.', example: 'A new booking sends a prep brief to the host.' },
  'trigger.metaleads': { what: 'Starts when a Facebook or Instagram lead form is submitted.', example: 'New ad leads go straight into your CRM.' },
  // logic and data
  'http': { what: 'Calls any web API and returns its status and response body.', example: 'GET a currency rate, then use {{http.body.rate}}.' },
  'branch': { what: 'Checks one condition. If it is true the run goes down "yes", otherwise down "no".', example: 'If {{invoice.amount}} is greater than 50000 → ask for approval, otherwise → log it.' },
  'switch': { what: 'Compares one value with a list of paths and continues down the one that matches (capitals and spaces are ignored). Anything else goes down "other".', example: 'Value {{score.category}}, paths "hot, warm, cold": "hot" goes down the hot path.' },
  'filter': { what: 'Keeps only the items in a list that match a condition.', example: 'From {{sheet.rows}} keep rows where revenue is greater than 100000.' },
  'transform': { what: 'Builds a new object from earlier data, to tidy or rename fields.', example: '{"name": "{{form.submission.name}}", "source": "website"}' },
  'code': { what: 'Runs a short JavaScript snippet. Earlier outputs are in ctx; whatever you return becomes this step’s output.', example: 'return { total: ctx.sheet.rows.length };' },
  'delay': { what: 'Waits before the next step.', example: 'Wait one day before sending a follow-up.' },
  'approval': { what: 'Pauses the run until a person approves or rejects. A rejection or no answer in time stops the run.', example: 'Invoices over ₹50,000 wait for the finance lead.' },
  'loop': { what: 'Repeats the steps on its "each" path once for every item in a list, then continues down "done" with all results.', example: 'For each row in {{sheet.rows}}: send a reminder. Done: post a summary.' },
  'subflow': { what: 'Runs another workflow (one that starts with "Called by AI or API") and uses its result.', example: 'Reuse your "Score a lead" workflow inside several others.' },
  'stop': { what: 'Ends the run here, as a success or a failure, with a message.', example: 'Cold leads: stop with "Not a sales lead".' },
  'tables.insert': { what: 'Adds a row to one of your data tables, creating the table the first time.', example: 'Save each hot lead in the "Leads" table.' },
  'tables.find': { what: 'Looks up rows in a data table where a field equals a value.', example: 'Find rows in "Leads" where email = {{form.submission.email}} to avoid duplicates.' },
  'tables.update': { what: 'Changes the rows in a data table that match a field and value.', example: 'Set status "contacted" where email = {{lead.email}}.' },
  'web.read': { what: 'Fetches a web page and turns it into clean text for later steps (private network addresses are blocked).', example: 'Read a company’s About page, then ask Claude to summarise it.' },
  'doc.build': { what: 'Creates a file (HTML, Markdown, text or CSV) from your template and gives you a download link.', example: 'A weekly report as an HTML file, linked in the email.' },
  'email.send': { what: 'Sends an email from EstraFlow. No account needed.', example: 'Email the team the summary every Monday.' },
  // AI
  'ai.prompt': { what: 'Asks the AI model to write, summarise or draft. Its answer is in {{key.text}}.', example: '"Write a short sales update from {{totals}}."' },
  'ai.extract': { what: 'Reads text and pulls out the fields you list as structured data.', example: 'From an invoice email: invoice_number, vendor, amount, due_date.' },
  'ai.classify': { what: 'Puts the text into exactly one of your categories and gives a reason. The answer is in {{key.category}}.', example: 'Lead message → hot, warm or cold.' },
  'ai.agent': { what: 'Gives the AI your instructions and the tools you allow. It decides which tools to call, one step at a time, and reports the result. Actions that send or change data wait for a person to approve them (you can change this). With memory on, it remembers facts between runs.', example: 'Look up the lead in the Leads table, post a short summary in #sales after approval, and remember what the lead asked for.' },
  // apps
  'sheets.read': { what: 'Reads rows from a Google Sheet. Each row becomes an item in {{key.rows}}.', example: 'Read this week’s sales from the "Sales tracker" sheet.' },
  'sheets.append': { what: 'Adds a row to a Google Sheet.', example: 'Log each invoice: number, vendor, amount, due date.' },
  'gmail.send': { what: 'Sends an email from your Gmail account.', example: 'Reply to a lead with the drafted text.' },
  'calendar.events': { what: 'Lists the meetings on a Google Calendar for a day or week.', example: 'Get today’s meetings to prepare briefs.' },
  'outlook.send': { what: 'Sends an email from your Outlook mailbox.', example: 'Send the approved quote to the customer.' },
  'outlook.calendar': { what: 'Lists the meetings on your Outlook calendar.', example: 'Get tomorrow’s meetings at 6 pm.' },
  'excel.read': { what: 'Reads rows from a table in an Excel file on OneDrive or SharePoint.', example: 'Read the "ThisWeek" table from Sales tracker.xlsx.' },
  'excel.append': { what: 'Adds a row to a table in an Excel file.', example: 'Add each invoice to Invoice register.xlsx.' },
  'teams.post': { what: 'Posts a message in a Microsoft Teams channel.', example: 'Ask Finance › Approvals to check a large invoice.' },
  'onedrive.save': { what: 'Saves a file to OneDrive or SharePoint.', example: 'Save the weekly report to /Reports.' },
  'slack.post': { what: 'Posts a message in a Slack channel.', example: 'Tell #sales about each hot lead.' },
  'whatsapp.send': { what: 'Sends a WhatsApp message from your business number.', example: 'Remind a client about tomorrow’s meeting.' },
  'hubspot.upsert': { what: 'Creates a HubSpot contact, or updates it if the email already exists.', example: 'Save each form lead with its score.' },
  'zoho.upsert': { what: 'Creates a Zoho CRM lead, or updates it if the email already exists.', example: 'Save each webinar sign-up as a lead.' },
  'notion.create': { what: 'Adds a page to a Notion database.', example: 'Save each meeting brief in "Meeting notes".' },
  'estrahq.context': { what: 'Asks EstraHQ (the company brain) what is known about a company, person or deal.', example: 'Before a call, get the history with Kaveri Foods.' },
  'airtable.create': { what: 'Adds a record to an Airtable table.', example: 'Add each new lead to the CRM base.' },
  'airtable.find': { what: 'Finds Airtable records where a field equals a value.', example: 'Check whether a lead already exists by email.' },
  'pipedrive.person': { what: 'Creates a person in Pipedrive.', example: 'Add the contact from the form.' },
  'pipedrive.deal': { what: 'Creates a deal in Pipedrive.', example: 'Open a deal for each hot lead.' },
};

const short = (s: string, n = 40) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const quote = (s: string | undefined) => (s && s.trim() ? `“${short(s, 34)}”` : '…');

/** Where each output port of a node leads, as short names of the next steps. */
function destinations(doc: WorkflowDoc, node: FlowNode): Record<string, string> {
  const out: Record<string, string> = {};
  for (const port of portsOf(node.type, node.config)) {
    const names = doc.edges.filter(e => e.from === node.id && e.port === port)
      .map(e => doc.nodes.find(n => n.id === e.to)).filter(Boolean)
      .map(n => short(STEPS[n!.type]?.label ?? n!.type, 30));
    out[port] = names.length ? names.join(' + ') : 'nothing';
  }
  return out;
}

/** One plain sentence describing what this step does in this workflow. */
export function explainStep(doc: WorkflowDoc, node: FlowNode): string {
  const c = node.config, d = destinations(doc, node), T = STEPS[node.type];
  if (!T) return '';
  switch (node.type) {
    case 'switch': {
      const parts = portsOf(node.type, c).map(p => `${p === 'other' ? 'otherwise' : p} → ${d[p]}`);
      return `If ${c.value || '…'} is ${parts.join(' · ')}`;
    }
    case 'branch': return `If ${c.left || '…'} ${c.op} ${c.right || '…'} → ${d.true} · otherwise → ${d.false}`;
    case 'loop': return `For each item in ${c.list || '…'} → ${d.each}, then → ${d.done}`;
    case 'filter': return `Keep items in ${c.list || '…'} where ${c.field || 'item'} ${c.op} ${c.value || '…'}`;
    case 'ai.classify': return `Sort the text into ${(c.categories || '').split(',').map(s => s.trim()).filter(Boolean).join(', ') || '…'}`;
    case 'ai.extract': return `Pull out ${c.fields || '…'}`;
    case 'ai.prompt': return `Ask the AI: ${quote(c.prompt)}`;
    case 'ai.agent': {
      const n = parseToolIds(c.tools).length, appr = c.approval === 'Never (not recommended)' ? 'no approvals' : c.approval === 'Before every action' ? 'approve every action' : 'approve changes';
      return `AI agent: ${quote(c.goal)} · ${n} tool${n === 1 ? '' : 's'} · ${appr}${c.memory && c.memory !== 'Off' ? ` · memory: ${c.memory.toLowerCase()}` : ''}`;
    }
    case 'tables.insert': return `Add a row to the “${c.table || '…'}” table`;
    case 'tables.find': return `Find rows in “${c.table || '…'}”${c.field ? ` where ${c.field} = ${c.value || '…'}` : ''}`;
    case 'tables.update': return `Update rows in “${c.table || '…'}” where ${c.field || '…'} = ${c.value || '…'}`;
    case 'approval': return `Wait for a person to approve (${c.notify}, expires after ${c.timeout})`;
    case 'delay': return `Wait ${c.seconds || 0} ${c.unit || 'seconds'}`;
    case 'stop': return `End the run as ${String(c.outcome || 'Success').toLowerCase()}${c.message ? `: ${quote(c.message)}` : ''}`;
    case 'subflow': return 'Run another workflow and use its result';
    case 'http': return `${c.method} ${short((c.url || '').replace(/^https?:\/\//, ''), 36)}`;
    case 'web.read': return `Read the page ${short((c.url || '').replace(/^https?:\/\//, ''), 36)}`;
    case 'doc.build': return `Create the file ${c.filename || '…'}`;
    case 'email.send': case 'gmail.send': case 'outlook.send': return `Email ${c.to || '…'}${c.subject ? `: ${quote(c.subject)}` : ''}`;
    case 'slack.post': return `Post in ${c.channel || '…'}: ${quote(c.message)}`;
    case 'teams.post': return `Post in ${c.team || '…'} › ${c.channel || '…'}`;
    case 'whatsapp.send': return `WhatsApp ${c.to || '…'}: ${quote(c.message)}`;
    case 'code': return 'Run your JavaScript and use what it returns';
    case 'transform': return 'Build a new object from earlier data';
  }
  if (T.trigger) return triggerSummary(doc);
  return T.sub ? short(`${T.label.replace(/^[^:]+:\s*/, '')} · ${T.sub(c)}`, 60) : T.desc;
}

// Help text from connector groups.
import { APP_GROUPS } from './apps/index.js';
for (const g of APP_GROUPS) Object.assign(STEP_HELP, g.help);
