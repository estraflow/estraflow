/** A text field that shows data from earlier steps as chips ("Email · Contact form") and stores {{path}} in the config. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { STEPS, ancestors, type FlowNode, type WorkflowDoc } from '@estraflow/core';
import type { RunWithSteps } from '../api';
import { lastOutput } from '../state/derive';
import { refName, stepName } from '../lib/words';

export interface DataOption { path: string; label: string }
export interface DataGroup { step: string; items: DataOption[] }

const parse = (s: string | undefined): unknown => { try { return JSON.parse(s || '{}'); } catch { return {}; } };

/** What a step gives later steps, when no test has run yet. Mirrors the sample data test runs use. */
function guessOutput(n: FlowNode): unknown {
  const c = n.config;
  switch (n.type) {
    case 'trigger.form': return { submission: parse(c.sample) };
    case 'trigger.webhook': return { body: parse(c.sample) };
    case 'trigger.schedule': return { firedAt: '' };
    case 'ai.prompt': return { text: '' };
    case 'ai.classify': return { category: '', reason: '' };
    case 'ai.extract': return Object.fromEntries((c.fields || '').split(',').map(x => x.trim()).filter(Boolean).map(k => [k, '']));
    case 'approval': return { approved: true };
  }
  if (STEPS[n.type]?.trigger && c.sample) return parse(c.sample);
  return undefined;
}

/** Data from every earlier step, grouped by the step's friendly name. */
export function dataGroups(doc: WorkflowDoc, node: FlowNode, run: RunWithSteps | null): DataGroup[] {
  const out: DataGroup[] = [];
  const ups = ancestors(doc, node.id).sort((a, b) => Number(!STEPS[b.type]?.trigger) - Number(!STEPS[a.type]?.trigger));
  for (const u of ups) {
    const o = (lastOutput(run, u.key) ?? guessOutput(u)) as Record<string, unknown> | undefined;
    const items: DataOption[] = [];
    const add = (path: string) => { if (!items.some(i => i.path === path)) items.push({ path, label: refName(doc, path).field }); };
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      for (const [k, v] of Object.entries(o)) {
        if (['simulated', 'receivedAt', 'submittedAt', 'firedAt', 'preview', 'wouldDo'].includes(k)) continue;
        if (v && typeof v === 'object' && !Array.isArray(v)) { for (const j of Object.keys(v).slice(0, 12)) add(`${u.key}.${k}.${j}`); }
        else add(`${u.key}.${k}`);
      }
    }
    if (!items.length) add(u.key);
    out.push({ step: stepName(u), items: items.slice(0, 16) });
  }
  return out;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TOKEN = /\{\{\s*([^}]+?)\s*\}\}/g;

function chipHtml(doc: WorkflowDoc | undefined, path: string): string {
  const r = refName(doc, path);
  const text = r.field === 'Everything' ? r.step : `${r.field} · ${r.step}`;
  return `<span class="dchip" contenteditable="false" data-ref="${esc(path)}">${esc(text)}</span>`;
}
function toHtml(doc: WorkflowDoc | undefined, v: string): string {
  let out = '', last = 0;
  for (const m of v.matchAll(TOKEN)) {
    out += esc(v.slice(last, m.index)); out += chipHtml(doc, m[1]); last = (m.index ?? 0) + m[0].length;
  }
  return out + esc(v.slice(last));
}
function serialize(el: HTMLElement): string {
  let s = '';
  const walk = (n: Node, top: boolean) => {
    n.childNodes.forEach((c, i) => {
      if (c.nodeType === Node.TEXT_NODE) s += (c.textContent ?? '').replace(/​/g, '');
      else if (c instanceof HTMLElement) {
        if (c.dataset.ref) s += `{{${c.dataset.ref}}}`;
        else if (c.tagName === 'BR') s += '\n';
        else { if (top && i > 0 && /^(DIV|P)$/.test(c.tagName)) s += '\n'; walk(c, false); }
      }
    });
  };
  walk(el, true);
  return s;
}

export function DataInput({ value, onChange, doc, groups, multiline, placeholder, label, disabled, invalid }: {
  value: string; onChange: (v: string) => void; doc?: WorkflowDoc; groups: DataGroup[]; multiline?: boolean; placeholder?: string; label: string; disabled?: boolean; invalid?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const emitted = useRef<string | null>(null);
  const range = useRef<Range | null>(null);
  const [menu, setMenu] = useState(false);
  const [q, setQ] = useState('');
  const wrap = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!el.current || value === emitted.current) return;
    el.current.innerHTML = toHtml(doc, value);
    emitted.current = value;
  }, [value, doc]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  const emit = () => { if (!el.current) return; const v = serialize(el.current); emitted.current = v; onChange(v); };
  const saveRange = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && el.current?.contains(sel.anchorNode)) range.current = sel.getRangeAt(0).cloneRange();
  };
  const insert = (path: string) => {
    const box = el.current; if (!box) return;
    box.focus();
    const sel = window.getSelection()!;
    let r = range.current;
    if (!r || !box.contains(r.startContainer)) { r = document.createRange(); r.selectNodeContents(box); r.collapse(false); }
    sel.removeAllRanges(); sel.addRange(r);
    const tmp = document.createElement('span'); tmp.innerHTML = chipHtml(doc, path);
    const chip = tmp.firstChild!;
    r.deleteContents(); r.insertNode(chip);
    const space = document.createTextNode(' '); chip.parentNode!.insertBefore(space, chip.nextSibling);
    const after = document.createRange(); after.setStartAfter(space); after.collapse(true);
    sel.removeAllRanges(); sel.addRange(after); range.current = after.cloneRange();
    emit(); setMenu(false); setQ('');
  };

  const ql = q.toLowerCase();
  const shown = groups.map(g => ({ ...g, items: g.items.filter(i => !ql || `${i.label} ${g.step}`.toLowerCase().includes(ql)) })).filter(g => g.items.length);

  return (
    <div className={'dinput' + (invalid ? ' invalid' : '')} ref={wrap}>
      <div ref={el} className={'dfield' + (multiline ? ' multi' : '')} role="textbox" aria-multiline={!!multiline} aria-label={label}
        contentEditable={!disabled} suppressContentEditableWarning data-ph={placeholder || ''}
        onInput={emit} onKeyUp={saveRange} onMouseUp={saveRange} onBlur={saveRange}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); if (multiline) { document.execCommand('insertText', false, '\n'); } }
          if (e.key === '{' && e.currentTarget.textContent?.endsWith('{')) { e.preventDefault(); saveRange(); setMenu(true); }
        }}
        onPaste={e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }} />
      {!disabled && groups.length > 0 && (
        <button type="button" className="dadd" onMouseDown={e => { e.preventDefault(); saveRange(); }} onClick={() => setMenu(m => !m)} aria-haspopup="listbox" aria-expanded={menu}>+ Use data</button>
      )}
      {menu && (
        <div className="dmenu" role="listbox" aria-label="Data from earlier steps">
          <input autoFocus placeholder="Find data…" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setMenu(false); } if (e.key === 'Enter') { e.preventDefault(); const f = shown[0]?.items[0]; if (f) insert(f.path); } }} />
          {shown.map(g => (
            <div key={g.step} className="dgroup">
              <div className="dgh">From {g.step}</div>
              {g.items.map(i => <button type="button" key={i.path} role="option" aria-selected={false} className="dopt" onMouseDown={e => e.preventDefault()} onClick={() => insert(i.path)}>{i.label}</button>)}
            </div>
          ))}
          {!shown.length && <div className="muted small" style={{ padding: 8 }}>Nothing matches.</div>}
        </div>
      )}
    </div>
  );
}

