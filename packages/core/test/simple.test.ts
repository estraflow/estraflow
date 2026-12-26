import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEMPLATES, RECIPE_ROLES, RECIPE_BUSINESSES, CONNECTORS, STEPS, docFromTemplate, runIssues, workflowIssues, triggerOf, portsOf,
  previewSentence, previewDetails, isWriteStep, minutesFor, minutesForRun, describeRun, fixFor, OPTION_SOURCES, ProfileSchema, SettingsBody, StartRunBody,
  type Connection, type StepRun,
} from '../src/index.js';

test('recipes: plain fields are filled and honest', () => {
  assert.ok(TEMPLATES.length >= 15, 'the 5 originals plus about 10 recipes');
  const ids = new Set<string>();
  for (const t of TEMPLATES) {
    assert.ok(!ids.has(t.id), `unique id ${t.id}`); ids.add(t.id);
    assert.ok(t.benefit.length > 10 && t.benefit.length < 140 && !t.benefit.includes('\n'), `${t.id}: one plain sentence`);
    assert.ok(t.roles.length && t.roles.every(r => RECIPE_ROLES.includes(r)), `${t.id}: roles`);
    assert.ok(t.businesses.length && t.businesses.every(b => RECIPE_BUSINESSES.includes(b)), `${t.id}: businesses`);
    assert.ok(t.minutesSaved > 0 && t.minutesSaved <= 60, `${t.id}: minutes`);
    const used = [...new Set(t.nodes.map(n => STEPS[n.type]?.conn).filter(Boolean))].sort();
    assert.deepEqual([...t.apps].sort(), used, `${t.id}: apps list the connectors it uses`);
    for (const a of t.apps) assert.ok(CONNECTORS[a], `${t.id}: ${a} is a connector`);
  }
});

test('recipes validate: with every app connected there is nothing to fix', () => {
  for (const t of TEMPLATES) {
    if (t.nodes.some(n => STEPS[n.type]?.soon)) continue; // EstraHQ is not available yet
    const doc = docFromTemplate(t);
    assert.ok(t.course === 'Recipes' ? doc.nodes.length >= 3 && doc.nodes.length <= 6 : true, `${t.id}: 3 to 6 steps`);
    const conns: Connection[] = Object.keys(CONNECTORS).map(app => ({ id: `c_${app}`, app, account: `demo@${app}.example`, scopes: Object.keys(CONNECTORS[app].scopes), status: 'active' }));
    for (const n of doc.nodes) { const app = STEPS[n.type].conn; if (app) n.config.connection = `c_${app}`; }
    assert.deepEqual(workflowIssues(doc, conns), [], `${t.id}: no blocking issues`);
    assert.deepEqual(runIssues(doc, conns), [], `${t.id}: can run`);
    assert.ok(triggerOf(doc));
    for (const e of doc.edges) {
      const from = doc.nodes.find(n => n.id === e.from)!;
      assert.ok(portsOf(from.type, from.config).includes(e.port), `${t.id}: edge port ${e.port} exists on ${from.key}`);
    }
  }
});

test('option sources on step fields', () => {
  const srcs = Object.values(STEPS).flatMap(T => T.fields.map(f => f.src)).filter(Boolean);
  for (const s of OPTION_SOURCES.filter(s => s !== 'sheetColumns')) assert.ok(srcs.includes(s), `${s} is used by a field`);
  const tabs = STEPS['sheets.read'].fields.find(f => f.k === 'range')!;
  assert.equal(tabs.src, 'sheetTabs'); assert.equal(tabs.srcParent, 'spreadsheet');
});

test('write steps and preview sentences', () => {
  assert.equal(isWriteStep('whatsapp.send'), true);
  assert.equal(isWriteStep('sheets.read'), false);
  assert.equal(isWriteStep('airtable.find'), false);
  assert.equal(isWriteStep('http', { method: 'GET' }), false);
  assert.equal(isWriteStep('http', { method: 'POST' }), true);
  assert.equal(isWriteStep('email.send'), true);
  assert.equal(isWriteStep('tables.insert'), true);
  assert.equal(isWriteStep('tables.find'), false);
  assert.equal(isWriteStep('subflow'), true);
  assert.equal(isWriteStep('ai.prompt'), false);
  assert.equal(isWriteStep('trigger.form'), false);
  assert.equal(previewSentence('whatsapp.send', { to: '+91 98xxxxxx21', message: 'Hi Priya, thanks for getting in touch!' }), 'Send a WhatsApp to +91 98xxxxxx21: “Hi Priya, thanks for getting in touch!”');
  assert.equal(previewSentence('sheets.append', { spreadsheet: 'Leads', values: 'Priya Nair, priya@kaverifoods.example, hot' }), 'Add a row to Leads: Priya Nair, priya@kaverifoods.example, hot');
  assert.match(previewSentence('sheets.append', { spreadsheet: 'https://docs.google.com/spreadsheets/d/abc/edit', values: 'a' }), /^Add a row to your Google Sheet/);
  assert.equal(previewSentence('gmail.send', { to: 'a@b.example', subject: 'Hello' }), 'Send an email to a@b.example: “Hello”');
  assert.match(previewSentence('pipedrive.deal', { title: 'Pilot', value: '250000' }, { currency: 'INR' }), /worth ₹2,50,000/);
  assert.match(previewSentence('subflow', { workflowId: 'wf_1' }, { workflowName: 'Notify team' }), /“Notify team”/);
  assert.match(previewSentence('whatsapp.send', { to: '1', message: 'x'.repeat(300) }), /…”$/);
  assert.deepEqual(previewDetails({ to: 'a', connection: 'c1', _retries: '2', empty: '' }), { to: 'a' });
});

test('minutes saved', () => {
  assert.equal(minutesFor('trigger.form'), 0);
  assert.equal(minutesFor('whatsapp.send'), 2);
  assert.equal(minutesFor('branch'), 0);
  assert.ok(minutesFor('ai.prompt') > 0);
  const steps = [{ type: 'trigger.form', status: 'success' }, { type: 'whatsapp.send', status: 'success' }, { type: 'sheets.append', status: 'success' }, { type: 'slack.post', status: 'error' }] as StepRun[];
  assert.equal(minutesForRun(steps), 3);
  assert.equal(minutesForRun(steps, 5), 5);
});

const step = (type: string, status: string, extra: Partial<StepRun> = {}): StepRun => ({ seq: 0, nodeId: 'n', key: 'k', type, label: STEPS[type]?.label ?? type, status: status as any, input: null, output: null, error: null, ms: 0, meta: null, ...extra });
test('describeRun: one plain sentence per run', () => {
  const trig = step('trigger.form', 'success', { output: { form: 'Contact us', submission: { name: 'Priya Nair', email: 'priya@kaverifoods.example' } } });
  assert.equal(describeRun({ status: 'success', error: null, source: 'Form' }, [trig, step('whatsapp.send', 'success'), step('sheets.append', 'success', { input: { spreadsheet: 'Leads' } })]),
    'Handled a new form entry from Priya Nair — sent a WhatsApp and added a row to Leads');
  const mail = step('trigger.mailbox', 'success', { output: { subject: 'Invoice INV-2041 from Northwind Supplies' } });
  assert.equal(describeRun({ status: 'waiting', error: null, source: 'Webhook' }, [mail, step('approval', 'waiting', { input: { message: 'Invoice INV-2041 from Northwind Supplies for ₹68,500 is over ₹50,000. Approve to log it.' } })]),
    'Waiting for your OK: Invoice INV-2041 from Northwind Supplies for ₹68,500 is over ₹50,000');
  assert.equal(describeRun({ status: 'failed', error: 'x', source: 'Form' }, [trig, step('sheets.append', 'error', { error: 'Google access for demo@google.example was revoked. Reconnect it in Connections.' })]),
    'Stopped: Google needs reconnecting');
  assert.match(describeRun({ status: 'stopped', error: 'rejected', source: 'Form' }, [trig, step('approval', 'rejected', { output: { approved: false, decidedBy: 'Sam' } })]), /^Stopped: not approved by Sam/);
  assert.match(describeRun({ status: 'success', error: null, source: 'Preview' }, [trig, step('whatsapp.send', 'success', { output: { preview: true, wouldDo: 'Send a WhatsApp to +91 1: “Hi”' } })]), /^Preview of a new form entry from Priya Nair: would send a WhatsApp/);
  const pay = step('trigger.razorpay', 'success', { output: { amount: 249900, currency: 'INR', email: 'priya@kaverifoods.example' } });
  assert.match(describeRun({ status: 'success', error: null, source: 'Razorpay' }, [pay]), /^Handled a payment of ₹2,499 from priya@/);
});

test('fixFor maps known errors to a button', () => {
  assert.deepEqual(fixFor('Google access for a@b.example was revoked. Reconnect it in Connections.', 'sheets.append'), { action: 'reconnect', app: 'google', label: 'Reconnect Google' });
  assert.deepEqual(fixFor('Slack refused access for Acme. Reconnect Slack in Connections.'), { action: 'reconnect', app: 'slack', label: 'Reconnect Slack' });
  assert.deepEqual(fixFor('Couldn’t find a sheet called “Leads”. Paste the sheet’s link instead.', 'sheets.read'), { action: 'choose-again', app: 'google', label: 'Choose the sheet again' });
  assert.equal(fixFor('This workspace has used its 500 runs for 2026-12. Upgrade the plan to keep running.')?.action, 'upgrade');
  assert.equal(fixFor('No key for this model: add it in Settings.')?.action, 'add-ai-key');
  assert.equal(fixFor('“To” is required')?.label, 'Fill in the missing field');
  assert.deepEqual(fixFor('No Google account is chosen for this step.', 'sheets.read'), { action: 'open-step', app: 'google', label: 'Choose a Google account' });
  assert.equal(fixFor('Something odd')?.action, 'open-step');
  assert.equal(fixFor(''), null);
});

test('profile and new request bodies', () => {
  assert.ok(ProfileSchema.safeParse({ companyName: 'Kaveri Foods', businessType: 'Online shop', role: 'Owner', timezone: 'Asia/Kolkata', currency: 'INR', language: 'English', whatsappNumber: '+91 98xxxxxx21'.replace(/x/g, '0') }).success);
  assert.ok(!ProfileSchema.safeParse({ companyName: '', businessType: '', role: '', timezone: '', currency: 'rupees', language: '', whatsappNumber: '' }).success);
  assert.ok(SettingsBody.safeParse({ profile: { currency: 'USD' } }).success);
  assert.ok(StartRunBody.safeParse({ preview: true, useLatest: true }).success);
});
