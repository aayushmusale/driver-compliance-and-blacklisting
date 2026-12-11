import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { addDriver, form, importedDriver, inDays, prisma, world, type World } from "./helpers";

let w: World;
beforeEach(async () => { w = await world(); });

describe("who sees what", () => {
  it("dashboard scope: DGM all sites, Senior Manager their cluster, supervisor their site", async () => {
    expect((await svc.overview(w.dgm)).siteRows).toHaveLength(3);
    expect((await svc.overview(w.sm1)).siteRows).toHaveLength(2);
    expect((await svc.overview(w.sm2)).siteRows).toHaveLength(1);
    expect((await svc.overview(w.supA)).siteRows).toHaveLength(1);
  });

  it("driver lists are limited to the user's scope", async () => {
    await addDriver(w, w.supA, form());
    await addDriver(w, w.supC, form({ code: "BCP1-0002", number: "MH1420090067440" }));
    const ids = async (u: any) => (await svc.driversInSites(await svc.scopeSiteIds(u))).map((d) => d.driver_code);
    expect((await ids(w.dgm)).sort()).toEqual(["BCP1-0001", "BCP1-0002"]);
    expect(await ids(w.sm1)).toEqual(["BCP1-0001"]);
    expect(await ids(w.sm2)).toEqual(["BCP1-0002"]);
    expect(await ids(w.supB)).toEqual([]);
  });

  it("the driver vault is complete for everyone: every user sees every driver, with the full license number and who is blacklisted", async () => {
    const a = await addDriver(w, w.supA, form());
    await addDriver(w, w.supC, form({ code: "BCP1-0002", number: "MH1420090067440" }));
    await svc.blacklist(w.dgm, a, "Unsafe driving");
    for (const u of [w.supA, w.supB, w.supC, w.sm1, w.sm2, w.dgm, w.admin]) {
      const rows = svc.driverRows(u, await svc.searchDrivers(""));
      expect(rows.map((r) => r.code)).toEqual(["BCP1-0001", "BCP1-0002"]);
      expect(rows.map((r) => r.blacklist)).toEqual(["Blacklisted", "Not blacklisted"]);
      expect(rows.map((r) => r.lic_no)).toEqual(["MH1420090067439", "MH1420090067440"]); // never masked
    }
  });

  it("a supervisor sees the other sites' drivers but gets links only to their own site's page", async () => {
    await addDriver(w, w.supA, form());
    await addDriver(w, w.supC, form({ code: "BCP1-0002", number: "MH1420090067440" }));
    const rows = svc.driverRows(w.supA, await svc.searchDrivers(""));
    expect(rows.find((r) => r.code === "BCP1-0001")!.site_link).toBe(true);
    expect(rows.find((r) => r.code === "BCP1-0002")!.site_link).toBe(false);
    expect(svc.driverRows(w.dgm, await svc.searchDrivers("")).every((r) => r.site_link)).toBe(true);
  });

  it("the dashboard of a supervisor is still limited to their own site", async () => {
    await addDriver(w, w.supA, form());
    await addDriver(w, w.supC, form({ code: "BCP1-0002", number: "MH1420090067440" }));
    expect((await svc.overview(w.supA)).siteRows).toHaveLength(1);
    expect((await svc.driversInSites(await svc.scopeSiteIds(w.supA))).map((d) => d.driver_code)).toEqual(["BCP1-0001"]);
  });

  it("audit trail: only the Admin; DGM, Senior Managers and supervisors are refused", async () => {
    await addDriver(w, w.supA, form());
    await addDriver(w, w.supC, form({ code: "BCP1-0002", number: "MH1420090067440" }));
    expect((await svc.auditLog(w.admin)).length).toBeGreaterThan(3);
    for (const u of [w.dgm, w.sm1, w.supA]) await expect(svc.auditLog(u)).rejects.toThrow(/Admin only/i);
  });

  it("only the Admin can remap sites to clusters or change dashboard access (not the DGM)", async () => {
    for (const u of [w.sm1, w.dgm]) {
      await expect(svc.moveSite(u, w.sites.sC.id, w.clusters.c1.id)).rejects.toThrow(/only the Admin/i);
      await expect(svc.setDashboardAccess(u, w.rows.sm2.id, false)).rejects.toThrow(/only the Admin/i);
    }
    await svc.moveSite(w.admin, w.sites.sC.id, w.clusters.c1.id);
    expect((await svc.overview(w.sm1)).siteRows).toHaveLength(3);
    const admin = await svc.adminData();
    expect(admin.sites).toHaveLength(3);
    expect(admin.users).toHaveLength(7);
  });
});

describe("license status is shown from the date, with an unverified marker", () => {
  it("an unverified license past its date is Expired + Unverified, and counted on the dashboard", async () => {
    const imp = await importedDriver(w.sites.sA.id, { expiry: inDays(-10) });
    await addDriver(w, w.supA, form({ expiry: inDays(20) }));
    const row = svc.driverRows(w.dgm, [(await svc.getDriver(imp.id))!])[0];
    expect(row.license_status).toBe("Expired");
    expect(row.verification).toBe("Unverified");
    expect(row.expiry_window).toBe("Already expired");
    const site = (await svc.overview(w.dgm)).siteRows.find((s) => s.id === w.sites.sA.id)!;
    expect(site).toMatchObject({ EXPIRED: 1, EXPIRING: 1, UNVERIFIED: 1, PENDING: 0, total: 2 });
    expect((await svc.overview(w.dgm)).actionNeeded.some((x) => x.d.id === imp.id)).toBe(true);
  });

  it("a blacklisted driver is counted against the site they were last at, and is not active", async () => {
    const id = await addDriver(w, w.supA, form());
    await svc.blacklist(w.dgm, id, "Unsafe");
    const o = await svc.overview(w.dgm);
    const site = o.siteRows.find((s) => s.id === w.sites.sA.id)!;
    expect(site).toMatchObject({ total: 0, blacklisted: 1 });
    expect(o.blacklisted).toHaveLength(1);
  });
});

describe("rules the database enforces by itself (even if the app were bypassed)", () => {
  it("rejects a bad phone number", async () => {
    await expect(prisma.$executeRawUnsafe(`INSERT INTO drivers(driver_code,name,phone,location) VALUES ('Z1','X','12345','P')`)).rejects.toThrow();
  });

  it.each(["MH142009006743", "mh1420090067439", "123456789012345", "ABCDEFGHIJKLMNO"])("rejects the license number %s", async (number) => {
    const d = await prisma.driver.create({ data: { driverCode: "Z1", name: "X", phone: "9000000000", location: "P" } });
    await expect(prisma.license.create({ data: { driverId: d.id, number, expiry: new Date("2030-01-01") } })).rejects.toThrow();
  });

  it("allows only one active site per driver", async () => {
    const d = await prisma.driver.create({ data: { driverCode: "Z1", name: "X", phone: "9000000000", location: "P" } });
    const from = new Date("2026-01-01");
    await prisma.assignment.create({ data: { driverId: d.id, siteId: w.sites.sA.id, active: true, fromDate: from } });
    await expect(prisma.assignment.create({ data: { driverId: d.id, siteId: w.sites.sB.id, active: true, fromDate: from } })).rejects.toThrow();
    await prisma.assignment.create({ data: { driverId: d.id, siteId: w.sites.sB.id, active: false, fromDate: from, toDate: from } }); // inactive history is fine
  });

  it("rejects an empty blacklist remark", async () => {
    const d = await prisma.driver.create({ data: { driverCode: "Z1", name: "X", phone: "9000000000", location: "P" } });
    await expect(prisma.blacklistEvent.create({ data: { driverId: d.id, action: "BLACKLIST", remark: "   ", byUser: w.rows.dgm.id, role: "DGM" } })).rejects.toThrow();
  });
});

describe("site supervisor on the driver record", () => {
  it("is returned with the driver's active site, and is empty for an inactive driver", async () => {
    const id = await addDriver(w, w.supA, form());
    expect((await svc.getDriver(id))!.site_supervisors).toBe("Supervisor A");
    await prisma.user.create({ data: { name: "Another Supervisor", role: "SUPERVISOR", siteId: w.sites.sA.id } });
    expect((await svc.getDriver(id))!.site_supervisors).toBe("Another Supervisor, Supervisor A");
    await svc.releaseDriver(w.supA, id);
    expect((await svc.getDriver(id))!.site_supervisors).toBeNull();
  });
});
