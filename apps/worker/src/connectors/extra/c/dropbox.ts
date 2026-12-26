/** Dropbox API v2: save a file (text or from a link), get a share link, and read new files in a folder (for the trigger). */
import { StepError } from '../../../errors.js';
import { call, type CallOpts, type ConnCtx } from '../../http.js';

const API = 'https://api.dropboxapi.com/2', CONTENT = 'https://content.dropboxapi.com/2';
const errorText = (b: any) => b?.error_summary || b?.error_description || (typeof b === 'string' ? b : undefined);
const mapError = (st: number, b: any) => {
  const s = String(b?.error_summary ?? '');
  if (st === 409 && /not_found/.test(s)) return 'Dropbox could not find that file or folder. Check the path, like /Invoices/report.pdf.';
  if (st === 409 && /insufficient_space/.test(s)) return 'The Dropbox account is full.';
  if (st === 409 && /malformed_path|disallowed_name/.test(s)) return 'That file or folder name is not allowed in Dropbox.';
  return undefined;
};
export const dbx = <T = any>(ctx: ConnCtx, path: string, json: unknown, o: CallOpts = {}) => call<T>(ctx, API + path, { method: 'POST', json, errorText, mapError, ...o });

/** "/Reports/" + "a.txt" -> "/Reports/a.txt"; "" -> "" (the root, for list_folder). */
export function dbxPath(...parts: string[]): string {
  const p = parts.join('/').split('/').map(x => x.trim()).filter(Boolean).join('/');
  return p ? `/${p}` : '';
}
/** The Dropbox-API-Arg header must be ASCII: other characters are escaped as \uXXXX. */
export const asciiJson = (o: unknown) => JSON.stringify(o).replace(/[\u007f-￿]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
const fileOut = (m: any) => ({ name: m.name, path: m.path_display, id: m.id, size: m.size ?? null, modifiedAt: m.server_modified ?? null });

export async function dropboxSave(ctx: ConnCtx, c: Record<string, string>) {
  const filename = (c.filename || '').trim();
  if (!filename) throw new StepError('Give the file a name, like notes.txt.');
  const path = dbxPath(c.folder || '/', filename);
  const url = (c.url || '').trim();
  if (url) {
    if (!/^https?:\/\//i.test(url)) throw new StepError('The link must start with https://.');
    let r = (await dbx(ctx, '/files/save_url', { path, url })).body;
    const job = r.async_job_id as string | undefined;
    for (let i = 0; job && (r['.tag'] === 'async_job_id' || r['.tag'] === 'in_progress'); i++) {
      if (i >= 25) throw new Error('Dropbox is still copying the file. The step will try again.'); // retried
      await new Promise(res => setTimeout(res, 1000));
      r = (await dbx(ctx, '/files/save_url/check_job_status', { async_job_id: job })).body;
    }
    if (r['.tag'] === 'failed') throw new StepError(`Dropbox could not copy the file from that link (${r.failed?.['.tag'] ?? 'failed'}).`);
    return { saved: true, from: 'link', ...fileOut(r) };
  }
  const content = c.content ?? '';
  if (!content) throw new StepError('Write the text to save, or give a link to a file.');
  const r = await call(ctx, `${CONTENT}/files/upload`, { method: 'POST', errorText, mapError, body: Buffer.from(content, 'utf8'),
    headers: { 'content-type': 'application/octet-stream', 'dropbox-api-arg': asciiJson({ path, mode: 'add', autorename: true, mute: false }) } });
  return { saved: true, from: 'text', ...fileOut(r.body) };
}

export async function dropboxLink(ctx: ConnCtx, c: Record<string, string>) {
  const path = dbxPath(c.path || '');
  if (!path) throw new StepError('Give the file or folder path, like /Contracts/signed.pdf.');
  const r = await dbx(ctx, '/sharing/create_shared_link_with_settings', { path }, { okStatuses: [409] });
  if (r.status !== 409) return { url: r.body.url, path: r.body.path_display ?? path, created: true };
  if (!/shared_link_already_exists/.test(String(r.body?.error_summary ?? ''))) {
    throw new StepError(mapError(409, r.body) ?? `Dropbox could not share that: ${errorText(r.body) ?? 'unknown reason'}.`);
  }
  const known = r.body?.error?.shared_link_already_exists?.metadata?.url;
  if (known) return { url: known, path, created: false };
  const l = await dbx(ctx, '/sharing/list_shared_links', { path, direct_only: true });
  const url = l.body.links?.[0]?.url;
  if (!url) throw new StepError('Dropbox says a link exists but did not return it. Try again in a minute.');
  return { url, path, created: false };
}

/**
 * New files in a folder since `cursor` (for the "New file in folder" trigger). Without a cursor it lists the folder and
 * counts files changed in the last `recentMs` as new. Returns the next cursor to save.
 */
export async function dropboxNewFiles(ctx: ConnCtx, folder: string, cursor: string | null, recentMs = 10 * 60_000): Promise<{ files: ReturnType<typeof fileOut>[]; cursor: string }> {
  const entries: any[] = [];
  let r: any;
  if (cursor) {
    const c = await dbx(ctx, '/files/list_folder/continue', { cursor }, { okStatuses: [409] });
    if (c.status === 409) return dropboxNewFiles(ctx, folder, null, recentMs); // the cursor was reset: start again
    r = c.body;
  } else r = (await dbx(ctx, '/files/list_folder', { path: dbxPath(folder || ''), recursive: true, include_deleted: false })).body;
  entries.push(...(r.entries ?? []));
  for (let i = 0; r.has_more && i < 20; i++) { r = (await dbx(ctx, '/files/list_folder/continue', { cursor: r.cursor })).body; entries.push(...(r.entries ?? [])); }
  const since = Date.now() - recentMs;
  const files = entries.filter(e => e['.tag'] === 'file' && (cursor || Date.parse(e.server_modified ?? '') >= since)).map(fileOut);
  return { files, cursor: r.cursor };
}
