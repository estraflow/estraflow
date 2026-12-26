/** Sending email: SMTP when SMTP_URL is set, otherwise printed to the server log (development). */
import nodemailer, { type Transporter } from 'nodemailer';

const from = () => process.env.MAIL_FROM || 'EstraFlow <no-reply@estraflow.local>';
export const mailConfigured = () => !!process.env.SMTP_URL;
let transport: Transporter | null = null;

export async function sendMail(m: { to: string; subject: string; text: string; html?: string }): Promise<{ delivered: boolean; id?: string }> {
  if (!mailConfigured()) {
    console.log(`\n[email: not sent, SMTP_URL is not set]\nTo: ${m.to}\nSubject: ${m.subject}\n\n${m.text}\n`);
    return { delivered: false };
  }
  transport ??= nodemailer.createTransport(process.env.SMTP_URL!);
  const info = await transport.sendMail({ from: from(), to: m.to, subject: m.subject, text: m.text, html: m.html });
  return { delivered: true, id: info.messageId };
}
/** A plain, readable email with one button. */
export function actionEmail(title: string, intro: string, button: string, url: string): { text: string; html: string } {
  const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  return {
    text: `${title}\n\n${intro}\n\n${button}: ${url}\n\nIf you did not ask for this, you can ignore this email.\n— EstraFlow`,
    html: `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px"><h2 style="margin:0 0 12px">${esc(title)}</h2><p>${esc(intro)}</p>
      <p><a href="${esc(url)}" style="display:inline-block;background:#6d5cf5;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">${esc(button)}</a></p>
      <p style="color:#6b7287;font-size:13px">If you did not ask for this, you can ignore this email.</p></div>`,
  };
}
