/** Group B project tools against a mocked fetch: Trello, Asana, ClickUp, monday.com, Jira, GitHub. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FetchMock, fakeCtx } from '../helpers.js';
import { StepError } from '../../../src/errors.js';
import {
  trelloCard, trelloMove, asanaTask, asanaComment, clickupTask, mondayItem, mondayUpdate, jiraIssue, jiraComment, jiraTransition, githubIssue, githubComment, adf,
} from '../../../src/connectors/extra/b/work.js';
import { trelloId, asanaGid, clickupList, mondayBoard, githubRepo } from '../../../src/connectors/extra/b/util.js';

let m: FetchMock;
afterEach(() => m?.restore());
const mock = () => { m?.restore(); return (m = new FetchMock().install()); };
const isStepErr = (re: RegExp) => (e: any) => e instanceof StepError && re.test(e.message);

test('links people paste become ids', () => {
  assert.equal(trelloId('https://trello.com/b/AbCd1234/sales-pipeline', 'b', 'Board'), 'AbCd1234');
  assert.equal(trelloId('https://trello.com/c/XyZ98765/12-call', 'c', 'Card'), 'XyZ98765');
  assert.equal(asanaGid('https://app.asana.com/0/1209000000000100/list', 'project', 'Project'), '1209000000000100');
  assert.equal(asanaGid('https://app.asana.com/1/111/project/1209000000000100/list/222', 'project', 'Project'), '1209000000000100');
  assert.equal(asanaGid('https://app.asana.com/0/1209000000000100/1209000000000001', 'task', 'Task'), '1209000000000001');
  assert.deepEqual(clickupList('https://app.clickup.com/9012345/v/li/901200000001'), { teamId: '9012345', listId: '901200000001' });
  assert.equal(mondayBoard('https://yourteam.monday.com/boards/9876543210/views/1'), '9876543210');
  assert.deepEqual(githubRepo('https://github.com/lotus-retail/storefront/issues'), { owner: 'lotus-retail', repo: 'storefront' });
  assert.throws(() => githubRepo('storefront'), StepError);
});

test('Trello: add a card finds the list by name and sends key and token in the header', async () => {
  mock().on('GET', /boards\/AbCd1234\/lists/, { body: [{ id: 'l1', name: 'To do' }, { id: 'l2', name: 'Done' }] })
    .on('POST', /api\.trello\.com\/1\/cards/, req => ({ body: { id: 'c1', name: req.url.searchParams.get('name'), shortUrl: 'https://trello.com/c/zz' } }));
  const ctx = fakeCtx({ app: 'trello', name: 'Trello', secret: { apiKey: 'k1', token: 't1' } });
  const out: any = await trelloCard(ctx, { board: 'https://trello.com/b/AbCd1234/sales', list: 'to do', name: 'Call Priya', desc: 'About renewal', due: '2027-01-31' });
  assert.equal(out.cardId, 'c1'); assert.equal(out.list, 'To do');
  const post = m.last();
  assert.equal(post.url.searchParams.get('idList'), 'l1');
  assert.equal(post.url.searchParams.get('due'), '2027-01-31T12:00:00.000Z');
  assert.ok(!post.url.searchParams.get('key') && !post.url.searchParams.get('token'), 'secrets not in the URL');
  assert.equal(post.headers.authorization, 'OAuth oauth_consumer_key="k1", oauth_token="t1"');
  mock().on('GET', /lists/, { body: [{ id: 'l1', name: 'To do' }] });
  await assert.rejects(trelloCard(ctx, { board: 'AbCd1234', list: 'Nope', name: 'x' }), isStepErr(/no list called “Nope”. Lists: To do/));
});

test('Trello: move a card to a list on its board', async () => {
  mock().on('GET', /cards\/XyZ98765/, { body: { id: 'full1', idBoard: 'b1', idList: 'l1', name: 'Call' } })
    .on('GET', /boards\/b1\/lists/, { body: [{ id: 'l1', name: 'To do' }, { id: 'l2', name: 'Done' }] })
    .on('PUT', /cards\/full1/, { body: { id: 'full1', name: 'Call', shortUrl: 'https://trello.com/c/XyZ98765' } });
  const out: any = await trelloMove(fakeCtx({ app: 'trello', name: 'Trello', secret: { apiKey: 'k', token: 't' } }), { card: 'https://trello.com/c/XyZ98765', list: 'Done' });
  assert.deepEqual([out.movedTo, out.moved], ['Done', true]);
  assert.equal(m.last().url.searchParams.get('idList'), 'l2');
});

test('Asana: create a task and add a comment (bearer token)', async () => {
  mock().on('POST', /\/tasks(\?|$)/, req => ({ status: 201, body: { data: { gid: '1209000000000077', name: req.body.data.name, permalink_url: 'https://app.asana.com/0/1/77', due_on: req.body.data.due_on, assignee: { name: 'Rohan' } } } }))
    .on('POST', /\/tasks\/1209000000000077\/stories/, { status: 201, body: { data: { gid: '88', text: 'Paid' } } });
  const ctx = fakeCtx({ app: 'asana', name: 'Asana', secret: { token: 'pat' } });
  const t: any = await asanaTask(ctx, { project: 'https://app.asana.com/0/1209000000000100/list', name: 'Call Priya', notes: 'n', assignee: 'rohan@lotusretail.example', due: '2027-01-08' });
  assert.equal(t.taskId, '1209000000000077');
  const sent = m.seen[0].body.data;
  assert.deepEqual(sent.projects, ['1209000000000100']); assert.equal(sent.assignee, 'rohan@lotusretail.example'); assert.equal(sent.due_on, '2027-01-08');
  const c: any = await asanaComment(ctx, { task: '1209000000000077', text: 'Paid' });
  assert.equal(c.commentId, '88');
  mock().on('POST', /\/tasks(\?|$)/, { status: 404, body: { errors: [{ message: 'project: Not a recognized ID' }] } });
  await assert.rejects(asanaTask(ctx, { project: '1209000000000100', name: 'x' }), isStepErr(/Could not find that Asana project/));
});

test('ClickUp: create a task with the raw token, priority and due date', async () => {
  mock().on('POST', /list\/901200000001\/task/, req => ({ body: { id: '86c1', name: req.body.name, url: 'https://app.clickup.com/t/86c1', status: { status: 'to do' } } }));
  const out: any = await clickupTask(fakeCtx({ app: 'clickup', name: 'ClickUp', secret: { token: 'pk_1' } }), { list: 'https://app.clickup.com/9012345/v/li/901200000001', name: 'Ship box', description: 'd', priority: 'High', due: '2027-01-31' });
  assert.equal(out.taskId, '86c1');
  const r = m.last();
  assert.equal(r.headers.authorization, 'pk_1');
  assert.equal(r.body.priority, 2); assert.equal(r.body.due_date, Date.parse('2027-01-31T12:00:00Z'));
});

test('monday.com: add an item in a named group, update columns, GraphQL errors are plain', async () => {
  mock().on('POST', req => req.host === 'api.monday.com', req => {
    const q = req.body.query as string;
    if (q.includes('groups')) return { body: { data: { boards: [{ groups: [{ id: 'topics', title: 'This week' }] }] } } };
    if (q.includes('create_item')) return { body: { data: { create_item: { id: '555', name: req.body.variables.n, url: 'https://x.monday.com/boards/1/pulses/555' } } } };
    return { body: { data: { change_multiple_column_values: { id: '555', name: 'Item' } } } };
  });
  const ctx = fakeCtx({ app: 'monday', name: 'monday.com', secret: { token: 'mt' } });
  const out: any = await mondayItem(ctx, { board: 'https://x.monday.com/boards/9876543210', group: 'this week', name: 'New supplier', columns: '{"status":"Working on it"}' });
  assert.equal(out.itemId, '555');
  const create = m.last();
  assert.equal(create.headers.authorization, 'mt'); assert.equal(create.headers['api-version'], '2026-10');
  assert.deepEqual(create.body.variables, { b: '9876543210', g: 'topics', n: 'New supplier', v: '{"status":"Working on it"}' });
  const u: any = await mondayUpdate(ctx, { board: '9876543210', item: '555', columns: '{"status":"Done"}' });
  assert.deepEqual(u.updated, ['status']);
  mock().on('POST', /monday/, { body: { errors: [{ message: 'Column not found' }] } });
  await assert.rejects(mondayUpdate(ctx, { board: '1', item: '2', columns: '{"x":1}' }), isStepErr(/monday.com said: Column not found/));
  await assert.rejects(mondayUpdate(ctx, { board: '1', item: '2', columns: 'not json' }), isStepErr(/must be a JSON object/));
});

test('Jira: create an issue, comment and change status (basic auth, Atlassian document text)', async () => {
  const ctx = fakeCtx({ app: 'jira', name: 'Jira', secret: { site: 'yourteam', email: 'asha@example.com', token: 'jt' } });
  mock().on('POST', /yourteam\.atlassian\.net\/rest\/api\/3\/issue$/, { status: 201, body: { id: '10001', key: 'OPS-43' } })
    .on('POST', /issue\/OPS-43\/comment/, { status: 201, body: { id: '2001' } })
    .on('GET', /issue\/OPS-43\/transitions/, { body: { transitions: [{ id: '21', name: 'Start', to: { name: 'In Progress' } }, { id: '31', name: 'Finish', to: { name: 'Done' } }] } })
    .on('POST', /issue\/OPS-43\/transitions/, { body: {} });
  const i: any = await jiraIssue(ctx, { project: 'ops', type: 'Bug', summary: 'Upload fails', description: 'Line 1\nLine 2' });
  assert.deepEqual([i.key, i.url], ['OPS-43', 'https://yourteam.atlassian.net/browse/OPS-43']);
  assert.equal(m.seen[0].headers.authorization, 'Basic ' + Buffer.from('asha@example.com:jt').toString('base64'));
  assert.deepEqual(m.seen[0].body.fields.description, adf('Line 1\nLine 2'));
  assert.equal((await jiraComment(ctx, { issue: 'ops-43', text: 'Hi' }) as any).commentId, '2001');
  const t: any = await jiraTransition(ctx, { issue: 'OPS-43', status: 'done' });
  assert.equal(t.status, 'Done'); assert.deepEqual(m.last().body, { transition: { id: '31' } });
  await assert.rejects(jiraTransition(ctx, { issue: 'OPS-43', status: 'Shipped' }), isStepErr(/cannot move to “Shipped”.*In Progress, Done/));
  await assert.rejects(jiraIssue(fakeCtx({ app: 'jira', name: 'Jira', secret: { site: 'evil.example.com' } }), { project: 'X', summary: 'y' }), isStepErr(/atlassian\.net/));
});

test('GitHub: create an issue and comment, with the API version header', async () => {
  mock().on('POST', /repos\/lotus-retail\/storefront\/issues$/, { status: 201, body: { number: 88, html_url: 'https://github.com/lotus-retail/storefront/issues/88', title: 'Bug' } })
    .on('POST', /issues\/88\/comments/, { status: 201, body: { id: 9, html_url: 'https://github.com/x#c9' } });
  const ctx = fakeCtx({ app: 'github', name: 'GitHub', secret: { token: 'github_pat_x' } });
  const i: any = await githubIssue(ctx, { repo: 'lotus-retail/storefront', title: 'Bug', body: 'b', labels: 'bug, mobile' });
  assert.equal(i.number, 88);
  assert.deepEqual(m.seen[0].body.labels, ['bug', 'mobile']);
  assert.equal(m.seen[0].headers['x-github-api-version'], '2022-11-28');
  assert.equal(m.seen[0].headers.authorization, 'Bearer tok-1');
  assert.equal((await githubComment(ctx, { repo: 'https://github.com/lotus-retail/storefront', number: '#88', text: 'Thanks' }) as any).commentId, 9);
  mock().on('POST', /issues$/, { status: 404, body: { message: 'Not Found' } });
  await assert.rejects(githubIssue(ctx, { repo: 'a/b', title: 't' }), isStepErr(/not given access/));
});
