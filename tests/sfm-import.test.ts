import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { addSiteMapping, detectSheet, importSfmSheet, listSiteUnits, planSfmSheet, removeSiteMapping } from "@/lib/sfm-import";
import { buildStaffTemplate } from "@/lib/staff-import";
import { prisma, world, type World } from "./helpers";

// The raw SFM columns, in the real order, plus the ones we never read (Aadhaar, PAN ...).
const HEAD = ["Sr", "PayMonth", "Customer Name", "Unit Name", "StateName", "Site Name", "Site Incharge", "Operation Head", "Employee Name", "Father Name", "Department", "Designation",
  "Gender", "Birth Date", "Joining Date", "Employee Type", "Mobile No", "Aadhaar No", "PAN", "Driver License", "Expiry Date"];
type R = { customer?: string; unit?: string; name: string; designation?: string; birth?: any; phone?: string; license?: string; expiry?: any };
let sr = 0;
const rowOf = (r: R) => [++sr, "Oct-2026", r.customer ?? "ACME LTD", r.unit ?? "ACME PLANT", "MAHARASHTRA", "x", "BOSS", "OPS", r.name, "FATHER", "DEPT", r.designation ?? "DRIVER", "Male",
  r.birth ?? "11/Nov/1987", "01/Mar/2015", "Worker", r.phone ?? "9011198332", "637038853839", "CRRPP7721F", r.license ?? "MH1120100015959", r.expiry ?? "10-Nov-29"];
async function sheet(rows: R[], opts: { title?: string; junkRows?: boolean } = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(opts.title ?? "Wage Register");
  if (opts.junkRows) { ws.addRow(["SFM EMPLOYEE DETAILS"]); ws.addRow([]); } // a title above the header must not matter
  ws.addRow(HEAD);
  rows.forEach((r) => ws.addRow(rowOf(r)));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

let w: World;
beforeEach(async () => {
  w = await world();
  await prisma.site.update({ where: { id: w.sites.sA.id }, data: { code: "SAA" } });
  await prisma.site.update({ where: { id: w.sites.sB.id }, data: { code: "SBB" } });
  await prisma.siteMapping.createMany({ data: [
    { customer: "ACME LTD", unit: "ACME PLANT", siteId: w.sites.sA.id },
    { customer: "ACME LTD", unit: "ACME BUS", siteId: w.sites.sA.id },   // two units, one site
    { customer: "BETA LTD", unit: null, siteId: w.sites.sB.id },         // every row of the customer
  ] });
});

describe("the raw SFM workbook (ETL)", () => {
  it("extracts only what it needs from a sheet with all the SFM columns, creates drivers with generated IDs and their units", async () => {
    const buf = await sheet([
      { name: "ravi  kumar", phone: "+91 90111 98332", license: "MH1120100015959", expiry: "10-Nov-29" },       // spaces, lower case, 2-digit year
      { name: "SUNIL PATIL", unit: "ACME BUS", license: "MH1420220031640", expiry: new Date("2036-11-06T00:00:00Z"), birth: new Date("1996-06-01T00:00:00Z") },
      { name: "GANESH ROY", customer: "BETA LTD", unit: "ANYTHING", license: "NA", expiry: "NA" },
    ], { junkRows: true });
    const view = await importSfmSheet(w.admin, buf, "oct.xlsx", true);
    expect(view.imported).toMatchObject({ driversCreated: 3, driversUpdated: 0, unitsCreated: 3 });

    const ds = await prisma.driver.findMany({ include: { license: true, unit: true, assignments: true }, orderBy: { driverCode: "asc" } });
    expect(ds.map((d) => d.driverCode)).toEqual(["SAA-0001", "SAA-0002", "SBB-0001"]);   // prefix comes from sites.code
    expect(ds[0]).toMatchObject({ name: "RAVI KUMAR", phone: "9011198332", source: "IMPORT" });
    expect(ds[0].unit?.name).toBe("ACME PLANT");
    expect(ds[0].license).toMatchObject({ number: "MH1120100015959", status: "PENDING" });
    expect(ds[0].license!.expiry.toISOString().slice(0, 10)).toBe("2029-11-10");
    expect(ds[1].unit?.name).toBe("ACME BUS");
    expect(ds[2].license).toBeNull();                                                    // "NA" = no license
    expect(ds[2].unit?.name).toBe("ANYTHING");
    expect(ds.every((d) => d.assignments.length === 1 && d.assignments[0].active)).toBe(true);
    expect(await prisma.unit.count()).toBe(3);
    expect(await prisma.audit.count({ where: { action: "SFM_IMPORT_BATCH", userId: w.rows.admin.id } })).toBe(1);
  });

  it("the preview writes nothing", async () => {
    const view = await planSfmSheet(await sheet([{ name: "A DRIVER" }]));
    expect(view.drivers[0]).toMatchObject({ action: "create", code: "SAA-0001", unit: "ACME PLANT" });
    expect(view.newUnits).toEqual([{ site: "Site A", unit: "ACME PLANT" }]);
    expect(await prisma.driver.count()).toBe(0);
    expect(await prisma.unit.count()).toBe(0);
  });

  it("uploading the same sheet again changes nothing", async () => {
    const buf = await sheet([{ name: "RAVI KUMAR" }, { name: "SUNIL PATIL", license: "MH1420220031640", phone: "9822222222" }]);
    await importSfmSheet(w.admin, buf, "a.xlsx", true);
    const again = await importSfmSheet(w.admin, buf, "a.xlsx", true);
    expect(again.drivers.every((d) => d.action === "unchanged")).toBe(true);
    expect(again.imported).toMatchObject({ driversCreated: 0, driversUpdated: 0, unitsCreated: 0 });
    expect(await prisma.driver.count()).toBe(2);
  });

  it("an existing driver keeps their ID; the sheet sets the unit and replaces mobile and birth date (old values audited)", async () => {
    const d = await prisma.driver.create({ data: { driverCode: "SAA-0007", name: "RAVI KUMAR", phone: "9000000000", location: "Site A", birthDate: new Date("1980-01-01T00:00:00Z"),
      assignments: { create: { siteId: w.sites.sA.id, active: true, fromDate: new Date("2026-01-01T00:00:00Z") } } } });
    const view = await importSfmSheet(w.admin, await sheet([{ name: "RAVI KUMAR", unit: "ACME BUS", phone: "9011198332", birth: "11/Nov/1987" }]), "a.xlsx", true);
    expect(view.imported).toMatchObject({ driversCreated: 0, driversUpdated: 1 });
    const after = await prisma.driver.findUnique({ where: { id: d.id }, include: { unit: true, license: true } });
    expect(after).toMatchObject({ driverCode: "SAA-0007", phone: "9011198332" });
    expect(after!.birthDate!.toISOString().slice(0, 10)).toBe("1987-11-11");
    expect(after!.unit?.name).toBe("ACME BUS");
    expect(after!.license?.number).toBe("MH1120100015959");
    const log = (await prisma.audit.findMany({ where: { driverId: d.id } })).map((a) => a.action);
    expect(log).toEqual(expect.arrayContaining(["PHONE_REPLACED", "BIRTHDATE_REPLACED", "UNIT_SET"]));
    expect(await prisma.driver.count()).toBe(1);                                          // never a duplicate
  });

  it("skips rows it cannot place and says why, without stopping the rest", async () => {
    const view = await importSfmSheet(w.admin, await sheet([
      { name: "GOOD ONE" },
      { name: "LOST ONE", customer: "", unit: "X" },                                      // no customer, so no site can be decided
      { name: "GOOD ONE", phone: "9000000009", license: "MH1420220031640" },              // same person twice
      { name: "THE CLEANER", designation: "JANITOR" },                                    // not a driver
      { name: "BAD LICENSE", license: "SHORT", expiry: "10-Nov-29" },                     // imported without a license
    ]), "a.xlsx", true);
    expect(view.imported).toMatchObject({ driversCreated: 2 });
    expect(view.ignored).toEqual([{ designation: "JANITOR", count: 1 }]);
    expect(view.skipped.map((s) => s.name).sort()).toEqual(["GOOD ONE", "LOST ONE"]);
    expect(view.flags.some((f) => f.name === "BAD LICENSE" && /not valid/.test(f.why))).toBe(true);
    expect((await prisma.driver.findFirst({ where: { name: "BAD LICENSE" }, include: { license: true } }))!.license).toBeNull();
  });

  it("does not import a license that belongs to a driver at another site, or the same exact name at another site", async () => {
    await prisma.driver.create({ data: { driverCode: "SBB-0001", name: "OTHER SITE GUY", phone: "9000000001", location: "Site B",
      assignments: { create: { siteId: w.sites.sB.id, active: true, fromDate: new Date("2026-01-01T00:00:00Z") } }, license: { create: { number: "MH1120100015959", expiry: new Date("2030-01-01T00:00:00Z") } } } });
    const view = await importSfmSheet(w.admin, await sheet([{ name: "SOME NAME" }, { name: "OTHER SITE GUY", license: "NA" }]), "a.xlsx", true);
    expect(view.skipped).toHaveLength(2);
    expect(view.skipped[0].why).toMatch(/already belongs to/);
    expect(view.skipped[1].why).toMatch(/exact name already exists/);
    expect(await prisma.driver.count()).toBe(1);
  });

  it("a site with no Driver ID prefix cannot take new drivers", async () => {
    await prisma.site.update({ where: { id: w.sites.sA.id }, data: { code: null } });
    const view = await planSfmSheet(await sheet([{ name: "NEW GUY" }]));
    expect(view.drivers).toHaveLength(0);
    expect(view.skipped[0].why).toMatch(/no Driver ID prefix/);
  });

  it("creates a supervisor once per site (no email yet) and never duplicates an existing one", async () => {
    const buf = await sheet([
      { name: "NEW SUPERVISOR", designation: "SUPERVISOR", unit: "ACME PLANT", phone: "9033333333" },
      { name: "NEW SUPERVISOR", designation: "SUPERVISOR", unit: "ACME BUS", phone: "9033333333" },   // second unit of the same site
      { name: "SUPERVISOR A", designation: "SR.SUPERVISOR" },                                        // already exists at Site A
      { name: "BIG BOSS", designation: "SR.MANAGER" },                                               // never imported here
    ]);
    const view = await importSfmSheet(w.admin, buf, "a.xlsx", true);
    expect(view.imported).toMatchObject({ supervisorsCreated: 1 });
    const made = await prisma.user.findFirst({ where: { name: "NEW SUPERVISOR" } });
    expect(made).toMatchObject({ role: "SUPERVISOR", siteId: w.sites.sA.id, phone: "9033333333", email: null });
    expect(await prisma.user.count({ where: { name: { equals: "supervisor a", mode: "insensitive" } } })).toBe(1); // matched case-insensitively, not duplicated
    expect(await prisma.user.count({ where: { name: "BIG BOSS" } })).toBe(0);
  });

  it("alerts the site supervisor about a new driver with no mobile number", async () => {
    await importSfmSheet(w.admin, await sheet([{ name: "NO PHONE", phone: "NA" }]), "a.xlsx", true);
    const d = await prisma.driver.findFirst({ where: { name: "NO PHONE" } });
    expect(d!.phone).toBeNull();
    expect(await prisma.notification.count({ where: { userId: w.rows.supA.id, kind: "INCOMPLETE_PROFILE", driverId: d!.id } })).toBe(1);
  });

  it("only the Admin can import", async () => {
    for (const u of [w.supA, w.sm1, w.dgm]) await expect(importSfmSheet(u, await sheet([{ name: "X Y Z" }]), "a.xlsx")).rejects.toThrow(/only the Admin/i);
    expect(await prisma.driver.count()).toBe(0);
  });

  it("rejects files that are not the SFM workbook", async () => {
    expect((await planSfmSheet(Buffer.from("not excel"))).fileError).toMatch(/not an Excel/);
    expect((await planSfmSheet(await sheet([]))).fileError).toMatch(/no employee rows/);
    const wb = new ExcelJS.Workbook(); wb.addWorksheet("Other").addRow(["Name", "Phone"]);
    expect((await planSfmSheet(Buffer.from(await wb.xlsx.writeBuffer()))).fileError).toMatch(/columns were not found/);
  });
});

describe("one upload, two sheet layouts", () => {
  it("tells the SFM workbook from the staff template and refuses anything else", async () => {
    expect(await detectSheet(await sheet([{ name: "A B C" }]))).toEqual({ layout: "sfm" });
    expect(await detectSheet(await buildStaffTemplate(["Site A"], ["Cluster 1"]))).toEqual({ layout: "staff" });
    const wb = new ExcelJS.Workbook(); wb.addWorksheet("Other").addRow(["Name", "Phone"]);
    expect(await detectSheet(Buffer.from(await wb.xlsx.writeBuffer()))).toMatchObject({ fileError: expect.stringMatching(/not recognised/) });
    expect(await detectSheet(Buffer.from("zzz"))).toMatchObject({ fileError: expect.stringMatching(/not an Excel/) });
  });
});

describe("units and the sheet mapping live in the database", () => {
  it("the site dashboard lists the units from the units table", async () => {
    await importSfmSheet(w.admin, await sheet([{ name: "RAVI KUMAR" }, { name: "SUNIL PATIL", unit: "ACME BUS", license: "MH1420220031640" }]), "a.xlsx", true);
    const o = await svc.overview(w.admin);
    expect(o.siteRows.find((s) => s.name === "Site A")!.unit).toBe("ACME BUS, ACME PLANT");
    expect(o.siteRows.find((s) => s.name === "Site B")!.unit).toBe("—");
    const rows = svc.driverRows(w.admin, await svc.searchDrivers("ACME BUS"));
    expect(rows.map((r) => r.name)).toEqual(["SUNIL PATIL"]);                              // search matches the unit
    expect(rows[0].unit).toBe("ACME BUS");
    expect((await listSiteUnits()).find((s) => s.name === "Site A")!.units.map((x) => x.name)).toEqual(["ACME BUS", "ACME PLANT"]);
  });

  it("a driver who joins another site loses the old site's unit", async () => {
    await importSfmSheet(w.admin, await sheet([{ name: "RAVI KUMAR" }]), "a.xlsx", true);
    const d = (await prisma.driver.findFirst())!;
    await svc.releaseDriver(w.supA, d.id);
    await svc.addToMySite(w.supB, d.id);
    expect((await prisma.driver.findUnique({ where: { id: d.id } }))!.unitId).toBeNull();
  });

  it("an unknown customer becomes a NEW site only after the Admin confirms; its unit, drivers and supervisor come with it", async () => {
    const buf = await sheet([
      { name: "KWT DRIVER ONE", customer: "KWT", unit: "KWT GATE", license: "MH1420220031640" },
      { name: "KWT DRIVER TWO", customer: "KWT", unit: "KWT YARD", license: "MH1120100015959" },
      { name: "KWT BOSS", customer: "KWT", unit: "KWT GATE", designation: "SUPERVISOR", phone: "9822011111" },
    ]);
    const view = await planSfmSheet(buf);                                                   // the warning the Admin sees
    expect(view.newSites).toEqual([{ name: "KWT", code: "KWT", units: ["KWT GATE", "KWT YARD"], drivers: 2, supervisors: 1, manager: null }]);
    expect(await prisma.site.count({ where: { name: "KWT" } })).toBe(0);                    // checking writes nothing
    expect(view.newSites[0].manager).toBeNull();                                            // the sheet has no Senior Manager: the Admin must pick
    expect(view.managers.map((m) => m.id)).toContain(w.rows.sm1.id);
    await expect(importSfmSheet(w.admin, buf, "a.xlsx")).rejects.toThrow(/confirm/i);       // no confirmation, no site
    await expect(importSfmSheet(w.admin, buf, "a.xlsx", true)).rejects.toThrow(/Select the Senior Manager for the new site KWT/);
    expect(await prisma.site.count({ where: { name: "KWT" } })).toBe(0);
    await expect(importSfmSheet(w.supA, buf, "a.xlsx", true)).rejects.toThrow(/only the Admin/i);

    const done = await importSfmSheet(w.admin, buf, "a.xlsx", true, { KWT: w.rows.sm1.id });
    expect(done.imported).toMatchObject({ driversCreated: 2, supervisorsCreated: 1, sitesCreated: 1, unitsCreated: 2 });
    const site = (await prisma.site.findUnique({ where: { name: "KWT" }, include: { units: true } }))!;
    expect(site.code).toBe("KWT"); expect(site.clusterId).toBe(w.rows.sm1.clusterId);   // the chosen Senior Manager's cluster
    expect(site.units.map((x) => x.name).sort()).toEqual(["KWT GATE", "KWT YARD"]);
    const ds = await prisma.driver.findMany({ where: { name: { startsWith: "KWT DRIVER" } }, include: { unit: true, assignments: true }, orderBy: { name: "asc" } });
    expect(ds.map((d) => d.driverCode)).toEqual(["KWT-0001", "KWT-0002"]);
    expect(ds.map((d) => d.unit?.name)).toEqual(["KWT GATE", "KWT YARD"]);
    expect(ds.every((d) => d.assignments[0].siteId === site.id && d.assignments[0].active)).toBe(true);
    expect((await prisma.user.findFirst({ where: { name: "KWT BOSS" } }))!.siteId).toBe(site.id);
    expect((await prisma.audit.findMany()).map((a) => a.action)).toEqual(expect.arrayContaining(["SITE_CREATED"]));
    expect((await svc.getSite(site.id))!.manager).toBe(w.rows.sm1.name);
    expect((await planSfmSheet(buf)).newSites).toEqual([]);                                 // the site now exists: the same sheet changes nothing
    expect((await svc.overview(w.admin)).siteRows.some((s) => s.name === "KWT")).toBe(true); // a site with no cluster still shows on the dashboard
  });

  it("when the sheet names an existing Senior Manager for the new site, no pick is needed", async () => {
    const buf = await sheet([{ name: "LMN DRIVER", customer: "LMN", unit: "LMN A" }, { name: w.rows.sm2.name.toUpperCase(), customer: "LMN", unit: "LMN A", designation: "SR.MANAGER" }]);
    const view = await planSfmSheet(buf);
    expect(view.newSites[0].manager).toEqual({ id: w.rows.sm2.id, name: w.rows.sm2.name });
    await importSfmSheet(w.admin, buf, "a.xlsx", true);
    expect((await prisma.site.findUnique({ where: { name: "LMN" } }))!.clusterId).toBe(w.rows.sm2.clusterId);
  });

  it("the DGM and the Senior Manager of the touched cluster are notified of an import; other clusters are not", async () => {
    const buf = await sheet([{ name: "NOTIFY ME", customer: "BETA LTD", unit: "" }]);    // Site B
    await importSfmSheet(w.admin, buf, "oct.xlsx", true);
    const got = async (id: number) => prisma.notification.findMany({ where: { userId: id, kind: "SHEET_IMPORT" } });
    const dgm = await got(w.rows.dgm.id);
    expect(dgm).toHaveLength(1);
    expect(dgm[0].message).toMatch(/oct\.xlsx.*1 new driver/);
    const siteB = (await prisma.site.findUnique({ where: { name: "Site B" } }))!;
    const owner = siteB.clusterId === w.rows.sm1.clusterId ? w.rows.sm1 : w.rows.sm2, other = owner === w.rows.sm1 ? w.rows.sm2 : w.rows.sm1;
    expect(await got(owner.id)).toHaveLength(1);
    expect(await got(other.id)).toHaveLength(0);
    expect(await got(w.rows.supB.id)).toHaveLength(0);
    await importSfmSheet(w.admin, buf, "oct.xlsx", true);                                  // nothing changed the second time: no second notice
    expect(await got(w.rows.dgm.id)).toHaveLength(1);
  });

  it("a new unit at an existing site also needs the confirmation", async () => {
    const buf = await sheet([{ name: "NEW UNIT GUY", customer: "BETA LTD", unit: "BRAND NEW UNIT" }]);
    expect((await planSfmSheet(buf)).newUnits).toEqual([{ site: "Site B", unit: "BRAND NEW UNIT" }]);
    await expect(importSfmSheet(w.admin, buf, "a.xlsx")).rejects.toThrow(/confirm/i);
    expect((await importSfmSheet(w.admin, buf, "a.xlsx", true)).imported).toMatchObject({ driversCreated: 1, unitsCreated: 1, sitesCreated: 0 });
  });

  it("a customer that already has a site by that name is used, not duplicated; the Admin can add and remove mappings", async () => {
    const buf = await sheet([{ name: "SITE B GUY", customer: "SITE B", unit: "" }]);
    expect((await planSfmSheet(buf)).newSites).toEqual([]);
    await expect(addSiteMapping(w.supA, { customer: "GAMMA LTD", unit: "", siteId: w.sites.sA.id })).rejects.toThrow(/only the Admin/i);
    await addSiteMapping(w.admin, { customer: " gamma  ltd ", unit: "", siteId: w.sites.sB.id });
    await expect(addSiteMapping(w.admin, { customer: "GAMMA LTD", unit: "", siteId: w.sites.sA.id })).rejects.toThrow(/already mapped/i);
    const m = (await prisma.siteMapping.findFirst({ where: { customer: "GAMMA LTD" } }))!;
    await expect(removeSiteMapping(w.sm1, m.id)).rejects.toThrow(/only the Admin/i);
    await removeSiteMapping(w.admin, m.id);
    expect(await prisma.siteMapping.count({ where: { customer: "GAMMA LTD" } })).toBe(0);
  });

});
