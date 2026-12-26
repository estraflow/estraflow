/** Microsoft 365 through Microsoft Graph: Outlook mail and calendar, Excel tables, Teams channels, OneDrive files. */
import { StepError } from '../errors.js';
import { call, paginate, type CallOpts, type ConnCtx } from './http.js';
import { dayRange, hhmm } from './time.js';
import { emails, rowsToObjects, splitCsv } from './google.js';

export const GRAPH = 'https://graph.microsoft.com/v1.0';
const errorText = (b: any) => b?.error?.message;
const g = <T = any>(ctx: ConnCtx, path: string, o: CallOpts = {}) => call<T>(ctx, path.startsWith('http') ? path : GRAPH + path, { errorText, ...o });

/** Follows @odata.nextLink. */
async function all<T>(ctx: ConnCtx, first: string, maxPages = 10, o: CallOpts = {}): Promise<T[]> {
  return paginate<T>(async next => { const r = await g(ctx, next ?? first, o); return { items: r.body.value ?? [], next: r.body['@odata.nextLink'] }; }, maxPages);
}

export async function outlookSend(ctx: ConnCtx, c: Record<string, string>) {
  const to = emails('To', c.to);
  await g(ctx, '/me/sendMail', { method: 'POST', json: {
    message: { subject: c.subject ?? '', body: { contentType: 'Text', content: c.body ?? '' }, toRecipients: to.map(address => ({ emailAddress: { address: address.match(/<([^>]+)>/)?.[1] ?? address } })) },
    saveToSentItems: true,
  } });
  return { sent: true, to: to.join(', '), subject: c.subject, from: ctx.account };
}

export async function outlookCalendar(ctx: ConnCtx, c: Record<string, string>) {
  const { start, end, tz } = dayRange(c.day, ctx.timezone);
  let base = '/me';
  const name = (c.calendar || '').trim();
  if (name && !/^calendar$/i.test(name)) {
    const cals = await all<{ id: string; name: string }>(ctx, `/me/calendars?$select=id,name&$top=100`, 3);
    const hit = cals.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!hit) throw new StepError(`No Outlook calendar called “${name}”. Calendars: ${cals.map(x => x.name).join(', ') || 'none'}.`);
    base = `/me/calendars/${encodeURIComponent(hit.id)}`;
  }
  const q = new URLSearchParams({ startDateTime: start.toISOString(), endDateTime: end.toISOString(), $top: '100', $orderby: 'start/dateTime',
    $select: 'subject,start,end,attendees,location,onlineMeeting,webLink,isAllDay,isCancelled,bodyPreview' });
  const items = await all<any>(ctx, `${base}/calendarView?${q}`, 5, { headers: { Prefer: 'outlook.timezone="UTC"' } });
  const events = items.filter(e => !e.isCancelled).map(e => {
    const s = e.start?.dateTime ? `${e.start.dateTime.replace(/Z?$/, '')}Z` : '', en = e.end?.dateTime ? `${e.end.dateTime.replace(/Z?$/, '')}Z` : '';
    return {
      title: e.subject ?? '(no title)', time: e.isAllDay ? 'All day' : hhmm(s, tz), start: s, end: en,
      attendees: (e.attendees ?? []).map((a: any) => a.emailAddress?.name ? `${a.emailAddress.name} <${a.emailAddress.address}>` : a.emailAddress?.address).filter(Boolean),
      location: e.location?.displayName ?? '', meetLink: e.onlineMeeting?.joinUrl ?? '', link: e.webLink ?? '', description: e.bodyPreview ?? '',
    };
  });
  return { events, count: events.length, day: c.day || 'Today', timezone: tz };
}

/** "/Reports/Sales.xlsx" or "Sales.xlsx" -> /me/drive/root:/Reports/Sales.xlsx: */
export function drivePath(path: string): string {
  const clean = path.trim().replace(/^\/+/, '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
  if (!clean) throw new StepError('Give a file path, like “Reports/Sales tracker.xlsx”.');
  return `/me/drive/root:/${clean}:`;
}
const notFoundFile = (what: string) => (st: number) => (st === 404 ? `Could not find ${what} in OneDrive. Check the path (folders and file name, with .xlsx).` : undefined);

export async function excelRead(ctx: ConnCtx, c: Record<string, string>) {
  const wb = `${drivePath(c.workbook)}/workbook`;
  const table = (c.table || '').trim();
  // A named table first; if there is none by that name, a worksheet's used range.
  if (table) {
    const head = await g(ctx, `${wb}/tables/${encodeURIComponent(table)}/headerRowRange?$select=values`, { okStatuses: [404], mapError: notFoundFile(`“${c.workbook}”`) });
    if (head.status !== 404) {
      const headers: string[] = head.body.values?.[0] ?? [];
      const rows: unknown[][] = [];
      for (let skip = 0; skip < 50_000; skip += 500) {
        const r = await g(ctx, `${wb}/tables/${encodeURIComponent(table)}/rows?$top=500&$skip=${skip}`);
        for (const row of r.body.value ?? []) rows.push(row.values?.[0] ?? []);
        if ((r.body.value ?? []).length < 500) break;
      }
      const out = rowsToObjects([headers, ...rows]);
      return { rows: out, count: out.length, source: c.workbook, table };
    }
  }
  const sheet = table || 'Sheet1';
  const r = await g(ctx, `${wb}/worksheets/${encodeURIComponent(sheet)}/usedRange?$select=values,address`, {
    mapError: st => (st === 404 ? `“${c.workbook}” has no table or sheet called “${sheet}”.` : undefined),
  });
  const out = rowsToObjects(r.body.values ?? []);
  return { rows: out, count: out.length, source: c.workbook, sheet, range: r.body.address };
}

export async function excelAppend(ctx: ConnCtx, c: Record<string, string>) {
  const row = splitCsv(c.values);
  if (!row.length) throw new StepError('Give at least one value to add.');
  const table = (c.table || '').trim();
  if (!table) throw new StepError('Name the Excel table to add the row to (Insert › Table in Excel).');
  const r = await g(ctx, `${drivePath(c.workbook)}/workbook/tables/${encodeURIComponent(table)}/rows`, {
    method: 'POST', json: { values: [row] },
    mapError: (st, b) => st === 404 ? `Could not find the table “${table}” in “${c.workbook}”. Excel rows are added to a named table (Insert › Table).`
      : st === 400 && /column/i.test(errorText(b) ?? '') ? `The row has ${row.length} values but the table “${table}” has a different number of columns.` : undefined,
  });
  return { appended: 1, target: c.workbook, table, index: r.body.index, row };
}

export async function teamsPost(ctx: ConnCtx, c: Record<string, string>) {
  const teamName = (c.team || '').trim(), chName = (c.channel || '').trim().replace(/^#/, '');
  if (!teamName || !chName) throw new StepError('Give the team and the channel.');
  const teams = await all<{ id: string; displayName: string }>(ctx, '/me/joinedTeams?$select=id,displayName', 5);
  const team = teams.find(t => t.displayName.toLowerCase() === teamName.toLowerCase());
  if (!team) throw new StepError(`${ctx.account} is not a member of a team called “${teamName}”. Teams: ${teams.map(t => t.displayName).join(', ') || 'none'}.`);
  const channels = await all<{ id: string; displayName: string }>(ctx, `/teams/${encodeURIComponent(team.id)}/channels?$select=id,displayName`, 5);
  const ch = channels.find(x => x.displayName.toLowerCase() === chName.toLowerCase());
  if (!ch) throw new StepError(`The team “${team.displayName}” has no channel called “${chName}”. Channels: ${channels.map(x => x.displayName).join(', ')}.`);
  const r = await g(ctx, `/teams/${encodeURIComponent(team.id)}/channels/${encodeURIComponent(ch.id)}/messages`, {
    method: 'POST', json: { body: { contentType: 'text', content: c.message ?? '' } },
    mapError: st => (st === 403 ? `${ctx.account} cannot post in ${team.displayName} › ${ch.displayName}. Check the channel allows posts, or ask a Teams admin.` : undefined),
  });
  return { ok: true, team: team.displayName, channel: ch.displayName, messageId: r.body.id, webUrl: r.body.webUrl };
}

const MAX_SIMPLE_UPLOAD = 4 * 1024 * 1024;
export async function onedriveSave(ctx: ConnCtx, c: Record<string, string>) {
  const filename = (c.filename || '').trim();
  if (!filename || /[\\:*?"<>|]/.test(filename)) throw new StepError('Give a file name without \\ : * ? " < > |.');
  const content = Buffer.from(c.content ?? '', 'utf8');
  if (content.length > MAX_SIMPLE_UPLOAD) throw new StepError('This file is larger than 4 MB. Save smaller files, or split the content.');
  const path = `${(c.folder || '').replace(/\/+$/, '')}/${filename}`;
  const mime = /\.html?$/i.test(filename) ? 'text/html' : /\.csv$/i.test(filename) ? 'text/csv' : /\.md$/i.test(filename) ? 'text/markdown' : /\.json$/i.test(filename) ? 'application/json' : 'text/plain';
  const r = await g(ctx, `${drivePath(path)}/content?@microsoft.graph.conflictBehavior=replace`, { method: 'PUT', body: content, headers: { 'content-type': mime } });
  return { saved: true, path: path.startsWith('/') ? path : `/${path}`, id: r.body.id, webUrl: r.body.webUrl, size: r.body.size ?? content.length };
}
