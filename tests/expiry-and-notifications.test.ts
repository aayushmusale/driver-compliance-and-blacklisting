import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { licenseStatus } from "@/lib/status";
import { addDriver, form, importedDriver, inDays, prisma, world, type World } from "./helpers";

let w: World;
beforeEach(async () => { w = await world(); });

describe("daily expiry check", () => {
  it("alerts the site supervisor for expired and expiring (within 60 days) licenses, once", async () => {
    await addDriver(w, w.supA, form({ code: "D1", number: "MH1420090000001", expiry: inDays(20) }));
    await addDriver(w, w.supA, form({ code: "D2", number: "MH1420090000002", expiry: inDays(-5) }));
    await addDriver(w, w.supA, form({ code: "D3", number: "MH1420090000003", expiry: inDays(200) }));
    expect(await svc.runExpiryCheck()).toBe(2);
    expect(await svc.runExpiryCheck()).toBe(0); // idempotent
    const kinds = (await prisma.notification.findMany({ where: { userId: w.rows.supA.id } })).map((n) => n.kind).sort();
    expect(kinds).toEqual(["EXPIRED", "EXPIRING"]);
  });

  it("uses the 60-day window boundary correctly", async () => {
    expect(licenseStatus({ expiry: inDays(60), verified: 1 })).toBe("EXPIRING");
    expect(licenseStatus({ expiry: inDays(61), verified: 1 })).toBe("VALID");
    expect(licenseStatus({ expiry: inDays(-1), verified: 1 })).toBe("EXPIRED");
  });

  it("alerts for an unverified (imported, no scan) license, tagged UNVERIFIED; a driver with a scan is not tagged", async () => {
    const imp = await importedDriver(w.sites.sA.id, { expiry: inDays(-30) });
    await addDriver(w, w.supA, form({ code: "D2", number: "MH1420090000002", expiry: inDays(-5) }));
    expect(await svc.runExpiryCheck()).toBe(2);
    const impAlert = await prisma.notification.findFirstOrThrow({ where: { driverId: imp.id } });
    expect(impAlert.message).toContain("UNVERIFIED");
    const withScan = await prisma.notification.findFirstOrThrow({ where: { driverId: { not: imp.id } } });
    expect(withScan.message).not.toContain("UNVERIFIED");
  });

  it("an expired license never makes a driver ineligible", async () => {
    const imp = await importedDriver(w.sites.sA.id, { expiry: inDays(-400) });
    await svc.runExpiryCheck();
    const d = (await svc.getDriver(imp.id))!;
    expect(d.blacklisted).toBe(0);
    expect(svc.driverRows(w.dgm, [d])[0].eligibility).toBe("Eligible");
  });

  it("only alerts for ACTIVE drivers", async () => {
    const id = await addDriver(w, w.supA, form({ expiry: inDays(-5) }));
    await svc.releaseDriver(w.supA, id);
    expect(await svc.runExpiryCheck()).toBe(0);
  });

  it("renewing and verifying the license marks its expiry alerts as read", async () => {
    const id = await addDriver(w, w.supA, form({ expiry: inDays(-5) }));
    await svc.runExpiryCheck();
    await svc.saveLicense(w.supA, id, "", inDays(700), true);
    expect(await prisma.notification.count({ where: { driverId: id, read: false } })).toBe(0);
  });
});

describe("notifications", () => {
  async function three() {
    await prisma.notification.createMany({ data: [
      { userId: w.rows.supA.id, kind: "EXPIRED", message: "one", dedupeKey: "k1" },
      { userId: w.rows.supA.id, kind: "EXPIRED", message: "two", dedupeKey: "k2" },
      { userId: w.rows.supA.id, kind: "EXPIRED", message: "three", dedupeKey: "k3" },
    ] });
  }

  it("opening one lowers the unread count by exactly 1, and unread are listed above read", async () => {
    await three();
    expect(await svc.unreadCount(w.supA)).toBe(3);
    const oldest = (await svc.myNotifications(w.supA)).at(-1)!;
    await svc.openNotification(w.supA, oldest.id);
    expect(await svc.unreadCount(w.supA)).toBe(2);
    const list = await svc.myNotifications(w.supA);
    expect(list.map((n) => n.read)).toEqual([false, false, true]);
  });

  it("people can only open their own notifications", async () => {
    await three();
    const n = (await svc.myNotifications(w.supA))[0];
    expect(await svc.openNotification(w.supB, n.id)).toBeNull();
    expect(await svc.unreadCount(w.supA)).toBe(3);
  });

  it("mark all as read", async () => {
    await three();
    await svc.markAllRead(w.supA);
    expect(await svc.unreadCount(w.supA)).toBe(0);
  });

  it("the same alert key is never stored twice", async () => {
    expect(await svc.notify(w.rows.supA.id, "CONCERN", "m", null, "same")).toBe(1);
    expect(await svc.notify(w.rows.supA.id, "CONCERN", "m", null, "same")).toBe(0);
  });
});

describe("incomplete profile (driver without a contact number)", () => {
  const noPhone = (siteId: number, code = "BCP1-0098") =>
    prisma.driver.create({ data: { driverCode: code, name: "NO PHONE ONE", phone: null, location: "Chakan", source: "IMPORT", assignments: { create: { siteId, active: true, fromDate: new Date("2026-01-01T00:00:00Z") } } } });

  it("alerts the site supervisor once, and not other sites' supervisors", async () => {
    await noPhone(w.sites.sA.id);
    expect(await svc.runProfileCheck()).toBe(1);
    expect(await svc.runProfileCheck()).toBe(0); // idempotent
    expect(await prisma.notification.count({ where: { userId: w.rows.supA.id, kind: "INCOMPLETE_PROFILE" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: w.rows.supB.id } })).toBe(0);
  });

  it("falls back to the cluster's Senior Manager when the site has no supervisor", async () => {
    await prisma.user.delete({ where: { id: w.rows.supA.id } });
    await noPhone(w.sites.sA.id);
    await svc.runProfileCheck();
    const n = await prisma.notification.findFirstOrThrow({ where: { kind: "INCOMPLETE_PROFILE" } });
    expect(n.userId).toBe(w.rows.sm1.id);
    expect(n.message).toMatch(/No supervisor at Site A/);
  });

  it("the site supervisor can add only the missing number (not rename), and the alert clears", async () => {
    const d = await noPhone(w.sites.sA.id);
    await svc.runProfileCheck();
    await expect(svc.updateDriverDetails(w.supB, d.id, { name: "NO PHONE ONE", phone: "9876500000", location: "Chakan" })).rejects.toThrow(/only correct/i);
    await expect(svc.updateDriverDetails(w.supA, d.id, { name: "X", phone: "123", location: "Y" })).rejects.toThrow(/10 digits/i);
    await svc.updateDriverDetails(w.supA, d.id, { name: "RENAMED", phone: "98765 00000", location: "Elsewhere" });
    const after = await prisma.driver.findUniqueOrThrow({ where: { id: d.id } });
    expect(after).toMatchObject({ phone: "9876500000", name: "NO PHONE ONE", location: "Chakan" });
    expect(await svc.unreadCount(w.supA)).toBe(0);
    // once the number is on record, a supervisor who did not add the driver can no longer edit it
    await expect(svc.updateDriverDetails(w.supA, d.id, { name: "Z", phone: "9876500001", location: "Y" })).rejects.toThrow(/only correct/i);
  });
});

describe("scheduled checks are throttled so page navigation stays fast", () => {
  it("runs once, then skips until the interval has passed", async () => {
    await addDriver(w, w.supA, form({ code: "D1", number: "MH1420090000001", expiry: inDays(-5) }));
    (globalThis as any).__lastChecks = 0;
    expect(await svc.runScheduledChecks(60_000)).toBe(1);
    await addDriver(w, w.supA, form({ code: "D2", number: "MH1420090000002", expiry: inDays(-6) }));
    expect(await svc.runScheduledChecks(60_000)).toBe(0); // skipped: too soon
    expect(await svc.runScheduledChecks(0)).toBe(1); // interval over: picks up the new one
  });
});
