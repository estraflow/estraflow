import { logoForGlyph, stepLogo, type Logo } from '../lib/logos';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { STEPS, stepColor } from '@estraflow/core';
import { isMissing } from '../api';
import { toast } from '../state/actions';

/** Coloured app/step badge (".ic" in the prototype). */
/** An app or step icon: the app's real logo on a white tile, a built-in step's symbol on its colour tile, else a letter tile. */
export function Ic({ glyph, color, className, style, logo }: { glyph: string; color: string; className?: string; style?: CSSProperties; logo?: Logo }) {
  const l = logo ?? logoForGlyph(glyph, color);
  const cls = 'ic' + (className ? ' ' + className : '');
  if (l?.img) return <span className={cls + ' logo'} style={style} aria-hidden="true" title={l.title}><img src={l.img} alt="" /></span>;
  if (l?.body) {
    // Bodies come from the bundled icon set built at build time (never from user input).
    const svg = <svg viewBox={`0 0 ${l.w ?? 24} ${l.h ?? 24}`} dangerouslySetInnerHTML={{ __html: l.body }} />;
    return l.mono
      ? <span className={cls + ' sym'} style={{ background: color, ...style }} aria-hidden="true" title={l.title}>{svg}</span>
      : <span className={cls + ' logo'} style={style} aria-hidden="true" title={l.title}>{svg}</span>;
  }
  return <span className={cls} style={{ background: color, ...style }} aria-hidden="true">{glyph}</span>;
}
export function StepIc({ type, className }: { type: string; className?: string }) {
  return <Ic glyph={STEPS[type]?.glyph ?? '?'} color={stepColor(type)} className={className} logo={stepLogo(type)} />;
}

const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g;
/** Syntax-highlighted JSON (keys, strings, numbers, booleans). */
export function JsonView({ value, style }: { value: unknown; style?: CSSProperties }) {
  const s = JSON.stringify(value, null, 2) ?? 'null';
  const out: ReactNode[] = [];
  let last = 0, i = 0;
  for (const m of s.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) out.push(s.slice(last, at));
    if (m[1]) {
      if (m[2]) out.push(<span key={i++} className="k">{m[1]}</span>, m[2]);
      else out.push(<span key={i++} className="s">{m[1]}</span>);
    } else if (m[3]) out.push(<span key={i++} className="b">{m[0]}</span>);
    else out.push(<span key={i++} className="n">{m[0]}</span>);
    last = at + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return <pre style={style}>{out}</pre>;
}

/** Overlay + dialog. Click outside or press Esc (handled globally) to close. */
export function Modal({ title, narrow, wide, onClose, actions, children, closeLabel = 'Close' }: {
  title: ReactNode; narrow?: boolean; wide?: boolean; onClose: () => void; actions?: ReactNode; children: ReactNode; closeLabel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input:not([readonly]),select,textarea');
    (first ?? ref.current)?.focus();
    return () => { if (prev && document.body.contains(prev)) prev.focus(); };
  }, []);
  return (
    <div className="overlay on" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className={'modal' + (narrow ? ' narrow' : '')} style={wide ? { width: 'min(1060px,94vw)' } : undefined}
        role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} tabIndex={-1}>
        <div className="mhead"><h3>{title}</h3><div className="row">{actions}<button className="btn small" onClick={onClose}>{closeLabel}</button></div></div>
        <div className="mbody">{children}</div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ page helpers */

/** Load data for a page. `missing` is true when the endpoint is not on this API yet. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): { data: T | null; error: string | null; missing: boolean; loading: boolean; reload: () => void; setData: (v: T | null | ((p: T | null) => T | null)) => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fn().then(v => { if (alive) { setData(v); setError(null); setMissing(false); } })
      .catch(e => { if (alive) { setMissing(isMissing(e)); setError(e instanceof Error ? e.message : String(e)); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, missing, loading, reload: () => setTick(t => t + 1), setData };
}

/** Calm empty state for a feature whose endpoint is not built yet. */
export function NotAvailable({ what, compact }: { what: string; compact?: boolean }) {
  return (
    <div className={'na' + (compact ? ' compact' : '')} role="status">
      <span className="na-ic" aria-hidden="true">◌</span>
      <div><b>{what} is not available yet</b><span>This part of EstraFlow is still being switched on. Check back soon.</span></div>
    </div>
  );
}

export function ErrorNote({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return <div className="errbox row" style={{ alignItems: 'center' }}><span style={{ flex: 1 }}>{error}</span>{onRetry && <button className="btn small" onClick={onRetry}>Try again</button>}</div>;
}

export async function copyText(text: string, done = 'Copied'): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { toast('Copy failed. Select the text and copy it yourself.'); }
}

/** Read-only value with a Copy button. */
export function CopyBox({ value, label, mono = true }: { value: string; label?: string; mono?: boolean }) {
  return (
    <div className="urlbox">
      <code className={mono ? '' : 'nomono'} aria-label={label}>{value}</code>
      <button type="button" className="btn small" onClick={() => void copyText(value)}>Copy</button>
    </div>
  );
}

/** Standard full-width page with a title row. */
export function Page({ title, sub, actions, children, wide }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className="home page">
      <div className="home-wrap" style={wide ? { maxWidth: 1280 } : undefined}>
        <div className="home-head"><div><h1>{title}</h1>{sub && <p className="muted">{sub}</p>}</div>{actions && <div className="row">{actions}</div>}</div>
        {children}
      </div>
    </div>
  );
}
