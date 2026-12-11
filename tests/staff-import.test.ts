import ExcelJS from "exceljs";
import JSZip from "jszip";
import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { resolveClerkUser } from "@/lib/identity";
import { buildStaffTemplate, importStaffSheet, planStaffSheet, readStaffSheet, STAFF_HEADERS } from "@/lib/staff-import";
import { prisma, world, type World } from "./helpers";

let w: World;
beforeEach(async () => { w = await world(); });

type Cell = string | number | null;
async function sheet(rows: Cell[][], headers: readonly string[] = STAFF_HEADERS, name = "Staff") {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(name);
  ws.addRow([...headers]);
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const sup = (name = "Asha Patil", email = "asha@example.com", phone: Cell = "98765 43210", site: Cell = "Site A"): Cell[] => [name, "Supervisor", email, phone, site, null];

describe("the template", () => {
  it("has the required headers, no people rows, instructions and the live site and cluster lists", async () => {
    const buf = await buildStaffTemplate(["Site A", "Site B"], ["Cluster 1"]);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any);
    expect(wb.worksheets.map((s) => s.name)).toEqual(["Staff", "Lists", "Instructions"]);
    const staff = wb.getWorksheet("Staff")!;
    expect((staff.getRow(1).values as any[]).slice(1, 7)).toEqual([...STAFF_HEADERS]);
    expect(staff.getRow(2).getCell(1).value).toBeNull();
    expect(staff.getCell("B2").dataValidation?.type).toBe("list");
    const lists = wb.getWorksheet("Lists")!;
    expect(lists.getCell("B2").value).toBe("Site A");
    expect(lists.getCell("C2").value).toBe("Cluster 1");
    expect(lists.getCell("A4").value).toBe("DGM");
  });

  it("has exactly one dropdown rule each for Role, Site and Cluster, with no overlapping ranges (Excel drops dropdowns from overlapping rules)", async () => {
    const zip = await JSZip.loadAsync(await buildStaffTemplate(["Site A", "Site B"], ["Cluster 1"]));
    const xml = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    const rules = [...xml.matchAll(/<dataValidation [^>]*sqref="([^"]+)"[^>]*><formula1>([^<]+)<\/formula1>/g)].map((m) => [m[1], m[2].replace(/&quot;/g, '"')]);
    // same-sheet source ranges (hidden columns H to J), the form every spreadsheet program reads the same way
    expect(rules).toEqual([["B2:B301", "$H$2:$H$4"], ["E2:E301", "$I$2:$I$3"], ["F2:F301", "$J$2:$J$2"]]);
    expect(xml).not.toMatch(/<formula1>[^<]*!/); // no cross-sheet references
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await zip.generateAsync({ type: "nodebuffer" })) as any);
    const staff = wb.getWorksheet("Staff")!;
    expect([staff.getCell("H2").value, staff.getCell("H4").value, staff.getCell("I2").value, staff.getCell("I3").value, staff.getCell("J2").value]).toEqual(["SUPERVISOR", "DGM", "Site A", "Site B", "Cluster 1"]);
    expect([8, 9, 10].every((c) => staff.getColumn(c).hidden)).toBe(true);
  });

  it("is accepted by the reader as an empty sheet, with a clear message", async () => {
    const r = await readStaffSheet(await buildStaffTemplate(["Site A"], ["Cluster 1"]));
    expect(r.fileError).toMatch(/no people/i);
  });
});

describe("reading a sheet", () => {
  it("normalises name, role, email and phone, and ignores blank lines", async () => {
    const r = await readStaffSheet(await sheet([
      ["  asha   patil ", "supervisor", "Asha@Example.COM", "+91 98765-43210", "Site A", "Cluster 9"], [null, null, null, null, null, null],
      ["Ravi Sharma", "Senior Manager", "ravi@example.com", 9123456780, null, "Cluster 1"], ["Nina Rao", "DGM", "nina@example.com", "9000000001", "Site A", "Cluster 1"],
    ]));
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { row: 2, name: "ASHA PATIL", role: "SUPERVISOR", email: "asha@example.com", phone: "9876543210", site: "Site A", cluster: null },
      { row: 4, name: "RAVI SHARMA", role: "SENIOR_MANAGER", email: "ravi@example.com", phone: "9123456780", site: null, cluster: "Cluster 1" },
      { row: 5, name: "NINA RAO", role: "DGM", email: "nina@example.com", phone: "9000000001", site: null, cluster: null },
    ]);
  });

  it("refuses files that are not a usable Excel sheet", async () => {
    expect((await readStaffSheet(Buffer.alloc(0))).fileError).toMatch(/empty/i);
    expect((await readStaffSheet(Buffer.from("name,role\nx,y"))).fileError).toMatch(/not an excel/i);
    expect((await readStaffSheet(Buffer.concat([Buffer.from("PK"), Buffer.alloc(3 * 1024 * 1024)]))).fileError).toMatch(/2 MB/);
    expect((await readStaffSheet(Buffer.concat([Buffer.from("PK"), Buffer.from("garbage")]))).fileError).toMatch(/could not be read/i);
    expect((await readStaffSheet(await sheet([sup()], ["Full Name", "Role", "Email"]))).fileError).toMatch(/Column "Contact Number" is missing/);
    expect((await readStaffSheet(await sheet([]))).fileError).toMatch(/no people/i);
  });

  it("reports every bad row with its row number", async () => {
    const r = await readStaffSheet(await sheet([
      ["Al", "Supervisor", "a@example.com", "9876543210", "Site A", null],
      ["Valid Name", "Boss", "b@example.com", "9876543211", null, null],
      ["Valid Name", "Supervisor", "not-an-email", "9876543212", "Site A", null],
      ["Valid Name", "Supervisor", "d@example.com", "12345", "Site A", null],
      ["Valid Name", "Supervisor", "e@example.com", "9876543214", null, null],
      ["Valid Name", "Senior Manager", "f@example.com", "9876543215", null, null],
    ]));
    expect(r.errors.map((e) => e.row)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(r.errors[0].message).toMatch(/full name/i);
    expect(r.errors[1].message).toMatch(/role must be/i);
    expect(r.errors[2].message).toMatch(/not a valid email/i);
    expect(r.errors[3].message).toMatch(/10 digits/);
    expect(r.errors[4].message).toMatch(/needs a site/i);
    expect(r.errors[5].message).toMatch(/needs a cluster/i);
  });
});

describe("checking against the database", () => {
  it("plans new people for a supervisor, a Senior Manager and a DGM", async () => {
    const p = await planStaffSheet(await sheet([sup(), ["Ravi Sharma", "SENIOR_MANAGER", "ravi@example.com", "9123456780", null, "Cluster 2"], ["Nina Rao", "DGM", "nina@example.com", "9000000001", null, null]]));
    expect(p.errors).toEqual([]);
    expect(p.items.map((i) => [i.action, i.where])).toEqual([["create", "Site A"], ["create", "Cluster 2"], ["create", "All sites"]]);
  });

  it("names an unknown site or cluster, and catches repeats inside the sheet", async () => {
    const p = await planStaffSheet(await sheet([
      sup("Asha Patil", "a@example.com", "9876543210", "Nowhere Plant"),
      ["Ravi Sharma", "Senior Manager", "r@example.com", "9123456780", null, "Cluster 99"],
      sup("Dup One", "same@example.com", "9000000001"), sup("Dup Two", "same@example.com", "9000000002"), sup("Dup Three", "other@example.com", "9000000001"),
    ]));
    expect(p.errors.map((e) => e.message)).toEqual([
      expect.stringMatching(/Site "Nowhere Plant" does not exist/), expect.stringMatching(/Cluster "Cluster 99" does not exist/),
      expect.stringMatching(/Email same@example.com is already used in row 4/), expect.stringMatching(/Contact Number 9000000001 is already used in row 4/),
    ]);
  });

  it("accepts a part of a site name when exactly one site matches, and shows which one; refuses ambiguous or unknown names with suggestions", async () => {
    await prisma.site.update({ where: { id: w.sites.sA.id }, data: { name: "BAJAJ AUTO LTD AKURDI" } });
    await prisma.site.update({ where: { id: w.sites.sB.id }, data: { name: "BAJAJ AUTO LTD WALUJ" } });
    const p = await planStaffSheet(await sheet([
      sup("Asha Patil", "a@example.com", "9876543210", "akurdi"),
      sup("Ben Joshi", "b@example.com", "9876543211", "bajaj auto"),
      sup("Cara Rao", "c@example.com", "9876543212", "Pune Plant"),
    ]));
    expect(p.items).toHaveLength(1);
    expect(p.items[0]).toMatchObject({ row: 2, where: "BAJAJ AUTO LTD AKURDI", note: 'Site "akurdi" matched to BAJAJ AUTO LTD AKURDI' });
    expect(p.errors.map((e) => e.message)).toEqual([
      'Site "bajaj auto" does not exist. Did you mean: BAJAJ AUTO LTD AKURDI; BAJAJ AUTO LTD WALUJ?',
      'Site "Pune Plant" does not exist. Use a site from the Lists sheet.',
    ]);
  });

  it("refuses an email or phone that belongs to someone else", async () => {
    await prisma.user.update({ where: { id: w.rows.supB.id }, data: { email: "taken@example.com", phone: "9555555555" } });
    const p = await planStaffSheet(await sheet([sup("New One", "taken@example.com", "9111111111"), sup("Another", "free@example.com", "9555555555")]));
    expect(p.errors.map((e) => e.message)).toEqual([expect.stringMatching(/Email taken@example.com already belongs to SUPERVISOR B/i), expect.stringMatching(/Contact Number 9555555555 already belongs to SUPERVISOR B/i)]);
  });

  it("adds the email and number to an EXISTING person instead of creating a duplicate", async () => {
    await prisma.user.update({ where: { id: w.rows.supA.id }, data: { name: "ASHA PATIL" } });
    const p = await planStaffSheet(await sheet([sup("asha patil", "asha@example.com", "9876543210", "site a")]));
    expect(p.errors).toEqual([]);
    expect(p.items[0]).toMatchObject({ action: "update", userId: w.rows.supA.id });
  });

  it("does not match a same-named person at another site, refuses a different email on record, and reports no change", async () => {
    await prisma.user.update({ where: { id: w.rows.supA.id }, data: { name: "ASHA PATIL" } });
    expect((await planStaffSheet(await sheet([sup("Asha Patil", "asha@example.com", "9876543210", "Site B")]))).items[0].action).toBe("create");
    await prisma.user.update({ where: { id: w.rows.supA.id }, data: { email: "old@example.com", phone: "9876543210" } });
    expect((await planStaffSheet(await sheet([sup()]))).errors[0].message).toMatch(/different email on record \(old@example.com\)/);
    expect((await planStaffSheet(await sheet([sup("Asha Patil", "old@example.com")]))).items[0].action).toBe("unchanged");
  });
});

describe("importing", () => {
  it("only the Admin can import", async () => {
    for (const u of [w.dgm, w.sm1, w.supA]) await expect(importStaffSheet(u, await sheet([sup()]), "x.xlsx")).rejects.toThrow(/only the Admin/i);
    expect(await prisma.user.count()).toBe(7);
  });

  it("writes nothing when any row has a problem (all or nothing)", async () => {
    const r = await importStaffSheet(w.admin, await sheet([sup(), sup("Bad Row", "bad", "9000000009")]), "x.xlsx");
    expect(r.plan.errors).toHaveLength(1);
    expect(r.created + r.updated).toBe(0);
    expect(await prisma.user.count()).toBe(7);
  });

  it("creates new people, updates existing ones, and records an audit trail", async () => {
    await prisma.user.update({ where: { id: w.rows.supB.id }, data: { name: "BHAVNA JOSHI" } });
    const r = await importStaffSheet(w.admin, await sheet([
      sup(), ["Bhavna Joshi", "Supervisor", "bhavna@example.com", "9222222222", "Site B", null],
      ["Ravi Sharma", "Senior Manager", "ravi@example.com", "9123456780", null, "Cluster 2"],
    ]), "staff.xlsx");
    expect(r).toMatchObject({ created: 2, updated: 1 });
    expect(await prisma.user.count()).toBe(9);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: w.rows.supB.id } })).toMatchObject({ email: "bhavna@example.com", phone: "9222222222", siteId: w.sites.sB.id });
    expect(await prisma.user.findUniqueOrThrow({ where: { email: "ravi@example.com" } })).toMatchObject({ role: "SENIOR_MANAGER", clusterId: w.clusters.c2.id, siteId: null });
    expect(await prisma.audit.count({ where: { action: "STAFF_IMPORTED" } })).toBe(3);
    expect(await prisma.audit.count({ where: { action: "STAFF_IMPORT_BATCH" } })).toBe(1);
  });

  it("people imported with an email can sign in with it (first login links by verified email)", async () => {
    await importStaffSheet(w.admin, await sheet([sup()]), "staff.xlsx");
    const u = await resolveClerkUser("clerk_asha", { phones: [], emails: ["Asha@example.com"] });
    expect(u).toMatchObject({ name: "ASHA PATIL", role: "SUPERVISOR", site_name: "Site A" });
  });

  it("grants and links a person who was already waiting with that email", async () => {
    const id = await svc.submitAccessRequest("clerk_waiting", "asha@example.com", { name: "Asha Patil", phone: "9876543210", role: "SUPERVISOR" });
    const r = await importStaffSheet(w.admin, await sheet([sup()]), "staff.xlsx");
    expect(r.granted).toBe(1);
    expect(await prisma.accessRequest.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "APPROVED", decidedBy: w.rows.admin.id });
    expect(await resolveClerkUser("clerk_waiting", { phones: [], emails: [] })).toMatchObject({ name: "ASHA PATIL" });
  });

  it("running the same sheet again changes nothing", async () => {
    const file = await sheet([sup()]);
    await importStaffSheet(w.admin, file, "a.xlsx");
    const again = await importStaffSheet(w.admin, file, "a.xlsx");
    expect(again).toMatchObject({ created: 0, updated: 0 });
    expect(again.plan.items[0].action).toBe("unchanged");
    expect(await prisma.user.count()).toBe(8);
  });
});
