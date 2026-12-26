import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '@estraflow/backend';
import { seedWorkspace, cleanup, DOC, seedRun } from './helpers.js';
import { claimAlertSlot } from '../../../../packages/backend/src/alerts.js';
import { onRunFinished, isSlackWebhookUrl, alertMessage } from '../../../worker/src/hooks.js';

after(async () => { await cleanup(); await db.pool.end(); });

/** Capture what sendMail prints (SMTP_URL is unset in tests) and what is POSTed to Slack. */
function capture() {
  delete process.env.SMTP_URL;
  const logs: string[] = [], posts: { url: string; body: any }[] = [];
  const log = mock.method(console, 'log', (...a: unknown[]) => { logs.push(a.join(' ')); });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any) => { posts.push({ url: String(url), body: JSON.parse(init.body) }); return new Response('ok'); }) as typeof fetch;
  return { logs, posts, restore: () => { log.mock.restore(); globalThis.fetch = realFetch; } };
}

test('claimAlertSlot allows one alert per workflow per window', async () => {
  const s = await seedWorkspace();
  assert.equal(await claimAlertSlot(db.pool, s.ws, 'wf_a'), true);
  assert.equal(await claimAlertSlot(db.pool, s.ws, 'wf_a'), false);
  assert.equal(await claimAlertSlot(db.pool, s.ws, 'wf_b'), true, 'other workflows are independent');
  const racing = await Promise.all([1, 2, 3, 4].map(() => claimAlertSlot(db.pool, s.ws, 'wf_c')));
  assert.equal(racing.filter(Boolean).length, 1, 'only one of several racing workers wins');
  await db.q(`update alert_throttle set last_sent_at = now() - interval '11 minutes' where workspace_id=$1 and workflow_id='wf_a'`, [s.ws]);
  assert.equal(await claimAlertSlot(db.pool, s.ws, 'wf_a'), true, 'allowed again after 10 minutes');
});

test('a failed LIVE run emails the owners and posts to Slack once, then is throttled', async () => {
  const s = await seedWorkspace();
  const wf = await db.createWorkflow(s.ws, 'Invoice follow-up', '', DOC('x'));
  await db.putSetting(s.ws, 'alerts', { onFailure: true, email: '', slackWebhookUrl: 'https://hooks.slack.com/services/T000/B000/XXXX' });
  const runId = await seedRun(s.ws, wf.id, { mode: 'live', stepError: 'Razorpay said: invalid key' });
  const c = capture();
  try {
    await onRunFinished({ workspaceId: s.ws, workflowId: wf.id, runId, status: 'failed', mode: 'live' });
    const mail = c.logs.join('\n');
    assert.match(mail, new RegExp(`To: ${s.email}`));
    assert.match(mail, /Subject: EstraFlow: "Invoice follow-up" failed/);
    assert.match(mail, /Step: Start \(start\)/);
    assert.match(mail, /Error: Razorpay said: invalid key/);
    assert.match(mail, new RegExp(`/#/w/${wf.id}\\?run=${runId}`));
    assert.equal(c.posts.length, 1);
    assert.equal(c.posts[0].url, 'https://hooks.slack.com/services/T000/B000/XXXX');
    assert.match(c.posts[0].body.text, /Invoice follow-up/);

    c.logs.length = 0;
    await onRunFinished({ workspaceId: s.ws, workflowId: wf.id, runId, status: 'failed', mode: 'live' });
    assert.equal(c.posts.length, 1, 'throttled');
    assert.ok(!c.logs.some(l => l.includes('Subject:')));
    assert.ok(c.logs.some(l => l.includes('skipped')));
  } finally { c.restore(); }
});

test('no alert for test runs, successful runs, or when alerts are off; custom email wins', async () => {
  const s = await seedWorkspace();
  const wf = await db.createWorkflow(s.ws, 'Lead router', '', DOC('x'));
  const runId = await seedRun(s.ws, wf.id, { mode: 'live', stepError: 'boom' });
  const c = capture();
  try {
    await onRunFinished({ workspaceId: s.ws, workflowId: wf.id, runId, status: 'failed', mode: 'test' });
    await onRunFinished({ workspaceId: s.ws, workflowId: wf.id, runId, status: 'success', mode: 'live' });
    await db.putSetting(s.ws, 'alerts', { onFailure: false, email: '', slackWebhookUrl: '' });
    await onRunFinished({ workspaceId: s.ws, workflowId: wf.id, runId, status: 'failed', mode: 'live' });
    assert.ok(!c.logs.some(l => l.includes('Subject:')));
    await db.putSetting(s.ws, 'alerts', { onFailure: true, email: 'ops@test.example, oncall@test.example', slackWebhookUrl: 'http://169.254.169.254/latest' });
    await onRunFinished({ workspaceId: s.ws, workflowId: wf.id, runId, status: 'failed', mode: 'live' });
    assert.ok(c.logs.some(l => l.includes('To: ops@test.example, oncall@test.example')));
    assert.equal(c.posts.length, 0, 'a non-Slack webhook address is never called');
  } finally { c.restore(); }
});

test('Slack URL check and message link', () => {
  assert.equal(isSlackWebhookUrl('https://hooks.slack.com/services/T/B/X'), true);
  assert.equal(isSlackWebhookUrl('http://hooks.slack.com/services/T/B/X'), false);
  assert.equal(isSlackWebhookUrl('https://hooks.slack.com.evil.example/services/x'), false);
  assert.equal(isSlackWebhookUrl('not a url'), false);
  const m = alertMessage({ workflowName: 'W', workflowId: 'wf_1', runId: 'run_1', step: null, error: null });
  assert.match(m.link, /\/#\/w\/wf_1\?run=run_1$/);
  assert.match(m.text, /No error message was recorded/);
});
