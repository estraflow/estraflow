import type { Workflow } from '@estraflow/core';

export const rid = (p = ''): string => p + Math.random().toString(36).slice(2, 8);

export function timeAgo(t: string | number | null | undefined): string {
  if (!t) return '—';
  const ms = typeof t === 'number' ? t : Date.parse(t);
  if (Number.isNaN(ms)) return '—';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' d ago';
}

/** Advanced mode uses the technical words: Draft, Live, Paused, Publish. */
export function statusInfoAdvanced(w: Pick<Workflow, 'status' | 'changed' | 'liveVersion'>): { cls: string; text: string } {
  if (w.status === 'live') return w.changed ? { cls: 'changed', text: `Live v${w.liveVersion ?? ''} · unpublished changes` } : { cls: 'live', text: `● Live${w.liveVersion ? ` v${w.liveVersion}` : ''}` };
  if (w.status === 'paused') return { cls: 'paused', text: 'Paused' };
  return { cls: 'draft', text: 'Draft' };
}
export function statusInfo(w: Pick<Workflow, 'status' | 'changed' | 'liveVersion'>): { cls: string; text: string } {
  if (w.status === 'live') return w.changed ? { cls: 'changed', text: 'On · new changes not on yet' } : { cls: 'live', text: '● On' };
  if (w.status === 'paused') return { cls: 'paused', text: 'Off' };
  return { cls: 'draft', text: 'Off' };
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function isTyping(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  return /INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable;
}

export function plural(n: number, word: string): string { return `${n} ${word}${n === 1 ? '' : 's'}`; }
