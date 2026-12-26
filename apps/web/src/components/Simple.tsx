/** Simple mode: the automation as a list of plain sentences, a verb-first step picker, and a side panel that asks questions. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CONNECTORS, STEPS, nodeIssues, type FieldDef, type FlowNode, type Workflow } from '@estraflow/core';
import { api, isMissing, type OptionItem } from '../api';
import { setState, useStore } from '../state/store';
import {
  can, connectTriggerApp, errMsg, insertAt, openConsent, removeStep, select, setConfig, setConfigMany, setConnection, setTrigger, toast,
} from '../state/actions';
import { connFor } from '../state/derive';
import { toRecipe, type Item, type Slot } from '../lib/flow';
import { label as fieldLabel, pathLabel, sentence } from '../lib/words';
import { DataInput, dataGroups } from './DataInput';
import { Ic, StepIc } from './common';
import { SimpleActivity } from './Activity';

/* ------------------------------------------------------------ verbs */

interface Choice { type: string; label: string; app?: string }
interface Verb { id: string; label: string; glyph: string; hint: string; choices: Choice[] }
const VERBS_RAW: Verb[] = [
  { id: 'send', label: 'Send', glyph: '➤', hint: 'A message or email to someone', choices: [
    { type: 'whatsapp.send', label: 'WhatsApp', app: 'whatsapp' }, { type: 'gmail.send', label: 'Gmail', app: 'google' }, { type: 'outlook.send', label: 'Outlook', app: 'microsoft' }, { type: 'email.send', label: 'Email from EstraFlow (no account needed)' }] },
  { id: 'notify', label: 'Notify my team', glyph: '🔔', hint: 'Post in a team chat', choices: [
    { type: 'slack.post', label: 'Slack', app: 'slack' }, { type: 'teams.post', label: 'Microsoft Teams', app: 'microsoft' }, { type: 'email.send', label: 'Email' }] },
  { id: 'save', label: 'Save', glyph: '＋', hint: 'Add a row, contact or page', choices: [
    { type: 'sheets.append', label: 'Google Sheets', app: 'google' }, { type: 'excel.append', label: 'Excel', app: 'microsoft' }, { type: 'tables.insert', label: 'A list in EstraFlow' },
    { type: 'hubspot.upsert', label: 'HubSpot', app: 'hubspot' }, { type: 'zoho.upsert', label: 'Zoho CRM', app: 'zoho' }, { type: 'airtable.create', label: 'Airtable', app: 'airtable' }, { type: 'notion.create', label: 'Notion', app: 'notion' }] },
  { id: 'lookup', label: 'Look up', glyph: '⌕', hint: 'Read rows, meetings or a web page', choices: [
    { type: 'sheets.read', label: 'Google Sheets', app: 'google' }, { type: 'excel.read', label: 'Excel', app: 'microsoft' }, { type: 'tables.find', label: 'A list in EstraFlow' },
    { type: 'calendar.events', label: 'Google Calendar', app: 'google' }, { type: 'outlook.calendar', label: 'Outlook calendar', app: 'microsoft' }, { type: 'airtable.find', label: 'Airtable', app: 'airtable' }, { type: 'web.read', label: 'A web page' }] },
  { id: 'ai', label: 'Ask AI', glyph: '✦', hint: 'Write, sort or pull out details', choices: [
    { type: 'ai.prompt', label: 'Write something' }, { type: 'ai.classify', label: 'Sort it into groups (hot, warm, cold…)' }, { type: 'ai.extract', label: 'Pull out details (name, amount, date…)' }] },
  { id: 'check', label: 'Check something', glyph: '?', hint: 'Do different things if yes or no', choices: [{ type: 'branch', label: 'If … then' }] },
  { id: 'ok', label: 'Wait for my OK', glyph: '✓', hint: 'You approve before it carries on', choices: [{ type: 'approval', label: 'Wait for my OK' }] },
  { id: 'wait', label: 'Wait a while', glyph: '◷', hint: 'Pause for minutes, hours or days', choices: [{ type: 'delay', label: 'Wait a while' }] },
  { id: 'each', label: 'Repeat for each', glyph: '↻', hint: 'Do the next steps for every item in a list', choices: [{ type: 'loop', label: 'Repeat for each' }] },
];
/** Which verb an app step belongs to, from what its action does (so every connector shows up without hand-written lists). */
function verbOf(type: string): string | null {
  const T = STEPS[type]; if (!T?.conn || T.trigger || T.soon) return null;
  // Only the action words: the label without the app name ("Outlook: send email" -> "send email").
  const a = T.label.replace(/^[^:]*:/, '').toLowerCase();
  if (/^\W*(add|create|update|save|record|move|change|upsert|insert|comment)\b/.test(a)) return /\bpost\b/.test(a) ? 'notify' : 'save';
  if (/\b(find|search|read|get|list|look up|track|run a query|query)\b/.test(a)) return 'lookup';
  if (/\bpost\b/.test(a) && !/\b(email|sms|whatsapp)\b/.test(a)) return 'notify';
  if (/\b(send|sms|whatsapp|message|email|reply)\b/.test(a)) return 'send';
  return 'save';
}
const appName = (type: string) => {
  const T = STEPS[type]; const C = T?.conn ? CONNECTORS[T.conn] : undefined;
  if (!C) return T?.label ?? type;
  const rest = T.label.toLowerCase().startsWith(C.name.toLowerCase()) ? T.label.slice(C.name.length).replace(/^[:\s–-]+/, '') : T.label;
  return rest ? `${C.name}: ${rest}` : C.name;
};
const VERBS = VERBS_RAW.map(v => {
  const listed = new Set(v.choices.map(c => c.type));
  const extra = Object.keys(STEPS).filter(t => !listed.has(t) && verbOf(t) === v.id).map(t => ({ type: t, label: appName(t), app: STEPS[t].conn }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { ...v, choices: [...v.choices.filter(c => STEPS[c.type]), ...extra] };
}).filter(v => v.choices.length);

const STARTS: Choice[] = [
  { type: 'trigger.form', label: 'Someone fills a form' }, { type: 'trigger.schedule', label: 'At a set time (every day, every Monday…)' },
  { type: 'trigger.mailbox', label: 'An email arrives' }, { type: 'trigger.metaleads', label: 'A Facebook or Instagram lead comes in' },
  { type: 'trigger.calendly', label: 'Someone books on Calendly' }, { type: 'trigger.typeform', label: 'Someone answers a Typeform' },
  { type: 'trigger.razorpay', label: 'A payment comes in (Razorpay)' }, { type: 'trigger.stripe', label: 'A payment comes in (Stripe)' },
  { type: 'trigger.chat', label: 'Someone writes in your website chat' }, { type: 'trigger.manual', label: 'Only when I press Run' },
].filter(c => STEPS[c.type]);
// Every other trigger in the catalogue (connector triggers such as "New Shopify order"), A–Z after the common ones.
const MORE_STARTS: Choice[] = Object.entries(STEPS)
  .filter(([t, T]) => T.trigger && !T.soon && !STARTS.some(c => c.type === t) && !['trigger.api', 'trigger.webhook', 'trigger.subflow', 'trigger.ai'].includes(t))
  .map(([t, T]) => ({ type: t, label: T.label, app: T.conn })).sort((a, b) => a.label.localeCompare(b.label));

/** Long lists get a search box. */
function ChoiceList({ items, onPick }: { items: Choice[]; onPick: (c: Choice) => void }) {
  const [q, setQ] = useState('');
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? items.filter(c => words.every(w => `${c.label} ${c.app ? CONNECTORS[c.app]?.name ?? '' : ''}`.toLowerCase().includes(w))) : items;
  return (
    <>
      {items.length > 8 && <input className="vsearch" autoFocus placeholder="Search apps…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search apps" />}
      <div className="vlist">
        {shown.map(c => (
          <button key={c.type} className="vopt" onClick={() => onPick(c)}>
            {c.app && CONNECTORS[c.app] ? <Ic glyph={CONNECTORS[c.app].glyph} color={CONNECTORS[c.app].color} /> : <StepIc type={c.type} />}<span>{c.label}</span>
          </button>
        ))}
        {!shown.length && <div className="vnone">No app matches “{q}”.</div>}
      </div>
    </>
  );
}

/** The verb-first picker: what to do, then which app. */
function AddPicker({ at, onPick, onClose, starts }: { at: { x: number; y: number }; onPick: (type: string) => void; onClose: () => void; starts?: boolean }) {
  const [verb, setVerb] = useState<Verb | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key, true); };
  }, [onClose]);
  const phone = window.innerWidth < 720;
  const style = phone ? undefined : { left: Math.min(at.x, window.innerWidth - 340), top: Math.min(at.y, window.innerHeight - 430) };
  const pick = (c: Choice) => { onClose(); onPick(c.type); };
  return (
    <div className={'vpick' + (phone ? ' sheet' : '')} ref={box} style={style} role="dialog" aria-label={starts ? 'When should it start?' : 'Add a step'}>
      {starts ? (
        <>
          <div className="vh">When should it start?</div>
          <ChoiceList items={[...STARTS, ...MORE_STARTS]} onPick={pick} />
        </>
      ) : !verb ? (
        <>
          <div className="vh">What should it do?</div>
          {VERBS.map(v => (
            <button key={v.id} className="vopt" onClick={() => (v.choices.length === 1 ? pick(v.choices[0]) : setVerb(v))}>
              <span className="vg" aria-hidden="true">{v.glyph}</span><span><b>{v.label}</b><small>{v.hint}</small></span>
            </button>
          ))}
        </>
      ) : (
        <>
          <div className="vh"><button className="linkbtn" onClick={() => setVerb(null)}>← Back</button> {verb.label} with…</div>
          <ChoiceList items={verb.choices} onPick={pick} />
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ the list */

export function SimpleEditor() {
  const wf = useStore(s => s.wf)!;
  const sel = useStore(s => s.sel);
  const editable = useStore(s => !!s.me && can('editor', s));
  const [picker, setPicker] = useState<{ x: number; y: number; slot?: Slot; starts?: boolean } | null>(null);
  const recipe = useMemo(() => toRecipe(wf.doc), [wf.doc]);
  const selNode = sel && 'node' in sel ? wf.doc.nodes.find(n => n.id === sel.node) : undefined;

  const openAdd = (e: React.MouseEvent, slot: Slot) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setPicker({ x: r.left, y: r.bottom + 6, slot }); };
  const Add = ({ slot, text = 'Add a step' }: { slot: Slot; text?: string }) => editable
    ? <button className="sadd" onClick={e => openAdd(e, slot)} aria-label={text}><span aria-hidden="true">+</span> {text}</button> : null;

  const renderItems = (items: Item[]): ReactNode => items.map((it, i) => <div key={it.kind === 'together' ? 't' + i : it.node.id}>{renderItem(it)}</div>);

  const renderItem = (it: Item): ReactNode => {
    if (it.kind === 'step') {
      return (
        <>
          <Line node={it.node} />
          {it.error && (it.error.length > 0) && (
            <div className="sgroup err"><div className="sgl">If it fails</div>{renderItems(it.error)}{it.errorSlot && <Add slot={it.errorSlot} />}</div>
          )}
          <Add slot={it.after} />
        </>
      );
    }
    if (it.kind === 'group') {
      return (
        <>
          <Line node={it.node} />
          <div className="sgroups">
            {it.paths.map(p => (
              <div key={p.port} className="sgroup">
                <div className="sgl">{pathLabel(it.node, p.port)}</div>
                {renderItems(p.items)}
                {!p.items.length && <div className="sempty muted small">Nothing yet</div>}
                {!p.items.length && <Add slot={p.start} />}
              </div>
            ))}
          </div>
          <div className="sthen">Then</div>
          <Add slot={it.after} />
        </>
      );
    }
    if (it.kind === 'loop') {
      return (
        <>
          <Line node={it.node} />
          <div className="sgroup loop"><div className="sgl">For each item</div>{renderItems(it.body)}{!it.body.length && <Add slot={it.start} />}</div>
          <div className="sthen">When every item is done</div>
          <Add slot={it.after} />
        </>
      );
    }
    return (
      <>
        <div className="sgroups">{it.lanes.map((l, i) => <div key={i} className="sgroup"><div className="sgl">At the same time</div>{renderItems(l)}</div>)}</div>
        <Add slot={it.after} />
      </>
    );
  };

  return (
    <div className="simple">
      <div className="slist" onClick={e => { if (e.target === e.currentTarget) select(null); }}>
        <div className="scol">
          <TriggerSetupNotice />
          <div className="sintro muted small">Your automation, step by step. Click a step to change it.</div>
          {recipe.trigger
            ? <Line node={recipe.trigger} first />
            : <button className="sline first empty" disabled={!editable} onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setPicker({ x: r.left, y: r.bottom + 6, starts: true }); }}>
                <span className="sbadge">When</span><span className="stext">Choose when it starts…</span></button>}
          {recipe.trigger && (recipe.items.length
            ? <><Add slot={recipe.first} />{renderItems(recipe.items)}</>
            : <Add slot={recipe.first} text="Add the first step" />)}
          {recipe.loose.length > 0 && (
            <div className="sloose">
              <div className="sgl">Not connected (these never run)</div>
              {recipe.loose.map(n => <Line key={n.id} node={n} />)}
              <p className="muted small">Turn off Easy mode to connect them, or remove them.</p>
            </div>
          )}
          <SimpleActivity />
        </div>
      </div>
      {selNode && <SimplePanel key={selNode.id} wf={wf} node={selNode} onChangeStart={e => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setPicker({ x: r.left, y: r.bottom + 6, starts: true }); }} />}
      {picker && (
        <AddPicker at={picker} starts={picker.starts} onClose={() => setPicker(null)}
          onPick={type => { if (picker.starts) setTrigger(type); else if (picker.slot) insertAt(picker.slot, type); }} />
      )}
    </div>
  );
}

function Line({ node, first }: { node: FlowNode; first?: boolean }) {
  const wf = useStore(s => s.wf)!;
  const conns = useStore(s => s.connections);
  const selected = useStore(s => !!s.sel && 'node' in s.sel && s.sel.node === node.id);
  const issues = nodeIssues(wf.doc, node, conns).filter(i => !i.soft);
  const T = STEPS[node.type];
  return (
    <button className={'sline' + (first ? ' first' : '') + (selected ? ' on' : '') + (issues.length ? ' todo' : '')} onClick={() => select({ node: node.id })} aria-pressed={selected}>
      {first ? <span className="sbadge">When</span> : <StepIc type={node.type} />}
      <span className="stext">{sentence(wf.doc, node)}</span>
      {issues.length > 0 && <span className="stodo">{issues[0].short === 'connect account' || issues[0].short === 'reconnect' ? `Connect ${T?.conn ? CONNECTORS[T.conn]?.name ?? '' : ''}` : 'Finish this'}</span>}
      <span className="schev" aria-hidden="true">›</span>
    </button>
  );
}

/* ------------------------------------------------------------ the panel */

/** Fields a non-technical person does not need to see. */
const HIDE = new Set(['model', 'sample', 'system', 'tz', 'maxSteps', 'tools', 'mcpServers', 'toolConfig', 'memoryKey', 'auth', 'body:http', 'maxChars', 'max', 'limit']);
const WRITE_KEYS = new Set(['message', 'body', 'content']);

function SimplePanel({ wf, node, onChangeStart }: { wf: Workflow; node: FlowNode; onChangeStart: (e: React.MouseEvent) => void }) {
  const conns = useStore(s => s.connections);
  const run = useStore(s => s.run);
  const editable = useStore(s => !!s.me && can('editor', s));
  const focus = useStore(s => s.focusField);
  const T = STEPS[node.type];
  const groups = useMemo(() => dataGroups(wf.doc, node, run), [wf.doc, node, run]);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focus || focus.node !== node.id) return;
    const f = panel.current?.querySelector<HTMLElement>(focus.field ? `[data-field="${focus.field}"] select, [data-field="${focus.field}"] .dfield` : '.opick select, .field select, .dfield');
    f?.scrollIntoView({ block: 'center' }); f?.focus();
    setState({ focusField: null });
  }, [focus, node.id]);
  if (!T) return null;
  const issues = nodeIssues(wf.doc, node, conns).filter(i => !i.soft);
  const fields = T.fields.filter(f => !HIDE.has(f.k) && !HIDE.has(`${f.k}:${node.type}`) && f.t !== 'code');
  const codeOnly = T.fields.some(f => f.t === 'code' && f.req) && !T.trigger;

  return (
    <aside className="sside" ref={panel} aria-label="Step settings">
      <div className="sph">
        {T.trigger ? <span className="sbadge">When</span> : <StepIc type={node.type} />}
        <h3>{sentence(wf.doc, node)}</h3>
        <button className="btn small icon" aria-label="Close" onClick={() => select(null)}>✕</button>
      </div>
      {issues.length > 0 && <div className="sneed"><b>To finish this step</b><ul>{issues.map((i, k) => <li key={k}>{i.text.replace(/“|”/g, '')}</li>)}</ul></div>}
      {T.trigger && editable && <button className="linkbtn small" style={{ marginBottom: 12 }} onClick={onChangeStart}>Start it another way…</button>}
      {T.conn && <SimpleConn node={node} />}
      <fieldset className="fs" disabled={!editable}>
        {codeOnly ? <p className="muted">Turn off Easy mode to set up this step.</p> : fields.map(f => <Question key={f.k} wf={wf} node={node} f={f} groups={groups} />)}
        {node.type === 'trigger.form' && <p className="muted small">EstraFlow gives you a link to the form when you turn it on.</p>}
        {node.type === 'trigger.mailbox' && <p className="muted small">Forward emails to this address. EstraFlow never needs your inbox password.</p>}
      </fieldset>
      {editable && !T.trigger && <button className="btn danger small" style={{ marginTop: 6 }} onClick={() => removeStep(node.id)}>Remove this step</button>}
    </aside>
  );
}

function SimpleConn({ node }: { node: FlowNode }) {
  const conns = useStore(s => s.connections);
  const T = STEPS[node.type];
  const C = T.conn ? CONNECTORS[T.conn] : undefined;
  if (!C || !T.conn) return null;
  const list = conns.filter(c => c.app === T.conn);
  const cur = connFor(conns, node);
  if (!list.length) {
    return (
      <div className="connneed">
        <Ic glyph={C.glyph} color={C.color} />
        <div style={{ flex: 1 }}><b>Connect {C.name}</b><span>Sign in once. Every step can then use it.</span></div>
        <button className="btn primary small" onClick={() => openConsent(T.conn!, { nodeId: node.id })}>Connect</button>
      </div>
    );
  }
  return (
    <label className="field"><span>Which {C.name} account?</span>
      <select value={cur ? cur.id : ''} onChange={e => { if (e.target.value === '__new') openConsent(T.conn!, { nodeId: node.id }); else setConnection(node.id, e.target.value); }}>
        <option value="" disabled>Choose an account</option>
        {list.map(c => <option key={c.id} value={c.id}>{c.account}{c.real ? '' : ' (demo)'}{c.status !== 'active' ? ' (sign in again)' : ''}</option>)}
        <option value="__new">+ Connect another account…</option>
      </select>
      {cur && cur.status !== 'active' && <small><button type="button" className="linkbtn" onClick={() => openConsent(T.conn!, { nodeId: node.id, reconnectId: cur.id })}>Sign in to {C.name} again</button></small>}
    </label>
  );
}

type SrcField = Omit<FieldDef, 'src' | 'srcParent'> & { src?: string; srcParent?: string; parent?: string; dependsOn?: string };

/** Sheet rows: one answer per column of the chosen sheet. */
const COLUMNS: Record<string, { src: string; srcParent: string; tabKey?: string }> = { 'sheets.append': { src: 'sheetColumns', srcParent: 'spreadsheet', tabKey: 'range' } };

function Question({ wf, node, f: f0, groups }: { wf: Workflow; node: FlowNode; f: SrcField; groups: ReturnType<typeof dataGroups> }) {
  const col = COLUMNS[node.type];
  const f: SrcField = col && f0.k === 'values' ? { ...f0, src: col.src, srcParent: col.srcParent } : f0;
  const val = node.config[f.k] ?? '';
  const bad = !!f.req && !String(val).trim();
  const head = <span>{f.l.replace(/\s*\((comma separated|JSON[^)]*|optional)\)/i, '')}{f.req && <i className="req" aria-label="required"> *</i>}</span>;
  let input: ReactNode;
  if (f.src && f.src !== 'workflows') {
    return (
      <div className={'field' + (bad ? ' invalid' : '')} data-field={f.k}>
        {head}
        <OptionField node={node} f={f} groups={groups} doc={wf.doc} />
        {f.h && <small>{f.h}</small>}
      </div>
    );
  }
  if (f.t === 'select' && f.src !== 'workflows') {
    const opts = f.o ?? [];
    input = (
      <select value={val} onChange={e => setConfig(node.id, f.k, e.target.value)}>
        {!opts.includes(val) && <option value={val}>{val || '—'}</option>}
        {opts.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  } else if (f.t === 'number') {
    if (node.type === 'delay' && f.k === 'seconds') input = <DelayInput value={val} onChange={v => setConfig(node.id, f.k, v)} />;
    else input = <input type="number" value={val} onChange={e => setConfig(node.id, f.k, e.target.value)} />;
  } else if (f.src === 'workflows') {
    input = <p className="muted small">Turn off Easy mode to choose the automation.</p>;
  } else {
    input = <DataInput value={val} onChange={v => setConfig(node.id, f.k, v)} doc={wf.doc} groups={groups} multiline={f.t === 'textarea'} placeholder={f.ph} label={f.l} invalid={bad} />;
  }
  return (
    <div className={'field' + (bad ? ' invalid' : '')} data-field={f.k}>
      <div className="frow">{head}{WRITE_KEYS.has(f.k) && <WriteForMe wf={wf} node={node} field={f.k} />}</div>
      {input}
      {f.h && <small>{f.h}</small>}
    </div>
  );
}

function DelayInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const s = Number(value) || 0;
  const unit = s && s % 86400 === 0 ? 86400 : s && s % 3600 === 0 ? 3600 : s && s % 60 === 0 ? 60 : 1;
  return (
    <div className="row">
      <input type="number" min={1} style={{ width: 90 }} value={s / unit} onChange={e => onChange(String(Math.max(0, Number(e.target.value) || 0) * unit))} />
      <select value={unit} onChange={e => onChange(String((s / unit) * Number(e.target.value)))}>
        <option value={1}>seconds</option><option value={60}>minutes</option><option value={3600}>hours</option><option value={86400}>days</option>
      </select>
    </div>
  );
}

/** "Write it for me": the AI drafts the message from the steps around it. */
function WriteForMe({ wf, node, field }: { wf: Workflow; node: FlowNode; field: string }) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.assistantWrite({ workflowId: wf.id, nodeId: node.id, field, instructions: ask.trim() || undefined });
      if (r.text) setConfig(node.id, field, r.text);
      toast(r.note || 'Written. Change anything you like.');
      setOpen(false); setAsk('');
    } catch (e) { toast(isMissing(e) ? 'Writing with AI is not available yet.' : errMsg(e)); }
    setBusy(false);
  };
  return (
    <span className="wfm">
      <button type="button" className="linkbtn small" onClick={() => setOpen(o => !o)}>✦ Write it for me</button>
      {open && (
        <span className="wfmbox">
          <input autoFocus placeholder="Anything to include? (optional)" value={ask} onChange={e => setAsk(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} />
          <button type="button" className="btn small primary" disabled={busy} onClick={() => void go()}>{busy ? 'Writing…' : 'Write'}</button>
        </span>
      )}
    </span>
  );
}

/* ------------------------------------------------------ real-data pickers */

interface Opts { options: OptionItem[]; demo?: boolean; hint?: string }
const optCache = new Map<string, Promise<Opts>>();
function loadOptions(src: string, connectionId: string, parent: string, tab: string): Promise<Opts> {
  const k = `${src}|${connectionId}|${parent}|${tab}`;
  if (!optCache.has(k)) {
    const p = api.options(src, { connectionId: connectionId || undefined, parent: parent || undefined, tab: tab || undefined })
      .then(r => (Array.isArray(r) ? { options: r } : { options: r?.options ?? [], demo: r?.demo, hint: r?.hint }));
    p.catch(() => optCache.delete(k));
    optCache.set(k, p);
  }
  return optCache.get(k)!;
}

/** Pick from a real list (your sheets, its tabs, Slack channels). Falls back to typing when a list is not available. */
function OptionField({ node, f, groups, doc }: { node: FlowNode; f: SrcField; groups: ReturnType<typeof dataGroups>; doc: Workflow['doc'] }) {
  const T = STEPS[node.type];
  const parentKey = f.srcParent ?? f.parent ?? f.dependsOn;
  const tabKey = COLUMNS[node.type]?.tabKey;
  const tabVal = tabKey && f.src === 'sheetColumns' ? node.config[tabKey] ?? '' : '';
  const [hint, setHint] = useState<string | null>(null);
  const parentVal = parentKey ? node.config[parentKey] ?? '' : '';
  const conn = node.config.connection ?? '';
  const needsConn = !!T.conn && !conn;
  const [opts, setOpts] = useState<OptionItem[] | null>(null);
  const [state, setS] = useState<'loading' | 'ok' | 'missing' | 'error'>('loading');
  const [typing, setTyping] = useState(false);
  const [tick, setTick] = useState(0);
  const val = node.config[f.k] ?? '';
  const multi = f.t === 'textarea';

  useEffect(() => {
    if (needsConn || (parentKey && !parentVal)) return;
    let alive = true; setS('loading');
    loadOptions(f.src!, conn, parentVal, tabVal).then(o => { if (alive) { setOpts(o.options); setHint(o.hint ?? null); setS(o.options.length || !o.hint ? 'ok' : 'missing'); } })
      .catch(e => { if (alive) setS(isMissing(e) ? 'missing' : 'error'); });
    return () => { alive = false; };
  }, [f.src, conn, parentVal, tabVal, parentKey, needsConn, tick]);

  const children = (STEPS[node.type].fields as SrcField[]).filter(x => (x.srcParent ?? x.parent ?? x.dependsOn) === f.k).map(x => x.k);
  const choose = (v: string) => {
    const o = opts?.find(x => x.value === v);
    const patch: Record<string, string> = { [f.k]: v, ['_l_' + f.k]: o?.label ?? v };
    for (const c of children) { patch[c] = ''; patch['_l_' + c] = ''; }
    setConfigMany(node.id, patch);
  };
  const text = <DataInput value={val} onChange={v => setConfig(node.id, f.k, v)} doc={doc} groups={groups} multiline={multi} placeholder={f.ph} label={f.l} />;

  if (needsConn) return <p className="muted small">Connect {CONNECTORS[T.conn!]?.name ?? 'the app'} first, then choose from your list.</p>;
  if (parentKey && !parentVal) return <p className="muted small">Choose the {(STEPS[node.type].fields.find(x => x.k === parentKey)?.l ?? 'item above').toLowerCase()} first.</p>;
  if (typing || state === 'missing' || state === 'error') {
    return <>{text}{hint && <small>{hint}</small>}{state === 'ok' || state === 'loading' ? <button type="button" className="linkbtn small" onClick={() => setTyping(false)}>Choose from a list instead</button> : state === 'error' ? <button type="button" className="linkbtn small" onClick={() => setTick(t => t + 1)}>Try loading the list again</button> : null}</>;
  }
  if (state === 'loading') return <div className="opick"><select disabled><option>Loading your list…</option></select></div>;

  if (multi && opts) {
    // Columns: one answer per column, saved as a comma separated list in column order.
    const parts = splitTop(val);
    return (
      <div className="ocols">
        {opts.map((o, i) => (
          <div key={o.value} className="ocol">
            <span className="small">{o.label}</span>
            <DataInput value={parts[i] ?? ''} label={o.label} doc={doc} groups={groups}
              onChange={v => { const next = opts.map((_, j) => (j === i ? v : parts[j] ?? '')); setConfig(node.id, f.k, next.join(', ').replace(/(, )+$/, '')); }} />
          </div>
        ))}
        {!opts.length && text}
      </div>
    );
  }
  return (
    <div className="opick">
      <select value={opts?.some(o => o.value === val) ? val : val ? '__cur' : ''} onChange={e => { if (e.target.value === '__type') setTyping(true); else if (e.target.value !== '__cur') choose(e.target.value); }}>
        <option value="" disabled>Choose…</option>
        {val && !opts?.some(o => o.value === val) && <option value="__cur">{fieldLabel(node, f.k)}</option>}
        {opts?.map(o => <option key={o.value} value={o.value}>{o.label}{o.hint ? ` — ${o.hint}` : ''}</option>)}
        <option value="__type">Type it instead…</option>
      </select>
      {opts && !opts.length && <small>Nothing found in your account yet.</small>}
    </div>
  );
}

/** Split "a, {{x.y}}, c" on top-level commas. */
function splitTop(s: string): string[] {
  const out: string[] = []; let cur = '', depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (s.startsWith('{{', i)) depth++;
    if (s.startsWith('}}', i)) depth = Math.max(0, depth - 1);
    if (ch === ',' && !depth) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim() || out.length) out.push(cur.trim());
  return out;
}

/** What connecting the trigger's app needs, after turning the automation on. */
function TriggerSetupNotice() {
  const ts = useStore(s => s.triggerSetup), wf = useStore(s => s.wf);
  if (!ts || !wf || ts.workflowId !== wf.id || (ts.done && !ts.warning)) return null;
  return (
    <div className="notice tsetup" role="status">
      <b>{ts.done ? 'Almost there' : 'One more step in the other app'}</b>
      {ts.warning && <p>{ts.warning}</p>}
      {ts.steps.map((s, i) => <p key={i}>{s}</p>)}
      {ts.address && <p>Address to paste: <code className="copyable" onClick={() => { void navigator.clipboard?.writeText(ts.address!); toast('Copied.'); }}>{ts.address}</code></p>}
      <div className="row gap"><button className="btn small" onClick={() => void connectTriggerApp(wf.id, wf.doc)}>Try again</button><button className="linkbtn" onClick={() => setState({ triggerSetup: null })}>Hide</button></div>
    </div>
  );
}
