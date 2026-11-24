import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { addDriver, form, prisma, world, type World } from "./helpers";

let w: World;
beforeEach(async () => { w = await world(); });

// Drivers are added by the Admin only. Site supervisors can no longer add drivers.
const add = (f: ReturnType<typeof form>, siteId = w.sites.sA.id) => svc.addDriver(w.admin, { ...f, siteId });

describe("adding a driver (Admin only)", () => {
  it("creates an active, verified driver at the chosen site, with the scan stored", async () => {
    const id = await add(form({ phone: "+91 98765-43210", number: "mh1420090067439" }));
    const d = (await svc.getDriver(id))!;
    expect(d.phone).toBe("9876543210");            // phone normalised
    expect(d.lic_number).toBe("MH1420090067439");  // license upper-cased
    expect(d.lic_verified).toBe(1);
    expect(d.site_id).toBe(w.sites.sA.id);
    expect(d.created_by).toBe(w.rows.admin.id);
    expect(await svc.latestDocument(id)).not.toBeNull();
    expect(await prisma.audit.count({ where: { action: "DRIVER_ADDED" } })).toBe(1);
  });

  it("supervisors, Senior Managers and the DGM cannot add drivers", async () => {
    for (const u of [w.supA, w.sm1, w.dgm]) await expect(svc.addDriver(u, { ...form(), siteId: w.sites.sA.id })).rejects.toThrow(/only the Admin/i);
    expect(await prisma.driver.count()).toBe(0);
  });

  it("needs a site that exists", async () => {
    await expect(svc.addDriver(w.admin, { ...form(), siteId: 99999 })).rejects.toThrow(/choose the site/i);
  });

  it("blocks a duplicate Driver ID (case-insensitive) and a duplicate license number", async () => {
    await add(form());
    await expect(add(form({ code: "bcp1-0001", number: "MH1420090067440" }))).rejects.toThrow(/already exists/i);
    await expect(add(form({ code: "BCP1-0002" }))).rejects.toThrow(/already registered/i);
  });

  it.each([
    ["too short", "MH1420090067", /15 characters/],
    ["has spaces", "MH14 20090067439", /15 characters/],
    ["digits only", "123456789012345", /at least one letter/],
    ["letters only", "ABCDEFGHIJKLMNO", /at least one digit/],
  ])("rejects a license number that is %s", async (_name, number, msg) => {
    await expect(add(form({ number }))).rejects.toThrow(msg);
  });

  it.each([["12345"], ["abcdefghij"], ["987654321012"]])("rejects the contact number %s", async (phone) => {
    await expect(add(form({ phone }))).rejects.toThrow(/10 digits/);
  });

  it("requires every field, the scan and the confirmation", async () => {
    await expect(add(form({ location: "" }))).rejects.toThrow(/mandatory/i);
    await expect(add(form({ file: null }))).rejects.toThrow(/mandatory/i);
    await expect(add(form({ confirm: false }))).rejects.toThrow(/confirm/i);
  });

  it("leaves nothing behind when an add fails", async () => {
    await expect(add(form({ phone: "1" }))).rejects.toThrow();
    expect(await prisma.driver.count()).toBe(0);
    expect(await prisma.license.count()).toBe(0);
    expect(await prisma.assignment.count()).toBe(0);
  });

  it("only the Admin can correct a driver's details; a supervisor can only fill in a MISSING number at their own site", async () => {
    const id = await addDriver(w, w.supA, form());
    await svc.updateDriverDetails(w.admin, id, { name: "RAVI K", phone: "9000000000", location: "Pune" });
    expect((await svc.getDriver(id))!.name).toBe("RAVI K");
    await expect(svc.updateDriverDetails(w.admin, id, { name: "X", phone: "12", location: "Y" })).rejects.toThrow(/10 digits/);
    await expect(svc.updateDriverDetails(w.supA, id, { name: "X", phone: "9000000001", location: "Y" })).rejects.toThrow(/only correct/i); // has a number
    await expect(svc.updateDriverDetails(w.dgm, id, { name: "X", phone: "9000000001", location: "Y" })).rejects.toThrow(/only correct/i);
  });
});

describe("license update", () => {
  it("only the driver's own site supervisor (or the Admin) can update it; the DGM cannot", async () => {
    const id = await addDriver(w, w.supA, form());
    await expect(svc.saveLicense(w.supB, id, "", "2031-01-01", true)).rejects.toThrow(/only the supervisor/i);
    await svc.saveLicense(w.supA, id, "", "2031-01-01", true);
    await expect(svc.saveLicense(w.dgm, id, "", "2032-01-01", true)).rejects.toThrow(/only the supervisor/i);
    await svc.saveLicense(w.admin, id, "", "2032-01-01", true);
  });

  it("rejects a number that already belongs to another driver", async () => {
    const a = await addDriver(w, w.supA, form());
    await addDriver(w, w.supA, form({ code: "BCP1-0002", number: "MH1420090067440" }));
    await expect(svc.saveLicense(w.supA, a, "MH1420090067440", "2031-01-01", true)).rejects.toThrow(/already registered/i);
  });

  it("saves as pending when the confirmation is not ticked", async () => {
    const id = await addDriver(w, w.supA, form());
    await svc.saveLicense(w.supA, id, "", "2031-01-01", false);
    expect((await svc.getDriver(id))!.lic_verified).toBe(0);
  });
});
