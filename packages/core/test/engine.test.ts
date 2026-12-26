import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  portsOf, stepSettings, matchSwitch, loopRegion, loopOwners, runnable, nodeIssues, runIssues, workflowIssues, STEPS,
  type WorkflowDoc, type FlowNode,
} from '../src/index.js';

const n = (id: string, type: string, config: Record<string, string> = {}, key = id): FlowNode => ({ id, type, key, x: 0, y: 0, config });
const e = (from: string, to: string, port = 'out') => ({ id: `${from}-${to}-${port}`, from, to, port });

test('portsOf: plain steps, branch, switch cases, loop and the error path', () => {
  assert.deepEqual(portsOf('http', {}), ['out']);
  assert.deepEqual(portsOf('branch', {}), ['true', 'false']);
  assert.deepEqual(portsOf('switch', { cases: ' hot, warm ,, cold ' }), ['hot', 'warm', 'cold', 'other']);
  assert.deepEqual(portsOf('switch', { cases: '' }), ['other']);
  assert.deepEqual(portsOf('loop', {}), ['each', 'done']);
  assert.deepEqual(portsOf('http', { _onError: 'Go to the error path' }), ['out', 'error']);
  assert.deepEqual(portsOf('http', { _onError: 'Continue to the next step' }), ['out']);
  // Flow control and triggers never get an error path.
  assert.deepEqual(portsOf('switch', { cases: 'a', _onError: 'Go to the error path' }), ['a', 'other']);
  assert.deepEqual(portsOf('trigger.manual', { _onError: 'Go to the error path' }), ['out']);
  assert.deepEqual(portsOf('nope', {}), ['out']);
});

test('stepSettings: defaults, clamping and flow-control steps', () => {
  assert.deepEqual(stepSettings('http', {}), { retries: 2, timeout: 120, onError: 'Stop the run' });
  assert.deepEqual(stepSettings('http', { _retries: '0', _timeout: '5', _onError: 'Go to the error path' }), { retries: 0, timeout: 5, onError: 'Go to the error path' });
  assert.deepEqual(stepSettings('http', { _retries: '99', _timeout: '999999', _onError: 'whatever' }), { retries: 10, timeout: 3600, onError: 'Stop the run' });
  assert.deepEqual(stepSettings('http', { _retries: 'x', _timeout: '-3' }), { retries: 2, timeout: 120, onError: 'Stop the run' });
  assert.equal(stepSettings('loop', { _onError: 'Continue to the next step' }).onError, 'Stop the run');
});

test('matchSwitch: case-insensitive, trimmed, falls back to other', () => {
  assert.equal(matchSwitch(' HOT ', 'hot, Warm, cold'), 'hot');
  assert.equal(matchSwitch('warm', 'hot, Warm, cold'), 'Warm');
  assert.equal(matchSwitch('tepid', 'hot, warm'), 'other');
  assert.equal(matchSwitch(3, '1, 2, 3'), '3');
  assert.equal(matchSwitch(undefined, 'a'), 'other');
  assert.equal(matchSwitch('', ''), 'other');
});

// trigger -> loop; each -> a -> b -> (back to loop); done -> c
const loopDoc = (): WorkflowDoc => ({
  nodes: [n('t', 'trigger.manual'), n('l', 'loop', { list: '{{t.items}}' }), n('a', 'transform', { json: '{}' }), n('b', 'transform', { json: '{}' }), n('c', 'transform', { json: '{}' })],
  edges: [e('t', 'l'), e('l', 'a', 'each'), e('a', 'b'), e('b', 'l'), e('l', 'c', 'done')],
});

test('loopRegion: each branch minus anything reachable from done; never the loop itself', () => {
  assert.deepEqual([...loopRegion(loopDoc(), 'l')].sort(), ['a', 'b']);
  const d = loopDoc();
  d.edges.push(e('b', 'c')); // a join after the loop belongs to "done", not to the loop body
  assert.deepEqual([...loopRegion(d, 'l')].sort(), ['a', 'b']);
});

test('loopOwners: innermost loop wins for nested loops', () => {
  const d: WorkflowDoc = {
    nodes: [n('t', 'trigger.manual'), n('outer', 'loop', { list: 'x' }), n('inner', 'loop', { list: 'y' }), n('x', 'transform'), n('y', 'transform'), n('z', 'transform')],
    edges: [e('t', 'outer'), e('outer', 'x', 'each'), e('x', 'inner'), e('inner', 'y', 'each'), e('inner', 'z', 'done'), e('outer', 'end', 'done')],
  };
  const o = loopOwners(d);
  assert.equal(o.get('x'), 'outer');
  assert.equal(o.get('inner'), 'outer');
  assert.equal(o.get('z'), 'outer');
  assert.equal(o.get('y'), 'inner');
  assert.equal(o.has('t'), false);
});

test('runnable follows only real ports; runIssues ignores steps behind a removed path', () => {
  const d: WorkflowDoc = {
    nodes: [n('t', 'trigger.manual'), n('s', 'switch', { value: 'x', cases: 'a, b' }), n('ok', 'transform', { json: '{}' }), n('gone', 'http', { url: '' })],
    edges: [e('t', 's'), e('s', 'ok', 'a'), e('s', 'gone', 'zzz')],
  };
  assert.deepEqual([...runnable(d, 't')].sort(), ['ok', 's', 't']);
  assert.deepEqual(runIssues(d, []), []);
  assert.ok(nodeIssues(d, d.nodes[1], []).some(i => i.soft && i.short === 'old path'));
});

test('validation: switch duplicates, loop setup, stop followers, time limit, error path, back edges', () => {
  const d: WorkflowDoc = {
    nodes: [
      n('t', 'trigger.manual'), n('s', 'switch', { value: 'v', cases: 'a, A' }), n('l', 'loop', { list: '{{x}}', max: '0' }),
      n('st', 'stop', { outcome: 'Success' }), n('h', 'http', { url: 'https://example.com', _timeout: '0', _onError: 'Go to the error path' }), n('after', 'transform', { json: '{}' }),
    ],
    edges: [e('t', 's'), e('s', 'l', 'a'), e('l', 'st', 'done'), e('st', 'h'), e('h', 'after'), e('after', 'h')],
  };
  const texts = (id: string) => nodeIssues(d, d.nodes.find(x => x.id === id)!, []).map(i => `${i.soft ? 'soft' : 'hard'}: ${i.text}`);
  assert.ok(texts('s').some(t => t.startsWith('hard: Each path needs a different value')));
  assert.ok(texts('l').some(t => t.startsWith('soft: Connect steps to the “each” path')));
  assert.ok(texts('l').some(t => t.startsWith('hard: “Stop after”')));
  assert.ok(texts('st').some(t => t === 'soft: Steps after Stop never run'));
  assert.ok(texts('h').some(t => t.startsWith('hard: “Time limit”')));
  assert.ok(texts('h').some(t => t.startsWith('soft: Connect the error path')));
  assert.ok(texts('after').some(t => t.startsWith('soft: A connection goes back')));
  assert.ok(workflowIssues(d, []).every(i => !i.soft));
});

test('validation: an edge from the loop body back to its loop is fine', () => {
  const d = loopDoc();
  assert.deepEqual(nodeIssues(d, d.nodes.find(x => x.id === 'b')!, []), []);
  assert.deepEqual(runIssues(d, []), []);
});

test('subflow picker is a select filled with workflows', () => {
  const f = STEPS.subflow.fields.find(x => x.k === 'workflowId')!;
  assert.equal(f.t, 'select');
  assert.equal(f.src, 'workflows');
});
