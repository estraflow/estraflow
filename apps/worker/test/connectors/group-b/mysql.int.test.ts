/**
 * MySQL connector against a real MySQL server. Skipped unless MYSQL_TEST_URL is set
 * (for example mysql://root@127.0.0.1:13399/ for a throwaway local mysqld). Uses a temporary database dropped afterwards.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { fakeCtx } from '../helpers.js';
import { StepError } from '../../../src/errors.js';
import { mysqlQuery, mysqlInsert } from '../../../src/connectors/extra/b/data.js';

const base = process.env.MYSQL_TEST_URL;
const dbName = `ef_connb_${process.pid}_${Date.now()}`;
const prevAllow = process.env.ALLOW_PRIVATE_NETWORK;
let admin: mysql.Connection | undefined;
const ctx = () => { const u = new URL(base!); u.pathname = `/${dbName}`; return fakeCtx({ app: 'mysql', name: 'MySQL', secret: { url: u.toString(), ssl: 'no' } }); };
const isStepErr = (re: RegExp) => (e: any) => e instanceof StepError && re.test(e.message);
const opts = { skip: !base ? 'MYSQL_TEST_URL is not set' : false };

before(async () => {
  if (!base) return;
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  admin = await mysql.createConnection({ uri: base, multipleStatements: true });
  await admin.query(`create database ${dbName}; use ${dbName}; create table customers (id int auto_increment primary key, name varchar(100) not null, city varchar(50), meta json);`);
  await admin.query(`insert into ${dbName}.customers (name, city) values ('Priya Nair','Pune'),('Rohan Das','Pune'),('Meera Iyer','Kochi'),('Asha Menon','Pune')`);
});
after(async () => {
  if (admin) { await admin.query(`drop database if exists ${dbName}`).catch(() => undefined); await admin.end(); }
  if (prevAllow === undefined) delete process.env.ALLOW_PRIVATE_NETWORK; else process.env.ALLOW_PRIVATE_NETWORK = prevAllow;
});

test('MySQL: a read query with ? values and a row limit', opts, async () => {
  const r: any = await mysqlQuery(ctx(), { sql: 'select id, name from customers where city = ? order by id', params: 'Pune', max: '2' });
  assert.equal(r.count, 2); assert.equal(r.truncated, true); assert.equal(r.rows[0].name, 'Priya Nair');
  const all: any = await mysqlQuery(ctx(), { sql: 'select count(*) as n from customers' });
  assert.equal(Number(all.rows[0].n), 4);
});
test('MySQL: read-only by default, one statement per step, values never pasted in', opts, async () => {
  await assert.rejects(mysqlQuery(ctx(), { sql: 'delete from customers' }), isStepErr(/Allow changes/));
  await assert.rejects(mysqlQuery(ctx(), { sql: 'select 1; delete from customers', allowChanges: 'Yes' }), isStepErr(/could not read the query/));
  const sneaky: any = await mysqlQuery(ctx(), { sql: 'select name from customers where name = ?', params: "x' or '1'='1" });
  assert.equal(sneaky.count, 0);
  const [rows]: any = await admin!.query(`select count(*) n from ${dbName}.customers`); assert.equal(Number(rows[0].n), 4);
});
test('MySQL: changes run when allowed; add a row', opts, async () => {
  const u: any = await mysqlQuery(ctx(), { sql: 'update customers set city = ? where name = ?', params: 'Mumbai\nAsha Menon', allowChanges: 'Yes' });
  assert.equal(u.changed, 1);
  const i: any = await mysqlInsert(ctx(), { table: 'customers', row: JSON.stringify({ name: 'Kavya Rao', city: 'Mysuru', meta: { source: 'form' } }) });
  assert.equal(i.changed, 1); assert.ok(i.insertId > 4);
  await assert.rejects(mysqlInsert(ctx(), { table: 'nope', row: '{"a":1}' }), isStepErr(/Check the table name/));
});
