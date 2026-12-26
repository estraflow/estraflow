/**
 * Postgres connector against the shared local Postgres (localhost:15433), in a temporary schema that is dropped afterwards.
 * Only this test allows private addresses (ALLOW_PRIVATE_NETWORK=1).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { fakeCtx } from '../helpers.js';
import { StepError } from '../../../src/errors.js';
import { postgresQuery, postgresInsert } from '../../../src/connectors/extra/b/data.js';

const url = process.env.DATABASE_URL || 'postgres://estraflow:estraflow@localhost:15433/estraflow';
const schema = `ef_connb_test_${process.pid}_${Date.now()}`;
const admin = new pg.Client({ connectionString: url });
const prevAllow = process.env.ALLOW_PRIVATE_NETWORK;
const ctx = () => fakeCtx({ app: 'postgres', name: 'Postgres', secret: { url, ssl: 'no' } });
const isStepErr = (re: RegExp) => (e: any) => e instanceof StepError && re.test(e.message);

before(async () => {
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  await admin.connect();
  await admin.query(`create schema ${schema}`);
  await admin.query(`create table ${schema}.customers (id serial primary key, name text not null, email text, city text, meta jsonb)`);
  await admin.query(`insert into ${schema}.customers (name, email, city) select 'Customer ' || g, 'c' || g || '@example.com', case when g % 2 = 0 then 'Pune' else 'Kochi' end from generate_series(1, 30) g`);
});
after(async () => {
  await admin.query(`drop schema if exists ${schema} cascade`).catch(() => undefined);
  await admin.end();
  if (prevAllow === undefined) delete process.env.ALLOW_PRIVATE_NETWORK; else process.env.ALLOW_PRIVATE_NETWORK = prevAllow;
});

test('Postgres: a read query with $1 values and a row limit', async () => {
  const r: any = await postgresQuery(ctx(), { sql: `select id, name, city from ${schema}.customers where city = $1 order by id`, params: 'Pune', max: '5' });
  assert.equal(r.count, 5); assert.equal(r.truncated, true);
  assert.ok(r.rows.every((x: any) => x.city === 'Pune'));
  const all: any = await postgresQuery(ctx(), { sql: `select count(*)::int as n from ${schema}.customers;`, params: '' });
  assert.deepEqual(all.rows, [{ n: 30 }]); assert.equal(all.truncated, false);
});
test('Postgres: read-only mode blocks writes even when hidden inside a WITH', async () => {
  await assert.rejects(postgresQuery(ctx(), { sql: `with d as (delete from ${schema}.customers returning *) select count(*) from d` }), isStepErr(/tries to change data/));
  await assert.rejects(postgresQuery(ctx(), { sql: `delete from ${schema}.customers` }), isStepErr(/Allow changes/));
  assert.equal((await admin.query(`select count(*)::int n from ${schema}.customers`)).rows[0].n, 30);
});
test('Postgres: one statement per step, even with changes allowed', async () => {
  await assert.rejects(postgresQuery(ctx(), { sql: `select 1; delete from ${schema}.customers`, allowChanges: 'Yes' }), isStepErr(/one statement/));
  assert.equal((await admin.query(`select count(*)::int n from ${schema}.customers`)).rows[0].n, 30);
});
test('Postgres: changes run when allowed, and values are never pasted into the SQL', async () => {
  const r: any = await postgresQuery(ctx(), { sql: `update ${schema}.customers set city = $1 where id = $2 returning id, city`, params: "Mumbai'; drop table x; --\n1", allowChanges: 'Yes' });
  assert.equal(r.changed, 1); assert.equal(r.rows[0].city, "Mumbai'; drop table x; --");
});
test('Postgres: add a row (JSON values stored as JSON)', async () => {
  const r: any = await postgresInsert(ctx(), { table: `${schema}.customers`, row: JSON.stringify({ name: 'Priya Nair', email: 'priya@kaverifoods.example', city: 'Pune', meta: { source: 'form' } }) });
  assert.equal(r.row.name, 'Priya Nair'); assert.deepEqual(r.row.meta, { source: 'form' }); assert.ok(r.row.id > 30);
  await assert.rejects(postgresInsert(ctx(), { table: `${schema}.nope`, row: '{"a":1}' }), isStepErr(/does not exist/));
});
test('Postgres: slow queries stop at the time limit; wrong passwords are plain', async () => {
  const { LIMITS } = await import('../../../src/connectors/extra/b/data.js');
  const prev = LIMITS.statementMs; LIMITS.statementMs = 300;
  try { await assert.rejects(postgresQuery(ctx(), { sql: 'select pg_sleep(2)' }), isStepErr(/took longer/)); } finally { LIMITS.statementMs = prev; }
  const bad = new URL(url); bad.password = 'wrong-password';
  await assert.rejects(postgresQuery(fakeCtx({ app: 'postgres', name: 'Postgres', secret: { url: bad.toString(), ssl: 'no' } }), { sql: 'select 1' }), isStepErr(/refused the user name or password/));
});
