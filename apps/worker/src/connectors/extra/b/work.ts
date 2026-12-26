/** Project tools: Trello, Asana, ClickUp, monday.com, Jira and GitHub (all with keys pasted in Connections). */
import { StepError } from '../../../errors.js';
import { call, type ConnCtx, type CallOpts } from '../../http.js';
import { asanaGid, basic, clickupList, day, githubRepo, jiraBase, jsonObject, mondayBoard, need, splitComma, str, trelloId } from './util.js';

// ---------------------------------------------------------------- Trello
const TRELLO = 'https://api.trello.com/1';
/** Key and token go in the Authorization header (never in the URL, so they stay out of logs). */
export const trelloAuth = (ctx: ConnCtx) => () => ({ authorization: `OAuth oauth_consumer_key="${str(ctx.secret.apiKey)}", oauth_token="${str(ctx.secret.token)}"` });
const trello = (ctx: ConnCtx, path: string, o: CallOpts = {}) => call(ctx, TRELLO + path, {
  ...o, auth: trelloAuth(ctx),
  errorText: b => (typeof b === 'string' ? b : b?.message),
  mapError: (s, b) => (s === 401 || (s === 400 && /invalid (key|token)/i.test(String(b)))) ? 'Trello refused the key or token. Copy them again and update the connection.' : o.mapError?.(s, b),
});

async function trelloList(ctx: ConnCtx, boardId: string, name: string): Promise<{ id: string; name: string }> {
  const r = await trello(ctx, `/boards/${encodeURIComponent(boardId)}/lists`, { query: { fields: 'name', filter: 'open' },
    mapError: s => (s === 404 ? 'Could not find that Trello board. Check the link, and that the token’s account can open it.' : undefined) });
  const lists: { id: string; name: string }[] = r.body ?? [];
  const hit = lists.find(l => l.name.trim().toLowerCase() === name.trim().toLowerCase()) ?? lists.find(l => l.id === name.trim());
  if (!hit) throw new StepError(`The board has no list called “${name}”. Lists: ${lists.map(l => l.name).join(', ') || 'none'}.`);
  return hit;
}

export async function trelloCard(ctx: ConnCtx, c: Record<string, string>) {
  const board = trelloId(c.board, 'b', 'Board');
  const list = await trelloList(ctx, board, need(c.list, 'List name'));
  const due = day(c.due);
  const r = await trello(ctx, '/cards', { method: 'POST', query: { idList: list.id, name: need(c.name, 'Card title'), desc: str(c.desc) || undefined, due: due ? `${due}T12:00:00.000Z` : undefined, pos: 'bottom' } });
  return { cardId: r.body?.id, name: r.body?.name, url: r.body?.shortUrl ?? r.body?.url, list: list.name, boardId: board, due: due || null };
}

export async function trelloMove(ctx: ConnCtx, c: Record<string, string>) {
  const card = trelloId(c.card, 'c', 'Card');
  const cur = await trello(ctx, `/cards/${encodeURIComponent(card)}`, { query: { fields: 'idBoard,idList,name' },
    mapError: s => (s === 404 || s === 400 ? 'Could not find that Trello card. Check the link or ID.' : undefined) });
  const list = await trelloList(ctx, cur.body.idBoard, need(c.list, 'Move to list'));
  const r = await trello(ctx, `/cards/${encodeURIComponent(cur.body.id ?? card)}`, { method: 'PUT', query: { idList: list.id } });
  return { cardId: r.body?.id ?? cur.body.id, name: r.body?.name ?? cur.body.name, url: r.body?.shortUrl, movedTo: list.name, moved: cur.body.idList !== list.id };
}

// ---------------------------------------------------------------- Asana
const ASANA = 'https://app.asana.com/api/1.0';
const asanaErr = (b: any) => b?.errors?.map((e: any) => e.message).join('; ');
export async function asanaTask(ctx: ConnCtx, c: Record<string, string>) {
  const project = asanaGid(c.project, 'project', 'Project');
  const due = day(c.due);
  const data: Record<string, unknown> = { name: need(c.name, 'Task name'), projects: [project] };
  if (str(c.notes)) data.notes = str(c.notes);
  if (str(c.assignee)) data.assignee = str(c.assignee);
  if (due) data.due_on = due;
  const r = await call(ctx, `${ASANA}/tasks`, { method: 'POST', json: { data }, query: { opt_fields: 'name,permalink_url,due_on,assignee.name' }, errorText: asanaErr,
    mapError: (s, b) => (s === 404 ? 'Could not find that Asana project. Check the link, and that your account can open it.' : s === 400 && /assignee/i.test(asanaErr(b) ?? '') ? `Asana does not know “${c.assignee}”. Use the email of someone in the workspace.` : undefined) });
  const t = r.body?.data ?? {};
  return { taskId: t.gid, name: t.name, url: t.permalink_url, dueOn: t.due_on ?? null, assignee: t.assignee?.name ?? null, projectId: project };
}
export async function asanaComment(ctx: ConnCtx, c: Record<string, string>) {
  const task = asanaGid(c.task, 'task', 'Task');
  const r = await call(ctx, `${ASANA}/tasks/${task}/stories`, { method: 'POST', json: { data: { text: need(c.text, 'Comment') } }, errorText: asanaErr,
    mapError: s => (s === 404 ? 'Could not find that Asana task. Check the link or ID.' : undefined) });
  return { commentId: r.body?.data?.gid, taskId: task, text: r.body?.data?.text ?? c.text };
}

// ---------------------------------------------------------------- ClickUp
const CLICKUP = 'https://api.clickup.com/api/v2';
export const clickupAuth = (ctx: ConnCtx) => () => ({ authorization: str(ctx.secret.token) });
const PRIORITY: Record<string, number> = { urgent: 1, high: 2, normal: 3, low: 4 };
export async function clickupTask(ctx: ConnCtx, c: Record<string, string>) {
  const { listId } = clickupList(c.list);
  const due = day(c.due);
  const body: Record<string, unknown> = { name: need(c.name, 'Task name') };
  if (str(c.description)) body.description = str(c.description);
  const p = PRIORITY[str(c.priority).toLowerCase()]; if (p) body.priority = p;
  if (str(c.status)) body.status = str(c.status);
  if (due) { body.due_date = Date.parse(`${due}T12:00:00Z`); body.due_date_time = false; }
  const r = await call(ctx, `${CLICKUP}/list/${listId}/task`, { method: 'POST', json: body, auth: clickupAuth(ctx), errorText: b => b?.err,
    mapError: (s, b) => (s === 401 && /token/i.test(b?.err ?? '') ? 'ClickUp refused the API token. Copy it again and update the connection.'
      : s === 400 && /status/i.test(b?.err ?? '') ? `The list has no status called “${c.status}”.` : s === 404 || (s === 401 && b?.ECODE === 'OAUTH_027') ? 'Could not find that ClickUp list, or the token cannot open it.' : undefined) });
  return { taskId: r.body?.id, name: r.body?.name, url: r.body?.url, status: r.body?.status?.status ?? null, listId };
}

// ---------------------------------------------------------------- monday.com
export const MONDAY_API_VERSION = '2026-10';
export async function monday(ctx: ConnCtx, query: string, variables: Record<string, unknown>) {
  const r = await call(ctx, 'https://api.monday.com/v2', { method: 'POST', json: { query, variables }, auth: () => ({ authorization: str(ctx.secret.token), 'api-version': MONDAY_API_VERSION }),
    errorText: b => b?.errors?.[0]?.message ?? b?.error_message,
    mapError: s => (s === 401 ? 'monday.com refused the API token. Copy it again and update the connection.' : undefined) });
  const err = r.body?.errors?.[0]?.message ?? r.body?.error_message;
  if (err) throw new StepError(`monday.com said: ${String(err).slice(0, 300)}`);
  return r.body?.data ?? {};
}
const columnsJson = (s: unknown, what: string) => JSON.stringify(jsonObject(s, what, '{"status": "Done"}'));
export async function mondayItem(ctx: ConnCtx, c: Record<string, string>) {
  const board = mondayBoard(c.board);
  let group: string | undefined;
  if (str(c.group)) {
    const d = await monday(ctx, 'query ($b: [ID!]) { boards(ids: $b) { groups { id title } } }', { b: [board] });
    const groups: { id: string; title: string }[] = d.boards?.[0]?.groups ?? [];
    if (!d.boards?.length) throw new StepError('Could not find that monday.com board, or the token cannot open it.');
    const hit = groups.find(g => g.title.toLowerCase() === str(c.group).toLowerCase() || g.id === str(c.group));
    if (!hit) throw new StepError(`The board has no group called “${c.group}”. Groups: ${groups.map(g => g.title).join(', ')}.`);
    group = hit.id;
  }
  const d = await monday(ctx, 'mutation ($b: ID!, $g: String, $n: String!, $v: JSON) { create_item(board_id: $b, group_id: $g, item_name: $n, column_values: $v, create_labels_if_missing: true) { id name url } }',
    { b: board, g: group ?? null, n: need(c.name, 'Item name'), v: columnsJson(c.columns, 'Column values') });
  return { itemId: d.create_item?.id, name: d.create_item?.name, url: d.create_item?.url ?? null, boardId: board };
}
export async function mondayUpdate(ctx: ConnCtx, c: Record<string, string>) {
  const board = mondayBoard(c.board);
  const item = need(c.item, 'Item ID').replace(/\D/g, '');
  if (!item) throw new StepError('“Item ID” should be a number.');
  const d = await monday(ctx, 'mutation ($b: ID!, $i: ID!, $v: JSON!) { change_multiple_column_values(board_id: $b, item_id: $i, column_values: $v, create_labels_if_missing: true) { id name } }',
    { b: board, i: item, v: columnsJson(c.columns, 'Column values') });
  return { itemId: d.change_multiple_column_values?.id ?? item, name: d.change_multiple_column_values?.name ?? null, updated: Object.keys(jsonObject(c.columns, 'Column values')) };
}

// ---------------------------------------------------------------- Jira
const jiraErr = (b: any) => [...(b?.errorMessages ?? []), ...Object.values(b?.errors ?? {})].join('; ') || undefined;
const jira = (ctx: ConnCtx, path: string, o: CallOpts = {}) => call(ctx, jiraBase(ctx.secret.site) + '/rest/api/3' + path, {
  ...o, auth: () => ({ authorization: basic(str(ctx.secret.email), str(ctx.secret.token)) }), errorText: jiraErr,
  mapError: (s, b) => o.mapError?.(s, b) ?? (s === 401 ? 'Jira refused the email or API token. Create a new token and update the connection.' : undefined),
});
/** Plain text -> Atlassian document format (one paragraph per line). */
export function adf(text: string) {
  const lines = String(text ?? '').split(/\r?\n/);
  return { type: 'doc', version: 1, content: lines.map(l => (l.trim() ? { type: 'paragraph', content: [{ type: 'text', text: l }] } : { type: 'paragraph', content: [] })) };
}
const issueKey = (v: unknown) => {
  const s = need(v, 'Issue key'); const m = s.match(/([A-Z][A-Z0-9_]+-\d+)/i);
  if (!m) throw new StepError('“Issue key” should look like OPS-42.'); return m[1].toUpperCase();
};
const missingIssue = (key: string) => (s: number) => (s === 404 ? `Could not find the Jira issue ${key}, or your account cannot open it.` : undefined);
export async function jiraIssue(ctx: ConnCtx, c: Record<string, string>) {
  const project = need(c.project, 'Project key').toUpperCase();
  const fields: Record<string, unknown> = { project: { key: project }, issuetype: { name: str(c.type) || 'Task' }, summary: need(c.summary, 'Summary') };
  if (str(c.description)) fields.description = adf(c.description);
  const r = await jira(ctx, '/issue', { method: 'POST', json: { fields },
    mapError: (s, b) => (s === 400 && /issuetype|issue type/i.test(jiraErr(b) ?? '') ? `The project ${project} has no issue type called “${c.type}”.` : s === 400 && /project/i.test(jiraErr(b) ?? '') ? `Could not find the Jira project ${project}.` : undefined) });
  return { issueId: r.body?.id, key: r.body?.key, url: `${jiraBase(ctx.secret.site)}/browse/${r.body?.key}`, project, summary: fields.summary };
}
export async function jiraComment(ctx: ConnCtx, c: Record<string, string>) {
  const key = issueKey(c.issue);
  const r = await jira(ctx, `/issue/${key}/comment`, { method: 'POST', json: { body: adf(need(c.text, 'Comment')) }, mapError: missingIssue(key) });
  return { commentId: r.body?.id, issue: key, url: `${jiraBase(ctx.secret.site)}/browse/${key}` };
}
export async function jiraTransition(ctx: ConnCtx, c: Record<string, string>) {
  const key = issueKey(c.issue), want = need(c.status, 'New status').toLowerCase();
  const t = await jira(ctx, `/issue/${key}/transitions`, { mapError: missingIssue(key) });
  const list: { id: string; name: string; to?: { name: string } }[] = t.body?.transitions ?? [];
  const hit = list.find(x => x.to?.name?.toLowerCase() === want) ?? list.find(x => x.name.toLowerCase() === want);
  if (!hit) throw new StepError(`${key} cannot move to “${c.status}” from its current status. It can move to: ${[...new Set(list.map(x => x.to?.name ?? x.name))].join(', ') || 'nothing'}.`);
  await jira(ctx, `/issue/${key}/transitions`, { method: 'POST', json: { transition: { id: hit.id } }, mapError: missingIssue(key) });
  return { issue: key, status: hit.to?.name ?? hit.name, url: `${jiraBase(ctx.secret.site)}/browse/${key}` };
}

// ---------------------------------------------------------------- GitHub
export const GITHUB_API_VERSION = '2022-11-28';
export const github = (ctx: ConnCtx, path: string, o: CallOpts = {}) => call(ctx, 'https://api.github.com' + path, {
  ...o, headers: { accept: 'application/vnd.github+json', 'x-github-api-version': GITHUB_API_VERSION, ...(o.headers ?? {}) },
  mapError: (s, b) => o.mapError?.(s, b) ?? (s === 404 ? 'Could not find that repository, or the token was not given access to it. Edit the token in GitHub and add the repository.'
    : s === 403 && /Resource not accessible/i.test(b?.message ?? '') ? 'The GitHub token is not allowed to do this. Give it Issues (and for triggers, Webhooks) read and write access.' : undefined),
});
export async function githubIssue(ctx: ConnCtx, c: Record<string, string>) {
  const { owner, repo } = githubRepo(c.repo);
  const labels = splitComma(c.labels);
  const r = await github(ctx, `/repos/${owner}/${repo}/issues`, { method: 'POST', json: { title: need(c.title, 'Title'), ...(str(c.body) ? { body: c.body } : {}), ...(labels.length ? { labels } : {}) } });
  return { number: r.body?.number, url: r.body?.html_url, title: r.body?.title, repo: `${owner}/${repo}` };
}
export async function githubComment(ctx: ConnCtx, c: Record<string, string>) {
  const { owner, repo } = githubRepo(c.repo);
  const n = need(c.number, 'Issue or pull request number').replace(/^#/, '');
  if (!/^\d+$/.test(n)) throw new StepError('“Issue or pull request number” should be a number, like 87.');
  const r = await github(ctx, `/repos/${owner}/${repo}/issues/${n}/comments`, { method: 'POST', json: { body: need(c.text, 'Comment') },
    mapError: s => (s === 404 ? `Could not find #${n} in ${owner}/${repo}, or the token cannot open it.` : undefined) });
  return { commentId: r.body?.id, url: r.body?.html_url, number: Number(n), repo: `${owner}/${repo}` };
}
