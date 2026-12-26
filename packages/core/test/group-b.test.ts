/** Connector group B catalogue: every step has help, a connector and permission, plain labels and valid sample data. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GROUP_B } from '../src/apps/group-b.js';
import { STEPS, CONNECTORS, STEP_HELP, defaults } from '../src/index.js';

test('group B: every step is merged into the catalogue with help and an account', () => {
  assert.ok(Object.keys(GROUP_B.steps).length >= 35);
  for (const [type, def] of Object.entries(GROUP_B.steps)) {
    assert.ok(STEPS[type], `${type} in STEPS`);
    assert.ok(STEP_HELP[type]?.what && STEP_HELP[type]?.example, `help for ${type}`);
    const [conn, scope] = GROUP_B.auth[type] ?? [];
    assert.ok(conn && CONNECTORS[conn], `${type} has a connector`);
    assert.ok(CONNECTORS[conn].scopes[scope], `${type}: ${conn} has the permission ${scope}`);
    assert.equal(STEPS[type].conn, conn);
    assert.ok(def.label && def.desc && def.glyph && def.key, `${type} has label, desc, glyph, key`);
    if (def.cat === 'app') assert.ok(def.group, `${type} has a palette group`);
    assert.doesNotThrow(() => def.sub?.(defaults(type)), `${type} summary works on defaults`);
  }
});

test('group B: connectors use keys and describe each permission in plain words', () => {
  for (const [id, c] of Object.entries(GROUP_B.connectors)) {
    assert.equal(c.auth, 'token', id);
    for (const [k, v] of Object.entries(c.scopes)) assert.ok(v.length > 10 && !/scope|oauth|api_/i.test(v), `${id}.${k} is plain: ${v}`);
  }
});

test('group B: triggers have valid sample events', () => {
  const triggers = Object.entries(GROUP_B.steps).filter(([, d]) => d.trigger);
  assert.equal(triggers.length, 10);
  for (const [type, d] of triggers) {
    const sample = d.fields.find(f => f.k === 'sample');
    assert.ok(sample?.d, `${type} sample`);
    assert.doesNotThrow(() => JSON.parse(sample!.d!), `${type} sample is JSON`);
  }
});

test('group B: SQL is never filled with {{ }} values and reads only by default', () => {
  for (const t of ['postgres.query', 'mysql.query']) {
    assert.deepEqual(STEPS[t].raw, ['sql']);
    assert.equal(defaults(t).allowChanges, 'No');
  }
});
