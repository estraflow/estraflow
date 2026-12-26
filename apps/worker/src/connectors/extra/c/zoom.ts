/** Zoom API: create a meeting (join link back). Triggers arrive by webhook (routes/connectors-c.ts). */
import { StepError } from '../../../errors.js';
import { call, type ConnCtx } from '../../http.js';
import { validTz } from '../../time.js';
import { clampInt } from './shared.js';

const errorText = (b: any) => b?.message;

/** "2027-01-12 15:00" or "2027-01-12T15:00" -> "2027-01-12T15:00:00" (local time in the given zone). */
export function zoomStart(v: string | undefined): string | null {
  const s = String(v ?? '').trim(); if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) throw new StepError(`Starts at must look like 2027-01-12 15:00 (you gave “${s}”).`);
  return `${m[1]}T${m[2].padStart(2, '0')}:${m[3]}:00`;
}

export async function zoomMeeting(ctx: ConnCtx, c: Record<string, string>) {
  const topic = (c.topic || '').trim() || 'Meeting';
  const start = zoomStart(c.start);
  const timezone = validTz(ctx.timezone || ctx.meta?.timezone);
  const body: any = { topic: topic.slice(0, 200), type: start ? 2 : 1, duration: clampInt(c.duration, 30, 1440), timezone, settings: { join_before_host: false, waiting_room: true } };
  if (start) body.start_time = start;
  if (c.agenda?.trim()) body.agenda = c.agenda.trim().slice(0, 2000);
  const r = await call(ctx, 'https://api.zoom.us/v2/users/me/meetings', { method: 'POST', json: body, errorText,
    mapError: (s, b) => (s === 429 || b?.code === 429 ? 'Zoom allows 100 new meetings a day per host. Try again tomorrow.' : undefined) });
  const m = r.body;
  return { meetingId: String(m.id), joinUrl: m.join_url, password: m.password ?? '', topic: m.topic ?? topic, startTime: m.start_time ?? null, timezone: m.timezone ?? timezone, duration: m.duration ?? body.duration };
}
