/** The one right-click menu: keyboard friendly, closes on outside click or scroll, flips near screen edges, respects roles. */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from '../state/store';
import { can, closeContextMenu } from '../state/actions';

export function ContextMenu() {
  const m = useStore(s => s.ctxMenu);
  if (!m) return null;
  return <Menu key={`${m.x},${m.y}`} />;
}

function Menu() {
  const m = useStore(s => s.ctxMenu)!;
  const editor = useStore(s => !!s.me && can('editor', s));
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: m.x, top: m.y, ready: false });
  const items = m.items.filter((it, i, a) => it !== 'sep' || (i > 0 && i < a.length - 1 && a[i - 1] !== 'sep'));
  const enabled = (i: number) => { const it = items[i]; return it !== 'sep' && !it.disabled && !(it.edit && !editor); };
  const [idx, setIdx] = useState(() => items.findIndex((_, i) => enabled(i)));

  // Flip the menu so it stays on screen.
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const r = el.getBoundingClientRect();
    const left = m.x + r.width > window.innerWidth - 8 ? Math.max(8, m.x - r.width) : m.x;
    const top = m.y + r.height > window.innerHeight - 8 ? Math.max(8, m.y - r.height) : m.y;
    setPos({ left, top, ready: true });
    el.focus();
  }, [m.x, m.y]);

  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) closeContextMenu(); };
    const close = () => closeContextMenu();
    document.addEventListener('mousedown', down, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('mousedown', down, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, []);

  const run = (i: number) => {
    const it = items[i];
    if (it === 'sep' || !enabled(i)) return;
    closeContextMenu();
    it.run();
  };
  const move = (d: number) => {
    let i = idx;
    for (let n = 0; n < items.length; n++) { i = (i + d + items.length) % items.length; if (enabled(i)) { setIdx(i); return; } }
  };
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Home') { e.preventDefault(); setIdx(items.findIndex((_, i) => enabled(i))); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(idx); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeContextMenu(); }
  };

  return (
    <div ref={ref} className="ctxmenu" role="menu" tabIndex={-1} onKeyDown={onKey} onContextMenu={e => e.preventDefault()}
      style={{ left: pos.left, top: pos.top, visibility: pos.ready ? 'visible' : 'hidden' }}>
      {items.map((it, i) => it === 'sep'
        ? <div key={'s' + i} className="ctx-sep" role="separator" />
        : (
          <button key={it.label} role="menuitem" type="button" disabled={!enabled(i)} className={(i === idx ? 'on' : '') + (it.danger ? ' danger' : '')}
            title={it.edit && !editor ? 'You have view access in this workspace' : undefined}
            onMouseEnter={() => enabled(i) && setIdx(i)} onClick={() => run(i)}>
            <span>{it.label}</span>{it.kbd && <kbd>{it.kbd}</kbd>}
          </button>
        ))}
    </div>
  );
}
