import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execute } from '../src/executors.js';
import { StepError } from '../src/errors.js';
import { simulatedExtract, simulatedClassify } from '../src/simulated.js';
import { SAMPLE_EMAIL } from '@estraflow/core';

const node = (type: string, config: Record<string, string>) => ({ id: 'n', type, key: 'k', x: 0, y: 0, config });

test('branch keeps raw numbers and picks the right path', async () => {
  const r: any = await execute('ws_test', node('branch', { left: '{{t.v}}', op: 'is less than', right: '0' }), { op: 'is less than' }, { t: { v: -5 } }, 'test');
  assert.equal(r.output.result, true);
  assert.equal(r.output.value, -5);
});
test('filter keeps matching items and rejects non-lists', async () => {
  const ctx = { s: { rows: [{ v: 1 }, { v: 5 }] } };
  const r: any = await execute('ws_test', node('filter', { list: '{{s.rows}}' }), { field: 'v', op: 'is greater than', value: '2' }, ctx, 'test');
  assert.deepEqual(r.output, { items: [{ v: 5 }], count: 1 });
  await assert.rejects(execute('ws_test', node('filter', { list: '{{s}}' }), { field: 'v', op: 'is greater than', value: '2' }, ctx, 'test'), StepError);
});
test('code runs with ctx, times out, and reports errors', async () => {
  const r: any = await execute('ws_test', node('code', { code: 'return ctx.a * 2;' }), {}, { a: 21 }, 'test');
  assert.equal(r.output, 42);
  await assert.rejects(execute('ws_test', node('code', { code: 'while(true){}' }), {}, {}, 'test'), StepError);
  await assert.rejects(execute('ws_test', node('code', { code: 'return nope;' }), {}, {}, 'test'), /nope is not defined/);
});
test('code cannot reach the worker process', async () => {
  await assert.rejects(execute('ws_test', node('code', { code: 'return process.env;' }), {}, {}, 'test'), /process is not defined/);
});
test('transform parses JSON and falls back to text', async () => {
  assert.deepEqual((await execute('ws_test', node('transform', {}), { json: '{"a":1}' }, {}, 'test')).output, { a: 1 });
  assert.deepEqual((await execute('ws_test', node('transform', {}), { json: 'not json' }, {}, 'test')).output, { value: 'not json' });
});
test('http rejects bad URLs', async () => {
  await assert.rejects(execute('ws_test', node('http', {}), { method: 'GET', url: 'ftp://x' }, {}, 'test'), StepError);
});
test('simulated AI helpers', () => {
  const ex = simulatedExtract(SAMPLE_EMAIL.subject + '\n' + SAMPLE_EMAIL.body, ['invoice_number', 'amount', 'vendor']);
  assert.deepEqual(ex, { invoice_number: 'INV-2041', amount: 68500, vendor: 'Northwind Supplies' });
  assert.equal(simulatedClassify('Need a demo this week', ['hot', 'warm', 'cold']).category, 'hot');
});
