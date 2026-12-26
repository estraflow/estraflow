/** Notion: create a page in a database found by its title. */
import { StepError } from '../errors.js';
import { call, paginate, type ConnCtx, type CallOpts } from './http.js';

const API = 'https://api.notion.com/v1';
const VERSION = '2022-06-28';
const n = (ctx: ConnCtx, path: string, o: CallOpts = {}) => call(ctx, API + path, { ...o, headers: { 'Notion-Version': VERSION, ...(o.headers ?? {}) }, errorText: b => b?.message });

const plain = (rich: any[] | undefined) => (rich ?? []).map(t => t.plain_text ?? '').join('');

export async function findDatabase(ctx: ConnCtx, title: string): Promise<{ id: string; title: string; titleProp: string; url?: string }> {
  const want = (title || '').trim();
  if (!want) throw new StepError('Choose a Notion database.');
  const idLike = want.replace(/-/g, '').match(/([0-9a-f]{32})(?:\?|$)/i)?.[1];
  const results = idLike ? [(await n(ctx, `/databases/${idLike}`)).body] : await paginate<any>(async cursor => {
    const r = await n(ctx, '/search', { method: 'POST', json: { query: want, filter: { property: 'object', value: 'database' }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) } });
    return { items: r.body.results ?? [], next: r.body.has_more ? r.body.next_cursor : undefined };
  }, 5);
  const db = idLike ? results[0] : results.find(d => plain(d.title).trim().toLowerCase() === want.toLowerCase());
  if (!db) throw new StepError(`No Notion database called “${want}” is shared with EstraFlow. In Notion, open the database, click ••• › Connections, and add EstraFlow.`);
  const titleProp = Object.entries<any>(db.properties ?? {}).find(([, p]) => p.type === 'title')?.[0] ?? 'Name';
  return { id: db.id, title: plain(db.title) || want, titleProp, url: db.url };
}

/** Paragraph blocks, one per blank-line-separated chunk; Notion allows 2,000 characters per text item and 100 blocks per request. */
export function paragraphs(text: string): any[] {
  const chunks = String(text ?? '').split(/\n{2,}/).map(s => s.trim()).filter(Boolean);
  const blocks: any[] = [];
  for (const ch of chunks) for (let i = 0; i < ch.length; i += 2000) {
    blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: ch.slice(i, i + 2000) } }] } });
  }
  return blocks.slice(0, 100);
}

export async function notionCreate(ctx: ConnCtx, c: Record<string, string>) {
  const db = await findDatabase(ctx, c.database);
  const title = (c.title || '').trim();
  if (!title) throw new StepError('Give the page a title.');
  const r = await n(ctx, '/pages', { method: 'POST', json: {
    parent: { database_id: db.id },
    properties: { [db.titleProp]: { title: [{ type: 'text', text: { content: title.slice(0, 2000) } }] } },
    children: paragraphs(c.content),
  } });
  return { pageId: r.body.id, url: r.body.url, title, database: db.title };
}
