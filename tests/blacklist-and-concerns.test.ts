import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { addDriver, form, prisma, world, type World } from "./helpers";

let w: World, id: number;
beforeEach(async () => {
  w = await world();
  id = await addDriver(w, w.supA, form());
});

describe("concerns", () => {
  it("go to the cluster's Senior Manager only; the DGM gets no notification", async () => {
    await svc.raiseConcern(w.supA, id, "Late and using phone while driving");
    expect(await prisma.notification.count({ where: { userId: w.rows.sm1.id, kind: "CONCERN" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: w.rows.dgm.id } })).toBe(0);
  });

  it("show a count on the Concerns item: DGM sees all clusters, Senior Managers their own", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    expect(await svc.openConcernCount(w.dgm)).toBe(1);
    expect(await svc.openConcernCount(w.sm1)).toBe(1);
    expect(await svc.openConcernCount(w.sm2)).toBe(0);
    expect(await svc.openConcernCount(w.supA)).toBe(0);
  });

  it("are listed to the right people", async () => {
    await svc.raiseConcern(w.supA, id, "Concern");
    expect(await svc.listConcerns(w.dgm)).toHaveLength(1);
    expect(await svc.listConcerns(w.sm1)).toHaveLength(1);
    expect(await svc.listConcerns(w.sm2)).toHaveLength(0);
    expect(await svc.listConcerns(w.supB)).toHaveLength(0);
  });

  it("fall back to the DGM when the cluster has no Senior Manager", async () => {
    await prisma.user.update({ where: { id: w.rows.sm1.id }, data: { clusterId: null } });
    await svc.raiseConcern(w.supA, id, "Nobody to route this to");
    const n = await prisma.notification.findFirstOrThrow({ where: { userId: w.rows.dgm.id, kind: "CONCERN" } });
    expect(n.message).toMatch(/no Senior Manager/i);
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
    expect(await prisma.notification.count({ where: { kind: "CONCERN" } })).toBe(0); // the "new concern" alert is cleared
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
    expect(await prisma.notification.count({ where: { driverId: id, kind: "CONCERN" } })).toBe(0);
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
