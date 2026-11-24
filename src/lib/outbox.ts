// The email outbox. An email is first WRITTEN to the database (inside the same transaction as the event that caused it), then
// sent. If the mail server is down or the app stops half way, the email stays queued and is sent later: it is delayed, never lost.
import { prisma, Prisma, type Db } from "./prisma";
import { deliver, emailConfigured, mailConfig } from "./mailer";

export type NewEmail = { to: string; toName?: string | null; subject: string; text: string; html?: string | null; kind: string; dedupeKey: string; driverId?: number | null };

const MAX_ATTEMPTS = 5;
const BACKOFF_MIN = [1, 5, 15, 60, 180]; // minutes before the next try
const STALE_LOCK_MIN = 10;

/** Queue emails. The same dedupeKey is never queued twice. Pass the transaction client so it commits together with the event. */
export async function enqueueEmails(db: Db, mails: NewEmail[]): Promise<number> {
  if (!mails.length) return 0;
  const r = await db.emailOutbox.createMany({
    skipDuplicates: true,
    data: mails.map((m) => ({ toEmail: m.to.toLowerCase(), toName: m.toName ?? null, subject: m.subject, bodyText: m.text, bodyHtml: m.html ?? null, kind: m.kind, dedupeKey: m.dedupeKey, driverId: m.driverId ?? null })),
  });
  return r.count;
}

type Row = { id: number; to_email: string; to_name: string | null; subject: string; body_text: string; body_html: string | null; attempts: number };

/**
 * Sends what is waiting. Safe to call from anywhere, any number of times at once: rows are claimed with FOR UPDATE SKIP LOCKED,
 * so each email goes out exactly once. Does nothing (and keeps the mail queued) when email sending is not set up.
 */
export async function flushOutbox(limit = 100): Promise<{ sent: number; failed: number; retry: number; configured: boolean }> {
  if (!emailConfigured()) return { sent: 0, failed: 0, retry: 0, configured: false };
  // a crash while sending leaves a row locked: free it after a while
  await prisma.$executeRaw(Prisma.sql`UPDATE email_outbox SET status='PENDING', locked_at=NULL WHERE status='SENDING' AND locked_at < now() - make_interval(mins => ${STALE_LOCK_MIN})`);
  const claimed = await prisma.$queryRaw<Row[]>(Prisma.sql`
    UPDATE email_outbox SET status='SENDING', locked_at=now()
    WHERE id IN (SELECT id FROM email_outbox WHERE status='PENDING' AND next_attempt_at <= now() ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING id, to_email, to_name, subject, body_text, body_html, attempts`);

  let sent = 0, failed = 0, retry = 0;
  const one = async (r: Row) => {
    try {
      await deliver({ to: r.to_email, toName: r.to_name, subject: r.subject, text: r.body_text, html: r.body_html });
      await prisma.emailOutbox.update({ where: { id: r.id }, data: { status: "SENT", sentAt: new Date(), lockedAt: null, attempts: r.attempts + 1, lastError: null } });
      sent++;
    } catch (e: any) {
      const attempts = r.attempts + 1, dead = attempts >= MAX_ATTEMPTS;
      await prisma.emailOutbox.update({ where: { id: r.id }, data: {
        status: dead ? "FAILED" : "PENDING", lockedAt: null, attempts, lastError: String(e?.message ?? e).slice(0, 500),
        nextAttemptAt: new Date(Date.now() + BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] * 60_000),
      } });
      if (dead) failed++; else retry++;
    }
  };
  for (let i = 0; i < claimed.length; i += 5) await Promise.all(claimed.slice(i, i + 5).map(one)); // five at a time
  return { sent, failed, retry, configured: true };
}

/** For the Admin page. */
export async function emailOverview() {
  const [pending, failed, sent7d, recentFailures, noEmail] = await Promise.all([
    prisma.emailOutbox.count({ where: { status: { in: ["PENDING", "SENDING"] } } }),
    prisma.emailOutbox.count({ where: { status: "FAILED" } }),
    prisma.emailOutbox.count({ where: { status: "SENT", sentAt: { gte: new Date(Date.now() - 7 * 86_400_000) } } }),
    prisma.emailOutbox.findMany({ where: { OR: [{ status: "FAILED" }, { lastError: { not: null }, status: "PENDING" }] }, orderBy: { id: "desc" }, take: 5, select: { toEmail: true, subject: true, status: true, attempts: true, lastError: true } }),
    prisma.user.count({ where: { email: null } }),
  ]);
  return { configured: emailConfigured(), from: mailConfig()?.from ?? null, pending, failed, sent7d, recentFailures, usersWithoutEmail: noEmail };
}

/** Put FAILED emails back in the queue (after the mail settings were fixed). */
export async function retryFailedEmails(): Promise<number> {
  const r = await prisma.emailOutbox.updateMany({ where: { status: "FAILED" }, data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), lastError: null } });
  return r.count;
}
