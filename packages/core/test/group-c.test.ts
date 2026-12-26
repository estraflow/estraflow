/** Connector group C catalogue: every step is complete, plain and wired to a real connector permission. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, CONNECTORS, STEP_HELP, defaults } from '../src/index.js';
import { GROUP_C } from '../src/apps/group-c.js';

const types = Object.keys(GROUP_C.steps);

test('group C: every step is in the catalogue with help, a connector and a permission the connector lists', () => {
  assert.ok(types.length >= 25);
  for (const t of types) {
    const s = STEPS[t];
    assert.ok(s, `${t} missing from STEPS`);
    assert.ok(STEP_HELP[t]?.what && STEP_HELP[t]?.example, `${t} needs help {what, example}`);
    assert.ok(s.conn && s.scope, `${t} needs conn and scope`);
    const C = CONNECTORS[s.conn!];
    assert.ok(C, `${t}: unknown connector ${s.conn}`);
    assert.ok(C.scopes[s.scope!], `${t}: ${s.conn} has no permission ${s.scope}`);
    assert.equal(C.auth, 'oauth', `${t}: group C apps connect with a sign-in`);
    assert.ok(s.label && s.desc && s.glyph && s.key, `${t}: label, desc, glyph, key`);
    for (const f of s.fields) assert.ok(f.k && f.l, `${t}: every field has a key and a label`);
    assert.doesNotThrow(() => defaults(t));
    if (s.sub) assert.equal(typeof s.sub(defaults(t)), 'string');
  }
});

test('group C: triggers have a sample for test runs; actions are grouped', () => {
  for (const t of types) {
    const s = STEPS[t];
    if (s.trigger) { const sample = s.fields.find(f => f.k === 'sample'); assert.ok(sample?.d, `${t} sample`); assert.doesNotThrow(() => JSON.parse(sample!.d!)); }
    else assert.ok(s.group, `${t} group`);
  }
});

test('group C: Google and Microsoft gain plain permissions; new apps have plain scope sentences', () => {
  for (const k of ['forms', 'docs', 'contacts']) { assert.ok(CONNECTORS.google.scopes[k]); assert.equal(CONNECTORS.google.level?.[k], 'Sensitive'); }
  for (const k of ['Sites.ReadWrite.All', 'Tasks.ReadWrite']) assert.ok(CONNECTORS.microsoft.scopes[k]);
  for (const app of ['salesforce', 'quickbooks', 'xero', 'zohobooks', 'dropbox', 'zoom']) {
    const C = CONNECTORS[app];
    assert.ok(C && C.name && C.color.startsWith('#'), app);
    for (const sentence of Object.values(C.scopes)) assert.match(sentence, /^[A-Z][a-z]/, `${app}: scope text is a plain sentence`);
  }
});

test('group C: no jargon in labels (no API, OAuth, JSON in step names)', () => {
  for (const t of types) assert.doesNotMatch(STEPS[t].label, /\b(API|OAuth|JSON|SOQL|realm|tenant)\b/i, t);
});
