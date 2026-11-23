import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { form, prisma, world, type World } from "./helpers";

let w: World;
beforeEach(async () => { w = await world(); });

describe("adding a driver", () => {
  it("creates an active, verified driver at the supervisor's site, with the scan stored", async () => {
    const id = await svc.addDriver(w.supA, form({ phone: "+91 98765-43210", number: "mh1420090067439" }));
    const d = (await svc.getDriver(id))!;
    expect(d.phone).toBe("9876543210");            // phone normalised
    expect(d.lic_number).toBe("MH1420090067439");  // license upper-cased
    expect(d.lic_verified).toBe(1);
    expect(d.site_id).toBe(w.sites.sA.id);
    expect(await svc.latestDocument(id)).not.toBeNull();
  });

  it("blocks a duplicate Driver ID (case-insensitive) and a duplicate license number", async () => {
    await svc.addDriver(w.supA, form());
    await expect(svc.addDriver(w.supA, form({ code: "bcp1-0001", number: "MH1420090067440" }))).rejects.toThrow(/already exists/i);
    await expect(svc.addDriver(w.supA, form({ code: "BCP1-0002" }))).rejects.toThrow(/already registered/i);
  });

  it.each([
    ["too short", "MH1420090067", /15 characters/],
    ["has spaces", "MH14 20090067439", /15 characters/],
    ["digits only", "123456789012345", /at least one letter/],
    ["letters only", "ABCDEFGHIJKLMNO", /at least one digit/],
  ])("rejects a license number that is %s", async (_name, number, msg) => {
    await expect(svc.addDriver(w.supA, form({ number }))).rejects.toThrow(msg);
  });

  it.each([["12345"], ["abcdefghij"], ["987654321012"]])("rejects the contact number %s", async (phone) => {
    await expect(svc.addDriver(w.supA, form({ phone }))).rejects.toThrow(/10 digits/);
  });

  it("requires every field, the scan and the confirmation", async () => {
    await expect(svc.addDriver(w.supA, form({ location: "" }))).rejects.toThrow(/mandatory/i);
    await expect(svc.addDriver(w.supA, form({ file: null }))).rejects.toThrow(/mandatory/i);
    await expect(svc.addDriver(w.supA, form({ confirm: false }))).rejects.toThrow(/confirm/i);
  });

  it("only site supervisors can add drivers", async () => {
    await expect(svc.addDriver(w.dgm, form())).rejects.toThrow(/supervisors/i);
    await expect(svc.addDriver(w.sm1, form())).rejects.toThrow(/supervisors/i);
  });

  it("leaves nothing behind when an add fails", async () => {
    await expect(svc.addDriver(w.supA, form({ phone: "1" }))).rejects.toThrow();
    expect(await prisma.driver.count()).toBe(0);
    expect(await prisma.license.count()).toBe(0);
    expect(await prisma.assignment.count()).toBe(0);
  });

  it("lets only the supervisor who added the driver (or the DGM) correct the details, with a valid phone", async () => {
    const id = await svc.addDriver(w.supA, form());
    await svc.updateDriverDetails(w.supA, id, { name: "RAVI K", phone: "9000000000", location: "Pune" });
    expect((await svc.getDriver(id))!.name).toBe("RAVI K");
    await expect(svc.updateDriverDetails(w.supA, id, { name: "X", phone: "12", location: "Y" })).rejects.toThrow(/10 digits/);
    await expect(svc.updateDriverDetails(w.supB, id, { name: "X", phone: "9000000000", location: "Y" })).rejects.toThrow(/only correct entries you added/i);
  });
});

describe("license update", () => {
  it("only the driver's own site supervisor (or the Admin) can update it; the DGM cannot", async () => {
    const id = await svc.addDriver(w.supA, form());
    await expect(svc.saveLicense(w.supB, id, "", "2031-01-01", true)).rejects.toThrow(/only the supervisor/i);
    await svc.saveLicense(w.supA, id, "", "2031-01-01", true);
    await expect(svc.saveLicense(w.dgm, id, "", "2032-01-01", true)).rejects.toThrow(/only the supervisor/i);
    await svc.saveLicense(w.admin, id, "", "2032-01-01", true);
  });

  it("rejects a number that already belongs to another driver", async () => {
    const a = await svc.addDriver(w.supA, form());
    await svc.addDriver(w.supA, form({ code: "BCP1-0002", number: "MH1420090067440" }));
    await expect(svc.saveLicense(w.supA, a, "MH1420090067440", "2031-01-01", true)).rejects.toThrow(/already registered/i);
  });

  it("saves as pending when the confirmation is not ticked", async () => {
    const id = await svc.addDriver(w.supA, form());
    await svc.saveLicense(w.supA, id, "", "2031-01-01", false);
    expect((await svc.getDriver(id))!.lic_verified).toBe(0);
  });
});
