/** Google extras: Forms (new responses), Docs (create from a template), Contacts (create, find). */
import { StepError } from '../../../errors.js';
import { call, type ConnCtx } from '../../http.js';
import { splitName } from '../../hubspot.js';
import { bookmark, clampInt, keyValues, needEmail } from './shared.js';

const FORMS = 'https://forms.googleapis.com/v1/forms';
const DOCS = 'https://docs.googleapis.com/v1/documents';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const PEOPLE = 'https://people.googleapis.com/v1';
const errorText = (b: any) => b?.error?.message || (typeof b?.error === 'string' ? b.error : undefined);

// ---------------------------------------------------------------- Forms

/** Form id from the edit link (…/forms/d/<id>/edit) or a bare id. The public link (/forms/d/e/…) is a different id. */
export function formId(ref: string): string {
  const v = (ref || '').trim();
  if (/\/forms\/d\/e\//.test(v) || /forms\.gle\//.test(v)) throw new StepError('That is the link people use to fill in the form. Open the form in Google Forms (the edit page) and copy that link instead.');
  const m = v.match(/\/forms\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(v)) return v;
  throw new StepError('Paste the Google Form’s link from the edit page (it contains /forms/d/…/edit).');
}

/** Answers keyed by question title. Checkbox answers are joined with ", "; file uploads become file names. */
export function formAnswers(resp: any, titles: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [qid, a] of Object.entries<any>(resp.answers ?? {})) {
    const key = titles[qid] ?? qid;
    const text = (a.textAnswers?.answers ?? []).map((x: any) => x.value).filter((x: any) => x != null);
    const files = (a.fileUploadAnswers?.answers ?? []).map((x: any) => x.fileName ? `${x.fileName} (https://drive.google.com/open?id=${x.fileId})` : x.fileId);
    out[key] = [...text, ...files].join(', ');
  }
  return out;
}

export async function gformsResponses(ctx: ConnCtx, c: Record<string, string>) {
  const id = formId(c.form);
  const max = clampInt(c.max, 50, 500);
  const notFound = (s: number) => (s === 404 ? 'Google could not find that form. Check the link, and that the connected Google account can edit the form.' : undefined);
  const form = (await call(ctx, `${FORMS}/${encodeURIComponent(id)}`, { errorText, mapError: notFound })).body;
  const titles: Record<string, string> = {};
  for (const it of form.items ?? []) {
    if (it.questionItem?.question?.questionId) titles[it.questionItem.question.questionId] = it.title || it.questionItem.question.questionId;
    for (const q of it.questionGroupItem?.questions ?? []) if (q.questionId) titles[q.questionId] = `${it.title ?? ''} – ${q.rowQuestion?.title ?? q.questionId}`.trim();
  }
  const mark = await bookmark(ctx.ws, `gforms:${id}`);
  // First live run: answers from the last 24 hours. Later runs: everything after the bookmark. Test runs: the latest answers.
  const since = mark.live ? (mark.value ?? new Date(Date.now() - 86_400_000).toISOString()) : null;
  const all: any[] = [];
  let page: string | undefined;
  for (let i = 0; i < 10; i++) {
    const r = await call(ctx, `${FORMS}/${encodeURIComponent(id)}/responses`, { errorText, mapError: notFound, query: { filter: since ? `timestamp > ${since}` : undefined, pageToken: page } });
    all.push(...(r.body.responses ?? []));
    page = r.body.nextPageToken; if (!page) break;
  }
  const time = (x: any) => String(x.lastSubmittedTime ?? x.createTime ?? '');
  all.sort((a, b) => time(a).localeCompare(time(b)));
  const picked = since ? all.slice(0, max) : all.slice(-max);
  if (picked.length) await mark.save(time(picked[picked.length - 1]));
  const responses = picked.map(x => ({ responseId: x.responseId, submittedAt: time(x), email: x.respondentEmail ?? '', answers: formAnswers(x, titles) }));
  return { responses, count: responses.length, more: since ? all.length > picked.length : false, formTitle: form.info?.title ?? form.info?.documentTitle ?? '', formId: id, since };
}

// ---------------------------------------------------------------- Docs

export function docId(ref: string): string {
  const v = (ref || '').trim();
  const m = v.match(/\/document\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{25,}$/.test(v)) return v;
  throw new StepError('Paste the template’s link: in Google Docs click Share › Copy link.');
}

/**
 * Text and basic formatting of a document, as requests that rebuild it in an empty document
 * (paragraph styles such as headings and lists are not copied; bold, italic, underline and links are).
 */
export function rebuildRequests(doc: any): any[] {
  const runs: { text: string; style: any }[] = [];
  const paras: { start: number; end: number; named?: string }[] = [];
  let text = '';
  const para = (p: any) => {
    const start = text.length;
    for (const el of p.elements ?? []) { const t = el.textRun?.content; if (t) { runs.push({ text: t, style: el.textRun.textStyle ?? {} }); text += t; } }
    if (!text.endsWith('\n')) text += '\n';
    paras.push({ start, end: text.length, named: p.paragraphStyle?.namedStyleType });
  };
  const walk = (content: any[]) => {
    for (const se of content ?? []) {
      if (se.paragraph) para(se.paragraph);
      else if (se.table) for (const row of se.table.tableRows ?? []) for (const cell of row.tableCells ?? []) walk(cell.content);
    }
  };
  walk(doc.body?.content ?? doc.tabs?.[0]?.documentTab?.body?.content ?? []);
  if (text.endsWith('\n')) text = text.slice(0, -1); // a new document already ends with a newline
  if (!text) return [];
  const reqs: any[] = [{ insertText: { location: { index: 1 }, text } }];
  for (const p of paras) {
    const end = Math.min(p.end, text.length + 1);
    if (p.named && p.named !== 'NORMAL_TEXT' && end > p.start) reqs.push({ updateParagraphStyle: { range: { startIndex: p.start + 1, endIndex: end + 1 }, paragraphStyle: { namedStyleType: p.named }, fields: 'namedStyleType' } });
  }
  let at = 0;
  for (const r of runs) {
    const s = r.style, fields: string[] = [], style: any = {};
    if (s.bold) { style.bold = true; fields.push('bold'); }
    if (s.italic) { style.italic = true; fields.push('italic'); }
    if (s.underline) { style.underline = true; fields.push('underline'); }
    if (s.link?.url) { style.link = { url: s.link.url }; fields.push('link'); }
    const len = Math.min(r.text.length, text.length - at);
    if (fields.length && len > 0) reqs.push({ updateTextStyle: { range: { startIndex: at + 1, endIndex: at + 1 + len }, textStyle: style, fields: fields.join(',') } });
    at += r.text.length;
  }
  return reqs;
}

export async function gdocsTemplate(ctx: ConnCtx, c: Record<string, string>) {
  const tpl = docId(c.template);
  const title = (c.title || '').trim() || 'New document';
  const values = keyValues(c.values);
  // 1. A true copy keeps all formatting. Google allows it for templates EstraFlow may open (drive.file).
  const copy = await call(ctx, `${DRIVE}/${encodeURIComponent(tpl)}/copy`, { method: 'POST', errorText, okStatuses: [403, 404], query: { supportsAllDrives: true, fields: 'id,name,webViewLink' }, json: { name: title } });
  let id: string, formatting: 'all' | 'basic';
  if (copy.status < 300 && copy.body?.id) { id = copy.body.id; formatting = 'all'; }
  else {
    // 2. Otherwise read the template (Docs permission) and rebuild its text in a new document.
    const doc = (await call(ctx, `${DOCS}/${encodeURIComponent(tpl)}`, { errorText,
      mapError: s => (s === 404 || s === 403 ? 'Google could not open the template. Check the link, and that the connected Google account can open the document.' : undefined) })).body;
    id = (await call(ctx, DOCS, { method: 'POST', errorText, json: { title } })).body.documentId;
    const reqs = rebuildRequests(doc);
    if (reqs.length) await call(ctx, `${DOCS}/${encodeURIComponent(id)}:batchUpdate`, { method: 'POST', errorText, json: { requests: reqs } });
    formatting = 'basic';
  }
  let replaced = 0;
  const keys = Object.keys(values);
  if (keys.length) {
    const r = await call(ctx, `${DOCS}/${encodeURIComponent(id)}:batchUpdate`, { method: 'POST', errorText, json: {
      requests: keys.map(k => ({ replaceAllText: { containsText: { text: `{{${k}}}`, matchCase: true }, replaceText: values[k] } })),
    } });
    replaced = (r.body.replies ?? []).reduce((n: number, x: any) => n + (x.replaceAllText?.occurrencesChanged ?? 0), 0);
  }
  return { documentId: id, url: `https://docs.google.com/document/d/${id}/edit`, title, replaced, placeholders: keys, formatting };
}

// ---------------------------------------------------------------- Contacts

const FIELDS = 'names,emailAddresses,phoneNumbers,organizations';
const contactOut = (p: any) => {
  const id = String(p.resourceName ?? '').replace(/^people\//, '');
  return {
    resourceName: p.resourceName, name: p.names?.[0]?.displayName ?? [p.names?.[0]?.givenName, p.names?.[0]?.familyName].filter(Boolean).join(' '),
    email: p.emailAddresses?.[0]?.value ?? '', phone: p.phoneNumbers?.[0]?.value ?? '', company: p.organizations?.[0]?.name ?? '',
    link: id ? `https://contacts.google.com/person/${id}` : '',
  };
};

export async function gcontactsCreate(ctx: ConnCtx, c: Record<string, string>) {
  const name = (c.name || '').trim();
  if (!name) throw new StepError('Give the contact a name.');
  const { first, last } = splitName(name);
  const person: any = { names: [{ givenName: first || name, ...(last ? { familyName: last } : {}) }] };
  if (c.email?.trim()) person.emailAddresses = [{ value: needEmail(c.email) }];
  if (c.phone?.trim()) person.phoneNumbers = [{ value: c.phone.trim() }];
  if (c.company?.trim()) person.organizations = [{ name: c.company.trim() }];
  const r = await call(ctx, `${PEOPLE}/people:createContact`, { method: 'POST', errorText, query: { personFields: FIELDS }, json: person });
  return { created: true, ...contactOut(r.body) };
}

export async function gcontactsFind(ctx: ConnCtx, c: Record<string, string>) {
  const email = needEmail(c.email);
  // Google asks for an empty "warm-up" search first so the search index is current.
  await call(ctx, `${PEOPLE}/people:searchContacts`, { errorText, query: { query: '', readMask: 'names,emailAddresses' } });
  const r = await call(ctx, `${PEOPLE}/people:searchContacts`, { errorText, query: { query: email, readMask: FIELDS, pageSize: 10 } });
  const hit = (r.body.results ?? []).map((x: any) => x.person).find((p: any) => (p?.emailAddresses ?? []).some((e: any) => String(e.value).toLowerCase() === email));
  return hit ? { found: true, ...contactOut(hit) } : { found: false, email };
}
