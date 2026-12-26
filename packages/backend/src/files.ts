/** Files produced by workflows (documents, exports). Stored in Postgres for now; object storage later. */
import { createHmac } from 'node:crypto';
import { q } from './db.js';
import { newId } from './crypto.js';
import { config } from './config.js';

export interface StoredFile { id: string; name: string; mime: string; size: number; createdAt: string }
export async function saveFile(ws: string, runId: string | null, name: string, mime: string, data: Buffer): Promise<StoredFile> {
  const id = newId('file');
  await q(`insert into files (id, workspace_id, run_id, name, mime, size, data) values ($1,$2,$3,$4,$5,$6,$7)`, [id, ws, runId, name, mime, data.length, data]);
  return { id, name, mime, size: data.length, createdAt: new Date().toISOString() };
}
export async function getFile(ws: string | null, id: string): Promise<(StoredFile & { data: Buffer }) | null> {
  const r = (await q(`select * from files where id=$1 and ($2::text is null or workspace_id=$2)`, [id, ws])).rows[0];
  return r ? { id: r.id, name: r.name, mime: r.mime, size: r.size, createdAt: r.created_at.toISOString(), data: r.data } : null;
}
/** A shareable link that works without signing in (HMAC of the file id). */
export const fileSignature = (id: string) => createHmac('sha256', config.secretKey).update(`file:${id}`).digest('base64url').slice(0, 32);
export const publicFileUrl = (id: string) => `${config.publicUrl}/files/public/${id}/${fileSignature(id)}`;
