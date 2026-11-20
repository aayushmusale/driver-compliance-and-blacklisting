import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { form, importedDriver, inDays, prisma, world, type World } from "./helpers";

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
    await svc.addDriver(w.supA, form());
    await svc.addDriver(w.supC, form({ code: "BCP1-0002", number: "MH1420090067440" }));
    const ids = async (u: any) => (await svc.driversInSites(await svc.scopeSiteIds(u))).map((d) => d.driver_code);
    expect((await ids(w.dgm)).sort()).toEqual(["BCP1-0001", "BCP1-0002"]);
    expect(await ids(w.sm1)).toEqual(["BCP1-0001"]);
    expect(await ids(w.sm2)).toEqual(["BCP1-0002"]);
    expect(await ids(w.supB)).toEqual([]);
  });

  it("full license detail is visible only inside the user's scope", async () => {
    const id = await svc.addDriver(w.supA, form());
    const d = (await svc.getDriver(id))!;
    expect(svc.inScope(w.supA, d) && svc.inScope(w.sm1, d) && svc.inScope(w.dgm, d)).toBe(true);
    expect(svc.inScope(w.supB, d) || svc.inScope(w.sm2, d)).toBe(false);
    expect(svc.driverRows(w.sm2, [d])[0].lic_no).toMatch(/^•••• 7439$/);
  });

  it("audit trail: DGM sees everything, a Senior Manager only drivers of their cluster", async () => {
    await svc.addDriver(w.supA, form());
    await svc.addDriver(w.supC, form({ code: "BCP1-0002", number: "MH1420090067440" }));
    const dgm = await svc.auditLog(w.dgm), sm1 = await svc.auditLog(w.sm1);
    expect(dgm.length).toBeGreaterThan(sm1.length);
    expect(sm1.length).toBeGreaterThan(0);
    expect(sm1.every((r) => r.driver_name === "RAVI KUMAR")).toBe(true);
  });

  it("only the DGM can remap sites to clusters or change dashboard access", async () => {
    await expect(svc.moveSite(w.sm1, w.sites.sC.id, w.clusters.c1.id)).rejects.toThrow(/only the DGM/i);
    await expect(svc.setDashboardAccess(w.sm1, w.rows.sm2.id, false)).rejects.toThrow(/only the DGM/i);
    await svc.moveSite(w.dgm, w.sites.sC.id, w.clusters.c1.id);
    expect((await svc.overview(w.sm1)).siteRows).toHaveLength(3);
    const admin = await svc.adminData();
    expect(admin.sites).toHaveLength(3);
    expect(admin.users).toHaveLength(6);
  });
});

describe("license status is shown from the date, with an unverified marker", () => {
  it("an unverified license past its date is Expired + Unverified, and counted on the dashboard", async () => {
    const imp = await importedDriver(w.sites.sA.id, { expiry: inDays(-10) });
    await svc.addDriver(w.supA, form({ expiry: inDays(20) }));
    const row = svc.driverRows(w.dgm, [(await svc.getDriver(imp.id))!])[0];
    expect(row.license_status).toBe("Expired");
    expect(row.verification).toBe("Unverified");
    expect(row.expiry_window).toBe("Already expired");
    const site = (await svc.overview(w.dgm)).siteRows.find((s) => s.id === w.sites.sA.id)!;
    expect(site).toMatchObject({ EXPIRED: 1, EXPIRING: 1, UNVERIFIED: 1, PENDING: 0, total: 2 });
    expect((await svc.overview(w.dgm)).actionNeeded.some((x) => x.d.id === imp.id)).toBe(true);
  });

  it("a blacklisted driver is counted against the site they were last at, and is not active", async () => {
    const id = await svc.addDriver(w.supA, form());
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
    const id = await svc.addDriver(w.supA, form());
    expect((await svc.getDriver(id))!.site_supervisors).toBe("Supervisor A");
    await prisma.user.create({ data: { name: "Another Supervisor", role: "SUPERVISOR", siteId: w.sites.sA.id } });
    expect((await svc.getDriver(id))!.site_supervisors).toBe("Another Supervisor, Supervisor A");
    await svc.releaseDriver(w.supA, id);
    expect((await svc.getDriver(id))!.site_supervisors).toBeNull();
  });
});
