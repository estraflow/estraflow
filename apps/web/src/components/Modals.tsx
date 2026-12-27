import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import {
  CONNECTORS, STEPS, toolName, triggerSummary, workflowIssues, writesTo,
} from '@estraflow/core';
import { setState, useStore } from '../state/store';
import {
  can, closeModal, confirmDelete, connectMode, createFromRecipe, newWorkflow, openConsent, publish, removeConnection, runTest,
  startOAuth, submitConsent, submitTokenConnection, toast,
} from '../state/actions';
import { NewWorkspaceModal, PasswordModal, TwoFactorModal } from './Account';
import { VersionsModal } from './Versions';
import { BuildModal } from './AiPage';
import { appsUsed, connFor } from '../state/derive';
import { FIELD_HELP, PLANNED, SAMPLE_ACCOUNT, TOKEN_FIELDS, appBlurb } from '../lib/catalog';
import { timeAgo } from '../lib/util';
import { Ic, JsonView, Modal, copyText } from './common';
import { RecipeCard } from './Home';
import { TryItModal, TurnOnModal } from './TryIt';
import type { Recipe } from '../lib/words';

export function Modals() {
  const modal = useStore(s => s.modal);
  const consent = useStore(s => s.consent);
  return (
    <>
      {modal === 'templates' && <TemplatesModal />}
      {modal === 'tryit' && <TryItModal />}
      {modal === 'turnon' && <TurnOnModal />}
      {modal === 'connections' && <ConnectionsModal />}
      {modal === 'versions' && <VersionsModal />}
      {modal === 'twofactor' && <TwoFactorModal />}
      {modal === 'password' && <PasswordModal />}
      {modal === 'newworkspace' && <NewWorkspaceModal />}
      {modal === 'build' && <BuildModal />}
      {modal === 'publish' && <PublishModal />}
      {modal === 'shortcuts' && <ShortcutsModal />}
      {modal === 'export' && <ExportModal />}
      {modal === 'delete' && <DeleteModal />}
      {consent && <ConsentModal key={consent.app + (consent.reconnectId ?? '')} />}
    </>
  );
}

/* ------------------------------------------------------------- templates */

function TemplatesModal() {
  const templates = useStore(s => s.templates) as Recipe[];
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <Modal title="Templates" onClose={closeModal}>
      <p className="muted" style={{ marginTop: 0 }}>Ready-made workflows. Pick one, change anything you like, then turn it on.</p>
      <div className="rgrid">
        {templates.map(t => <RecipeCard key={t.id} t={t} busy={busy === t.id} onUse={() => { setBusy(t.id); void createFromRecipe(t.id).finally(() => setBusy(null)); }} />)}
      </div>
      <button className="linkbtn" style={{ marginTop: 12 }} onClick={() => void newWorkflow()}>Or start from scratch</button>
    </Modal>
  );
}

/* ----------------------------------------------------------- connections */

function ConnectionsModal() {
  const conns = useStore(s => s.connections);
  const wf = useStore(s => s.wf);
  const editor = can('editor');
  const [q, setQ] = useState('');
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (text: string) => words.every(w => text.toLowerCase().includes(w));
  const byCat = PLANNED.filter(x => hit(`${x.name} ${x.cat}`)).reduce<Record<string, typeof PLANNED>>((a, x) => { (a[x.cat] ??= []).push(x); return a; }, {});
  // Apps this automation uses first, then connected ones, then A–Z.
  const rank = (k: string) => (wf?.doc.nodes.some(n => STEPS[n.type]?.conn === k) ? 2 : 0) + (conns.some(c => c.app === k) ? 1 : 0);
  const apps = Object.entries(CONNECTORS).filter(([k, C]) => !C.later && hit(`${C.name} ${C.apps ?? ''} ${appBlurb(k, C.scopes)}`))
    .sort((a, b) => rank(b[0]) - rank(a[0]) || a[1].name.localeCompare(b[1].name));
  return (
    <Modal title="Your apps" onClose={closeModal}>
      <p className="muted" style={{ marginTop: 0 }}>Connect an app once and every workflow can use it. You sign in with the app itself, so EstraFlow never sees your password.</p>
      <input className="appsearch" autoFocus placeholder="Search apps: Shopify, invoices, WhatsApp…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search apps" />
      {!apps.length && <p className="muted">No app matches “{q}”. You can still reach any app with an API using the web request step (turn off Easy mode).</p>}
      <div className="appcards">
        {apps.map(([k, C]) => {
          const list = conns.filter(c => c.app === k);
          const used = !!wf?.doc.nodes.some(n => STEPS[n.type]?.conn === k);
          return (
            <div key={k} className="appcard">
              <div className="crow">
                <Ic glyph={C.glyph} color={C.color} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <b>{C.name}</b>{used && <span className="used">used in this workflow</span>}
                  <div className="muted small">{appBlurb(k, C.scopes)}</div>
                </div>
                {editor && !list.length && <button className="btn small primary" onClick={() => openConsent(k)}>Connect</button>}
              </div>
              {k === 'microsoft' && <MsAdminLine />}
              {list.map(c => (
                <div key={c.id} className="cacct">
                  <span className={'dot ' + (c.status === 'active' ? 'success' : 'error')} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {c.status === 'active' ? <>Connected as <b>{c.account}</b></> : <><b>{c.account}</b> <span className="bad">needs you to sign in again</span></>}
                    {!c.real && <span className="tagpill sim" title="A demo account: nothing is really sent">Demo</span>}
                  </div>
                  {editor && (c.status === 'active'
                    ? <button className="btn small" onClick={() => void removeConnection(c.id)}>Disconnect</button>
                    : <button className="btn small primary" onClick={() => openConsent(c.app, { reconnectId: c.id })}>Reconnect</button>)}
                </div>
              ))}
              {editor && list.length > 0 && <button className="linkbtn small" onClick={() => openConsent(k)}>+ Add another {C.name} account</button>}
            </div>
          );
        })}
      </div>
      {Object.keys(byCat).length > 0 && <h4 style={{ margin: '18px 0 8px' }}>Coming soon</h4>}
      {Object.entries(byCat).map(([cat, list]) => (
        <div key={cat}>
          <div className="subgroup" style={{ margin: '10px 0 6px' }}>{cat}</div>
          <div className="catalog">
            {list.map(x => <span key={x.name} className="catitem"><Ic glyph={x.glyph} color={x.color} />{x.name}</span>)}
          </div>
        </div>
      ))}
    </Modal>
  );
}

/** Microsoft work accounts: many companies let only IT approve new apps. One link lets the admin approve EstraFlow for everyone. */
let msLink: Promise<string | null> | null = null;
function MsAdminLine() {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    msLink ??= api.microsoftAdminLink().then(r => r.url ?? null).catch(() => null);
    let alive = true;
    void msLink.then(u => { if (alive) setUrl(u); });
    return () => { alive = false; };
  }, []);
  if (!url) return null;
  return (
    <div className="msadmin">
      <span>Work account? If your company needs IT to approve new apps, send your IT admin this link once.</span>
      <button type="button" className="btn small" onClick={() => void copyText(url, 'Approval link copied')}>Copy approval link</button>
    </div>
  );
}

function ConsentModal() {
  const c = useStore(s => s.consent)!;
  const conns = useStore(s => s.connections);
  const mode = useStore(s => connectMode(c.app, s.oauthApps));
  const C = CONNECTORS[c.app];
  const re = c.reconnectId ? conns.find(x => x.id === c.reconnectId) : undefined;
  const serverFields = useStore(s => s.oauthApps?.find(a => a.app === c.app)?.fields);
  const help = FIELD_HELP[c.app] ?? {};
  const fields: { k: string; l: string; h?: string; secret?: boolean; optional?: boolean }[] = (serverFields?.length
    ? serverFields.map(f => ({ k: f.k, l: f.l ?? f.label ?? f.k, secret: f.secret ?? !/(id|domain|verifyToken)$/i.test(f.k), optional: f.required === false }))
    : (TOKEN_FIELDS[c.app] ?? [{ k: 'token', l: 'API key', secret: true }]).filter(f => f.k !== 'account'))
    .map(f => ({ ...f, l: help[f.k]?.l ?? f.l.replace(/\s*\((system user|e\.g\.[^)]*)\)/g, ''), h: help[f.k]?.h }));
  const [name, setName] = useState(re?.account ?? '');
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  if (!C) return null;
  const close = () => setState({ consent: null });
  const blurb = appBlurb(c.app, C.scopes);

  if (mode === 'oauth') {
    return (
      <Modal title={(re ? 'Reconnect ' : 'Connect ') + C.name} narrow onClose={close} closeLabel="Cancel">
        <div className="consent simple">
          <Ic glyph={C.glyph} color={C.color} className="big" />
          {c.started ? <>
            <p><b>Finish signing in to {C.name} in the window that opened.</b></p>
            <p className="muted small">This page updates by itself when you are done.</p>
            <div className="spinner" aria-hidden="true" />
          </> : <>
            <p><b>Sign in with {C.name}</b> so EstraFlow can {blurb.charAt(0).toLowerCase() + blurb.slice(1).replace(/ · /g, ', ')}.</p>
            <p className="muted small">EstraFlow never sees your password.</p>
          </>}
          {c.app === 'microsoft' && <MsAdminLine />}
        </div>
        <div className="row" style={{ marginTop: 14, justifyContent: 'center' }}>
          <button className="btn primary" onClick={() => void startOAuth()}>{c.started ? 'Open the sign-in window again' : `Continue with ${C.name}`}</button>
          <button className="btn" onClick={close}>Cancel</button>
        </div>
      </Modal>
    );
  }

  if (mode === 'simulated') {
    const useDemo = async () => { setBusy(true); await submitConsent(re?.account ?? SAMPLE_ACCOUNT[c.app] ?? `Demo ${C.name} account`); setBusy(false); };
    return (
      <Modal title={'Try ' + C.name} narrow onClose={close} closeLabel="Cancel">
        <div className="consent simple">
          <Ic glyph={C.glyph} color={C.color} className="big" />
          <p>Try EstraFlow with a demo {C.name} account. Nothing is really sent, and you can connect your own account any time.</p>
        </div>
        <div className="row" style={{ marginTop: 14, justifyContent: 'center' }}>
          <button className="btn primary" disabled={busy} onClick={() => void useDemo()}>Use demo account</button>
          <button className="btn" onClick={close}>Cancel</button>
        </div>
      </Modal>
    );
  }

  const submit = async () => {
    for (const f of fields) if (!f.optional && !vals[f.k]?.trim()) return toast('Fill in ' + f.l + '.');
    const secret: Record<string, string> = {};
    for (const f of fields) if (vals[f.k]?.trim()) secret[f.k] = vals[f.k].trim();
    setBusy(true);
    await submitTokenConnection(name.trim() || `${C.name} account`, secret);
    setBusy(false);
  };
  return (
    <Modal title={(re ? 'Reconnect ' : 'Connect ') + C.name} narrow onClose={close} closeLabel="Cancel">
      <form onSubmit={e => { e.preventDefault(); void submit(); }}>
        <div className="consent">
          <div className="chead"><Ic glyph={C.glyph} color={C.color} /><div><b>{C.name}</b><div className="muted small">{blurb}</div></div></div>
          {fields.map(f => (
            <label key={f.k} className="field"><span>{f.l}</span>
              <input type={f.secret ? 'password' : 'text'} autoComplete="off" value={vals[f.k] ?? ''} onChange={e => setVals(v => ({ ...v, [f.k]: e.target.value }))} />
              {f.h && <small><b>Where do I find this?</b> {f.h}</small>}
            </label>
          ))}
          <label className="field"><span>Name for this account (optional)</span>
            <input value={name} placeholder={`e.g. ${C.name} – Sales`} onChange={e => setName(e.target.value)} />
          </label>
          <p className="muted small" style={{ margin: 0 }}>Kept safe and encrypted. You won't see it again here.</p>
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
          <button type="button" className="btn" onClick={close}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}

/* --------------------------------------------------------------- publish */

function PublishModal() {
  const wf = useStore(s => s.wf);
  const conns = useStore(s => s.connections);
  const [busy, setBusy] = useState(false);
  if (!wf) return null;
  const blocking = workflowIssues(wf.doc, conns);
  const lr = wf.lastRun;
  const w = writesTo(wf.doc);
  const apps = appsUsed(wf.doc);
  const trig = wf.doc.nodes.find(n => STEPS[n.type]?.trigger);
  const origin = window.location.origin;
  let detail: ReactNode = null;
  if (trig?.type === 'trigger.form') detail = <>Form link: <code>{`${origin}/forms/${wf.id}`}</code></>;
  else if (trig?.type === 'trigger.webhook') detail = <>Webhook URL: <code>{`POST ${origin}/hooks/${wf.id}`}</code></>;
  else if (trig?.type === 'trigger.mailbox') detail = <>Address: <code>{trig.config.address}</code></>;
  else if (trig?.type === 'trigger.razorpay') detail = 'After you publish, we show a link to paste into Razorpay.';
  else if (trig?.type === 'trigger.stripe') detail = 'After you publish, we show a link to paste into Stripe.';
  else if (trig?.type === 'trigger.schedule') detail = 'EstraFlow creates the schedule when you publish.';
  const accountsOk = wf.doc.nodes.filter(n => STEPS[n.type]?.conn).every(n => connFor(conns, n)?.status === 'active');
  type Row = { pi: 'ok' | 'warn' | 'bad' | 'info'; t: string; d: ReactNode };
  const rows: (Row | null)[] = [
    { pi: 'info', t: 'Starts', d: <>{triggerSummary(wf.doc)}{detail && <><br />{detail}</>}</> },
    blocking.length
      ? { pi: 'bad', t: `${blocking.length} thing${blocking.length > 1 ? 's' : ''} to fix`, d: <>{blocking.slice(0, 4).map((x, i) => { const n = x.nodeId ? wf.doc.nodes.find(m => m.id === x.nodeId) : undefined; return <span key={i}>{i > 0 && <br />}{n ? `${STEPS[n.type]?.label ?? n.type}: ` : ''}{x.text}</span>; })}</> }
      : { pi: 'ok', t: 'Every step is set up', d: 'No missing fields or accounts.' },
    apps.length ? { pi: accountsOk ? 'ok' : 'bad', t: 'Accounts', d: apps.map(a => CONNECTORS[a]?.name ?? a).join(', ') + (accountsOk ? ' connected' : ': some still need an account') } : null,
    !lr ? { pi: 'warn', t: 'No test run yet', d: 'Recommended: run a test first so you know it works.' }
      : lr.status === 'success' ? { pi: 'ok', t: 'Last test passed', d: `${timeAgo(lr.at)}${lr.version !== wf.version ? ' (before your latest changes)' : ''}` }
        : { pi: 'warn', t: 'Last test did not succeed', d: `Status: ${lr.status}. Fix it and run again.` },
    w.length ? { pi: 'info', t: 'Writes to', d: w.join(', ') + '. Real messages will be sent once it is live.' } : null,
    { pi: 'info', t: 'Your AI', d: wf.ai.enabled ? <>Available to AI apps as <code>{toolName(wf.name)}</code></> : 'Not available to AI apps (you can turn this on any time)' },
  ];
  const go = async () => { setBusy(true); await publish(); setBusy(false); };
  return (
    <Modal title={wf.status === 'draft' ? `Publish “${wf.name}”` : `Publish changes (version ${wf.version})`} narrow onClose={closeModal}>
      {rows.filter((r): r is Row => !!r).map(r => (
        <div key={r.t} className="pubrow">
          <span className={'pi ' + r.pi} aria-hidden="true">{{ ok: '✓', warn: '!', bad: '✕', info: 'i' }[r.pi]}</span>
          <div><b>{r.t}</b><span className="small muted">{r.d}</span></div>
        </div>
      ))}
      {!lr && <div className="row" style={{ marginTop: 10 }}><button className="btn small" onClick={() => { closeModal(); void runTest(); }}>Run a test first</button></div>}
      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn primary" disabled={!!blocking.length || busy} onClick={() => void go()}>
          {busy ? 'Publishing…' : wf.status === 'draft' ? 'Publish' : `Publish version ${wf.version}`}
        </button>
        <button className="btn" onClick={closeModal}>Cancel</button>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------- shortcuts, export */

function ShortcutsModal() {
  const rows: [string, ReactNode][] = [
    ['Command palette: run, add steps, go anywhere', <><kbd>⌘</kbd> <kbd>K</kbd></>],
    ['Search steps', <kbd>/</kbd>],
    ['Run test', <><kbd>⌘</kbd> <kbd>Enter</kbd></>],
    ['Undo / redo', <><kbd>⌘</kbd> <kbd>Z</kbd> · <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>Z</kbd></>],
    ['Delete the selected step or connection', <kbd>Del</kbd>],
    ['Duplicate the selected step', <><kbd>⌘</kbd> <kbd>D</kbd></>],
    ['Tidy up layout', <><kbd>⇧</kbd> <kbd>T</kbd></>],
    ['Fit to screen', <><kbd>⇧</kbd> <kbd>1</kbd></>],
    ['Insert data from earlier steps', <>type <kbd>{'{{'}</kbd></>],
    ['Deselect, close', <kbd>Esc</kbd>],
  ];
  return (
    <Modal title="Keyboard shortcuts" narrow onClose={closeModal}>
      <div className="keys">{rows.map(([a, b]) => <span key={a} style={{ display: 'contents' }}><span>{a}</span><span>{b}</span></span>)}</div>
    </Modal>
  );
}

function ExportModal() {
  const wf = useStore(s => s.wf);
  if (!wf) return null;
  const doc = { id: wf.id, name: wf.name, description: wf.description, version: wf.version, status: wf.status, ai: { ...wf.ai, toolName: toolName(wf.name) }, doc: wf.doc };
  const copy = async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(doc, null, 2)); toast('Copied'); }
    catch { toast('Copy failed. Select the text instead.'); }
  };
  return (
    <Modal title="Workflow JSON" onClose={closeModal} actions={<button className="btn small" onClick={() => void copy()}>Copy</button>}>
      <p className="muted" style={{ marginTop: 0 }}>This is the versioned document the engine stores and runs (see docs/architecture.md).</p>
      <JsonView value={doc} />
    </Modal>
  );
}

/* ---------------------------------------------------------------- delete */

/** Deleting an automation needs the person's password (or, without one, the automation's exact name). */
function DeleteModal() {
  const target = useStore(s => s.deleteTarget);
  const me = useStore(s => s.me);
  const [hasPw, setHasPw] = useState<boolean | null>(null);
  const [value, setValue] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.hasPassword().then(r => setHasPw(r.hasPassword), () => setHasPw(true)); }, []);
  if (!target) return null;
  const close = () => setState({ modal: null, deleteTarget: null });
  const go = async () => {
    setBusy(true); setErr(null);
    const e = await confirmDelete(target.id, hasPw === false ? { confirmName: value } : { password: value });
    setBusy(false); if (e) setErr(e);
  };
  const ready = hasPw === false ? value.trim() === target.name.trim() : value.length > 0;
  return (
    <Modal title="Delete this workflow?" onClose={close}>
      <p style={{ marginTop: 0 }}><b>“{target.name}”</b> will stop running and be deleted with its versions and activity. This cannot be undone.</p>
      {hasPw === null ? <p className="muted">Checking…</p> : (
        <form onSubmit={e => { e.preventDefault(); if (ready && !busy) void go(); }}>
          <label className="field">
            <span>{hasPw ? `Your password${me?.user.email ? ` (${me.user.email})` : ''}` : `Type the workflow’s name to confirm: ${target.name}`}</span>
            <input autoFocus type={hasPw ? 'password' : 'text'} autoComplete={hasPw ? 'current-password' : 'off'} value={value} onChange={e => setValue(e.target.value)} />
          </label>
          {err && <p className="bad small" role="alert">{err}</p>}
          <div className="row gap" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={close}>Cancel</button>
            <button type="submit" className="btn danger" disabled={!ready || busy}>{busy ? 'Deleting…' : 'Delete workflow'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

