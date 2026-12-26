/** Group B databases: SQL building, limits, the read-only rule and the private-network guard; Supabase against a mocked fetch. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FetchMock, fakeCtx } from '../helpers.js';
import { StepError } from '../../../src/errors.js';
import { rowLimit, parseParams, firstKeyword, checkReadOnly, pgIdent, pgInsertSql, myInsertValues, postgresQuery, mysqlQuery, mysqlInsert, supabaseInsert, supabaseSelect, supabaseUpdate, LIMITS } from '../../../src/connectors/extra/b/data.js';
import { dbSettings } from '../../../src/connectors/extra/b/util.js';

let m: FetchMock;
afterEach(() => m?.restore());
const mock = () => { m?.restore(); return (m = new FetchMock().install()); };
const isStepErr = (re: RegExp) => (e: any) => e instanceof StepError && re.test(e.message);

test('limits: rows default to 200 and never exceed 5000', () => {
  assert.equal(rowLimit(''), LIMITS.defaultRows);
  assert.equal(rowLimit('20'), 20);
  assert.equal(rowLimit('999999'), LIMITS.maxRows);
  assert.equal(rowLimit('-3'), LIMITS.defaultRows);
  assert.equal(LIMITS.statementMs, 30_000);
});
test('values: one per line (trailing blank lines dropped) or a JSON list; null stays null', () => {
  assert.deepEqual(parseParams('Pune\n2026-12-01\n'), ['Pune', '2026-12-01']);
  assert.deepEqual(parseParams('["a", 2, null]'), ['a', 2, null]);
  assert.deepEqual(parseParams('null'), [null]);
  assert.deepEqual(parseParams(''), []);
});
test('read-only rule: only reading statements unless changes are allowed', () => {
  assert.equal(firstKeyword('  -- note\n/* x */ (SELECT 1)'), 'select');
  for (const sql of ['select 1', 'WITH x AS (select 1) select * from x', 'show tables', 'explain select 1']) assert.doesNotThrow(() => checkReadOnly(sql, false), sql);
  for (const sql of ['delete from leads', 'update leads set a=1', 'insert into t values (1)', 'drop table t', 'truncate t', 'call p()', 'grant all on t to x'])
    assert.throws(() => checkReadOnly(sql, false), (e: any) => e instanceof StepError && /Allow changes/.test(e.message), sql);
  assert.doesNotThrow(() => checkReadOnly('delete from leads where id = $1', true));
});
test('Postgres: identifiers are kept plain or quoted, values never go into the SQL', () => {
  assert.equal(pgIdent('public.leads'), 'public.leads');
  assert.equal(pgIdent('My Table'), '"My Table"');
  assert.equal(pgIdent('x"; drop table y; --'), '"x""; drop table y; --"');
  assert.throws(() => pgIdent('a.b.c'), StepError);
  const q = pgInsertSql('public.leads', { name: "O'Brien", tags: ['a'], 'Lead Score': 5 });
  assert.equal(q.text, 'insert into public.leads (name, tags, "Lead Score") values ($1, $2, $3) returning *');
  assert.deepEqual(q.values, ["O'Brien", '["a"]', 5]);
  assert.throws(() => pgInsertSql('t', {}), /empty/);
});
test('MySQL: insert values are flattened (objects become JSON text)', () => {
  assert.deepEqual(myInsertValues({ a: 1, b: { c: 2 }, d: null }), { a: 1, b: '{"c":2}', d: null });
  assert.throws(() => myInsertValues({}), StepError);
});
test('connection settings: address or boxes, SSL on unless turned off', () => {
  assert.deepEqual(dbSettings('postgres', { url: 'postgres://u%40x:p%23w@db.example.com:6543/shop?sslmode=disable' }), { host: 'db.example.com', port: 6543, database: 'shop', user: 'u@x', password: 'p#w', ssl: false });
  assert.deepEqual(dbSettings('mysql', { host: 'db.example.com', user: 'ef', password: 'pw', database: 'shop' }), { host: 'db.example.com', port: 3306, database: 'shop', user: 'ef', password: 'pw', ssl: true });
  assert.equal(dbSettings('mysql', { host: 'h', user: 'u', ssl: 'no' }).ssl, false);
  assert.throws(() => dbSettings('postgres', { user: 'u' }), StepError);
});
test('private-network guard: database hosts on private addresses are refused', async () => {
  const prev = process.env.ALLOW_PRIVATE_NETWORK; delete process.env.ALLOW_PRIVATE_NETWORK;
  try {
    for (const host of ['127.0.0.1', '10.1.2.3', '192.168.1.5', '169.254.169.254', 'localhost']) {
      await assert.rejects(postgresQuery(fakeCtx({ app: 'postgres', name: 'Postgres', secret: { host, user: 'u', password: 'p' } }), { sql: 'select 1' }), isStepErr(/private or internal/), host);
      await assert.rejects(mysqlQuery(fakeCtx({ app: 'mysql', name: 'MySQL', secret: { host, user: 'u', password: 'p' } }), { sql: 'select 1' }), isStepErr(/private or internal/), host);
    }
    await assert.rejects(mysqlInsert(fakeCtx({ app: 'mysql', name: 'MySQL', secret: { url: 'mysql://u:p@127.0.0.1/db' } }), { table: 'leads', row: '{"a":1}' }), isStepErr(/private or internal/));
  } finally { if (prev !== undefined) process.env.ALLOW_PRIVATE_NETWORK = prev; }
});
test('the read-only rule is checked before connecting', async () => {
  await assert.rejects(mysqlQuery(fakeCtx({ app: 'mysql', name: 'MySQL', secret: { host: '127.0.0.1', user: 'u' } }), { sql: 'delete from t' }), isStepErr(/Allow changes/));
});

test('Supabase: add, find and update rows through the REST API (secret key in apikey)', async () => {
  process.env.CONNECTORS_MOCK_URL = 'http://mock.invalid';
  try {
    mock().on('POST', /abcd1234\.supabase\.co\/rest\/v1\/leads/, req => ({ status: 201, body: [{ id: 1, ...req.body }] }))
      .on('GET', /rest\/v1\/leads/, { body: [{ id: 1, email: 'priya@kaverifoods.example' }] })
      .on('PATCH', /rest\/v1\/leads/, { body: [{ id: 1, status: 'contacted' }] });
    const ctx = fakeCtx({ app: 'supabase', name: 'Supabase', secret: { url: 'https://abcd1234.supabase.co', key: 'sb_secret_x' } });
    const a: any = await supabaseInsert(ctx, { table: 'leads', row: '{"name":"Priya","email":"priya@kaverifoods.example"}' });
    assert.equal(a.row.id, 1);
    assert.equal(m.seen[0].headers.apikey, 'sb_secret_x'); assert.equal(m.seen[0].headers.authorization, undefined);
    assert.equal(m.seen[0].headers.prefer, 'return=representation');
    const s: any = await supabaseSelect(ctx, { table: 'leads', column: 'email', value: 'priya@kaverifoods.example', max: '5' });
    assert.equal(s.count, 1);
    assert.equal(m.seen[1].url.searchParams.get('email'), 'eq.priya@kaverifoods.example'); assert.equal(m.seen[1].url.searchParams.get('limit'), '5');
    const u: any = await supabaseUpdate(ctx, { table: 'leads', column: 'email', value: 'priya@kaverifoods.example', set: '{"status":"contacted"}' });
    assert.equal(u.changed, 1);
    await assert.rejects(supabaseSelect(ctx, { table: 'leads; drop', column: '' }), isStepErr(/plain name/));
    const legacy = fakeCtx({ app: 'supabase', name: 'Supabase', secret: { url: 'abcd1234.supabase.co', key: 'eyJhbGciOi.x.y' } });
    mock().on('GET', /rest\/v1\/leads/, { status: 404, body: { code: 'PGRST205', message: 'Could not find the table' } });
    await assert.rejects(supabaseSelect(legacy, { table: 'leads' }), isStepErr(/no table called “leads”/));
    assert.equal(m.last().headers.authorization, 'Bearer eyJhbGciOi.x.y');
  } finally { delete process.env.CONNECTORS_MOCK_URL; }
});
