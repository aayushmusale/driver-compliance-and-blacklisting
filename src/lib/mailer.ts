// Sending email over SMTP. Works with any provider that offers SMTP (Gmail app password, Microsoft 365, AWS SES, Resend, the
// company mail server). Nothing here knows about drivers: it just delivers a message. Settings come from environment variables.
//
//   SMTP_HOST   mail server host name              (required)
//   SMTP_PORT   587 (default) or 465
//   SMTP_SECURE "true" for implicit TLS (port 465); leave empty for STARTTLS on 587
//   SMTP_USER / SMTP_PASS   login, if the server needs one
//   MAIL_FROM   the "from" address, e.g. "Driver Compliance <alerts@yourcompany.com>"   (required)
//   APP_URL     public address of this app, used for links inside emails
import nodemailer, { type Transporter } from "nodemailer";

export type MailConfig = { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string };
export type MailMessage = { to: string; toName?: string | null; subject: string; text: string; html?: string | null };

export function mailConfig(env: Record<string, string | undefined> = process.env): MailConfig | null {
  const host = env.SMTP_HOST?.trim(), from = env.MAIL_FROM?.trim();
  if (!host || !from) return null;
  const port = Number(env.SMTP_PORT) || 587;
  return { host, port, secure: env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465, user: env.SMTP_USER || undefined, pass: env.SMTP_PASS || undefined, from };
}

export const emailConfigured = () => mailConfig() !== null;
export const appUrl = () => (process.env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");

let cache: { key: string; transport: Transporter } | null = null;
function transporter(c: MailConfig): Transporter {
  const key = JSON.stringify([c.host, c.port, c.secure, c.user, c.pass]);
  if (cache?.key !== key) {
    cache = {
      key,
      transport: nodemailer.createTransport({
        host: c.host, port: c.port, secure: c.secure, auth: c.user ? { user: c.user, pass: c.pass } : undefined,
        connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
      }),
    };
  }
  return cache.transport;
}

/** Delivers one message. Throws when it cannot (the outbox then retries later). */
export async function deliver(m: MailMessage): Promise<void> {
  const c = mailConfig();
  if (!c) throw new Error("Email sending is not set up (SMTP_HOST and MAIL_FROM are missing).");
  await transporter(c).sendMail({
    from: c.from, to: m.toName ? { name: m.toName, address: m.to } : m.to,
    subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}),
    headers: { "X-Auto-Response-Suppress": "All", "Auto-Submitted": "auto-generated" }, // an automatic notice: do not auto-reply to it
  });
}
