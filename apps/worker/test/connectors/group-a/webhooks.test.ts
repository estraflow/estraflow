/** Group A webhook checks and trigger outputs (pure helpers from apps/api/src/routes/connectors-a.ts). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  hookKey, verifyKey, verifyTally, verifyCal, parseMultipart, telegramOutput, jotformOutput, tallyOutput, calOutput, freshdeskOutput, FRESHDESK_BODY,
} from '../../../../api/src/routes/connectors-a.js';

test('hookKey: stable per app and workflow, URL-safe, and checked in constant time', () => {
  const a = hookKey('telegram', 'wf_1', 'k'.repeat(32));
  assert.equal(a, hookKey('telegram', 'wf_1', 'k'.repeat(32)));
  assert.notEqual(a, hookKey('telegram', 'wf_2', 'k'.repeat(32)));
  assert.notEqual(a, hookKey('jotform', 'wf_1', 'k'.repeat(32)));
  assert.match(a, /^[A-Za-z0-9_-]{40}$/);
  assert.equal(verifyKey(a, a), true);
  assert.equal(verifyKey(undefined, a), false);
  assert.equal(verifyKey(a.slice(0, -1) + 'x', a), false);
});

test('Tally: base64 HMAC-SHA256 of the body; wrong secret, tampered body and missing header fail', () => {
  const raw = JSON.stringify({ eventId: 'e1', eventType: 'FORM_RESPONSE', data: { fields: [] } });
  const sig = createHmac('sha256', 'tally-secret').update(raw).digest('base64');
  assert.equal(verifyTally(raw, sig, 'tally-secret'), true);
  assert.equal(verifyTally(JSON.stringify(JSON.parse(raw), null, 2), sig, 'tally-secret'), true, 'Tally signs JSON.stringify(payload), so re-spaced bodies still match');
  assert.equal(verifyTally(raw, sig, 'other'), false);
  assert.equal(verifyTally(raw.replace('e1', 'e2'), sig, 'tally-secret'), false);
  assert.equal(verifyTally(raw, undefined, 'tally-secret'), false);
});

test('Cal.com: hex HMAC-SHA256 of the raw body; "no-secret-provided" is refused', () => {
  const raw = '{"triggerEvent":"BOOKING_CREATED","payload":{}}';
  const sig = createHmac('sha256', 'cal-secret').update(raw).digest('hex');
  assert.equal(verifyCal(raw, sig, 'cal-secret'), true);
  assert.equal(verifyCal(raw, sig.toUpperCase(), 'cal-secret'), true);
  assert.equal(verifyCal(raw + ' ', sig, 'cal-secret'), false);
  assert.equal(verifyCal(raw, 'no-secret-provided', 'cal-secret'), false);
  assert.equal(verifyCal(raw, sig, ''), false);
});

test('Telegram update -> clean output; non-message updates are ignored', () => {
  const out = telegramOutput({ update_id: 9, message: { message_id: 3, date: 1766000000, text: 'Hi', chat: { id: 70, type: 'private' }, from: { id: 70, first_name: 'Kavya', last_name: 'Menon', username: 'kavya_m' } } });
  assert.deepEqual(out && { u: out.updateId, chat: out.chatId, name: out.from.name, text: out.text, date: out.date }, { u: 9, chat: 70, name: 'Kavya Menon', text: 'Hi', date: new Date(1766000000 * 1000).toISOString() });
  assert.equal(telegramOutput({ update_id: 10, callback_query: {} }), null);
  assert.equal(telegramOutput({ update_id: 11, channel_post: { message_id: 1, chat: { id: -100, type: 'channel', title: 'News' }, caption: 'Photo!' , photo: [{}] } })?.from.name, 'News');
});

test('Jotform multipart body -> answers without the qN_ prefixes', () => {
  const rawRequest = JSON.stringify({ slug: 'submit/1', q3_name: { first: 'Arjun', last: 'Rao' }, q4_email: 'arjun@tealbay.example', q5_phone: { full: '+91 98450 00012' }, q6_message: 'AC not cooling', event_id: 'x' });
  const body = ['--XyZ', 'Content-Disposition: form-data; name="formID"', '', '240001112223334', '--XyZ', 'Content-Disposition: form-data; name="submissionID"', '', '5900001', '--XyZ',
    'Content-Disposition: form-data; name="rawRequest"', '', rawRequest, '--XyZ', 'Content-Disposition: form-data; name="upload"; filename="a.txt"', 'Content-Type: text/plain', '', 'file', '--XyZ--', ''].join('\r\n');
  const f = parseMultipart(body, 'multipart/form-data; boundary=XyZ');
  assert.deepEqual(Object.keys(f).sort(), ['formID', 'rawRequest', 'submissionID']);
  const out = jotformOutput(f);
  assert.equal(out.formId, '240001112223334'); assert.equal(out.submissionId, '5900001');
  assert.deepEqual(out.answers, { name: 'Arjun Rao', email: 'arjun@tealbay.example', phone: '+91 98450 00012', message: 'AC not cooling' });
  assert.deepEqual(jotformOutput({ rawRequest: 'not json' }).answers, {});
});

test('Tally payload -> answers by question, choices as text, checkbox booleans dropped', () => {
  const out = tallyOutput({ eventId: 'e1', eventType: 'FORM_RESPONSE', createdAt: '2026-12-21T11:30:00Z', data: { formId: 'mVxQ8d', formName: 'Workshop sign-up', responseId: 'r1', createdAt: '2026-12-21T11:30:00Z', fields: [
    { key: 'q1', label: 'Your name', type: 'INPUT_TEXT', value: 'Nisha Kulkarni' },
    { key: 'q2', label: 'Which batch?', type: 'MULTIPLE_CHOICE', value: ['o2'], options: [{ id: 'o1', text: 'Friday evening' }, { id: 'o2', text: 'Saturday morning' }] },
    { key: 'q3', label: 'Topics', type: 'CHECKBOXES', value: ['t1', 't2'], options: [{ id: 't1', text: 'AI' }, { id: 't2', text: 'Sheets' }] },
    { key: 'q3_t1', label: 'Topics (AI)', type: 'CHECKBOXES', value: true },
    { key: 'q4', label: 'CV', type: 'FILE_UPLOAD', value: [{ id: 'f', name: 'cv.pdf', url: 'https://storage.tally.example/cv.pdf' }] },
  ] } });
  assert.deepEqual(out.answers, { 'Your name': 'Nisha Kulkarni', 'Which batch?': 'Saturday morning', Topics: ['AI', 'Sheets'], CV: 'https://storage.tally.example/cv.pdf' });
  assert.equal(out.eventId, 'e1'); assert.equal(out.formName, 'Workshop sign-up');
});

test('Cal.com payload -> first attendee, extra answers; Freshdesk body -> ticket fields (also when its JSON is broken)', () => {
  const c = calOutput({ triggerEvent: 'BOOKING_CANCELLED', payload: { bookingId: 4410, uid: 'bk_1', title: 'Intro', startTime: 's', endTime: 'e', cancellationReason: 'Clash', organizer: { name: 'Asha', email: 'asha@example.com' },
    attendees: [{ name: 'Vikram Shah', email: 'vikram@example.com', timeZone: 'Asia/Kolkata' }], responses: { name: { value: 'Vikram Shah' }, email: { value: 'vikram@example.com' }, notes: { value: 'Quotes' } } } });
  assert.deepEqual([c.event, c.attendeeName, c.attendeeEmail, c.cancellationReason, c.answers], ['BOOKING_CANCELLED', 'Vikram Shah', 'vikram@example.com', 'Clash', { notes: 'Quotes' }]);
  const filled = FRESHDESK_BODY.replace('{{ticket.id}}', '1042').replace('{{ticket.subject}}', 'Refund').replace('{{ticket.requester.email}}', 'farah@example.com');
  assert.equal(freshdeskOutput(JSON.parse(filled)).ticketId, 1042);
  const broken = '{"ticketId": "77", "subject": "My "urgent" refund", "description": "He said "now"", "status": "Open", "priority": "High", "requesterName": "Farah", "requesterEmail": "farah@example.com", "url": "u"}';
  const f = freshdeskOutput({ _unparsed: broken });
  assert.deepEqual([f.ticketId, f.subject, f.description, f.priority, f.requesterEmail], [77, 'My "urgent" refund', 'He said "now"', 'High', 'farah@example.com']);
});
