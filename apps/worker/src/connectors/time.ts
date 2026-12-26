/** Day ranges in a time zone, without a date library. */

/** Offset of `tz` from UTC at `instant`, in ms (positive east of UTC). */
export function tzOffsetMs(tz: string, instant: number): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(instant))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}
/** Local calendar date (y, m 1-12, d) of `instant` in `tz`. */
function localDate(tz: string, instant: number): { y: number; m: number; d: number; dow: number } {
  const local = new Date(instant + tzOffsetMs(tz, instant));
  return { y: local.getUTCFullYear(), m: local.getUTCMonth() + 1, d: local.getUTCDate(), dow: local.getUTCDay() };
}
/** UTC instant of local midnight for a calendar date in `tz`. */
function midnight(tz: string, y: number, m: number, d: number): number {
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - tzOffsetMs(tz, guess);
  t = guess - tzOffsetMs(tz, t); // second pass handles DST changes
  return t;
}
export function validTz(tz: string | undefined | null): string {
  if (!tz) return 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return 'UTC'; }
}
/** [start, end) for "Today", "Tomorrow" or "This week" (today until the end of Sunday). */
export function dayRange(day: string, tzIn?: string, now = Date.now()): { start: Date; end: Date; tz: string } {
  const tz = validTz(tzIn);
  const t = localDate(tz, now);
  const at = (offsetDays: number) => { const x = new Date(Date.UTC(t.y, t.m - 1, t.d + offsetDays)); return midnight(tz, x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()); };
  const v = (day || 'Today').toLowerCase();
  if (v.startsWith('tomorrow')) return { start: new Date(at(1)), end: new Date(at(2)), tz };
  if (v.includes('week')) { const toMonday = ((8 - t.dow) % 7) || 7; return { start: new Date(at(0)), end: new Date(at(toMonday)), tz }; }
  return { start: new Date(at(0)), end: new Date(at(1)), tz };
}
/** "14:30" in `tz`. */
export function hhmm(iso: string, tz: string): string {
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
}
