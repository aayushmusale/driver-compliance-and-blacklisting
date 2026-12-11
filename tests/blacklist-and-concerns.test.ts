import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { addDriver, addSuperAdmin, form, prisma, world, type World } from "./helpers";

let w: World, id: number;
beforeEach(async () => {
  w = await world();
  id = await addDriver(w, w.supA, form());
});

describe("concerns", () => {
  it("go to the cluster's Senior Manager's Concerns box only, never to the Notifications list; the DGM sees nothing", async () => {
    await svc.raiseConcern(w.supA, id, "Late and using phone while driving");
    expect(await svc.openConcernCount(w.sm1)).toBe(1);
    expect(await svc.listConcerns(w.sm1)).toHaveLength(1);
    expect(await prisma.notification.count()).toBe(0);
    expect(await svc.openConcernCount(w.dgm)).toBe(0);
  });

  it("show a count on the Concerns item: Senior Managers their own cluster; the DGM and Admin only once it has reached them", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    expect(await svc.openConcernCount(w.dgm)).toBe(0);
    expect(await svc.openConcernCount(w.admin)).toBe(0);
    expect(await svc.openConcernCount(w.sm1)).toBe(1);
    expect(await svc.openConcernCount(w.sm2)).toBe(0);
    expect(await svc.openConcernCount(w.supA)).toBe(0);
  });

  it("are listed to the right people", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    expect(await svc.listConcerns(w.dgm)).toHaveLength(0);                                   // not before 48 hours
    expect(await svc.listConcerns(w.admin)).toHaveLength(0);
    expect(await svc.listConcerns(w.sm1)).toHaveLength(1);
    expect(await svc.listConcerns(w.sm2)).toHaveLength(0);
    expect(await svc.listConcerns(w.supB)).toHaveLength(0);
  });

  it("fall back to the DGM when the cluster has no Senior Manager", async () => {
    await prisma.user.update({ where: { id: w.rows.sm1.id }, data: { clusterId: null } });
    await svc.raiseConcern(w.supA, id, "Nobody to route this to");
    expect(await svc.openConcernCount(w.dgm)).toBe(1);
    expect((await prisma.concernEscalation.findFirstOrThrow()).note).toMatch(/No Senior Manager/i);
    expect(await prisma.notification.count()).toBe(0);
  });

  it("can only be raised about drivers at the supervisor's own site", async () => {
    await expect(svc.raiseConcern(w.supB, id, "Not my driver")).rejects.toThrow(/own site/i);
    await expect(svc.raiseConcern(w.supA, id, "  ")).rejects.toThrow(/describe/i);
  });

  it("are resolved by the Senior Manager of that cluster or the DGM, with a note, and the raiser is told", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    const c = await prisma.concern.findFirstOrThrow();
    await expect(svc.resolveConcern(w.sm2, c.id, "RESOLVED", "x")).rejects.toThrow(/not routed to you/i);
    await expect(svc.resolveConcern(w.sm1, c.id, "RESOLVED", " ")).rejects.toThrow(/resolution note/i);
    await svc.resolveConcern(w.sm1, c.id, "RESOLVED", "Spoke to the driver");
    expect((await prisma.concern.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("RESOLVED");
    expect(await prisma.notification.count({ where: { userId: w.rows.supA.id, kind: "CONCERN_UPDATE" } })).toBe(1);
  });
});

describe("blacklisting", () => {
  it("is not available to supervisors, to a Senior Manager of another cluster, or without a remark", async () => {
    await expect(svc.blacklist(w.supA, id, "x")).rejects.toThrow(/cannot blacklist/i);
    await expect(svc.blacklist(w.sm2, id, "reason")).rejects.toThrow(/outside your cluster/i);
    await expect(svc.blacklist(w.sm1, id, "   ")).rejects.toThrow(/remark is mandatory/i);
  });

  it("makes the driver ineligible AND inactive, records one event, and tells the site supervisor", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    await svc.blacklist(w.sm1, id, "Unsafe driving");
    const d = (await svc.getDriver(id))!;
    expect(d.blacklisted).toBe(1);
    expect(d.site_id).toBeNull();
    expect(await prisma.blacklistEvent.count({ where: { driverId: id } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: w.rows.supA.id, kind: "BLACKLIST" } })).toBe(1);
  });

  it("settles open concerns and clears their notifications", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    await svc.blacklist(w.dgm, id, "Unsafe driving");
    expect(await prisma.concern.count({ where: { driverId: id, status: "OPEN" } })).toBe(0);
  });

  it("two people acting at the same moment: exactly one succeeds", async () => {
    const r = await Promise.allSettled([svc.blacklist(w.sm1, id, "First"), svc.blacklist(w.dgm, id, "Second")]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.blacklistEvent.count({ where: { driverId: id } })).toBe(1);
  });

  it("cannot be repeated, and a blacklisted driver cannot be added to any site", async () => {
    await svc.blacklist(w.sm1, id, "Unsafe");
    await expect(svc.blacklist(w.sm1, id, "Again")).rejects.toThrow(/already blacklisted/i);
    await expect(svc.addToMySite(w.supC, id)).rejects.toThrow(/blacklisted/i);
  });

  it("shows other supervisors the status and remark in the blacklist check", async () => {
    await svc.blacklist(w.sm1, id, "Unsafe driving");
    const row = (await svc.blacklistCheck(w.supC, "RAVI KUMAR")).rows[0];
    expect(row.status).toBe("BLACKLISTED");
    expect(row.remark).toBe("Unsafe driving");
  });

  it("unblocking does NOT reactivate; a supervisor must add the driver again", async () => {
    await svc.blacklist(w.sm1, id, "Unsafe");
    await svc.blacklist(w.sm1, id, "Cleared after review", true);
    await expect(svc.blacklist(w.sm1, id, "Again", true)).rejects.toThrow(/not blacklisted/i);
    const d = (await svc.getDriver(id))!;
    expect(d.blacklisted).toBe(0);
    expect(d.site_id).toBeNull();
    await svc.addToMySite(w.supC, id);
    expect((await svc.getDriver(id))!.site_id).toBe(w.sites.sC.id);
  });

  it("keeps an append-only history of every action", async () => {
    await svc.blacklist(w.sm1, id, "Unsafe");
    await svc.blacklist(w.sm1, id, "Cleared", true);
    const h = await svc.blacklistHistory(id);
    expect(h.map((e) => e.action)).toEqual(["UNBLOCK", "BLACKLIST"]);
    expect((await svc.latestRemark(id))?.remark).toBe("Unsafe");
  });
});

describe("one concern per driver for 7 days", () => {
  const D = 86_400_000;
  it("blocks a second concern while the first is open, with a remark and the days left; allowed after 7 days or once closed", async () => {
    await svc.raiseConcern(w.supA, id, "First");
    await expect(svc.raiseConcern(w.supA, id, "Again")).rejects.toThrow(/already raised.*still open with the Senior Manager.*No action has been taken yet.*after 7 more days/i);
    const c = await prisma.concern.findFirstOrThrow();
    const hold = await svc.concernCooldown(id, new Date(c.createdAt.getTime() + 3.2 * D));
    expect(hold!.daysLeft).toBe(4);
    expect(hold!.message).toMatch(/after 4 more days/);
    expect(await svc.concernCooldown(id, new Date(c.createdAt.getTime() + 7.1 * D))).toBeNull();      // the 7 days are over
    await prisma.concern.update({ where: { id: c.id }, data: { createdAt: new Date(Date.now() - 8 * D) } });
    await svc.raiseConcern(w.supA, id, "Second, after 7 days");
    expect(await prisma.concern.count()).toBe(2);
  });

  it("a closed concern does not block a new one", async () => {
    await svc.raiseConcern(w.supA, id, "First");
    await svc.resolveConcern(w.sm1, (await prisma.concern.findFirstOrThrow()).id, "RESOLVED", "Done");
    await svc.raiseConcern(w.supA, id, "A new problem");
    expect(await prisma.concern.count()).toBe(2);
  });

  it("only blocks that driver", async () => {
    const other = await addDriver(w, w.supA, form({ code: "BCP1-0002", name: "OTHER ONE", phone: "9876543211", number: "MH1420090067440" }));
    await svc.raiseConcern(w.supA, id, "First");
    await svc.raiseConcern(w.supA, other, "Different driver");
    expect(await prisma.concern.count()).toBe(2);
  });
});

describe("concern escalation: Senior Manager 48 h -> DGM 48 h -> Admin 48 h -> Super Admin + the VP", () => {
  const H = 3_600_000;
  const open = () => prisma.concern.findFirstOrThrow({ include: { escalations: { orderBy: { id: "asc" } } } });
  let top: Awaited<ReturnType<typeof addSuperAdmin>>;
  beforeEach(async () => { top = await addSuperAdmin(); process.env.ESCALATION_VP_EMAIL = "vp@test.example"; process.env.ESCALATION_VP_NAME = "Ashok More"; });

  it("nothing moves before 48 hours; only the Senior Manager can act at first", async () => {
    await svc.raiseConcern(w.supA, id, "Drove without a license");
    const c = await open();
    expect(await svc.runConcernEscalation(48, new Date(c.createdAt.getTime() + 47 * H))).toBe(0);
    expect((await open()).level).toBe(1);
    await expect(svc.resolveConcern(w.dgm, c.id, "RESOLVED", "x")).rejects.toThrow(/not routed to you/i);
    await expect(svc.resolveConcern(w.admin, c.id, "RESOLVED", "x")).rejects.toThrow(/not routed to you/i);
    await expect(svc.resolveConcern(top.user, c.id, "RESOLVED", "x")).rejects.toThrow(/not routed to you/i);
  });

  it("after 48 hours it goes to the DGM with a note that the Senior Manager did not respond; the Admin still does not see it", async () => {
    await svc.raiseConcern(w.supA, id, "Drove without a license");
    const c0 = await open();
    expect(await svc.runConcernEscalation(48, new Date(c0.createdAt.getTime() + 49 * H))).toBe(1);
    const c = await open();
    expect(c.level).toBe(2);
    expect(c.escalations[0].note).toMatch(/Senior Manager \(Senior Manager 1\) did not respond or act within 48 hours/);
    expect(await svc.listConcerns(w.dgm)).toHaveLength(1);
    expect(await svc.openConcernCount(w.dgm)).toBe(1);
    expect(await svc.listConcerns(w.admin)).toHaveLength(0);
    expect(await svc.runConcernEscalation(48, new Date(c0.createdAt.getTime() + 50 * H))).toBe(0);   // idempotent: the DGM's 48 hours have just started
    expect((await open()).escalations).toHaveLength(1);
    expect(await prisma.notification.count()).toBe(0);                                          // the Concerns box only, never the Notifications list
  });

  it("the Senior Manager can still act after it has moved up", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    const c0 = await open();
    await svc.runConcernEscalation(48, new Date(c0.createdAt.getTime() + 49 * H));
    await svc.resolveConcern(w.sm1, c0.id, "RESOLVED", "Sorry for the delay, spoke to the driver");
    expect((await open()).status).toBe("RESOLVED");
    expect(await svc.runConcernEscalation(48, new Date(c0.createdAt.getTime() + 500 * H))).toBe(0); // a closed concern never moves
  });

  it("once it reaches the Admin it stays open to the Senior Manager and the DGM too; whoever acts first closes it for everyone", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    const c0 = await open();
    await svc.runConcernEscalation(48, new Date(c0.createdAt.getTime() + 97 * H));          // now at the Admin
    for (const who of [w.sm1, w.dgm, w.admin]) {
      expect(await svc.listConcerns(who)).toHaveLength(1);
      expect(await svc.openConcernCount(who)).toBe(1);
    }
    expect(await svc.listConcerns(top.user)).toHaveLength(0);                                // the Super Admin's turn has not come
    await svc.resolveConcern(w.dgm, c0.id, "RESOLVED", "DGM handled it");                    // the DGM gets there first
    for (const who of [w.sm1, w.dgm, w.admin]) expect(await svc.openConcernCount(who)).toBe(0);
    await expect(svc.resolveConcern(w.sm1, c0.id, "RESOLVED", "me too")).rejects.toThrow(/already closed/i);
    await expect(svc.resolveConcern(w.admin, c0.id, "DISMISSED", "me too")).rejects.toThrow(/already closed/i);
    expect((await open()).resolution).toBe("DGM handled it");
  });

  it("the DGM acting stops it at the DGM", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    const c0 = await open();
    await svc.runConcernEscalation(48, new Date(c0.createdAt.getTime() + 49 * H));
    await svc.resolveConcern(w.dgm, c0.id, "DISMISSED", "No action needed");
    expect(await svc.runConcernEscalation(48, new Date(c0.createdAt.getTime() + 200 * H))).toBe(0);
    expect(await svc.openConcernCount(w.admin)).toBe(0);
  });

  it("DGM silent for 48 hours more -> Admin; Admin silent for 48 more -> Super Admin and an email to the VP naming everyone who did not act", async () => {
    await svc.raiseConcern(w.supA, id, "Drove without a license");
    const c0 = await open(), t = c0.createdAt.getTime();
    expect(await svc.runConcernEscalation(48, new Date(t + 97 * H))).toBe(2);                  // a late run catches up, step by step
    expect((await open()).level).toBe(3);
    expect(await svc.listConcerns(w.admin)).toHaveLength(1);
    expect((await open()).escalations[1].note).toMatch(/DGM.*did not respond/);
    await expect(svc.resolveConcern(top.user, c0.id, "RESOLVED", "x")).rejects.toThrow(/not routed to you/i);
    expect(await prisma.emailOutbox.count()).toBe(0);                                          // no VP email yet

    expect(await svc.runConcernEscalation(48, new Date(t + 145 * H))).toBe(1);
    const c = await open();
    expect(c.level).toBe(4);
    expect(c.escalations.map((e) => e.level)).toEqual([2, 3, 4]);
    expect(await svc.listConcerns(top.user)).toHaveLength(1);
    expect(c.escalations.map((e) => e.note).join(" ")).toMatch(/Senior Manager.*DGM.*Admin.*did not respond/);
    expect(await prisma.notification.count()).toBe(0);
    const mails = await prisma.emailOutbox.findMany();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ toEmail: "vp@test.example", toName: "Ashok More", kind: "CONCERN_ESCALATION" });
    expect(mails[0].bodyText).toMatch(/Senior Manager 1/); expect(mails[0].bodyText).toMatch(/DGM \(DGM\)/); expect(mails[0].bodyText).toMatch(/Admin \(Admin\)/);
    expect(mails[0].bodyText).toMatch(/Drove without a license/);
    expect(await svc.runConcernEscalation(48, new Date(t + 900 * H))).toBe(0);                 // the top of the ladder
    expect(await prisma.emailOutbox.count()).toBe(1);
    expect(await prisma.audit.count({ where: { action: "CONCERN_ESCALATED" } })).toBe(3);
    await svc.resolveConcern(top.user, c0.id, "RESOLVED", "Handled at the top");
    expect((await open()).status).toBe("RESOLVED");
  });

  it("a cluster with no Senior Manager starts at the DGM, and the 48 hours run from there", async () => {
    await prisma.user.update({ where: { id: w.rows.sm1.id }, data: { clusterId: null } });
    await svc.raiseConcern(w.supA, id, "Nobody above the supervisor");
    const c0 = await open();
    expect(c0.level).toBe(2);
    expect(await svc.listConcerns(w.dgm)).toHaveLength(1);
    expect(await svc.runConcernEscalation(48, new Date(c0.createdAt.getTime() + 49 * H))).toBe(1);
    expect((await open()).level).toBe(3);
  });

  it("without a configured VP address the escalation still happens and the audit trail says no email was sent", async () => {
    delete process.env.ESCALATION_VP_EMAIL;
    await svc.raiseConcern(w.supA, id, "Concern");
    const c0 = await open();
    await svc.runConcernEscalation(48, new Date(c0.createdAt.getTime() + 150 * H));
    expect((await open()).level).toBe(4);
    expect(await prisma.emailOutbox.count()).toBe(0);
    expect((await prisma.audit.findMany({ where: { action: "CONCERN_ESCALATED" } })).some((a) => /NO VP email/.test(a.detail ?? ""))).toBe(true);
  });

  it("the Super Admin has Admin authority and the audit trail", async () => {
    expect((await svc.auditLog(top.user)).length).toBeGreaterThan(0);
    await expect(svc.auditLog(w.dgm)).rejects.toThrow(/Admin only/i);
  });

  it("the Super Admin's own actions are logged, but hidden from the Admin's audit trail; the Super Admin sees everything", async () => {
    await svc.moveSite(top.user, w.sites.sC.id, w.clusters.c1.id);               // an action only an Admin/Super Admin can do
    const own = await prisma.audit.findMany({ where: { userId: top.row.id } });
    expect(own.length).toBeGreaterThan(0);                                      // it IS written: nothing is skipped
    const adminView = await svc.auditLog(w.admin);
    expect(adminView.some((r) => r.user_id === top.row.id)).toBe(false);        // but the Admin does not see it
    const superView = await svc.auditLog(top.user);
    expect(superView.some((r) => r.user_id === top.row.id)).toBe(true);         // the Super Admin sees their own rows
    await svc.moveSite(w.admin, w.sites.sC.id, w.clusters.c2.id);
    expect((await svc.auditLog(w.admin)).some((r) => r.user_id === w.rows.admin.id)).toBe(true); // the Admin's own actions stay visible to the Admin
    expect((await svc.auditLog(top.user)).some((r) => r.user_id === w.rows.admin.id)).toBe(true); // and to the Super Admin too
  });
});
