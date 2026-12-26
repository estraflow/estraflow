/**
 * Real choices for step fields (pickers): the user's sheets, tabs, columns, Slack channels, calendars, Teams channels,
 * Excel files, Notion databases and Airtable bases/tables. Used by GET /api/options/:src (apps/api/src/routes/simple.ts).
 * Simulated accounts get demo choices. Never returns tokens.
 */
import type { OptionItem, OptionSource, OptionsResult } from '@estraflow/core';
import { StepError } from '../errors.js';
import { call, paginate, type ConnCtx } from './http.js';
import { resolveSpreadsheet } from './google.js';
import { resolveBase } from './airtable.js';
import { GRAPH } from './microsoft.js';

/** The connector each list comes from. Calendars can come from Google or Microsoft (the connection decides). */
export const OPTION_APPS: Record<OptionSource, string[]> = {
  sheets: ['google'], sheetTabs: ['google'], sheetColumns: ['google'], calendars: ['google', 'microsoft'], slackChannels: ['slack'],
  teamsChannels: ['microsoft'], excelFiles: ['microsoft'], notionDatabases: ['notion'], airtableBases: ['airtable'], airtableTables: ['airtable'],
};
export const PASTE_LINK_HINT = 'Paste the sheet link instead';

const o = (value: string, label = value, hint?: string): OptionItem => (hint ? { value, label, hint } : { value, label });

/** Demo choices for simulated accounts (fictional). */
export function demoOptions(src: OptionSource, parent = '', app = ''): OptionItem[] {
  switch (src) {
    case 'sheets': return [o('Leads', 'Leads', 'Edited today'), o('Sales tracker', 'Sales tracker', 'Edited yesterday'), o('Invoice register', 'Invoice register', 'Edited 3 days ago'), o('Bookings'), o('Payments'), o('Feedback')];
    case 'sheetTabs': return /sales/i.test(parent) ? [o('This week'), o('Yesterday'), o('Targets')] : [o('Sheet1'), o('Archive')];
    case 'sheetColumns': return /invoice/i.test(parent) ? ['Invoice number', 'Vendor', 'Amount', 'Due date'].map(x => o(x)) : /sales/i.test(parent) ? ['rep', 'region', 'deals', 'revenue'].map(x => o(x)) : ['Name', 'Email', 'Phone', 'Message', 'Status'].map(x => o(x));
    case 'calendars': return app === 'microsoft' ? [o('Calendar', 'Calendar', 'Main calendar'), o('Team events')] : [o('Work', 'Work', 'Main calendar'), o('Bookings'), o('Holidays in India')];
    case 'slackChannels': return ['#general', '#sales', '#support', '#billing', '#customer-care', '#approvals'].map(x => o(x));
    case 'teamsChannels': {
      const all = [o('General', 'General', 'Finance'), o('Approvals', 'Approvals', 'Finance'), o('General', 'General', 'Sales'), o('Leads', 'Leads', 'Sales')];
      return parent ? all.filter(x => x.hint?.toLowerCase() === parent.toLowerCase()) : all;
    }
    case 'excelFiles': return [o('Sales tracker.xlsx', 'Sales tracker.xlsx', 'OneDrive'), o('Reports/Invoice register.xlsx', 'Invoice register.xlsx', 'OneDrive › Reports'), o('Stock.xlsx', 'Stock.xlsx', 'OneDrive')];
    case 'notionDatabases': return [o('Meeting notes'), o('Customers'), o('Tasks')];
    case 'airtableBases': return [o('appDemo00000000001', 'CRM'), o('appDemo00000000002', 'Orders')];
    case 'airtableTables': return /Demo00000000002|orders/i.test(parent) ? [o('Orders'), o('Customers')] : [o('Leads'), o('Contacts'), o('Deals')];
  }
  return [];
}

const gErr = (b: any) => b?.error?.message;
const ago = (iso?: string) => {
  if (!iso) return undefined;
  const d = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return d <= 0 ? 'Edited today' : d === 1 ? 'Edited yesterday' : d < 30 ? `Edited ${d} days ago` : undefined;
};

/** Real choices from a connected app. `parent`: the sheet for tabs/columns, the team for Teams channels, the base for Airtable tables. */
export async function realOptions(ctx: ConnCtx, src: OptionSource, parent = '', tab = ''): Promise<OptionsResult> {
  switch (src) {
    case 'sheets': {
      // The "sheets" permission opens any sheet by link, but listing files needs Drive access; without it, ask for the link.
      const r = await call(ctx, 'https://www.googleapis.com/drive/v3/files', { errorText: gErr, okStatuses: [403], query: {
        q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false", orderBy: 'modifiedTime desc', pageSize: 50,
        fields: 'files(id,name,modifiedTime)', supportsAllDrives: true, includeItemsFromAllDrives: true,
      } });
      if (r.status === 403) return { options: [], demo: false, hint: PASTE_LINK_HINT };
      const files: any[] = r.body?.files ?? [];
      return { options: files.map(f => o(`https://docs.google.com/spreadsheets/d/${f.id}`, f.name, ago(f.modifiedTime))), demo: false, ...(files.length ? {} : { hint: PASTE_LINK_HINT }) };
    }
    case 'sheetTabs': case 'sheetColumns': {
      if (!parent.trim()) throw new StepError('Choose the sheet first.');
      const s = await resolveSpreadsheet(ctx, parent);
      const meta = await call(ctx, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(s.id)}`, { errorText: gErr, query: { fields: 'sheets.properties.title' },
        mapError: st => (st === 404 ? 'That sheet was not found. Choose the sheet again or paste its link.' : undefined) });
      const tabs: string[] = (meta.body?.sheets ?? []).map((x: any) => String(x.properties?.title ?? '')).filter(Boolean);
      if (src === 'sheetTabs') return { options: tabs.map(t => o(t)), demo: false };
      const t = tab.trim() || tabs[0] || 'Sheet1';
      const r = await call(ctx, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(s.id)}/values/${encodeURIComponent(`'${t.replace(/'/g, "''")}'!1:1`)}`, { errorText: gErr });
      const head: unknown[] = r.body?.values?.[0] ?? [];
      return { options: head.map(h => String(h ?? '').trim()).filter(Boolean).map(h => o(h)), demo: false, ...(head.length ? {} : { hint: `The first row of “${t}” is empty. Add column names there.` }) };
    }
    case 'calendars': {
      if (ctx.app === 'microsoft') {
        const r = await call(ctx, `${GRAPH}/me/calendars`, { errorText: gErr, query: { $select: 'id,name,isDefaultCalendar', $top: 100 } });
        return { options: (r.body?.value ?? []).map((c: any) => o(c.name, c.name, c.isDefaultCalendar ? 'Main calendar' : undefined)), demo: false };
      }
      const items = await paginate<any>(async cursor => {
        const r = await call(ctx, 'https://www.googleapis.com/calendar/v3/users/me/calendarList', { errorText: gErr, query: { pageToken: cursor, maxResults: 250, minAccessRole: 'reader' } });
        return { items: r.body?.items ?? [], next: r.body?.nextPageToken };
      }, 3);
      return { options: items.map(c => { const name = c.summaryOverride || c.summary || c.id; return o(c.primary ? 'primary' : name, name, c.primary ? 'Main calendar' : undefined); }), demo: false };
    }
    case 'slackChannels': {
      const chans = await paginate<any>(async cursor => {
        const r = await call(ctx, 'https://slack.com/api/conversations.list', { query: { types: 'public_channel,private_channel', exclude_archived: true, limit: 200, cursor } });
        if (r.body?.ok === false) {
          const code = String(r.body.error);
          if (['invalid_auth', 'token_expired', 'token_revoked', 'not_authed', 'account_inactive'].includes(code)) throw new StepError(`Slack refused access for ${ctx.account}. Reconnect Slack in Connections.`);
          if (code === 'missing_scope') throw new StepError('The Slack connection cannot list channels. Reconnect Slack to grant it, or type the channel name.');
          throw new StepError(`Slack said: ${code}.`);
        }
        return { items: r.body?.channels ?? [], next: r.body?.response_metadata?.next_cursor || undefined };
      }, 10);
      return { options: chans.map(c => o(`#${c.name}`, `#${c.name}`, c.is_private ? 'Private' : c.is_member === false ? 'Invite @EstraFlow before posting' : undefined)), demo: false };
    }
    case 'teamsChannels': {
      const teams: any[] = (await call(ctx, `${GRAPH}/me/joinedTeams`, { errorText: gErr, query: { $select: 'id,displayName' } })).body?.value ?? [];
      const pick = parent.trim() ? teams.filter(t => String(t.displayName).toLowerCase() === parent.trim().toLowerCase()) : teams;
      const out: OptionItem[] = [];
      for (const t of pick.slice(0, 20)) {
        const ch: any[] = (await call(ctx, `${GRAPH}/teams/${encodeURIComponent(t.id)}/channels`, { errorText: gErr, query: { $select: 'id,displayName' } })).body?.value ?? [];
        for (const c of ch) out.push(o(c.displayName, c.displayName, t.displayName));
      }
      return { options: out, demo: false };
    }
    case 'excelFiles': {
      const r = await call(ctx, `${GRAPH}/me/drive/root/search(q='.xlsx')`, { errorText: gErr, query: { $select: 'name,parentReference,lastModifiedDateTime', $top: 50 } });
      const files = (r.body?.value ?? []).filter((f: any) => /\.xlsx$/i.test(f.name ?? ''));
      return { options: files.map((f: any) => {
        const folder = String(f.parentReference?.path ?? '').replace(/^\/drive\/root:?/, '').replace(/^\/+/, '');
        return o(folder ? `${decodeURIComponent(folder)}/${f.name}` : f.name, f.name, folder ? `OneDrive › ${decodeURIComponent(folder).replace(/\//g, ' › ')}` : 'OneDrive');
      }), demo: false };
    }
    case 'notionDatabases': {
      const r = await call(ctx, 'https://api.notion.com/v1/search', { method: 'POST', headers: { 'Notion-Version': '2022-06-28' }, errorText: b => b?.message,
        json: { filter: { property: 'object', value: 'database' }, page_size: 100 } });
      const dbs = (r.body?.results ?? []).map((d: any) => (d.title ?? []).map((t: any) => t.plain_text ?? '').join('').trim()).filter(Boolean);
      return { options: dbs.map((t: string) => o(t)), demo: false, ...(dbs.length ? {} : { hint: 'No databases are shared with EstraFlow yet. In Notion: ••• › Connections › add EstraFlow.' }) };
    }
    case 'airtableBases': {
      const r = await call(ctx, 'https://api.airtable.com/v0/meta/bases', { okStatuses: [403], errorText: (b: any) => b?.error?.message });
      if (r.status === 403) return { options: [], demo: false, hint: 'Your token cannot list bases. Paste the base ID (starts with “app”).' };
      return { options: (r.body?.bases ?? []).map((b: any) => o(b.id, b.name)), demo: false };
    }
    case 'airtableTables': {
      if (!parent.trim()) throw new StepError('Choose the base first.');
      const base = await resolveBase(ctx, parent);
      const r = await call(ctx, `https://api.airtable.com/v0/meta/bases/${encodeURIComponent(base.id)}/tables`, { errorText: (b: any) => b?.error?.message });
      return { options: (r.body?.tables ?? []).map((t: any) => o(t.name)), demo: false };
    }
  }
  return { options: [], demo: false };
}
