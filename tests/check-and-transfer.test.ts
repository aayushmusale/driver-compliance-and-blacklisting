import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { form, prisma, world, type World } from "./helpers";

let w: World, id: number;
beforeEach(async () => {
  w = await world();
  id = await svc.addDriver(w.supA, form());
});

describe("blacklist check (the only cross-site lookup a supervisor has)", () => {
  it("matches exactly on Driver ID, name or license number, case-insensitively", async () => {
    for (const term of ["BCP1-0001", "bcp1-0001", "ravi kumar", "mh1420090067439"]) {
      const r = await svc.blacklistCheck(w.supB, term);
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].status).toBe("ACTIVE_ELSEWHERE");
    }
  });

  it("does not match partial names, phone numbers or too-short input", async () => {
    expect((await svc.blacklistCheck(w.supB, "RAVI K")).rows).toHaveLength(0);
    expect((await svc.blacklistCheck(w.supB, "9876543210")).rows).toHaveLength(0);
    expect((await svc.blacklistCheck(w.supB, "RA")).error).toBeTruthy();
  });

  it("exposes status only, not the license or phone", async () => {
    const row = (await svc.blacklistCheck(w.supB, "BCP1-0001")).rows[0];
    expect(JSON.stringify(row)).not.toMatch(/9876543210|MH1420090067439/);
  });

  it("is audited", async () => {
    await svc.blacklistCheck(w.supB, "BCP1-0001");
    expect(await prisma.audit.count({ where: { action: "BLACKLIST_CHECK" } })).toBe(1);
  });

  it("live lookup finds duplicates by Driver ID and license, for supervisors only", async () => {
    expect((await svc.identifierLookup(w.supB, "code", "bcp1-0001"))?.name).toBe("RAVI KUMAR");
    expect((await svc.identifierLookup(w.supB, "license", "MH1420090067439"))?.code).toBe("BCP1-0001");
    expect(await svc.identifierLookup(w.supB, "code", "NOPE-1")).toBeNull();
    expect(await svc.identifierLookup(w.dgm, "code", "BCP1-0001")).toBeNull();
  });

  it("a supervisor can open only drivers of their own site", async () => {
    const d = (await svc.getDriver(id))!;
    expect(svc.supervisorOwns(w.supA, d)).toBe(true);
    expect(svc.supervisorOwns(w.supB, d)).toBe(false);
    expect(svc.supervisorOwns(w.sm1, d)).toBe(true);
  });
});

describe("transfer between sites (active / inactive flag)", () => {
  it("a driver active elsewhere cannot be added until released", async () => {
    await expect(svc.addToMySite(w.supB, id)).rejects.toThrow(/currently active at/i);
  });

  it("release, then the new supervisor adds the driver; history keeps both stays with one active", async () => {
    await svc.releaseDriver(w.supA, id);
    expect((await svc.getDriver(id))!.site_id).toBeNull();
    await svc.addToMySite(w.supB, id);
    expect((await svc.getDriver(id))!.site_id).toBe(w.sites.sB.id);
    const hist = await svc.siteHistory(id);
    expect(hist).toHaveLength(2);
    expect(hist.filter((h) => h.active)).toHaveLength(1);
  });

  it("only the driver's own supervisor, or a Senior Manager of the cluster, can release", async () => {
    await expect(svc.releaseDriver(w.supB, id)).rejects.toThrow(/cannot release/i);
    await expect(svc.releaseDriver(w.sm2, id)).rejects.toThrow(/cannot release/i);
    await svc.releaseDriver(w.sm1, id);
  });
});
