/** Demo outputs: app steps on demo accounts, and AI steps when no AI key is set. Nothing is sent. */
import { EXTRA_DEMO } from './connectors/extra/index.js';
import { SALES_ROWS, EVENTS, MS_EVENTS, HQ } from '@estraflow/core';

const rid = (p: string) => p + Math.random().toString(36).slice(2, 10);
const inr = (n: number) => '₹' + Number(n).toLocaleString('en-IN');

function deepFind(o: any, key: string, depth = 0): any {
  if (!o || typeof o !== 'object' || depth > 5) return undefined;
  if (key in o && typeof o[key] !== 'object') return o[key];
  for (const v of Object.values(o)) { const r = deepFind(v, key, depth + 1); if (r !== undefined) return r; }
}

/** A plausible answer from the prompt and the data so far, used when no AI key is set. */
export function simulatedText(prompt: string, ctx: Record<string, any>): string {
  const lp = prompt.toLowerCase();
  const tail = '\n\n(Demo answer: add an AI key in Settings for real answers.)';
  if (/sales|revenue|target/.test(lp) && ctx.totals) {
    const t = ctx.totals, rows: any[] = ctx.sales?.rows || [];
    const low = rows.slice().sort((a, b) => a.revenue - b.revenue)[0];
    return `Weekly sales update\n\nWe closed ${t.deals} deals worth ${inr(t.total)}, ${t.pctOfTarget}% of our ${inr(t.target)} target${t.vsTarget < 0 ? ` (${inr(-t.vsTarget)} short)` : ''}. ${t.topRep} led the week.${low ? ` ${low.region} was slowest at ${inr(low.revenue)}, so let's focus on moving its open deals next week.` : ''}${tail}`;
  }
  if (/brief|meeting/.test(lp)) {
    const ev = ctx.meetings?.events?.[0] || EVENTS[0], c = ctx.context || {};
    return `Brief: ${ev.title} (${ev.time})\n\nWho: ${ev.attendees.join(', ')}\nAbout them: ${c.summary || 'No context found.'}\nOpen items: ${(c.openDeals || []).map((d: any) => `${d.name} (${d.stage}, ${inr(d.value)})`).join('; ') || 'none'}\nSuggested goal: confirm the problem, show a short demo, agree a next step.${tail}`;
  }
  if (/reply|draft|respond|email/.test(lp)) {
    const name = String(deepFind(ctx, 'name') || 'there').split(' ')[0];
    return `Hi ${name},\n\nThanks for reaching out. Happy to help you move your follow-ups off manual work. Would Wednesday at 11:00 or Thursday at 16:00 work for a short demo this week?\n\nBest,\nSam${tail}`;
  }
  return `Prompt received:\n${prompt.slice(0, 400)}${prompt.length > 400 ? '…' : ''}${tail}`;
}

export function simulatedExtract(text: string, keys: string[]): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const k of keys) {
    const lk = k.toLowerCase();
    if (/invoice|number|^id$/.test(lk)) o[k] = (text.match(/INV-\d+/) || [null])[0];
    else if (/amount|total|price/.test(lk)) { const m = text.match(/(?:₹|Rs\.?|INR)\s?([\d,]+(?:\.\d+)?)/i); o[k] = m ? Number(m[1].replace(/,/g, '')) : null; }
    else if (/currency/.test(lk)) o[k] = /₹|INR|Rs/i.test(text) ? 'INR' : null;
    else if (/due|date/.test(lk)) { const m = text.match(/(?:due date|date)[:\s]+([^\n]+)/i); o[k] = m ? m[1].trim() : null; }
    else if (/vendor|company|from/.test(lk)) { const m = text.match(/from ([A-Z][\w ]+?)(?:\n|$)/) || text.match(/\n([A-Z][\w ]+?) Accounts/); o[k] = m ? m[1].trim() : null; }
    else { const m = text.match(new RegExp(k + '[:\\s]+([^\\n]+)', 'i')); o[k] = m ? m[1].trim() : null; }
  }
  return o;
}

export function simulatedClassify(text: string, cats: string[]): { category: string; reason: string } {
  const hot = /pricing|price|demo|this week|urgent|budget|quote/i.test(text);
  return { category: hot ? cats[0] : (cats[1] || cats[0]), reason: hot ? 'Asks for pricing or a demo with a deadline.' : 'General enquiry.' };
}

/** App actions: what the real connector would return. Nothing is sent. */
export function simulatedApp(type: string, c: Record<string, string>): Record<string, unknown> {
  const sim = { simulated: true };
  switch (type) {
    case 'sheets.read': case 'excel.read': {
      const name = c.spreadsheet || c.workbook || '';
      const rows = /sales/i.test(name) ? SALES_ROWS : [{ name: 'Row 1', value: 10 }, { name: 'Row 2', value: 20 }];
      return { rows, count: rows.length, source: name, range: c.range || c.table };
    }
    case 'sheets.append': case 'excel.append': return { appended: 1, ...sim, target: c.spreadsheet || c.workbook, row: (c.values || '').split(',').map(x => x.trim()) };
    case 'gmail.send': case 'outlook.send': return { sent: true, ...sim, messageId: rid('msg_'), to: c.to, subject: c.subject, body: c.body };
    case 'calendar.events': return { events: EVENTS, count: EVENTS.length, day: c.day };
    case 'outlook.calendar': return { events: MS_EVENTS, count: MS_EVENTS.length, day: c.day };
    case 'slack.post': return { ok: true, ...sim, channel: c.channel, text: c.message };
    case 'teams.post': return { ok: true, ...sim, team: c.team, channel: c.channel, messageId: rid('19:') };
    case 'onedrive.save': return { saved: true, ...sim, path: `${c.folder}/${c.filename}` };
    case 'whatsapp.send': return { status: 'sent', ...sim, to: c.to, messageId: rid('wamid_') };
    case 'hubspot.upsert': return { contactId: String(Math.floor(Math.random() * 9e6 + 1e6)), created: true, ...sim, email: c.email, name: c.name, company: c.company, leadStatus: c.stage };
    case 'zoho.upsert': return { leadId: String(Math.floor(Math.random() * 9e11 + 1e11)), created: true, ...sim, email: c.email, company: c.company, status: c.status };
    case 'notion.create': { const id = rid(''); return { pageId: id, url: 'https://www.notion.so/example/' + id, title: c.title, ...sim }; }
    case 'airtable.create': { let fields: unknown = {}; try { fields = JSON.parse(c.fields || '{}'); } catch { fields = { raw: c.fields }; } return { id: rid('rec'), createdTime: new Date().toISOString(), fields, base: c.base, table: c.table, ...sim }; }
    case 'airtable.find': return { records: [{ id: rid('rec'), fields: { [c.field || 'Email']: c.value || 'priya@kaverifoods.example', Name: 'Priya Nair' } }], count: 1, base: c.base, table: c.table, ...sim };
    case 'pipedrive.person': return { id: Math.floor(Math.random() * 9e5 + 1e5), name: c.name, email: c.email, phone: c.phone, organization: c.organization, ...sim };
    case 'pipedrive.deal': return { id: Math.floor(Math.random() * 9e5 + 1e5), title: c.title, value: Number(c.value) || 0, currency: c.currency || 'INR', status: 'open', ...sim };
    case 'estrahq.context': { const hit = HQ[(c.entity || '').toLowerCase().trim()]; return hit ? { entity: c.entity, ...hit, source: 'EstraHQ (simulated)' } : { entity: c.entity, summary: 'No records yet for this name.', people: [], openDeals: [], notes: [], source: 'EstraHQ (simulated)' }; }
  }
  const extra = EXTRA_DEMO[type];
  return extra ? { ...extra(c), ...sim } : { ...sim };
}
