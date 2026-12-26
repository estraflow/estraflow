/**
 * Group C webhooks: signature checks, handshakes and payload parsing. Pure functions (no database), used by
 * apps/api/src/routes/connectors-c.ts and the tests. These apps send one webhook per developer app, so the route
 * finds the matching live workflows itself (by company, organisation or account on the connection).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const hmac = (key: string, data: string) => createHmac('sha256', key).update(data);

/** QuickBooks: intuit-signature = base64 HMAC-SHA256(raw body, verifier token). */
export function verifyQuickbooks(raw: string, sig: string | undefined, verifier: string): boolean {
  return !!sig && !!verifier && safeEq(hmac(verifier, raw).digest('base64'), sig.trim());
}
/** Xero: x-xero-signature = base64 HMAC-SHA256(raw body, webhook key). Also used for the "intent to receive" check. */
export function verifyXero(raw: string, sig: string | undefined, key: string): boolean {
  return !!sig && !!key && safeEq(hmac(key, raw).digest('base64'), sig.trim());
}
/** Dropbox: X-Dropbox-Signature = hex HMAC-SHA256(raw body, app secret). */
export function verifyDropbox(raw: string, sig: string | undefined, appSecret: string): boolean {
  return !!sig && !!appSecret && safeEq(hmac(appSecret, raw).digest('hex'), sig.trim().toLowerCase());
}
/** Zoom: x-zm-signature = "v0=" + hex HMAC-SHA256(secret token, "v0:{x-zm-request-timestamp}:{raw body}"); 5-minute tolerance. */
export function verifyZoom(raw: string, sig: string | undefined, ts: string | undefined, secret: string, toleranceSec = 300, now = Date.now()): boolean {
  if (!sig || !ts || !secret || !/^\d+$/.test(ts)) return false;
  const t = Number(ts) > 1e12 ? Number(ts) / 1000 : Number(ts); // seconds or milliseconds
  if (Math.abs(now / 1000 - t) > toleranceSec) return false;
  return safeEq('v0=' + hmac(secret, `v0:${ts}:${raw}`).digest('hex'), sig.trim());
}
/** Zoom "endpoint.url_validation": answer with the plain token and its hex HMAC. */
export function zoomValidation(plainToken: string, secret: string): { plainToken: string; encryptedToken: string } {
  return { plainToken, encryptedToken: hmac(secret, plainToken).digest('hex') };
}

// ---------------------------------------------------------------- QuickBooks

export interface QboEvent { realmId: string; entity: string; id: string; operation: string; time: string | null; eventId: string }
const OPS: Record<string, string> = { created: 'Create', updated: 'Update', deleted: 'Delete', voided: 'Void', merged: 'Merge', emailed: 'Emailed' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
/** Both formats: CloudEvents (an array of {type: "qbo.invoice.created.v1", intuitaccountid, intuitentityid}) and the older eventNotifications. */
export function qboEvents(body: any): QboEvent[] {
  const out: QboEvent[] = [];
  const list = Array.isArray(body) ? body : Array.isArray(body?.events) ? body.events : null;
  if (list) {
    for (const e of list) {
      const m = String(e?.type ?? '').match(/^qbo\.([a-z]+)\.([a-z]+)\.v\d+$/i);
      if (!m) continue;
      const op = OPS[m[2].toLowerCase()] ?? cap(m[2]);
      out.push({ realmId: String(e.intuitaccountid ?? ''), entity: cap(m[1]), id: String(e.intuitentityid ?? ''), operation: op, time: e.time ?? null, eventId: String(e.id ?? `${m[1]}:${e.intuitentityid}:${e.time}`) });
    }
    return out;
  }
  for (const n of body?.eventNotifications ?? []) {
    for (const x of n?.dataChangeEvent?.entities ?? []) {
      out.push({ realmId: String(n.realmId ?? ''), entity: cap(String(x.name ?? '')), id: String(x.id ?? ''), operation: cap(String(x.operation ?? '')), time: x.lastUpdated ?? null,
        eventId: `${n.realmId}:${x.name}:${x.id}:${x.operation}:${x.lastUpdated}` });
    }
  }
  return out;
}
/** Does a QuickBooks event start a workflow whose trigger says "Start when …"? */
export function qboMatches(when: string | undefined, e: Pick<QboEvent, 'entity' | 'operation'>): boolean {
  if (e.operation !== 'Create') return false;
  const w = (when || '').toLowerCase();
  if (w.includes('payment') && !w.includes('either')) return e.entity === 'Payment';
  if (w.includes('either')) return e.entity === 'Invoice' || e.entity === 'Payment';
  return e.entity === 'Invoice';
}

// ---------------------------------------------------------------- Xero

export function xeroMatches(when: string | undefined, e: { eventCategory?: string; eventType?: string }): boolean {
  const cat = String(e.eventCategory ?? '').toUpperCase(), type = String(e.eventType ?? '').toUpperCase();
  const w = (when || 'A new invoice is created').toLowerCase();
  if (w.startsWith('any')) return cat === 'INVOICE' || cat === 'CONTACT';
  if (w.includes('contact')) return cat === 'CONTACT' && type === 'CREATE';
  if (w.includes('changes')) return cat === 'INVOICE' && type === 'UPDATE';
  return cat === 'INVOICE' && type === 'CREATE';
}

// ---------------------------------------------------------------- Zoom

export function zoomMatches(when: string | undefined, event: string): boolean {
  return (when || '').toLowerCase().includes('meeting ends') ? event === 'meeting.ended' : event === 'recording.completed';
}
/** The trigger output for a Zoom event (no download token: it would let anyone download the recording). */
export function zoomOutput(body: any) {
  const o = body?.payload?.object ?? {};
  const files = (o.recording_files ?? []).map((f: any) => ({ type: f.file_type, link: f.play_url ?? '', size: f.file_size ?? null, start: f.recording_start ?? null, end: f.recording_end ?? null }));
  const ends = files.map((f: any) => f.end).filter(Boolean).sort();
  return {
    event: body?.event, topic: o.topic ?? '', meetingId: o.id != null ? String(o.id) : '', uuid: o.uuid ?? '', host: o.host_email ?? '', hostId: o.host_id ?? '',
    startTime: o.start_time ?? null, endTime: o.end_time ?? ends[ends.length - 1] ?? null, duration: o.duration ?? null,
    recordingLink: o.share_url ?? '', recordingPasscode: o.recording_play_passcode ?? '', files, accountId: body?.payload?.account_id ?? o.account_id ?? '',
  };
}
