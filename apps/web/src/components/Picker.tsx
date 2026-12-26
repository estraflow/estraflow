import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { closePicker } from '../state/actions';
import type { PickerItem } from '../state/store';

/** Searchable list used for "add next step", "insert step" and the ⌘K command palette. */
export function Picker() {
  const p = useStore(s => s.picker);
  if (!p) return null;
  return <PickerBox key={p.placeholder + p.x + p.y} />;
}

function PickerBox() {
  const p = useStore(s => s.picker)!;
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const vis = useMemo(() => {
    const ql = q.toLowerCase().trim();
    return p.items.filter(i => !ql || `${i.label} ${i.desc ?? ''} ${i.group}`.toLowerCase().includes(ql));
  }, [p.items, q]);

  useEffect(() => {
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) closePicker(); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  useEffect(() => { list.current?.querySelector('.popt.on')?.scrollIntoView({ block: 'nearest' }); }, [idx, q]);

  const choose = (it: PickerItem | undefined) => { if (!it) return; closePicker(); it.run(); };
  const left = Math.min(Math.max(8, p.x), window.innerWidth - 370);
  const top = Math.min(Math.max(8, p.y), window.innerHeight - 440);
  let group: string | null = null;

  return (
    <div className="picker" ref={box} style={{ left, top }} role="dialog" aria-label={p.placeholder}>
      <input autoFocus placeholder={p.placeholder} autoComplete="off" value={q} aria-label={p.placeholder}
        aria-controls="picker-list" aria-activedescendant={vis[idx] ? 'popt-' + idx : undefined}
        onChange={e => { setQ(e.target.value); setIdx(0); }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(vis.length - 1, i + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(0, i - 1)); }
          else if (e.key === 'Enter') { e.preventDefault(); choose(vis[idx]); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); }
        }} />
      <div className="plist" id="picker-list" role="listbox" ref={list}>
        {vis.map((it, i) => {
          const head = it.group !== group ? <div className="pgroup">{it.group}</div> : null;
          group = it.group;
          return (
            <div key={it.id + i}>
              {head}
              <div id={'popt-' + i} role="option" aria-selected={i === idx} className={'popt' + (i === idx ? ' on' : '')}
                onMouseDown={e => { e.preventDefault(); choose(it); }}>
                {it.glyph && <span className="ic" style={{ background: it.color }} aria-hidden="true">{it.glyph}</span>}
                <div><div>{it.label}</div>{it.desc && <div className="pd">{it.desc}</div>}</div>
                {it.kbd && <kbd>{it.kbd}</kbd>}
              </div>
            </div>
          );
        })}
        {!vis.length && <div className="muted" style={{ padding: 10 }}>Nothing matches.</div>}
      </div>
      <div className="pfoot">↑ ↓ to move · Enter to choose · Esc to close</div>
    </div>
  );
}
