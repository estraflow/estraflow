/** "Create a document": turn the step's content into a stored file with a shareable link. */
import type { StepResult } from '../executors.js';
import { StepError } from '../errors.js';
import { deps } from './deps.js';

export const DOC_FORMATS: Record<string, { mime: string; ext: string }> = {
  HTML: { mime: 'text/html; charset=utf-8', ext: 'html' },
  Markdown: { mime: 'text/markdown; charset=utf-8', ext: 'md' },
  Text: { mime: 'text/plain; charset=utf-8', ext: 'txt' },
  CSV: { mime: 'text/csv; charset=utf-8', ext: 'csv' },
};
export const DOC_MAX_BYTES = 10 * 1024 * 1024;
const esc = (s: string) => s.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));

/** A safe file name with the format's extension. */
export function docFileName(raw: string | undefined, ext: string): string {
  let name = (raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/:*?"<>|]+/g, '-').replace(/^[.\s-]+/, '').trim().slice(0, 120);
  if (!name) name = 'document';
  if (!new RegExp(`\\.${ext}$`, 'i').test(name)) name = `${name.replace(/\.[a-z0-9]{1,5}$/i, '')}.${ext}`;
  return name;
}

/** Wrap an HTML fragment in a minimal, readable page. Full documents are kept as they are. */
export function htmlDocument(content: string, title: string): string {
  if (/<html[\s>]/i.test(content)) return content;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; line-height: 1.6; color: #1d2433; max-width: 760px; margin: 40px auto; padding: 0 20px; }
  h1, h2, h3 { line-height: 1.25; } table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #d8dce6; padding: 6px 10px; text-align: left; }
  th { background: #f4f5f8; } pre, code { background: #f4f5f8; border-radius: 4px; } pre { padding: 12px; overflow-x: auto; } a { color: #5b4bdb; }
</style>
</head>
<body>
${content}
</body>
</html>
`;
}

export async function docBuild(ws: string, runId: string | null, c: Record<string, string>): Promise<StepResult> {
  const format = DOC_FORMATS[c.format] ? c.format : 'HTML';
  const { mime, ext } = DOC_FORMATS[format];
  const content = c.content ?? '';
  if (!content.trim()) throw new StepError('“Content” is empty, so there is nothing to put in the document.');
  const name = docFileName(c.filename, ext);
  const body = format === 'HTML' ? htmlDocument(content, name.replace(/\.[^.]+$/, '')) : content;
  const buf = Buffer.from(body, 'utf8');
  if (buf.length > DOC_MAX_BYTES) throw new StepError(`The document is too big (${Math.round(buf.length / 1024 / 1024)} MB). The limit is 10 MB.`);
  const f = await deps.saveFile(ws, runId, name, mime, buf);
  return { output: { fileId: f.id, name: f.name, size: f.size, format, url: deps.publicFileUrl(f.id) } };
}
