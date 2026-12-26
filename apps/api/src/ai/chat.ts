/**
 * Chat trigger (PUBLIC): a website chat bubble that starts a LIVE workflow whose trigger is "Chat message".
 *  GET  /chat/:workflowId/widget.js          embeddable script (no dependencies)
 *  POST /chat/:workflowId/messages           {sessionId, message} -> {reply, runId, status, pending}
 *  GET  /chat/:workflowId/messages?sessionId -> {messages, greeting}
 * Replies come from the last step's output (output.reply, output.text, output.result or a string).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as db from '@estraflow/backend';
import type { StepRun } from '@estraflow/core';
import { liveWithTrigger } from '../routes/triggers.js';
import { deps, waitForRun } from './workflowTools.js';
import { RateLimiter } from './ratelimit.js';
import { config } from '@estraflow/backend';

export const chatLimits = {
  perIp: new RateLimiter(30, 60_000),
  perSession: new RateLimiter(10, 60_000),
  waitMs: 30_000,
  /** After the reply times out, keep watching the run this long and store the reply when it arrives. */
  backgroundMs: 5 * 60_000,
};
const SESSION = /^[A-Za-z0-9_-]{8,64}$/;
const MessageBody = z.object({ sessionId: z.string().regex(SESSION), message: z.string().trim().min(1).max(2000) });

function cors(reply: FastifyReply) {
  reply.header('access-control-allow-origin', '*').header('access-control-allow-methods', 'GET, POST, OPTIONS')
    .header('access-control-allow-headers', 'content-type').header('access-control-max-age', '600');
}

/** The text a chat run answers with. */
export function replyFrom(steps: StepRun[] | undefined): string | null {
  const last = [...(steps ?? [])].reverse().find(s => s.status === 'success' && !s.type.startsWith('trigger.'));
  if (!last) return null;
  const o = last.output as any;
  if (typeof o === 'string') return o;
  for (const k of ['reply', 'text', 'result', 'message', 'answer']) if (typeof o?.[k] === 'string' && o[k].trim()) return o[k];
  return null;
}

async function history(workflowId: string, sessionId: string, limit: number) {
  const rows = (await db.q(`select role, content, at from (select * from chat_messages where workflow_id=$1 and session_id=$2 order by id desc limit $3) m order by id`, [workflowId, sessionId, limit])).rows;
  return rows.map(r => ({ role: r.role as 'user' | 'assistant', content: r.content as string, at: r.at.toISOString() }));
}
async function store(ws: string, workflowId: string, sessionId: string, role: 'user' | 'assistant', content: string, runId: string | null) {
  await db.q(`insert into chat_messages (workspace_id, workflow_id, session_id, role, content, run_id) values ($1,$2,$3,$4,$5,$6)`, [ws, workflowId, sessionId, role, content.slice(0, 8000), runId]);
}

const FALLBACK = 'Sorry, something went wrong on our side. Please try again in a moment.';

export default async function chatRoutes(app: FastifyInstance) {
  for (const url of ['/chat/:id/messages', '/chat/:id/widget.js']) app.options(url, async (_req, reply) => { cors(reply); return reply.code(204).send(); });

  app.get<{ Params: { id: string } }>('/chat/:id/widget.js', async (req, reply) => {
    const x = await liveWithTrigger(req.params.id, ['trigger.chat']);
    cors(reply);
    reply.type('application/javascript; charset=utf-8').header('cache-control', 'public, max-age=300');
    if (!x) return reply.code(404).send('console.warn("EstraFlow chat: this chat is not available (is the workflow live?)");');
    return widgetScript({ base: config.publicUrl.replace(/\/+$/, ''), workflowId: x.wf.id, greeting: x.t.config.greeting || 'Hi! How can we help?', title: x.wf.name });
  });

  app.get<{ Params: { id: string }; Querystring: { sessionId?: string } }>('/chat/:id/messages', async (req, reply) => {
    cors(reply);
    const sid = req.query.sessionId ?? '';
    if (!SESSION.test(sid)) return reply.code(400).send({ error: 'sessionId must be 8 to 64 letters, digits, - or _' });
    if (!chatLimits.perIp.hit(`get:${req.ip}`)) return reply.code(429).send({ error: 'Too many requests. Wait a moment.' });
    const x = await liveWithTrigger(req.params.id, ['trigger.chat']);
    if (!x) return reply.code(404).send({ error: 'This chat is not available' });
    return { greeting: x.t.config.greeting || 'Hi! How can we help?', messages: await history(x.wf.id, sid, 50) };
  });

  app.post<{ Params: { id: string } }>('/chat/:id/messages', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    cors(reply);
    const parsed = MessageBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Send {sessionId, message}: sessionId of 8 to 64 letters, digits, - or _, and a message up to 2000 characters.' });
    const { sessionId, message } = parsed.data;
    if (!chatLimits.perIp.hit(req.ip)) return reply.code(429).header('retry-after', chatLimits.perIp.retryAfter(req.ip)).send({ error: 'Too many messages. Wait a minute and try again.' });
    if (!chatLimits.perSession.hit(`${req.params.id}:${sessionId}`)) return reply.code(429).header('retry-after', chatLimits.perSession.retryAfter(`${req.params.id}:${sessionId}`)).send({ error: 'Too many messages. Wait a minute and try again.' });
    const x = await liveWithTrigger(req.params.id, ['trigger.chat']);
    if (!x) return reply.code(404).send({ error: 'This chat is not available' });

    const past = (await history(x.wf.id, sessionId, 10)).map(({ role, content }) => ({ role, content }));
    await store(x.ws, x.wf.id, sessionId, 'user', message, null);
    let run;
    try {
      run = await deps.startRun(x.ws, { workflowId: x.wf.id, version: x.live.version, doc: x.live.doc, mode: 'live', source: 'Chat', triggerOutput: { message, sessionId, history: past, receivedAt: new Date().toISOString() } });
    } catch (e: any) {
      req.log.warn({ err: e?.message }, 'chat run could not start');
      return reply.code(e?.statusCode === 402 ? 503 : 502).send({ error: 'The assistant is not available right now. Please try again later.' });
    }
    await db.q(`update chat_messages set run_id=$1 where id=(select max(id) from chat_messages where workflow_id=$2 and session_id=$3 and role='user')`, [run.id, x.wf.id, sessionId]);

    const finish = async (done: NonNullable<Awaited<ReturnType<typeof waitForRun>>>) => {
      const text = done.status === 'success' || done.status === 'waiting' ? replyFrom(done.steps) : null;
      const answer = text ?? (done.status === 'waiting' ? 'Thanks. A person on our team will follow up shortly.' : FALLBACK);
      await store(x.ws, x.wf.id, sessionId, 'assistant', answer, run.id);
      return answer;
    };
    const done = await waitForRun(x.ws, run.id, chatLimits.waitMs);
    if (done) return { reply: await finish(done), runId: run.id, status: done.status, pending: false };
    // Too slow: answer later. The widget polls GET /messages and shows the reply when it is stored.
    void waitForRun(x.ws, run.id, chatLimits.backgroundMs).then(d => (d ? finish(d) : undefined)).catch(e => req.log.warn({ err: e?.message }, 'chat background wait failed'));
    return { reply: null, runId: run.id, status: 'running', pending: true };
  });
}

/** The embeddable chat bubble: plain JavaScript, no dependencies, styles scoped to its own shadow root. */
export function widgetScript(p: { base: string; workflowId: string; greeting: string; title: string }): string {
  const cfg = JSON.stringify(p).replace(/</g, '\\u003c');
  return `/* EstraFlow chat widget */
(function () {
  if (window.__estraflowChat && window.__estraflowChat[${JSON.stringify(p.workflowId)}]) return;
  (window.__estraflowChat = window.__estraflowChat || {})[${JSON.stringify(p.workflowId)}] = true;
  var C = ${cfg};
  var url = C.base + '/chat/' + encodeURIComponent(C.workflowId) + '/messages';
  var KEY = 'estraflow-chat-' + C.workflowId;
  var sid = null;
  try { sid = localStorage.getItem(KEY); } catch (e) {}
  if (!sid || !/^[A-Za-z0-9_-]{8,64}$/.test(sid)) {
    sid = 's' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { localStorage.setItem(KEY, sid); } catch (e) {}
  }
  var host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483000';
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
  root.innerHTML = '<style>' +
    '.b{width:56px;height:56px;border-radius:50%;border:0;background:#7c6cff;color:#fff;font:600 22px system-ui;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.25)}' +
    '.p{display:none;position:absolute;right:0;bottom:70px;width:min(360px,calc(100vw - 40px));height:480px;background:#fff;color:#111;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.25);flex-direction:column;overflow:hidden;font:14px/1.45 system-ui,sans-serif}' +
    '.p.o{display:flex}.h{background:#7c6cff;color:#fff;padding:12px 14px;font-weight:600}.l{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px}' +
    '.m{max-width:85%;padding:8px 11px;border-radius:12px;white-space:pre-wrap;word-wrap:break-word}.u{align-self:flex-end;background:#7c6cff;color:#fff}.a{align-self:flex-start;background:#f0f1f5}' +
    '.f{display:flex;border-top:1px solid #e5e7ee}.f input{flex:1;border:0;padding:12px;font:inherit;outline:none}.f button{border:0;background:none;color:#7c6cff;font-weight:600;padding:0 14px;cursor:pointer}' +
    '.s{font-size:11px;color:#888;text-align:center;padding:4px}</style>' +
    '<div class="p" role="dialog" aria-label="Chat"><div class="h"></div><div class="l" aria-live="polite"></div>' +
    '<form class="f"><input maxlength="2000" placeholder="Write a message" aria-label="Message"><button type="submit">Send</button></form><div class="s">Powered by EstraFlow</div></div>' +
    '<button class="b" aria-label="Open chat">&#128172;</button>';
  var panel = root.querySelector('.p'), list = root.querySelector('.l'), form = root.querySelector('form'), input = root.querySelector('input');
  root.querySelector('.h').textContent = C.title;
  function add(role, text) {
    var d = document.createElement('div'); d.className = 'm ' + (role === 'user' ? 'u' : 'a'); d.textContent = text;
    list.appendChild(d); list.scrollTop = list.scrollHeight; return d;
  }
  var loaded = false, seen = 0;
  function load() {
    return fetch(url + '?sessionId=' + encodeURIComponent(sid)).then(function (r) { return r.json(); }).then(function (j) {
      list.innerHTML = ''; add('assistant', j.greeting || C.greeting);
      (j.messages || []).forEach(function (m) { add(m.role, m.content); }); seen = (j.messages || []).length;
    }).catch(function () { list.innerHTML = ''; add('assistant', C.greeting); });
  }
  function poll(tries) {
    if (tries <= 0) return;
    setTimeout(function () {
      fetch(url + '?sessionId=' + encodeURIComponent(sid)).then(function (r) { return r.json(); }).then(function (j) {
        var msgs = j.messages || [];
        if (msgs.length > seen && msgs[msgs.length - 1].role === 'assistant') { load(); } else { poll(tries - 1); }
      }).catch(function () { poll(tries - 1); });
    }, 5000);
  }
  root.querySelector('.b').addEventListener('click', function () {
    panel.classList.toggle('o');
    if (panel.classList.contains('o')) { if (!loaded) { loaded = true; load(); } input.focus(); }
  });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = input.value.trim(); if (!text) return;
    input.value = ''; add('user', text); var wait = add('assistant', '…');
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: sid, message: text }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (!x.ok) { wait.textContent = x.j.error || 'Sorry, that did not work.'; return; }
        seen += 2;
        if (x.j.pending) { wait.textContent = 'Still working on it…'; seen -= 1; poll(60); } else { wait.textContent = x.j.reply; }
      })
      .catch(function () { wait.textContent = 'Could not reach the chat. Check your connection.'; });
  });
  (document.body ? Promise.resolve() : new Promise(function (r) { document.addEventListener('DOMContentLoaded', r); })).then(function () { document.body.appendChild(host); });
})();
`;
}
