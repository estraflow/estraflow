/** Connector group A catalogue: every step is wired to a connector and permission, has help, and plain labels. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, CONNECTORS, STEP_HELP } from '../src/index.js';
import { GROUP_A } from '../src/apps/group-a.js';

test('group A: every step is merged into the catalogue with its connector, permission and help', () => {
  for (const [type, def] of Object.entries(GROUP_A.steps)) {
    assert.ok(STEPS[type], `${type} in STEPS`);
    const [conn, scope] = GROUP_A.auth[type] ?? [];
    assert.ok(conn && CONNECTORS[conn], `${type} has a connector`);
    assert.equal(STEPS[type].conn, conn); assert.equal(STEPS[type].scope, scope);
    assert.ok(CONNECTORS[conn].scopes[scope], `${type}: permission ${scope} is described`);
    assert.ok(STEP_HELP[type]?.what && STEP_HELP[type]?.example, `${type} help`);
    if (!def.trigger) assert.match(def.label, /^[A-Z][^:]+: [a-z]/, `${type} label reads "App: do something"`);
    if (!def.trigger) assert.ok(def.fields.some(f => f.req) || def.fields.every(f => f.t === 'select'), `${type} marks its required fields`);
  }
});

test('group A: connectors are API-key apps with plain-English permissions', () => {
  for (const [id, c] of Object.entries(GROUP_A.connectors)) {
    assert.equal(c.auth, 'token', id);
    assert.ok(c.name && c.glyph && /^#[0-9A-F]{6}$/i.test(c.color), `${id} looks`);
    for (const s of Object.values(c.scopes)) assert.match(s, /^[A-Z][a-z]/, `${id} permission sentence`);
    assert.ok(Object.values(GROUP_A.auth).some(([a]) => a === id), `${id} is used by a step`);
  }
});

test('group A: triggers have a valid sample for test runs', () => {
  for (const [type, def] of Object.entries(GROUP_A.steps).filter(([, d]) => d.trigger)) {
    const s = def.fields.find(f => f.k === 'sample');
    assert.ok(s?.d, `${type} sample`);
    assert.doesNotThrow(() => JSON.parse(s!.d!), `${type} sample is JSON`);
  }
});
