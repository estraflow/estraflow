/** Workflows, versions, publishing, test runs, approvals, connections and settings. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CreateWorkflowBody, UpdateWorkflowBody, DecisionBody, SettingsBody, StartRunBody, TEMPLATES, docFromTemplate, CONNECTORS, nodeById, fixFor,
  runIssues, workflowIssues, triggerOf, type Settings, type Issue, type WorkflowDoc,
} from '@estraflow/core';
import * as db from '@estraflow/backend';
import { hasEnvAnthropicKey } from '@estraflow/backend';
import { syncSchedule, removeSchedule, pauseSchedule, temporal } from '../temporal.js';
import { startRun } from '../runs.js';
import { need, parseBody, HttpError } from '../context.js';
import { audit, assignConnections, PLANS_LIMIT_LIVE } from './_shared.js';

const notFound = (what = 'Workflow') => new HttpError(404, `${what} not found`);
/** 400 for setup problems, with the fix button for the first one. */
const setupError = (doc: WorkflowDoc, issues: Issue[], text = issues[0]?.text ?? 'Finish setting up the workflow') =>
  new HttpError(400, text, { issues, fix: issues[0] ? fixFor(issues[0].text, issues[0].nodeId ? nodeById(doc, issues[0].nodeId)?.type : undefined) : null });

export default async function routes(app: FastifyInstance) {
  app.get('/api/templates', async () => TEMPLATES);

  // ---------- workflows ----------
  app.get('/api/workflows', async req => db.listWorkflows(need(req).workspaceId));
  app.post('/api/workflows', async req => {
    const c = need(req, 'editor'); const b = parseBody(CreateWorkflowBody, req.body);
    let wf;
    if (b.templateId) {
      const t = TEMPLATES.find(x => x.id === b.templateId); if (!t) throw new HttpError(400, 'Unknown template');
      const doc = docFromTemplate(t), tz = (await db.getProfile(c.workspaceId)).timezone;
      // Schedules use the workspace's time zone (Settings › Profile).
      if (tz) for (const n of doc.nodes) if (n.type === 'trigger.schedule') n.config.tz = tz;
      wf = await db.createWorkflow(c.workspaceId, b.name ?? t.name, t.desc, await assignConnections(c.workspaceId, doc));
    } else wf = await db.createWorkflow(c.workspaceId, b.name ?? 'Untitled workflow', '', { nodes: [], edges: [] });
    await audit(c, 'workflow.created', wf.id, { name: wf.name, template: b.templateId }); return wf;
  });
  app.get<{ Params: { id: string } }>('/api/workflows/:id', async req => (await db.getWorkflow(need(req).workspaceId, req.params.id)) ?? Promise.reject(notFound()));
  app.put<{ Params: { id: string } }>('/api/workflows/:id', async req => {
    const c = need(req, 'editor'); const b = parseBody(UpdateWorkflowBody, req.body);
    const wf = await db.updateWorkflow(c.workspaceId, req.params.id, b); if (!wf) throw notFound();
    if (b.ai) await audit(c, 'workflow.ai_access', wf.id, b.ai);
    return wf;
  });
  /** Whether the signed-in person has a password (the delete box asks for it, or for the automation's name). */
  app.get('/api/account/has-password', async req => { const c = need(req, 'viewer'); return { hasPassword: !!c.userId && await db.hasPassword(c.userId) }; });
  // Deleting needs the person's password (or, for accounts without one, the automation's exact name).
  app.delete<{ Params: { id: string }; Body: { password?: string; confirmName?: string } | undefined }>('/api/workflows/:id', async req => {
    const c = need(req, 'editor');
    const wf = await db.getWorkflow(c.workspaceId, req.params.id); if (!wf) throw notFound();
    const body = req.body ?? {};
    if (c.via !== 'session' || !c.userId) throw new HttpError(403, 'Automations can only be deleted by a signed-in person in EstraFlow.');
    const r = await db.confirmPassword(c.userId, String(body.password ?? ''));
    if (r === 'locked') throw new HttpError(429, 'Too many wrong passwords. Wait 10 minutes and try again.');
    if (r === 'wrong') { await audit(c, 'workflow.delete_refused', wf.id); throw new HttpError(403, body.password ? 'That password is not right.' : 'Enter your password to delete this automation.', { needs: 'password' }); }
    if (r === 'none' && String(body.confirmName ?? '').trim() !== wf.name.trim()) throw new HttpError(403, `Type the automation’s name (“${wf.name}”) to delete it.`, { needs: 'name' });
    await removeSchedule(req.params.id).catch(() => undefined);
    await db.deleteWorkflow(c.workspaceId, req.params.id); await audit(c, 'workflow.deleted', req.params.id, { name: wf.name }); return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/workflows/:id/duplicate', async req => {
    const c = need(req, 'editor'); const wf = await db.getWorkflow(c.workspaceId, req.params.id); if (!wf) throw notFound();
    return db.createWorkflow(c.workspaceId, `${wf.name} (copy)`, wf.description, wf.doc, wf.ai);
  });
  app.post<{ Params: { id: string } }>('/api/workflows/:id/publish', async req => {
    const c = need(req, 'editor'); const wf = await db.getWorkflow(c.workspaceId, req.params.id); if (!wf) throw notFound();
    const issues = workflowIssues(wf.doc, await db.listConnections(c.workspaceId));
    if (!triggerOf(wf.doc)) throw setupError(wf.doc, issues, 'Add a trigger before publishing');
    if (issues.length) throw setupError(wf.doc, issues);
    await PLANS_LIMIT_LIVE(c.workspaceId, wf.status === 'live');
    const live = await db.publishWorkflow(c.workspaceId, wf.id, c.actor);
    await syncSchedule(c.workspaceId, wf.id, wf.doc, false);
    await audit(c, 'workflow.published', wf.id, { version: live.liveVersion }); return live;
  });
  app.post<{ Params: { id: string } }>('/api/workflows/:id/pause', async req => {
    const c = need(req, 'editor'); const wf = await db.getWorkflow(c.workspaceId, req.params.id); if (!wf) throw notFound();
    if (wf.status === 'draft') throw new HttpError(400, 'Publish the workflow first');
    await pauseSchedule(wf.id, true); await audit(c, 'workflow.paused', wf.id); return db.setStatus(c.workspaceId, wf.id, 'paused');
  });
  app.post<{ Params: { id: string } }>('/api/workflows/:id/resume', async req => {
    const c = need(req, 'editor'); const wf = await db.getWorkflow(c.workspaceId, req.params.id); if (!wf) throw notFound();
    if (wf.status === 'draft') throw new HttpError(400, 'Publish the workflow first');
    await PLANS_LIMIT_LIVE(c.workspaceId, false);
    await pauseSchedule(wf.id, false); await audit(c, 'workflow.resumed', wf.id); return db.setStatus(c.workspaceId, wf.id, 'live');
  });

  // ---------- runs ----------
  app.post<{ Params: { id: string } }>('/api/workflows/:id/runs', async req => {
    const c = need(req, 'editor'); const wf = await db.getWorkflow(c.workspaceId, req.params.id); if (!wf) throw notFound();
    const b = parseBody(StartRunBody, req.body);
    const issues = runIssues(wf.doc, await db.listConnections(c.workspaceId));
    if (issues.length) throw setupError(wf.doc, issues);
    // "Try it" (preview): nothing is sent or changed; optionally with the trigger data of the last live run.
    const latest = b.preview && b.useLatest ? await db.latestLiveTrigger(c.workspaceId, wf.id) : null;
    const source = b.source?.slice(0, 60) || (b.preview ? (latest ? 'Preview (latest real data)' : 'Preview (sample data)') : 'Canvas test');
    const sample = latest ?? db.sampleTriggerOutput(wf.doc);
    const triggerOutput = b.input && typeof b.input === 'object' ? { ...(sample as object), ...(b.input as object) } : sample;
    const currency = b.preview ? (await db.getProfile(c.workspaceId)).currency : undefined;
    return startRun(c.workspaceId, { workflowId: wf.id, version: wf.version, doc: wf.doc, mode: 'test', source, triggerOutput, preview: !!b.preview, currency });
  });
  app.get<{ Params: { id: string } }>('/api/workflows/:id/runs', async req => db.listRuns(need(req).workspaceId, req.params.id));
  app.get<{ Params: { id: string } }>('/api/runs/:id', async req => {
    const run = await db.getRun(need(req).workspaceId, req.params.id, true); if (!run) throw notFound('Run');
    const { temporalId, workspaceId, ...pub } = run; return pub;
  });
  app.post<{ Params: { id: string } }>('/api/runs/:id/decision', async req => {
    const c = need(req, 'editor'); const b = parseBody(DecisionBody, req.body);
    const run = await db.getRun(c.workspaceId, req.params.id); if (!run) throw notFound('Run');
    const step = await db.waitingStep(run.id); if (!step) throw new HttpError(409, 'Nothing is waiting for approval in this run');
    await (await temporal()).workflow.getHandle(run.temporalId).signal('decision', { seq: step.seq, approved: b.approved, by: c.actor });
    await audit(c, b.approved ? 'run.approved' : 'run.rejected', run.id, { step: step.key }); return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/runs/:id/cancel', async req => {
    const c = need(req, 'editor'); const run = await db.getRun(c.workspaceId, req.params.id); if (!run) throw notFound('Run');
    if (!['running', 'waiting'].includes(run.status)) throw new HttpError(409, 'This run has already finished');
    try { await (await temporal()).workflow.getHandle(run.temporalId).terminate(`Cancelled by ${c.actor}`); } catch { /* already gone */ }
    await db.finishRun(run.id, 'stopped', `Cancelled by ${c.actor}`); await audit(c, 'run.cancelled', run.id); return { ok: true };
  });

  // ---------- connections: simulated accounts (real OAuth lives in routes/oauth.ts) ----------
  app.get('/api/connections', async req => db.listConnections(need(req).workspaceId));
  app.post('/api/connections', async req => {
    const c = need(req, 'editor'); const b = parseBody(z.object({ app: z.string(), account: z.string().min(1).max(200), scopes: z.array(z.string()) }), req.body);
    if (!CONNECTORS[b.app]) throw new HttpError(400, 'Unknown app');
    const conn = await db.createConnection(c.workspaceId, b.app, b.account, b.scopes); await audit(c, 'connection.added', conn.id, { app: b.app, simulated: true }); return conn;
  });
  app.delete<{ Params: { id: string } }>('/api/connections/:id', async req => {
    const c = need(req, 'editor'); await db.deleteConnection(c.workspaceId, req.params.id); await audit(c, 'connection.removed', req.params.id); return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/connections/:id/reconnect', async req => {
    const c = need(req, 'editor'); const b = parseBody(z.object({ scopes: z.array(z.string()) }), req.body);
    return (await db.reconnectConnection(c.workspaceId, req.params.id, b.scopes)) ?? Promise.reject(notFound('Connection'));
  });
  app.post<{ Params: { id: string } }>('/api/connections/:id/revoke', async req => {
    const c = need(req, 'editor'); return (await db.setConnectionStatus(c.workspaceId, req.params.id, 'revoked')) ?? Promise.reject(notFound('Connection'));
  });

  // ---------- settings (model keys are write-only, stored encrypted) ----------
  async function settings(ws: string): Promise<Settings> {
    const hint = async (name: string) => { try { const v = await db.getSecretSetting(ws, name); return v ? '••••' + v.slice(-4) : null; } catch { return '(unreadable: SECRET_KEY changed)'; } };
    const a = await hint('anthropic'), o = await hint('openai'), g = await hint('gemini'), x = await hint('compatible');
    const str = async (k: string) => ((await db.getSetting<string>(ws, k)) ?? '').toString();
    return { hasAnthropicKey: !!a, anthropicKeyHint: a, hasOpenAIKey: !!o, openaiKeyHint: o, hasGeminiKey: !!g, geminiKeyHint: g,
      defaultModel: await db.getDefaultModel(ws), envKey: hasEnvAnthropicKey(), alerts: (await db.getSetting<any>(ws, 'alerts')) ?? { onFailure: true, email: '', slackWebhookUrl: '' },
      openaiModel: await str('openai_model'), geminiModel: await str('gemini_model'),
      compatibleBaseUrl: await str('compatible_base_url'), compatibleModel: await str('compatible_model'), hasCompatibleKey: !!x, compatibleKeyHint: x,
      profile: await db.getProfile(ws) };
  }
  app.get('/api/settings', async req => settings(need(req).workspaceId));
  app.put('/api/settings', async req => {
    const c = need(req, 'admin'); const b = parseBody(SettingsBody, req.body);
    if (b.anthropicKey !== undefined) await db.putSecretSetting(c.workspaceId, 'anthropic', b.anthropicKey.trim() || null);
    if (b.openaiKey !== undefined) await db.putSecretSetting(c.workspaceId, 'openai', b.openaiKey.trim() || null);
    if (b.geminiKey !== undefined) await db.putSecretSetting(c.workspaceId, 'gemini', b.geminiKey.trim() || null);
    if (b.defaultModel) await db.putSetting(c.workspaceId, 'default_model', b.defaultModel);
    if (b.alerts) await db.putSetting(c.workspaceId, 'alerts', b.alerts);
    // Model names and the "Any other AI" server ("" clears a value).
    const plain: [keyof typeof b, string][] = [['openaiModel', 'openai_model'], ['geminiModel', 'gemini_model'], ['compatibleModel', 'compatible_model'], ['compatibleBaseUrl', 'compatible_base_url']];
    for (const [field, key] of plain) {
      const v = b[field]; if (typeof v !== 'string') continue;
      const t = v.trim();
      if (field === 'compatibleBaseUrl' && t && !/^https?:\/\/[^\s]+$/i.test(t)) throw new HttpError(400, 'The AI server address must start with http:// or https://');
      if (t) await db.putSetting(c.workspaceId, key, t); else await db.deleteSetting(c.workspaceId, key);
    }
    if (b.compatibleKey !== undefined) await db.putSecretSetting(c.workspaceId, 'compatible', b.compatibleKey.trim() || null);
    if (b.profile) {
      const next = { ...(await db.getProfile(c.workspaceId)), ...Object.fromEntries(Object.entries(b.profile).map(([k, v]) => [k, String(v ?? '').trim()])) };
      if (next.timezone) { try { new Intl.DateTimeFormat('en', { timeZone: next.timezone }); } catch { throw new HttpError(400, `“${next.timezone}” is not a time zone. Use one like Asia/Kolkata.`); } }
      await db.putSetting(c.workspaceId, 'profile', next);
    }
    await audit(c, 'settings.changed', null, { keys: Object.keys(b).map(k => (k.endsWith('Key') ? `${k} (hidden)` : k)) });
    return settings(c.workspaceId);
  });
}
