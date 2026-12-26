/** Google: Sheets (read, append), Gmail (send), Calendar (events). Fetch-based; scopes spreadsheets, drive.file, gmail.send, calendar.readonly. */
import { StepError } from '../errors.js';
import { call, headerSafe, paginate, splitList, type ConnCtx } from './http.js';
import { dayRange, hhmm } from './time.js';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CAL = 'https://www.googleapis.com/calendar/v3';

const errorText = (b: any) => b?.error?.message || b?.error_description || (typeof b?.error === 'string' ? b.error : undefined);

/** Spreadsheet id from a link (any sheet the user can open), an id, or a name (name search only finds files EstraFlow created). */
export async function resolveSpreadsheet(ctx: ConnCtx, ref: string): Promise<{ id: string; name: string }> {
  const v = (ref || '').trim();
  if (!v) throw new StepError('Choose a spreadsheet.');
  const fromUrl = v.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (fromUrl) return { id: fromUrl[1], name: v };
  if (/^[a-zA-Z0-9_-]{30,}$/.test(v)) return { id: v, name: v };
  const esc = v.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const files = await paginate<{ id: string; name: string }>(async cursor => {
    const r = await call(ctx, DRIVE, { errorText, query: {
      q: `name = '${esc}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`,
      fields: 'nextPageToken, files(id, name, modifiedTime)', orderBy: 'modifiedTime desc', pageSize: 10, pageToken: cursor,
      supportsAllDrives: true, includeItemsFromAllDrives: true,
    } });
    return { items: r.body.files ?? [], next: r.body.nextPageToken };
  }, 3);
  if (!files.length) {
    throw new StepError(`Couldn’t find a sheet called “${v}”. Paste the sheet’s link instead: in Google Sheets click Share, then Copy link.`);
  }
  return files[0]; // most recently modified
}

/** Turns a 2-D value grid into objects using the first row as headers. */
export function rowsToObjects(values: unknown[][]): Record<string, unknown>[] {
  if (!values?.length) return [];
  const headers = values[0].map((h, i) => String(h ?? '').trim() || `Column ${i + 1}`);
  return values.slice(1).filter(r => r.some(c => c !== '' && c != null)).map(r => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));
}

export async function sheetsRead(ctx: ConnCtx, c: Record<string, string>) {
  const s = await resolveSpreadsheet(ctx, c.spreadsheet);
  const range = (c.range || '').trim() || 'A1:ZZ';
  const r = await call(ctx, `${SHEETS}/${encodeURIComponent(s.id)}/values/${encodeURIComponent(range)}`, {
    errorText, query: { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING', majorDimension: 'ROWS' },
    mapError: (st, b) => st === 400 && /Unable to parse range/i.test(errorText(b) ?? '') ? `The sheet or range “${range}” does not exist in “${s.name}”. Use a tab name like “Sheet1” or a range like “Sheet1!A1:D50”.` : undefined,
  });
  const rows = rowsToObjects(r.body.values ?? []);
  return { rows, count: rows.length, source: s.name, spreadsheetId: s.id, range: r.body.range ?? range };
}

export async function sheetsAppend(ctx: ConnCtx, c: Record<string, string>) {
  const s = await resolveSpreadsheet(ctx, c.spreadsheet);
  const row = splitCsv(c.values);
  if (!row.length) throw new StepError('Give at least one value to add.');
  const range = (c.range || '').trim() || 'A1';
  const r = await call(ctx, `${SHEETS}/${encodeURIComponent(s.id)}/values/${encodeURIComponent(range)}:append`, {
    method: 'POST', errorText, query: { valueInputOption: 'USER_ENTERED', insertDataOption: 'INSERT_ROWS' },
    json: { majorDimension: 'ROWS', values: [row] },
  });
  return { appended: r.body.updates?.updatedRows ?? 1, target: s.name, spreadsheetId: s.id, updatedRange: r.body.updates?.updatedRange, row };
}

/** "a, b, \"c, d\"" -> ["a", "b", "c, d"] */
export function splitCsv(s: string): string[] {
  const out: string[] = []; let cur = '', q = false;
  for (const ch of String(s ?? '')) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim() || out.length) out.push(cur.trim());
  return out;
}

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** RFC 2047 encoded-word for non-ASCII header values. */
const encodeHeader = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v).toString('base64')}?=`);

/** An RFC 2822 message with a UTF-8 text body (base64), ready for Gmail's raw field. */
export function buildRfc2822(p: { to: string[]; subject: string; body: string; cc?: string[]; replyTo?: string }): string {
  const lines = [
    `To: ${p.to.map(x => headerSafe('To', x)).join(', ')}`,
    ...(p.cc?.length ? [`Cc: ${p.cc.map(x => headerSafe('Cc', x)).join(', ')}`] : []),
    ...(p.replyTo ? [`Reply-To: ${headerSafe('Reply-To', p.replyTo)}`] : []),
    `Subject: ${encodeHeader(headerSafe('Subject', p.subject))}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    (Buffer.from(p.body ?? '', 'utf8').toString('base64').match(/.{1,76}/g) ?? ['']).join('\r\n'),
  ];
  return lines.join('\r\n');
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
export function emails(label: string, s: string): string[] {
  const list = splitList(s);
  if (!list.length) throw new StepError(`“${label}” needs at least one email address.`);
  for (const e of list) { const addr = e.match(/<([^>]+)>/)?.[1] ?? e; if (!EMAIL.test(addr)) throw new StepError(`“${e}” is not an email address.`); }
  return list;
}

export async function gmailSend(ctx: ConnCtx, c: Record<string, string>) {
  const to = emails('To', c.to);
  const raw = b64url(buildRfc2822({ to, subject: c.subject ?? '', body: c.body ?? '', cc: c.cc ? emails('Cc', c.cc) : undefined }));
  const r = await call(ctx, `${GMAIL}/messages/send`, { method: 'POST', errorText, json: { raw } });
  return { sent: true, messageId: r.body.id, threadId: r.body.threadId, to: to.join(', '), subject: c.subject, from: ctx.account };
}

async function resolveCalendar(ctx: ConnCtx, name: string): Promise<{ id: string; label: string; note?: string }> {
  const v = (name || '').trim();
  if (!v || /^primary$/i.test(v) || v.toLowerCase() === ctx.account.toLowerCase()) return { id: 'primary', label: 'primary' };
  const list = await paginate<{ id: string; summary: string; summaryOverride?: string; primary?: boolean }>(async cursor => {
    const r = await call(ctx, `${CAL}/users/me/calendarList`, { errorText, query: { pageToken: cursor, maxResults: 250, minAccessRole: 'reader' } });
    return { items: r.body.items ?? [], next: r.body.nextPageToken };
  }, 5);
  const hit = list.find(x => (x.summaryOverride || x.summary || '').toLowerCase() === v.toLowerCase() || x.id === v);
  if (hit) return { id: hit.id, label: hit.summaryOverride || hit.summary };
  return { id: 'primary', label: 'primary', note: `No calendar called “${v}”, so the main calendar was used.` };
}

export async function calendarEvents(ctx: ConnCtx, c: Record<string, string>) {
  const cal = await resolveCalendar(ctx, c.calendar);
  const { start, end, tz } = dayRange(c.day, ctx.timezone);
  const items = await paginate<any>(async cursor => {
    const r = await call(ctx, `${CAL}/calendars/${encodeURIComponent(cal.id)}/events`, { errorText, query: {
      timeMin: start.toISOString(), timeMax: end.toISOString(), singleEvents: true, orderBy: 'startTime', maxResults: 250, timeZone: tz, pageToken: cursor,
    } });
    return { items: r.body.items ?? [], next: r.body.nextPageToken };
  }, 5);
  const events = items.filter(e => e.status !== 'cancelled').map(e => {
    const s = e.start?.dateTime ?? e.start?.date, en = e.end?.dateTime ?? e.end?.date;
    return {
      title: e.summary ?? '(no title)', time: e.start?.dateTime ? hhmm(s, tz) : 'All day', start: s, end: en,
      attendees: (e.attendees ?? []).filter((a: any) => !a.self).map((a: any) => a.displayName ? `${a.displayName} <${a.email}>` : a.email),
      location: e.location ?? '', meetLink: e.hangoutLink ?? e.conferenceData?.entryPoints?.find((x: any) => x.entryPointType === 'video')?.uri ?? '',
      link: e.htmlLink ?? '', description: (e.description ?? '').slice(0, 2000),
    };
  });
  return { events, count: events.length, day: c.day || 'Today', timezone: tz, calendar: cal.label, ...(cal.note ? { note: cal.note } : {}) };
}
