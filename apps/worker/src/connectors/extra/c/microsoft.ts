/** Microsoft extras through Graph: SharePoint lists (add, find), Microsoft To Do (create task), Microsoft Forms (new responses via its Excel file). */
import { StepError } from '../../../errors.js';
import { call, type CallOpts, type ConnCtx } from '../../http.js';
import { GRAPH, drivePath } from '../../microsoft.js';
import { bookmark, clampInt, dateOf, jsonObject } from './shared.js';

const errorText = (b: any) => b?.error?.message;
const g = <T = any>(ctx: ConnCtx, path: string, o: CallOpts = {}) => call<T>(ctx, path.startsWith('http') ? path : GRAPH + path, { errorText, ...o });

// ---------------------------------------------------------------- SharePoint lists

/** "https://yourco.sharepoint.com/sites/Sales/Lists/Leads/AllItems.aspx" -> Graph site address "/sites/yourco.sharepoint.com:/sites/Sales". */
export function siteAddress(link: string): string {
  let u: URL;
  try { u = new URL((link || '').trim()); } catch { throw new StepError('Paste the SharePoint site’s link, like https://yourco.sharepoint.com/sites/Sales.'); }
  if (!/\.sharepoint\.(com|us|de|cn)$/i.test(u.hostname)) throw new StepError('That is not a SharePoint link. It should look like https://yourco.sharepoint.com/sites/Sales.');
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const i = parts.findIndex(p => /^(sites|teams)$/i.test(p));
  if (i < 0 || !parts[i + 1]) return `/sites/${u.hostname}`; // the root site
  return `/sites/${u.hostname}:/${parts[i]}/${encodeURIComponent(parts[i + 1])}`;
}

async function listOf(ctx: ConnCtx, site: string, list: string): Promise<{ siteId: string; listId: string; listName: string; webUrl: string }> {
  const name = (list || '').trim();
  if (!name) throw new StepError('Name the SharePoint list.');
  const s = (await g(ctx, `${siteAddress(site)}?$select=id,displayName,webUrl`, { mapError: st => (st === 404 ? 'Could not find that SharePoint site. Check the link, and that the connected account can open the site.' : undefined) })).body;
  const l = await g(ctx, `/sites/${s.id}/lists/${encodeURIComponent(name)}?$select=id,displayName,webUrl`, { okStatuses: [404] });
  if (l.status === 404) {
    const all = (await g(ctx, `/sites/${s.id}/lists?$select=displayName&$top=100`)).body.value ?? [];
    throw new StepError(`The site “${s.displayName}” has no list called “${name}”. Lists: ${all.map((x: any) => x.displayName).slice(0, 15).join(', ') || 'none'}.`);
  }
  return { siteId: s.id, listId: l.body.id, listName: l.body.displayName, webUrl: l.body.webUrl };
}

export async function sharepointAdd(ctx: ConnCtx, c: Record<string, string>) {
  const fields = jsonObject(c.fields, 'Columns');
  if (!Object.keys(fields).length) throw new StepError('Give at least one column, like {"Title": "New lead"}.');
  const L = await listOf(ctx, c.site, c.list);
  const r = await g(ctx, `/sites/${L.siteId}/lists/${L.listId}/items`, { method: 'POST', json: { fields },
    mapError: (st, b) => (st === 400 ? `SharePoint did not accept the columns. Check the column names in “${L.listName}”. ${errorText(b) ?? ''}`.trim() : undefined) });
  return { itemId: r.body.id, list: L.listName, url: r.body.webUrl ?? L.webUrl, fields: r.body.fields ?? fields };
}

export async function sharepointFind(ctx: ConnCtx, c: Record<string, string>) {
  const L = await listOf(ctx, c.site, c.list);
  const max = clampInt(c.max, 20, 200);
  const field = (c.field || '').trim(), value = String(c.value ?? '');
  if (field && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) throw new StepError(`“${field}” is not a column’s internal name. Use names like Title or Email (no spaces).`);
  const q = new URLSearchParams({ $expand: 'fields', $top: String(max) });
  if (field) q.set('$filter', `fields/${field} eq '${value.replace(/'/g, "''")}'`);
  const r = await g(ctx, `/sites/${L.siteId}/lists/${L.listId}/items?${q}`, {
    // Lets filters work on columns that are not indexed (fine for lists under 5,000 items).
    headers: { Prefer: 'HonorNonIndexedQueriesWarningMayFailRandomly' },
    mapError: (st, b) => (st === 400 ? `SharePoint could not filter on “${field}”. Use the column’s internal name. ${errorText(b) ?? ''}`.trim() : undefined),
  });
  const items = (r.body.value ?? []).map((x: any) => {
    const { '@odata.etag': _e, ...f } = x.fields ?? {};
    return { id: x.id, url: x.webUrl, ...f };
  });
  return { items, count: items.length, found: items.length > 0, list: L.listName };
}

// ---------------------------------------------------------------- To Do

export async function todoCreate(ctx: ConnCtx, c: Record<string, string>) {
  const title = (c.title || '').trim();
  if (!title) throw new StepError('Give the task a title.');
  const lists: any[] = (await g(ctx, '/me/todo/lists?$top=100')).body.value ?? [];
  const want = (c.list || '').trim();
  const list = want
    ? lists.find(l => String(l.displayName).toLowerCase() === want.toLowerCase()) ?? (/^tasks$/i.test(want) ? lists.find(l => l.wellknownListName === 'defaultList') : undefined)
    : lists.find(l => l.wellknownListName === 'defaultList') ?? lists[0];
  if (!list) throw new StepError(`No To Do list called “${want}”. Lists: ${lists.map(l => l.displayName).join(', ') || 'none'}.`);
  const due = dateOf(c.due, 'Due date');
  const importance = ({ high: 'high', low: 'low' } as Record<string, string>)[(c.importance || '').toLowerCase()] ?? 'normal';
  const body: any = { title, importance };
  if (c.notes?.trim()) body.body = { content: c.notes, contentType: 'text' };
  if (due) body.dueDateTime = { dateTime: `${due}T00:00:00`, timeZone: ctx.timezone || 'UTC' };
  const r = await g(ctx, `/me/todo/lists/${encodeURIComponent(list.id)}/tasks`, { method: 'POST', json: body });
  return { taskId: r.body.id, title, list: list.displayName, due: due ?? null, importance, status: r.body.status ?? 'notStarted' };
}

// ---------------------------------------------------------------- Microsoft Forms (through its Excel file)

/** Excel stores dates as days since 1899-12-30. */
const excelDate = (v: unknown): number | null => (typeof v === 'number' && v > 30000 && v < 80000 ? Math.round((v - 25569) * 86_400_000) : null);

export async function msformsResponses(ctx: ConnCtx, c: Record<string, string>) {
  if (!(c.workbook || '').trim()) throw new StepError('Pick the Excel file of the form (Responses › Open results in Excel).');
  const wb = `${drivePath(c.workbook)}/workbook`;
  const notFound = (st: number) => (st === 404 ? `Could not find “${c.workbook}” in OneDrive. In Microsoft Forms open Responses › Open results in Excel, then pick that file.` : undefined);
  let table = (c.table || '').trim();
  if (!table) {
    const t = (await g(ctx, `${wb}/tables?$select=name`, { mapError: notFound })).body.value ?? [];
    if (!t.length) throw new StepError(`“${c.workbook}” has no table. Use the Excel file that Microsoft Forms made (Responses › Open results in Excel).`);
    table = t[0].name;
  }
  const max = clampInt(c.max, 50, 500);
  const headers: string[] = (await g(ctx, `${wb}/tables/${encodeURIComponent(table)}/headerRowRange?$select=values`, {
    mapError: st => (st === 404 ? `“${c.workbook}” has no table called “${table}”.` : undefined) })).body.values?.[0] ?? [];
  const mark = await bookmark(ctx.ws, `msforms:${c.workbook}:${table}`);
  const rows: unknown[][] = [];
  for (let skip = 0; skip < 100_000; skip += 500) {
    const r = await g(ctx, `${wb}/tables/${encodeURIComponent(table)}/rows?$top=500&$skip=${skip}`);
    for (const row of r.body.value ?? []) rows.push(row.values?.[0] ?? []);
    if ((r.body.value ?? []).length < 500) break;
  }
  const done = headers.findIndex(h => /completion time/i.test(String(h)));
  let start: number;
  if (!mark.live) start = Math.max(rows.length - max, 0); // test runs: the latest answers
  else if (mark.value != null) start = Math.min(Number(mark.value) || 0, rows.length);
  else { // first live run: answers from the last 24 hours
    const cutoff = Date.now() - 86_400_000;
    start = done < 0 ? rows.length : rows.findIndex(r => (excelDate(r[done]) ?? 0) >= cutoff);
    if (start < 0) start = rows.length;
  }
  const picked = rows.slice(start, start + max);
  await mark.save(String(start + picked.length));
  const responses = picked.map(r => {
    const o: Record<string, unknown> = {};
    headers.forEach((h, i) => { const d = /time|date/i.test(String(h)) ? excelDate(r[i]) : null; o[String(h)] = d ? new Date(d).toISOString() : r[i] ?? ''; });
    return o;
  });
  return { responses, count: responses.length, more: mark.live && start + picked.length < rows.length, workbook: c.workbook, table };
}
