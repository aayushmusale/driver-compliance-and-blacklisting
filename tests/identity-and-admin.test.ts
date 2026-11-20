import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { resolveClerkUser } from "@/lib/identity";
import { form, prisma, world, type World } from "./helpers";

let w: World;
beforeEach(async () => { w = await world(); });

const setContact = (id: number, data: { phone?: string; email?: string }) => prisma.user.update({ where: { id }, data });

describe("linking a Clerk login to a user (anyone else is not authorised)", () => {
  it("an unknown person gets nothing, even with a verified phone and email", async () => {
    expect(await resolveClerkUser("clerk_x", { phones: ["+919000000000"], emails: ["nobody@example.com"] })).toBeNull();
    expect(await resolveClerkUser("clerk_x", { phones: [], emails: [] })).toBeNull();
  });

  it("first login matches a verified phone (+91 format) and links the account", async () => {
    await setContact(w.rows.supA.id, { phone: "9876500001" });
    const u = await resolveClerkUser("clerk_a", { phones: ["+91 98765 00001"], emails: [] });
    expect(u).toMatchObject({ id: w.rows.supA.id, role: "SUPERVISOR", site_name: "Site A" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: w.rows.supA.id } })).externalAuthId).toBe("clerk_a");
    expect(await prisma.audit.count({ where: { action: "LOGIN_LINKED" } })).toBe(1);
  });

  it("matches an email regardless of case, and later logins use the stored Clerk id alone", async () => {
    await setContact(w.rows.sm1.id, { email: "kishor@example.com" });
    expect((await resolveClerkUser("clerk_k", { phones: [], emails: ["Kishor@Example.COM"] }))?.role).toBe("SENIOR_MANAGER");
    expect((await resolveClerkUser("clerk_k", { phones: [], emails: [] }))?.id).toBe(w.rows.sm1.id);
  });

  it("a row already linked to another Clerk account cannot be claimed by a second one", async () => {
    await setContact(w.rows.supA.id, { phone: "9876500001" });
    await resolveClerkUser("clerk_first", { phones: ["9876500001"], emails: [] });
    expect(await resolveClerkUser("clerk_second", { phones: ["9876500001"], emails: [] })).toBeNull();
  });

  it("an account whose phone and email point at two different users is refused (no guessing)", async () => {
    await setContact(w.rows.supA.id, { phone: "9876500001" });
    await setContact(w.rows.supB.id, { email: "b@example.com" });
    expect(await resolveClerkUser("clerk_mix", { phones: ["9876500001"], emails: ["b@example.com"] })).toBeNull();
  });

  it("two simultaneous first logins: exactly one wins the row", async () => {
    await setContact(w.rows.supA.id, { phone: "9876500001" });
    const r = await Promise.all([resolveClerkUser("c1", { phones: ["9876500001"], emails: [] }), resolveClerkUser("c2", { phones: ["9876500001"], emails: [] })]);
    expect(r.filter(Boolean)).toHaveLength(1);
  });

  it("the database rejects a duplicate or malformed sign-in phone/email", async () => {
    await setContact(w.rows.supA.id, { phone: "9876500001" });
    await expect(setContact(w.rows.supB.id, { phone: "9876500001" })).rejects.toThrow();
    await expect(setContact(w.rows.supB.id, { phone: "12345" })).rejects.toThrow();
    await expect(setContact(w.rows.supB.id, { email: "Not An Email" })).rejects.toThrow();
  });
});

describe("ADMIN role", () => {
  it("sees every site and every driver, like the top of the hierarchy", async () => {
    await svc.addDriver(w.supA, form());
    expect((await svc.overview(w.admin)).siteRows).toHaveLength(3);
    expect((await svc.driversInSites(await svc.scopeSiteIds(w.admin))).length).toBe(1);
    expect(svc.inScope(w.admin, (await svc.getDriver(1))!)).toBe(true);
  });

  it("can blacklist any driver, resolve concerns and change cluster mapping and dashboard access", async () => {
    const id = await svc.addDriver(w.supA, form());
    await svc.raiseConcern(w.supA, id, "A concern");
    expect(await svc.openConcernCount(w.admin)).toBe(1);
    await svc.blacklist(w.admin, id, "Unsafe driving");
    expect((await svc.getDriver(id))!.blacklisted).toBe(1);
    await svc.moveSite(w.admin, w.sites.sC.id, w.clusters.c1.id);
    await svc.setDashboardAccess(w.admin, w.rows.supA.id, false);
  });

  it("supervisors and Senior Managers still cannot do admin work", async () => {
    await expect(svc.moveSite(w.sm1, w.sites.sC.id, w.clusters.c1.id)).rejects.toThrow(/only the DGM or Admin/i);
    await expect(svc.setDashboardAccess(w.supA, w.rows.supB.id, false)).rejects.toThrow(/only the DGM or Admin/i);
  });
});
