/** "Try it" (a preview run that sends nothing) and "Turn on" (one switch with a plain summary first). */
import { useEffect, useRef, useState } from 'react';
import { STEPS, runIssues, workflowIssues, type Workflow } from '@estraflow/core';
import { api, type RunWithSteps } from '../api';
import { useStore } from '../state/store';
import { closeModal, decideRun, openModal, errMsg, flushSave, publish, select } from '../state/actions';
import { runActive } from '../state/derive';
import { orderOf, toRecipe } from '../lib/flow';
import { andList, appNames, sentence, triggerSentence } from '../lib/words';
import { Modal, CopyBox } from './common';
import { RunSteps } from './Activity';

/** Runs a preview of a saved automation and shows what would happen, as a checklist. */
export function TryItPanel({ wf, onTurnOn, autoStart = true }: { wf: Workflow; onTurnOn?: () => void; autoStart?: boolean }) {
  const conns = useStore(s => s.connections);
  const [run, setRun] = useState<RunWithSteps | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const started = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const issues = runIssues(wf.doc, conns);

  const poll = async (id: string) => {
    for (let i = 0; i < 120 && alive.current; i++) {
      await new Promise(r => setTimeout(r, i < 5 ? 400 : 900));
      try {
        const r = await api.getRun(id);
        if (!alive.current) return;
        setRun(r);
        if (!runActive(r) || r.status === 'waiting') return;
      } catch (e) { setErr(errMsg(e)); return; }
    }
  };
  const start = async () => {
    if (issues.length) return;
    setBusy(true); setErr(null); setRun(null);
    try {
      const r = await api.startRun(wf.id, { preview: true, useLatest: true });
      const rr: RunWithSteps = { ...r, steps: (r as Partial<RunWithSteps>).steps ?? [] };
      setRun(rr);
      await poll(r.id);
    } catch (e) { setErr(errMsg(e)); }
    setBusy(false);
  };
  useEffect(() => { if (autoStart && !issues.length && !started.current) { started.current = true; void start(); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  if (issues.length) {
    return (
      <div className="tryit">
        <p><b>A few things to finish first:</b></p>
        <ul className="checklist">
          {issues.slice(0, 6).map((i, k) => {
            const n = i.nodeId ? wf.doc.nodes.find(x => x.id === i.nodeId) : undefined;
            return <li key={k} className="ck todo"><span className="cki">!</span><div>{n ? <><b>{sentence(wf.doc, n)}</b>: </> : null}{i.text.replace(/“|”/g, '')}
              {n && <> <button className="linkbtn small" onClick={() => { closeModal(); select({ node: n.id }); }}>Fix</button></>}</div></li>;
          })}
        </ul>
      </div>
    );
  }
  const done = run && !runActive(run);
  const waiting = run?.status === 'waiting';
  return (
    <div className="tryit">
      <p className="muted small" style={{ marginTop: 0 }}>A try-out uses sample data. Nothing is really sent.</p>
      {!run && busy && <p className="muted">Trying it…</p>}
      {err && <div className="errbox">{err}</div>}
      {run && <RunSteps run={run} doc={wf.doc} />}
      {run && runActive(run) && !waiting && <p className="muted small">Working…</p>}
      {waiting && (
        <div className="notice" style={{ marginTop: 8 }}>
          It would wait for your OK here. <button className="btn small ok" onClick={() => void decideRun(run!.id, true).then(() => poll(run!.id))}>Approve and carry on</button>
        </div>
      )}
      <div className="row" style={{ marginTop: 14 }}>
        {done && run!.status === 'success' && onTurnOn && <button className="btn primary" onClick={onTurnOn}>Looks good — turn it on</button>}
        {(done || err) && <button className="btn" onClick={() => void start()}>Try again</button>}
        {!run && !busy && <button className="btn primary" onClick={() => void start()}>Try it</button>}
      </div>
    </div>
  );
}

export function TryItModal() {
  const wf = useStore(s => s.wf);
  const [ready, setReady] = useState(false);
  useEffect(() => { void flushSave().then(() => setReady(true)); }, []);
  if (!wf) return null;
  return (
    <Modal title="Try it" narrow onClose={closeModal}>
      {ready ? <TryItPanel wf={wf} onTurnOn={wf.status === 'live' && !wf.changed ? undefined : () => openModal('turnon')} /> : <p className="muted">Saving…</p>}
    </Modal>
  );
}

/** The plain summary shown before turning an automation on. */
export function TurnOnSummary({ wf }: { wf: Workflow }) {
  const r = toRecipe(wf.doc);
  const steps = orderOf(r).filter(n => !STEPS[n.type]?.trigger).slice(0, 8);
  const apps = appNames(wf.doc);
  return (
    <div className="tosum">
      <p><b>{triggerSentence(wf.doc)}</b>, EstraFlow will:</p>
      <ol>{steps.map(n => <li key={n.id}>{sentence(wf.doc, n)}</li>)}</ol>
      {apps.length > 0 && <p>It uses your {andList(apps)} account{apps.length > 1 ? 's' : ''}.</p>}
      <p className="muted">You can turn it off any time.</p>
    </div>
  );
}

export function TurnOnModal() {
  const wf = useStore(s => s.wf);
  const conns = useStore(s => s.connections);
  const [busy, setBusy] = useState(false);
  const [on, setOn] = useState(false);
  if (!wf) return null;
  const blocking = workflowIssues(wf.doc, conns);
  const trig = wf.doc.nodes.find(n => STEPS[n.type]?.trigger);
  const go = async () => { setBusy(true); const ok = await publish(true); setBusy(false); if (ok) setOn(true); };
  if (on) {
    return (
      <Modal title="It's on" narrow onClose={closeModal}>
        <p>EstraFlow now does this for you. You will see everything it does under <b>Activity</b>.</p>
        {trig?.type === 'trigger.form' && <><p className="small">Share your form with customers:</p><CopyBox value={`${location.origin}/forms/${wf.id}`} /></>}
        {trig?.type === 'trigger.mailbox' && <><p className="small">Forward emails to:</p><CopyBox value={trig.config.address} /></>}
        <div className="row" style={{ marginTop: 14 }}><button className="btn primary" onClick={closeModal}>Done</button></div>
      </Modal>
    );
  }
  return (
    <Modal title={wf.status === 'live' ? 'Turn on your changes' : `Turn on “${wf.name}”`} narrow onClose={closeModal}>
      <TurnOnSummary wf={wf} />
      {blocking.length > 0 && (
        <div className="sneed"><b>Finish these first</b><ul>{blocking.slice(0, 5).map((b, i) => {
          const n = b.nodeId ? wf.doc.nodes.find(x => x.id === b.nodeId) : undefined;
          return <li key={i}>{n ? `${sentence(wf.doc, n)}: ` : ''}{b.text.replace(/“|”/g, '')} {n && <button className="linkbtn small" onClick={() => { closeModal(); select({ node: n.id }); }}>Fix</button>}</li>;
        })}</ul></div>
      )}
      {!wf.lastRun && !blocking.length && <p className="small muted">Tip: press <b>Try it</b> first to see what it would do.</p>}
      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn primary big" disabled={!!blocking.length || busy} onClick={() => void go()}>{busy ? 'Turning on…' : 'Turn on'}</button>
        <button className="btn" onClick={closeModal}>Not now</button>
      </div>
    </Modal>
  );
}
