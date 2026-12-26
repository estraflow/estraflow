import { useEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent } from 'react';
import {
  CATS, CONNECTORS, STEPS, STEP_SETTINGS, ancestors, modelLabel, nodeIssues, stepColor, toolName, triggerOf,
  type DataTable, type FieldDef, type FlowNode, type Workflow, STEP_HELP, explainStep } from '@estraflow/core';
import { api } from '../api';
import { useStore } from '../state/store';
import {
  can, deleteSelected, duplicateSelected, go, openConsent, renameKey, setAi, setConfig, setConnection, setDescription,
} from '../state/actions';
import { appsUsed, connFor, lastOutput, refPaths, type RefPath } from '../state/derive';
import { Ic, JsonView } from './common';
import { AgentSettings } from './AgentPanel';
import { aiLive, useModels } from '../lib/models';

type FieldEl = HTMLInputElement | HTMLTextAreaElement;

export function Inspector() {
  const wf = useStore(s => s.wf);
  const sel = useStore(s => s.sel);
  if (!wf) return <aside className="right" aria-label="Inspector" />;
  let body;
  if (sel && 'edge' in sel) body = <EdgePanel wf={wf} edgeId={sel.edge} />;
  else {
    const n = sel && 'node' in sel ? wf.doc.nodes.find(x => x.id === sel.node) : undefined;
    body = n ? <StepPanel key={n.id} wf={wf} node={n} /> : <WorkflowPanel wf={wf} />;
  }
  return <aside className="right" aria-label="Inspector"><div className="insp">{body}</div></aside>;
}

function EdgePanel({ wf, edgeId }: { wf: Workflow; edgeId: string }) {
  const e = wf.doc.edges.find(x => x.id === edgeId);
  if (!e) return <WorkflowPanel wf={wf} />;
  const a = wf.doc.nodes.find(n => n.id === e.from), b = wf.doc.nodes.find(n => n.id === e.to);
  return (
    <>
      <div className="insp-head"><div><h3>Connection</h3>
        <div className="cat">{a?.key ?? '?'}{e.port !== 'out' ? ` (${e.port === 'true' ? 'yes' : 'no'})` : ''} → {b?.key ?? '?'}</div></div></div>
      <button className="btn danger" onClick={deleteSelected}>Delete connection</button>
    </>
  );
}

function WorkflowPanel({ wf }: { wf: Workflow }) {
  const conns = useStore(s => s.connections);
  const runs = useStore(s => s.runs);
  const settings = useStore(s => s.settings);
  const apps = appsUsed(wf.doc);
  const live = aiLive(settings);
  const model = settings ? modelLabel(undefined, settings.defaultModel) : 'your AI model';
  return (
    <>
      <div className="insp-head"><div><h3>Workflow</h3><div className="cat">Version {wf.version} · {wf.status === 'draft' ? 'draft' : wf.status}</div></div></div>
      <label className="field"><span>Description</span><textarea rows={3} value={wf.description || ''} onChange={e => setDescription(e.target.value)} /></label>
      <div className="stat">
        <div><b>{wf.doc.nodes.length}</b>steps</div>
        <div><b>{wf.doc.edges.length}</b>connections</div>
        <div><b>{runs.length}</b>test runs</div>
      </div>
      <div className="section"><h5>Available to AI</h5>
        <label className="tog"><input type="checkbox" checked={wf.ai.enabled} onChange={e => setAi({ enabled: e.target.checked })} />
          <span>Let Claude, ChatGPT and other AI apps run this workflow</span></label>
        {wf.ai.enabled && <small className="muted" style={{ display: 'block', margin: '-2px 0 8px 24px' }}>Your AI sees it as the tool <code>{toolName(wf.name)}</code></small>}
        <label className="tog"><input type="checkbox" checked={wf.ai.confirm} onChange={e => setAi({ confirm: e.target.checked })} />
          <span>Ask me to confirm before it sends or changes anything</span></label>
        <label className="tog"><input type="checkbox" checked={wf.ai.allowBuild} onChange={e => setAi({ allowBuild: e.target.checked })} />
          <span>Also let AI apps build and edit workflows (drafts only, never live until you publish)</span></label>
        <button className="btn small ai" onClick={() => go('/ai')}>How to connect your AI →</button>
      </div>
      {apps.length > 0 && (
        <div className="section"><h5>Accounts this workflow uses</h5>
          {apps.map(a => {
            const C = CONNECTORS[a];
            if (!C) return null;
            const ok = wf.doc.nodes.filter(n => STEPS[n.type]?.conn === a).every(n => connFor(conns, n)?.status === 'active');
            return (
              <div key={a} className="needrow">
                <Ic glyph={C.glyph} color={C.color} /><span style={{ flex: 1 }}>{C.name}</span>
                {ok ? <span className="okc">✓ connected</span> : <button className="btn small primary" onClick={() => openConsent(a)}>Connect</button>}
              </div>
            );
          })}
        </div>
      )}
      <div className="section"><h5>How to use</h5>
        <ol className="tips">
          <li>Hover a step and press <b>+</b> to add the next one, or press <b>+</b> on a connection to insert a step in between.</li>
          <li>Click a step to set it up. Type <code>{'{{'}</code> in a field to insert data from earlier steps.</li>
          <li>Press <b>Run test</b> and read the <b>Summary</b> of each step in the run panel.</li>
          <li>When it works, <b>Publish</b> to turn it on. <kbd>⌘K</kbd> finds anything; <kbd>⌘Z</kbd> undoes.</li>
        </ol>
      </div>
      <div className="section"><div className="notice">
        {live ? <>AI steps use <b>{model}</b>. In test runs nothing is really sent to your apps.</> : <>AI steps give demo answers for now. Add a key for any AI (Claude, OpenAI, Gemini or others) in <button className="chip" style={{ font: 'inherit' }} onClick={() => go('/settings/ai')}>Settings</button> for real answers.</>}
      </div></div>
    </>
  );
}

/** Table names for the Data table steps, loaded once per workspace. */
let tableCache: { ws: string; list: Promise<DataTable[]> } | null = null;
function useTableNames(on: boolean): string[] {
  const ws = useStore(s => s.me?.workspace.id ?? '');
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!on) return;
    if (!tableCache || tableCache.ws !== ws) tableCache = { ws, list: api.tables().catch(() => []) };
    let alive = true;
    void tableCache.list.then(l => { if (alive) setNames(l.map(t => t.name)); });
    return () => { alive = false; };
  }, [on, ws]);
  return names;
}

interface AcState { k: string; q: string; idx: number; list: RefPath[]; rect: DOMRect }

function StepPanel({ wf, node }: { wf: Workflow; node: FlowNode }) {
  const conns = useStore(s => s.connections);
  const run = useStore(s => s.run);
  const workflows = useStore(s => s.workflows);
  const editable = useStore(s => !!s.me && can('editor', s));
  const T = STEPS[node.type];
  const tableNames = useTableNames(node.type.startsWith('tables.'));
  const fieldEls = useRef(new Map<string, FieldEl>());
  const lastField = useRef<string | null>(null);
  const [ac, setAc] = useState<AcState | null>(null);

  useEffect(() => {
    if (!ac) return;
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.ac')) setAc(null); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [ac]);

  if (!T) {
    return <><div className="insp-head"><div><h3>Unknown step</h3><div className="cat">{node.type}</div></div></div>
      <button className="btn danger" onClick={deleteSelected}>Delete step</button></>;
  }

  const issues = nodeIssues(wf.doc, node, conns);
  const ups = ancestors(wf.doc, node.id);
  const out = lastOutput(run, node.key);
  const acVisible = ac ? ac.list.filter(x => x.path.toLowerCase().includes(ac.q.toLowerCase())).slice(0, 40) : [];

  const placeCaret = (k: string, pos: number) => requestAnimationFrame(() => {
    const el = fieldEls.current.get(k);
    if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch { /* number inputs */ } }
  });

  const insertChip = (text: string) => {
    let k = lastField.current && fieldEls.current.has(lastField.current) ? lastField.current : null;
    if (!k) k = T.fields.find(f => f.t !== 'select')?.k ?? null;
    if (!k) return;
    const el = fieldEls.current.get(k);
    const val = node.config[k] ?? '';
    const s = el?.selectionStart ?? val.length, e = el?.selectionEnd ?? val.length;
    setConfig(node.id, k, val.slice(0, s) + text + val.slice(e));
    placeCaret(k, s + text.length);
  };

  const onFieldInput = (f: FieldDef, el: FieldEl) => {
    setConfig(node.id, f.k, el.value);
    const before = el.value.slice(0, el.selectionStart ?? el.value.length);
    const m = before.match(/\{\{\s*([\w.[\]]*)$/);
    if (!m) { if (ac) setAc(null); return; }
    const list = refPaths(wf.doc, node, run);
    if (!list.length || !list.some(x => x.path.toLowerCase().includes(m[1].toLowerCase()))) { setAc(null); return; }
    setAc({ k: f.k, q: m[1], idx: ac?.k === f.k ? Math.min(ac.idx, 39) : 0, list, rect: el.getBoundingClientRect() });
  };

  const acInsert = (x: RefPath | undefined) => {
    if (!ac || !x) return;
    const el = fieldEls.current.get(ac.k);
    const val = node.config[ac.k] ?? '';
    const pos = el?.selectionStart ?? val.length;
    const start = val.slice(0, pos).lastIndexOf('{{');
    if (start < 0) { setAc(null); return; }
    setConfig(node.id, ac.k, val.slice(0, start) + '{{' + x.path + '}}' + val.slice(pos));
    placeCaret(ac.k, start + x.path.length + 4);
    setAc(null);
  };

  const onFieldKey = (e: RKeyboardEvent) => {
    if (!ac || !acVisible.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setAc({ ...ac, idx: Math.min(acVisible.length - 1, ac.idx + 1) }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAc({ ...ac, idx: Math.max(0, ac.idx - 1) }); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acInsert(acVisible[Math.min(ac.idx, acVisible.length - 1)]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAc(null); }
  };

  const renderField = (f: FieldDef) => {
    const val = node.config[f.k] ?? '';
    const bad = !!f.req && !String(val).trim();
    const reg = (el: FieldEl | null) => { if (el) fieldEls.current.set(f.k, el); else fieldEls.current.delete(f.k); };
    const common = {
      onFocus: () => { lastField.current = f.k; },
      onKeyDown: onFieldKey,
      'aria-invalid': bad || undefined,
      'aria-autocomplete': 'list' as const,
    };
    let input;
    if (f.src === 'workflows' || (node.type === 'subflow' && f.k === 'workflowId')) {
      const callable = workflows.filter(w => w.id !== wf.id && triggerOf(w.doc)?.type === 'trigger.api');
      input = (
        <select value={val} onChange={e => setConfig(node.id, f.k, e.target.value)} onFocus={() => { lastField.current = null; }}>
          <option value="">{callable.length ? 'Choose a workflow' : 'No workflow starts with “Called by AI or API” yet'}</option>
          {val && !callable.some(w => w.id === val) && <option value={val}>{workflows.find(w => w.id === val)?.name ?? 'Unknown workflow'} (not callable)</option>}
          {callable.map(w => <option key={w.id} value={w.id}>{w.name}{w.status === 'live' ? '' : ' (draft)'}</option>)}
        </select>
      );
    } else if (f.k === 'table' && node.type.startsWith('tables.')) {
      input = (
        <>
          <input ref={reg} list={`tables-${node.id}`} value={val} placeholder="Leads" onChange={e => onFieldInput(f, e.target)} {...common} />
          <datalist id={`tables-${node.id}`}>{tableNames.map(n => <option key={n} value={n} />)}</datalist>
        </>
      );
    } else if (f.k === 'model' && f.t === 'select') {
      input = <ModelSelect value={val} onChange={v => setConfig(node.id, f.k, v)} onFocus={() => { lastField.current = null; }} />;
    } else if (f.t === 'select') {
      const opts = f.o ?? [];
      input = (
        <select value={val} onChange={e => setConfig(node.id, f.k, e.target.value)} onFocus={() => { lastField.current = null; }}>
          {!opts.includes(val) && <option value={val}>{val || '—'}</option>}
          {opts.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    } else if (f.t === 'textarea' || f.t === 'code') {
      input = <textarea ref={reg} rows={f.rows || 4} className={f.t === 'code' ? 'mono' : ''} spellCheck={false} value={val}
        onChange={e => onFieldInput(f, e.target)} {...common} />;
    } else {
      input = <input ref={reg} type={f.t === 'number' ? 'number' : 'text'} className={f.cls || ''} value={val} placeholder={f.ph || ''}
        onChange={e => onFieldInput(f, e.target)} {...common} />;
    }
    return (
      <label key={f.k} className={'field' + (bad ? ' invalid' : '')}>
        <span>{f.l}{f.req && <> <i className="req" aria-label="required">*</i></>}</span>
        {input}
        {bad && <span className="errtxt">Required</span>}
        {f.h && <small>{f.h}</small>}
      </label>
    );
  };

  return (
    <>
      <div className="insp-head">
        <div className="ic" style={{ background: stepColor(node.type) }} aria-hidden="true">{T.glyph}</div>
        <div><h3>{T.label}</h3><div className="cat">{CATS[T.cat].label}{T.soon ? ' · arrives with EstraHQ' : ''}</div></div>
      </div>
      <HowItWorks node={node} />
      <KeyField node={node} />
      {issues.some(i => !i.soft) && <div className="issuebox" role="status"><b>To fix</b><ul>{issues.filter(i => !i.soft).map((i, n) => <li key={n}>{i.text}</li>)}</ul></div>}
      {issues.some(i => i.soft) && <div className="warnbox" role="status"><b>Worth a look</b><ul>{issues.filter(i => i.soft).map((i, n) => <li key={n}>{i.text}</li>)}</ul></div>}
      {T.conn && <ConnField node={node} />}
      {node.type === 'ai.agent'
        ? <AgentSettings wf={wf} node={node} editable={editable} field={renderField} />
        : <fieldset className="fs" disabled={!editable}>{T.fields.map(renderField)}</fieldset>}
      {node.type.startsWith('tables.') && <small className="muted" style={{ display: 'block', marginTop: -6, marginBottom: 10 }}>{tableNames.length ? 'Pick an existing table, or type a new name: it is created on the first run.' : 'Type a table name. It is created on the first run.'} <button className="linkbtn" onClick={() => go('/tables')}>See tables</button></small>}
      {!T.trigger && !T.noSettings && (
        <div className="section"><h5>Settings</h5>
          <fieldset className="fs" disabled={!editable}>
            {STEP_SETTINGS.map(f => {
              const val = node.config[f.k] ?? f.d ?? '';
              return (
                <label key={f.k} className="field"><span>{f.l}</span>
                  {f.t === 'select'
                    ? <select value={val} onChange={e => setConfig(node.id, f.k, e.target.value)}>{(f.o ?? []).map(o => <option key={o} value={o}>{o}</option>)}</select>
                    : <input type={f.t === 'number' ? 'number' : 'text'} value={val} onChange={e => setConfig(node.id, f.k, e.target.value)} />}
                  {f.h && <small>{f.h}</small>}
                  {f.k === '_onError' && val === 'Go to the error path' && <small>A red <b>error</b> handle appears on the step. Connect it to what should happen on failure.</small>}
                </label>
              );
            })}
          </fieldset>
        </div>
      )}
      {node.type === 'approval' && <small className="muted">In test runs you approve in the run panel below. Published workflows send the request to the chosen channel and wait, even for days.</small>}
      <div className="section"><h5>Insert data from earlier steps</h5>
        {ups.length ? ups.map(u => {
          const o = lastOutput(run, u.key);
          const keys = o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).slice(0, 10) : [];
          return (
            <div key={u.id} className="refgroup">
              <div className="rg">{STEPS[u.type]?.label ?? u.type}</div>
              <div className="chips">
                <button className="chip" onMouseDown={e => e.preventDefault()} onClick={() => insertChip(`{{${u.key}}}`)}>{`{{${u.key}}}`}</button>
                {keys.map(k => <button key={k} className="chip" onMouseDown={e => e.preventDefault()} onClick={() => insertChip(`{{${u.key}.${k}}}`)}>.{k}</button>)}
              </div>
            </div>
          );
        }) : <p className="muted" style={{ margin: 0 }}>No earlier steps connected yet.</p>}
        {ups.length > 0 && !run && <p className="muted" style={{ margin: '6px 0 0' }}>Run a test to see each step's fields.</p>}
      </div>
      {out !== undefined && <div className="section"><h5>Last output</h5><JsonView value={out} /></div>}
      {editable && (
        <div className="section row">
          <button className="btn" onClick={duplicateSelected}>Duplicate</button>
          <button className="btn danger" onClick={deleteSelected}>Delete step</button>
        </div>
      )}
      {ac && acVisible.length > 0 && (
        <div className="ac" role="listbox" style={{ left: ac.rect.left, top: ac.rect.bottom + 4, width: ac.rect.width }}>
          {acVisible.map((x, i) => (
            <div key={x.path} role="option" aria-selected={i === ac.idx} className={i === Math.min(ac.idx, acVisible.length - 1) ? 'on' : ''}
              onMouseDown={e => { e.preventDefault(); acInsert(x); }}>{`{{${x.path}}}`}<span>{x.hint}</span></div>
          ))}
        </div>
      )}
    </>
  );
}

function KeyField({ node }: { node: FlowNode }) {
  const [val, setVal] = useState(node.key);
  useEffect(() => setVal(node.key), [node.key]);
  const commit = () => setVal(renameKey(node.id, val));
  return (
    <label className="field"><span>Name in later steps</span>
      <input id={'keyfield-' + node.id} className="mono" value={val} onChange={e => setVal(e.target.value)} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
      <small>Later steps use <code>{`{{${node.key}.field}}`}</code></small>
    </label>
  );
}

function ConnField({ node }: { node: FlowNode }) {
  const conns = useStore(s => s.connections);
  const T = STEPS[node.type];
  const C = T.conn ? CONNECTORS[T.conn] : undefined;
  if (!T.conn || !C) return null;
  const list = conns.filter(c => c.app === T.conn);
  const cur = connFor(conns, node);
  const scope = T.scope ?? '';
  // Only reading the Gmail inbox needs its own permission; everything else comes with the normal sign-in.
  const opts = scope === 'gmail.readonly' ? { scope, nodeId: node.id } : { nodeId: node.id };
  if (!list.length) {
    return (
      <div className="connneed">
        <Ic glyph={C.glyph} color={C.color} />
        <div style={{ flex: 1 }}><b>Uses your {C.name} account</b><span>Connect it once and every step can use it.</span></div>
        <button className="btn primary small" onClick={() => openConsent(T.conn!, opts)}>Connect {C.name}</button>
      </div>
    );
  }
  return (
    <label className="field"><span>Uses your {C.name} account</span>
      <select value={cur ? cur.id : ''} onChange={e => {
        if (e.target.value === '__new') openConsent(T.conn!, opts);
        else setConnection(node.id, e.target.value);
      }}>
        <option value="" disabled>Choose an account</option>
        {list.map(c => <option key={c.id} value={c.id}>{c.account}{c.real ? '' : ' (demo)'}{c.status !== 'active' ? ' (sign in again)' : ''}</option>)}
        <option value="__new">+ Connect another {C.name} account…</option>
      </select>
      {cur && cur.status !== 'active' && <small><button type="button" className="linkbtn" onClick={() => openConsent(T.conn!, { ...opts, reconnectId: cur.id })}>Sign in to {C.name} again</button> to keep this step working.</small>}
    </label>
  );
}

/** "How this step works": what the step type does, one example, and what it does in this workflow. */
function HowItWorks({ node }: { node: FlowNode }) {
  const doc = useStore(s => s.wf?.doc);
  const help = STEP_HELP[node.type];
  if (!help) return null;
  const here = doc ? explainStep(doc, node) : '';
  return (
    <details className="howto" open>
      <summary>How this step works</summary>
      <p>{help.what}</p>
      <p className="howto-ex"><b>Example:</b> {help.example}</p>
      {here && <p className="howto-here"><b>In this workflow:</b> {here}</p>}
    </details>
  );
}

/** Model picker for AI steps: every model from /api/models, marked when it needs a key first. */
function ModelSelect({ value, onChange, onFocus }: { value: string; onChange: (v: string) => void; onFocus: () => void }) {
  const { models: list, fromApi } = useModels();
  const settings = useStore(s => s.settings);
  // AI steps can always follow the workspace default.
  const models = fromApi && !list.some(m => /^default/i.test(m.id))
    ? [{ id: 'Default (from Settings)', label: 'Default (from Settings)', provider: 'default', live: aiLive(settings, list), reason: 'Add a key for any AI in Settings.' }, ...list]
    : list;
  const cur = models.find(m => m.id === value || m.label === value) ?? (!value ? models[0] : undefined);
  return (
    <>
      <select value={cur?.id ?? value} onChange={e => onChange(e.target.value)} onFocus={onFocus}>
        {!cur && <option value={value}>{value || '—'}</option>}
        {models.map(m => <option key={m.id} value={m.id}>{m.label}{m.live ? '' : ' — needs a key'}</option>)}
      </select>
      {cur && !cur.live && <small>{cur.reason ?? 'This model needs a key first.'} <button type="button" className="linkbtn" onClick={() => go('/settings/ai')}>Open AI settings</button></small>}
    </>
  );
}
