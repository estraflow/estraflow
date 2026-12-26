/** Public triggers for LIVE workflows: webhooks and hosted forms. (Chat lives in routes/chat.ts.) */
import type { FastifyInstance } from 'fastify';
import * as db from '@estraflow/backend';
import { triggerOf } from '@estraflow/core';
import { startRun } from '../runs.js';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#0c111e;color:#e8ebf4;display:grid;place-items:center;min-height:100vh;margin:0}
form,.box{background:#151c2e;border:1px solid #2a3350;border-radius:16px;padding:28px;width:min(440px,92vw)}h1{font-size:20px;margin:0 0 16px}
label{display:block;font-size:13px;color:#b3bbcf;margin:12px 0 4px}input,textarea{width:100%;box-sizing:border-box;background:#0f1524;color:inherit;border:1px solid #2a3350;border-radius:9px;padding:9px}
button{margin-top:18px;background:#7c6cff;color:#fff;border:0;border-radius:9px;padding:10px 16px;font-weight:600;cursor:pointer}small{color:#7c869e;display:block;margin-top:16px}</style></head><body>${body}</body></html>`;

/** The live version of a workflow, if it is live and starts with one of `types`. */
export async function liveWithTrigger(id: string, types: string[]) {
  const ws = await db.workspaceOfWorkflow(id); if (!ws) return null;
  const wf = await db.getWorkflow(ws, id); if (!wf || wf.status !== 'live') return null;
  const live = await db.getLiveDoc(ws, id); const t = live && triggerOf(live.doc);
  if (!live || !t || !types.includes(t.type)) return null;
  return { ws, wf, live, t };
}

export default async function routes(app: FastifyInstance) {
  app.post<{ Params: { id: string } }>('/hooks/:id', async (req, reply) => {
    const x = await liveWithTrigger(req.params.id, ['trigger.webhook', 'trigger.razorpay', 'trigger.stripe', 'trigger.mailbox', 'trigger.api']);
    if (!x) return reply.code(404).send({ error: 'No live workflow starts from a webhook at this address' });
    const body = (req.body ?? {}) as Record<string, unknown>, now = new Date().toISOString(), t = x.t;
    const triggerOutput = t.type === 'trigger.webhook' ? { body, receivedAt: now } : t.type === 'trigger.mailbox' ? { ...body, to: t.config.address, receivedAt: now }
      : t.type === 'trigger.api' ? { ...body, receivedAt: now } : { event: t.config.event, ...body, receivedAt: now };
    const run = await startRun(x.ws, { workflowId: x.wf.id, version: x.live.version, doc: x.live.doc, mode: 'live', source: 'Webhook', triggerOutput });
    return reply.code(202).send({ accepted: true, runId: run.id });
  });

  async function liveForm(id: string) {
    const x = await liveWithTrigger(id, ['trigger.form']); if (!x) return null;
    let fields: string[] = []; try { fields = Object.keys(JSON.parse(x.t.config.sample || '{}')); } catch { /* none */ }
    return { ...x, fields: fields.length ? fields : ['name', 'email', 'message'] };
  }
  app.get<{ Params: { id: string } }>('/forms/:id', async (req, reply) => {
    const f = await liveForm(req.params.id); reply.type('text/html');
    if (!f) return reply.code(404).send(page('Form not found', '<div class="box"><h1>This form is not available</h1></div>'));
    return page(f.t.config.title, `<form method="post"><h1>${esc(f.t.config.title)}</h1>${f.fields.map(k => `<label for="${esc(k)}">${esc(k)}</label>${k === 'message' ? `<textarea id="${esc(k)}" name="${esc(k)}" rows="4"></textarea>` : `<input id="${esc(k)}" name="${esc(k)}">`}`).join('')}<button type="submit">Send</button><small>Powered by EstraFlow</small></form>`);
  });
  app.post<{ Params: { id: string } }>('/forms/:id', async (req, reply) => {
    const f = await liveForm(req.params.id); reply.type('text/html');
    if (!f) return reply.code(404).send(page('Form not found', '<div class="box"><h1>This form is not available</h1></div>'));
    const raw = (req.body ?? {}) as Record<string, unknown>, submission: Record<string, string> = {};
    for (const k of f.fields) submission[k] = String(raw[k] ?? '').slice(0, 5000);
    await startRun(f.ws, { workflowId: f.wf.id, version: f.live.version, doc: f.live.doc, mode: 'live', source: 'Form', triggerOutput: { form: f.t.config.title, submission, submittedAt: new Date().toISOString() } });
    return page('Thank you', '<div class="box"><h1>Thank you</h1><p>Your message was received.</p></div>');
  });
}
