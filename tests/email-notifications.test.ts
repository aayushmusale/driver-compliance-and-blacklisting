import { SMTPServer } from "smtp-server";
import type { AddressInfo } from "net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as svc from "@/lib/service";
import { blacklistEmail } from "@/lib/emails";
import { mailConfig } from "@/lib/mailer";
import { emailOverview, enqueueEmails, flushOutbox, retryFailedEmails } from "@/lib/outbox";
import { addDriver, form, prisma, world, type World } from "./helpers";

let w: World;
const SMTP_ENV = ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS", "MAIL_FROM", "APP_URL"];
beforeEach(async () => { w = await world(); });
afterEach(() => { for (const k of SMTP_ENV) delete process.env[k]; });

/** Everyone gets an email address except supB and sm2 (they have none). */
async function giveEmails() {
  const set = (id: number, email: string) => prisma.user.update({ where: { id }, data: { email } });
  await Promise.all([set(w.rows.dgm.id, "dgm@example.com"), set(w.rows.admin.id, "admin@example.com"), set(w.rows.sm1.id, "sm1@example.com"), set(w.rows.supA.id, "supa@example.com"), set(w.rows.supC.id, "supc@example.com")]);
}
const driver = async () => addDriver(w, w.supA, form());

describe("queueing the blacklist emails", () => {
  it("queues one email for EVERY user who has an email: supervisors, Senior Managers, DGM and Admin", async () => {
    await giveEmails();
    const id = await driver();
    await svc.blacklist(w.sm1, id, "Unsafe driving");
    const rows = await prisma.emailOutbox.findMany({ orderBy: { toEmail: "asc" } });
    expect(rows.map((r) => r.toEmail)).toEqual(["admin@example.com", "dgm@example.com", "sm1@example.com", "supa@example.com", "supc@example.com"]);
    expect(rows.every((r) => r.status === "PENDING" && r.kind === "BLACKLIST" && r.driverId === id)).toBe(true);
    // the person who blacklisted is told as well, and a supervisor at ANOTHER site is told too
    expect(rows.some((r) => r.toEmail === "sm1@example.com")).toBe(true);
    expect(rows.some((r) => r.toEmail === "supc@example.com")).toBe(true);
  });

  it("people without an email address are skipped, and there is no email for an unblock", async () => {
    await giveEmails();
    const id = await driver();
    await svc.blacklist(w.sm1, id, "Unsafe driving");
    expect(await prisma.emailOutbox.count({ where: { toEmail: { in: ["", "none"] } } })).toBe(0);
    expect((await prisma.emailOutbox.count())).toBe(5); // 7 users, 2 have no email
    await svc.blacklist(w.sm1, id, "Cleared after review", true);
    expect((await prisma.emailOutbox.count())).toBe(5);
  });

  it("nothing is queued when the blacklisting is refused, and a second blacklisting of the same driver queues nothing new", async () => {
    await giveEmails();
    const id = await driver();
    await expect(svc.blacklist(w.supA, id, "x")).rejects.toThrow(/cannot blacklist/i);
    await expect(svc.blacklist(w.sm1, id, "  ")).rejects.toThrow(/remark is mandatory/i);
    expect(await prisma.emailOutbox.count()).toBe(0);
    await svc.blacklist(w.sm1, id, "Unsafe");
    await expect(svc.blacklist(w.dgm, id, "Again")).rejects.toThrow(/already blacklisted/i);
    expect(await prisma.emailOutbox.count()).toBe(5);
  });

  it("the same email is never queued twice for the same event and person", async () => {
    const m = { to: "a@example.com", subject: "s", text: "t", kind: "BLACKLIST", dedupeKey: "same" };
    expect(await enqueueEmails(prisma, [m, m])).toBe(1);
    expect(await enqueueEmails(prisma, [m])).toBe(0);
  });

  it("says what a supervisor at any site may already see: driver, ID, remark and who acted; no phone or license", async () => {
    const m = blacklistEmail({ driverName: "RAVI <KUMAR>", driverCode: "BCP1-0001", siteName: "Site A", remark: "Unsafe & rash driving", byName: "Kishor Pawar", byRole: "SENIOR_MANAGER", at: new Date("2026-11-25T09:30:00Z") });
    expect(m.subject).toBe("Driver blacklisted: RAVI <KUMAR> (BCP1-0001)");
    expect(m.text).toMatch(/Blacklisted by: Kishor Pawar \(Senior Manager\)/);
    expect(m.text).toMatch(/Remark:\s+Unsafe & rash driving/);
    expect(m.text).toMatch(/\/check\?q=BCP1-0001/);
    expect(m.html).toContain("RAVI &lt;KUMAR&gt;");
    expect(m.html).toContain("Unsafe &amp; rash driving");
    expect(m.html).not.toContain("<KUMAR>");
    expect(m.text + m.html).not.toMatch(/9876543210|MH1420090067439/);
  });
});

describe("sending", () => {
  const configure = () => { process.env.SMTP_HOST = "127.0.0.1"; process.env.MAIL_FROM = "Alerts <alerts@example.com>"; };

  it("reads the settings from the environment, and reports when they are missing", () => {
    expect(mailConfig({})).toBeNull();
    expect(mailConfig({ SMTP_HOST: "h" })).toBeNull();
    expect(mailConfig({ SMTP_HOST: "h", MAIL_FROM: "a@b.co" })).toMatchObject({ host: "h", port: 587, secure: false });
    expect(mailConfig({ SMTP_HOST: "h", MAIL_FROM: "a@b.co", SMTP_PORT: "465" })).toMatchObject({ port: 465, secure: true });
  });

  it("when email is not set up, nothing is sent and the emails stay queued", async () => {
    await enqueueEmails(prisma, [{ to: "a@example.com", subject: "s", text: "t", kind: "BLACKLIST", dedupeKey: "k1" }]);
    expect(await flushOutbox()).toMatchObject({ configured: false, sent: 0 });
    expect(await prisma.emailOutbox.count({ where: { status: "PENDING", attempts: 0 } })).toBe(1);
    expect((await emailOverview()).configured).toBe(false);
  });

  it("delivers over a real SMTP connection, one message per person, to the right address", async () => {
    await giveEmails();
    const got: { to: string[]; subject: string; body: string }[] = [];
    const server = new SMTPServer({
      authOptional: true, disabledCommands: ["STARTTLS"],
      onData(stream, session, cb) {
        let body = ""; stream.on("data", (c) => (body += c)); stream.on("end", () => {
          got.push({ to: session.envelope.rcptTo.map((r) => r.address), subject: /^Subject: (.*)$/m.exec(body)?.[1] ?? "", body }); cb();
        });
      },
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    try {
      configure(); process.env.SMTP_PORT = String((server.server.address() as AddressInfo).port);
      const id = await driver();
      await svc.blacklist(w.sm1, id, "Unsafe driving");
      const r = await flushOutbox();
      expect(r).toMatchObject({ sent: 5, failed: 0, retry: 0, configured: true });
      expect(got.map((g) => g.to[0]).sort()).toEqual(["admin@example.com", "dgm@example.com", "sm1@example.com", "supa@example.com", "supc@example.com"]);
      expect(got.every((g) => g.to.length === 1)).toBe(true); // nobody sees anybody else's address
      expect(got[0].subject).toMatch(/Driver blacklisted: RAVI KUMAR \(BCP1-0001\)/);
      expect(got[0].body).toMatch(/From: .*alerts@example\.com/);
      expect(await prisma.emailOutbox.count({ where: { status: "SENT" } })).toBe(5);
      expect(await flushOutbox()).toMatchObject({ sent: 0 }); // nothing is sent twice
    } finally { await new Promise<void>((ok) => server.close(() => ok())); }
  });

  it("a mail server that is down delays the emails and keeps them: retried later, FAILED only after 5 tries, and can be re-queued", async () => {
    await giveEmails();
    configure(); process.env.SMTP_PORT = "1"; // nothing listens there
    const id = await driver();
    await svc.blacklist(w.sm1, id, "Unsafe driving");
    expect(await flushOutbox()).toMatchObject({ sent: 0, retry: 5, failed: 0 });
    const one = await prisma.emailOutbox.findFirstOrThrow();
    expect(one).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(one.lastError).toBeTruthy();
    expect(one.nextAttemptAt.getTime()).toBeGreaterThan(Date.now()); // backed off: not retried straight away
    expect(await flushOutbox()).toMatchObject({ sent: 0, retry: 0 }); // not due yet

    for (let i = 0; i < 4; i++) { await prisma.emailOutbox.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1000) } }); await flushOutbox(); }
    expect(await prisma.emailOutbox.count({ where: { status: "FAILED", attempts: 5 } })).toBe(5);
    expect((await emailOverview()).failed).toBe(5);
    expect(await retryFailedEmails()).toBe(5);
    expect(await prisma.emailOutbox.count({ where: { status: "PENDING", attempts: 0 } })).toBe(5);
  });

  it("two senders at the same moment never send the same email twice", async () => {
    const sent: string[] = [];
    const server = new SMTPServer({ authOptional: true, disabledCommands: ["STARTTLS"], onRcptTo(a, s, cb) { sent.push(a.address); cb(); }, onData(stream, s, cb) { stream.resume(); stream.on("end", cb); } });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    try {
      configure(); process.env.SMTP_PORT = String((server.server.address() as AddressInfo).port);
      await enqueueEmails(prisma, Array.from({ length: 12 }, (_, i) => ({ to: `p${i}@example.com`, subject: "s", text: "t", kind: "BLACKLIST", dedupeKey: `k${i}` })));
      const [a, b] = await Promise.all([flushOutbox(), flushOutbox()]);
      expect(a.sent + b.sent).toBe(12);
      expect(sent).toHaveLength(12);
      expect(new Set(sent).size).toBe(12);
    } finally { await new Promise<void>((ok) => server.close(() => ok())); }
  });

  it("an email left locked by a crashed sender is picked up again", async () => {
    await enqueueEmails(prisma, [{ to: "a@example.com", subject: "s", text: "t", kind: "BLACKLIST", dedupeKey: "k1" }]);
    await prisma.emailOutbox.updateMany({ data: { status: "SENDING", lockedAt: new Date(Date.now() - 30 * 60_000) } });
    configure(); process.env.SMTP_PORT = "1";
    await flushOutbox();
    expect(await prisma.emailOutbox.findFirstOrThrow()).toMatchObject({ status: "PENDING", attempts: 1 }); // reclaimed and tried again
  });
});

describe("admin view", () => {
  it("counts waiting, failed and users without email", async () => {
    await giveEmails();
    const id = await driver();
    await svc.blacklist(w.sm1, id, "Unsafe driving");
    const o = await emailOverview();
    expect(o).toMatchObject({ configured: false, pending: 5, failed: 0, sent7d: 0, usersWithoutEmail: 2 });
    vi.restoreAllMocks();
  });
});
