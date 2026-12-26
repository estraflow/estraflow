/** "Send email (EstraFlow)": send from EstraFlow's own mail server, or log it when SMTP is not set up. */
import type { StepResult } from '../executors.js';
import { StepError } from '../errors.js';
import { deps } from './deps.js';

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
export const MAX_RECIPIENTS = 20;

export function parseRecipients(raw: string | undefined): string[] {
  const list = (raw ?? '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
  if (!list.length) throw new StepError('“To” is empty. Add at least one email address.');
  const bad = list.filter(a => !EMAIL.test(a));
  if (bad.length) throw new StepError(`These are not email addresses: ${bad.slice(0, 3).join(', ')}`);
  if (list.length > MAX_RECIPIENTS) throw new StepError(`Send to at most ${MAX_RECIPIENTS} people at once.`);
  return [...new Set(list)];
}

export async function emailSend(c: Record<string, string>): Promise<StepResult> {
  const to = parseRecipients(c.to);
  const subject = (c.subject ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!subject) throw new StepError('“Subject” is empty.');
  const body = c.body ?? '';
  if (!body.trim()) throw new StepError('“Body” is empty.');
  const r = await deps.sendMail({ to: to.join(', '), subject: subject.slice(0, 300), text: body });
  return { output: { delivered: r.delivered, to: to.join(', '), subject, simulated: !r.delivered, ...(r.id ? { messageId: r.id } : {}) } };
}
