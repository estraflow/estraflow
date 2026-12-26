/** Test chat for an AI agent step: send a message, watch its tool calls live, approve actions, read the reply. */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { STEPS, type StepRun } from '@estraflow/core';
import { api, isMissing, type RunWithSteps } from '../api';
import { getState, useStore, setState } from '../state/store';
import { errMsg, flushSave } from '../state/actions';
import { runActive } from '../state/derive';
import { asAgentOutput, isAgentSub, subToolName, toolLook, type AgentOutput, type ToolCall } from '../lib/agent';
import { JsonView } from './common';

interface Turn { id: string; message: string; runId?: string; run?: RunWithSteps; error?: string; missing?: boolean }
const newSession = () => 'chat_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** Tool calls of an agent step: from its output when done, from its live "Agent › …" sub-steps while running. */
export function liveCalls(run: RunWithSteps | undefined, nodeId: string): { calls: (ToolCall & { live?: StepRun['status'] })[]; waiting?: StepRun } {
  if (!run) return { calls: [] };
  const subs = (run.steps ?? []).filter(s => isAgentSub(s) && s.nodeId === nodeId);
  const main = (run.steps ?? []).find(s => !isAgentSub(s) && s.nodeId === nodeId);
  const out = asAgentOutput(main?.output);
  const waiting = subs.find(s => s.status === 'waiting');
  if (out?.toolCalls && !runActive(run)) return { calls: out.toolCalls, waiting };
  return {
    calls: subs.map(s => ({
      tool: subToolName(s), input: s.input, output: s.output ?? (s.error ? { error: s.error } : undefined), ms: s.ms ?? undefined,
      status: s.status === 'error' ? 'error' : s.status === 'rejected' ? 'declined' : s.status === 'skipped' ? 'skipped' : 'ok', live: s.status,
    })),
    waiting,
  };
}

const STATUS_TXT: Record<string, string> = { ok: 'done', error: 'failed', declined: 'declined', skipped: 'skipped', running: 'running…', waiting: 'needs approval' };

/** Collapsible list of tool calls with input, output, status and time. */
export function ToolCalls({ calls, open: startOpen }: { calls: (ToolCall & { live?: string })[]; open?: boolean }) {
  if (!calls.length) return null;
  return (
    <details className="tcalls" open={startOpen}>
      <summary>{calls.length} tool call{calls.length > 1 ? 's' : ''}</summary>
      <ol>
        {calls.map((c, i) => {
          const st = c.live === 'running' || c.live === 'waiting' ? c.live : c.status;
          const look = toolLook(c.tool.includes(':') ? c.tool : STEPS[c.tool] ? 'step:' + c.tool : c.tool);
          return (
            <li key={i} className={'tcall s-' + st}>
              <details>
                <summary>
                  <span className={'dot ' + (st === 'ok' ? 'success' : st === 'declined' ? 'rejected' : st)} />
                  <span className="aic" style={{ background: look.color }} aria-hidden="true">{look.glyph}</span>
                  <span className="tc-name">{look.label === c.tool ? c.tool : look.label}</span>
                  <span className="tc-st">{STATUS_TXT[st] ?? st}</span>
                  {c.ms != null && <span className="tc-ms">{c.ms}ms</span>}
                </summary>
                {c.input !== undefined && <><div className="tlabel">Input</div><JsonView value={c.input} /></>}
                {c.output !== undefined && <><div className="tlabel">Output</div><JsonView value={c.output} /></>}
              </details>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

const STOP_TXT: Record<string, string> = { done: 'Finished', max_steps: 'Stopped at the tool-call limit', time_limit: 'Stopped at the time limit', refusal: 'The AI declined to do this', error: 'Stopped on an error' };
/** "Finished · 3 tool calls · memory: recalled 2, stored 1". */
export function AgentFooter({ out }: { out: AgentOutput }) {
  const bits: string[] = [];
  if (out.stoppedBecause) bits.push(STOP_TXT[out.stoppedBecause] ?? out.stoppedBecause);
  if (typeof out.steps === 'number') bits.push(`${out.steps} step${out.steps === 1 ? '' : 's'}`);
  if (out.memory && (out.memory.recalled != null || out.memory.stored != null)) {
    bits.push(`memory${out.memory.backend ? ` (${out.memory.backend})` : ''}: recalled ${out.memory.recalled ?? 0}, stored ${out.memory.stored ?? 0}`);
  }
  return bits.length ? <div className="afoot">{bits.join(' · ')}</div> : null;
}

export function AgentChat() {
  const nodeId = useStore(s => s.agentChat);
  const wf = useStore(s => s.wf);
  const node = wf?.doc.nodes.find(n => n.id === nodeId);
  if (!wf || !node) return null;
  return <ChatDrawer key={node.id} wfId={wf.id} nodeId={node.id} nodeKey={node.key} />;
}

function ChatDrawer({ wfId, nodeId, nodeKey }: { wfId: string; nodeId: string; nodeKey: string }) {
  const [session, setSession] = useState(newSession);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const memory = useStore(s => s.wf?.doc.nodes.find(n => n.id === nodeId)?.config.memory || 'Off');
  const scroller = useRef<HTMLDivElement>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const alive = useRef(true);
  // Set on every mount: React's development mode mounts twice.
  useEffect(() => { alive.current = true; return () => { alive.current = false; timers.current.forEach(clearTimeout); }; }, []);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' }); }, [turns]);

  const patch = (id: string, p: Partial<Turn>) => setTurns(ts => ts.map(t => (t.id === id ? { ...t, ...p } : t)));
  const poll = (turnId: string, runId: string, delay = 600) => {
    const t = setTimeout(async () => {
      timers.current.delete(t);
      if (!alive.current) return;
      try {
        const r = await api.getRun(runId);
        if (!alive.current) return;
        patch(turnId, { run: r });
        if (runActive(r)) poll(turnId, runId, r.status === 'waiting' ? 1200 : 600);
        else setBusy(false);
      } catch (e) {
        if (!alive.current) return;
        patch(turnId, { error: errMsg(e) }); setBusy(false);
      }
    }, delay);
    timers.current.add(t);
  };

  const send = async () => {
    const message = text.trim();
    if (!message || busy) return;
    const id = Math.random().toString(36).slice(2);
    setTurns(ts => [...ts, { id, message }]);
    setText(''); setBusy(true);
    if (!(await flushSave())) { patch(id, { error: 'Could not save the workflow first. Try again.' }); setBusy(false); return; }
    try {
      const config = getState().wf?.doc.nodes.find(n => n.id === nodeId)?.config;
      const { runId } = await api.agentTest({ workflowId: wfId, nodeId, message, sessionId: session, config });
      patch(id, { runId });
      poll(id, runId, 300);
    } catch (e) {
      patch(id, isMissing(e) ? { missing: true } : { error: errMsg(e) });
      setBusy(false);
    }
  };
  const decide = async (runId: string, approved: boolean) => {
    setDeciding(true);
    try { await api.decide(runId, approved); }
    catch (e) { setTurns(ts => ts.map(t => (t.runId === runId ? { ...t, error: errMsg(e) } : t))); }
    finally { setDeciding(false); }
  };
  const reset = () => { timers.current.forEach(clearTimeout); timers.current.clear(); setTurns([]); setSession(newSession()); setBusy(false); };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
    if (e.key === 'Escape') { e.stopPropagation(); setState({ agentChat: null }); }
  };

  return (
    <section className="achat" aria-label="Test chat">
      <div className="achat-head">
        <span className="ic" style={{ background: 'var(--c-ai)' }} aria-hidden="true">AG</span>
        <div className="achat-title"><b>Test chat</b><span><code>{nodeKey}</code> · memory: {memory}</span></div>
        <button className="btn small" onClick={reset} disabled={!turns.length}>New conversation</button>
        <button className="btn small icon" onClick={() => setState({ agentChat: null })} aria-label="Close test chat">✕</button>
      </div>
      <div className="achat-body" ref={scroller}>
        {!turns.length && (
          <div className="achat-empty">
            <b>Talk to your agent</b>
            <p>Send a message as if you were a customer or a teammate. You will see each tool it uses, and approve actions that change data.</p>
            <p className="muted small">Test chats never really send anything from your apps.</p>
          </div>
        )}
        {turns.map(t => <TurnView key={t.id} t={t} nodeId={nodeId} deciding={deciding} onDecide={decide} />)}
      </div>
      <div className="achat-input">
        <textarea rows={2} value={text} placeholder="Write a message…  (Enter to send, Shift+Enter for a new line)" onChange={e => setText(e.target.value)} onKeyDown={onKey} aria-label="Message" />
        <button className="btn primary" onClick={() => void send()} disabled={busy || !text.trim()}>{busy ? 'Working…' : 'Send'}</button>
      </div>
    </section>
  );
}

function TurnView({ t, nodeId, deciding, onDecide }: { t: Turn; nodeId: string; deciding: boolean; onDecide: (runId: string, ok: boolean) => void }) {
  const run = t.run;
  const main = run?.steps?.find(s => !isAgentSub(s) && s.nodeId === nodeId);
  const out = asAgentOutput(main?.output);
  const { calls, waiting } = liveCalls(run, nodeId);
  const active = !t.error && !t.missing && (!run || runActive(run));
  const failed = run && (run.status === 'failed' || run.status === 'stopped');
  return (
    <div className="turn">
      <div className="bubble me">{t.message}</div>
      {calls.length > 0 && <ToolCalls calls={calls} open={active} />}
      {waiting && run?.status === 'waiting' && (
        <div className="approvebox inline">
          <b>The agent wants to use {toolLook(subToolName(waiting).includes(':') ? subToolName(waiting) : 'step:' + subToolName(waiting)).label}</b>
          {waiting.input != null && <JsonView value={waiting.input} />}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn ok small" disabled={deciding} onClick={() => onDecide(run.id, true)}>Approve</button>
            <button className="btn danger small" disabled={deciding} onClick={() => onDecide(run.id, false)}>Decline</button>
          </div>
        </div>
      )}
      {t.missing ? <div className="bubble agent note">Testing agents is not available yet. The agent service is still being switched on.</div>
        : t.error ? <div className="bubble agent err">{t.error}</div>
        : active ? <div className="bubble agent typing" aria-live="polite"><span /><span /><span /></div>
        : failed ? <div className="bubble agent err">{main?.error || run?.error || 'The run stopped.'}</div>
        : <div className="bubble agent">{out?.result || <span className="muted">The agent finished without a reply.</span>}</div>}
      {out && !active && <AgentFooter out={out} />}
      {!active && Array.isArray(main?.meta?.warnings) && (main!.meta!.warnings as unknown[]).length > 0 && (
        <details className="awarn"><summary>{(main!.meta!.warnings as unknown[]).length} note{(main!.meta!.warnings as unknown[]).length > 1 ? 's' : ''} from this run</summary>
          <ul>{(main!.meta!.warnings as unknown[]).map((w, i) => <li key={i}>{String(w)}</li>)}</ul></details>
      )}
    </div>
  );
}
