import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveStr, resolveValue, compare, TEMPLATES, docFromTemplate, runIssues, workflowIssues, reachable, triggerSummary, toolName, STEPS } from '../src/index.js';

test('resolveStr fills paths, lists and missing values', () => {
  const ctx = { a: { b: 2, list: [{ x: 'y' }] } };
  assert.equal(resolveStr('v={{a.b}} x={{a.list[0].x}} m={{nope}}', ctx), 'v=2 x=y m=');
  assert.equal(resolveStr('{{a}}', ctx), JSON.stringify(ctx.a));
});
test('resolveValue keeps raw values for a single expression', () => {
  assert.equal(resolveValue('{{n}}', { n: -5 }), -5);
  assert.deepEqual(resolveValue(' {{l}} ', { l: [1] }), [1]);
});
test('compare operators', () => {
  assert.equal(compare(-54000, 'is less than', '0'), true);
  assert.equal(compare('Hello', 'contains', 'ell'), true);
  assert.equal(compare([], 'is empty', ''), true);
});
test('templates are valid: every step type exists and the graph is connected', () => {
  for (const t of TEMPLATES) {
    const doc = docFromTemplate(t);
    for (const n of doc.nodes) assert.ok(STEPS[n.type], `${t.id}: ${n.type}`);
    const trig = doc.nodes.find(n => STEPS[n.type].trigger)!;
    assert.equal(reachable(doc, trig.id).length, doc.nodes.length, `${t.id} all reachable`);
  }
});
test('issues: app steps need an account; fixed when connected', () => {
  const doc = docFromTemplate(TEMPLATES[0]);
  const issues = runIssues(doc, []);
  assert.ok(issues.some(i => i.text.includes('Google')));
  const conns = [{ id: 'g', app: 'google', account: 'a', scopes: [], status: 'active' as const }, { id: 's', app: 'slack', account: 'b', scopes: [], status: 'active' as const }];
  for (const n of doc.nodes) if (STEPS[n.type].conn) n.config.connection = STEPS[n.type].conn === 'google' ? 'g' : 's';
  assert.deepEqual(workflowIssues(doc, conns), []);
});
test('summaries and tool names', () => {
  assert.equal(triggerSummary(docFromTemplate(TEMPLATES[0])), 'Every Monday at 09:00 (Asia/Kolkata)');
  assert.equal(toolName('Weekly sales report'), 'weekly_sales_report');
});
import { STEP_HELP, explainStep, STEPS as ALL_STEPS } from '../src/index.js';
test('every step type has help', () => {
  for (const t of Object.keys(ALL_STEPS)) assert.ok(STEP_HELP[t]?.what && STEP_HELP[t]?.example, `help for ${t}`);
});
test('explainStep describes switch paths with their destinations', () => {
  const doc = { nodes: [
    { id: 's', type: 'switch', key: 'route', x: 0, y: 0, config: { value: '{{score.category}}', cases: 'hot, warm' } },
    { id: 'a', type: 'tables.insert', key: 'saved', x: 0, y: 0, config: { table: 'Leads', row: '{}' } },
    { id: 'b', type: 'stop', key: 'end', x: 0, y: 0, config: { outcome: 'Success', message: '' } } ],
    edges: [{ id: '1', from: 's', to: 'a', port: 'hot' }, { id: '2', from: 's', to: 'b', port: 'other' }] };
  assert.equal(explainStep(doc, doc.nodes[0]), 'If {{score.category}} is hot → Data table: add row · warm → nothing · otherwise → Stop');
});
