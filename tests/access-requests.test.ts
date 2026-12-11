import { beforeEach, describe, expect, it } from "vitest";
import * as svc from "@/lib/service";
import { resolveClerkUser } from "@/lib/identity";
import { prisma, world, type World } from "./helpers";

let w: World;
beforeEach(async () => { w = await world(); });

const ask = (clerk = "clerk_new", email = "new.person@example.com", over: Partial<{ name: string; phone: string; role: string }> = {}) =>
  svc.submitAccessRequest(clerk, email, { name: "new person", phone: "98765 43210", role: "SUPERVISOR", ...over });

describe("asking for access", () => {
  it("stores the request with a normalised name, phone and lower-case email", async () => {
    const id = await ask("c1", "New.Person@Example.com");
    const r = await prisma.accessRequest.findUniqueOrThrow({ where: { id } });
    expect(r).toMatchObject({ status: "PENDING", fullName: "NEW PERSON", phone: "9876543210", email: "new.person@example.com", requestedRole: "SUPERVISOR", clerkId: "c1" });
  });

  it("rejects a missing name, a bad phone, an unknown role, ADMIN, and an invalid email", async () => {
    await expect(ask("c", "a@b.co", { name: " " })).rejects.toThrow(/full name/i);
    await expect(ask("c", "a@b.co", { phone: "12345" })).rejects.toThrow(/10 digits/i);
    await expect(ask("c", "a@b.co", { role: "ADMIN" })).rejects.toThrow(/choose the role/i);
    await expect(ask("c", "a@b.co", { role: "KING" })).rejects.toThrow(/choose the role/i);
    await expect(ask("c", "", {})).rejects.toThrow(/verified email/i);
    expect(await prisma.accessRequest.count()).toBe(0);
  });

  it("is refused when that email already belongs to a user", async () => {
    await prisma.user.update({ where: { id: w.rows.supA.id }, data: { email: "new.person@example.com" } });
    await expect(ask()).rejects.toThrow(/already has access/i);
  });

  it("allows only one waiting request per account and per email, even when two arrive together", async () => {
    await ask("c1", "x@example.com");
    await expect(ask("c1", "other@example.com")).rejects.toThrow(/already have a request/i);
    await expect(ask("c2", "x@example.com")).rejects.toThrow(/already have a request/i);
    const r = await Promise.allSettled([ask("c9", "y@example.com"), ask("c9", "y@example.com")]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });

  it("a rejected person can ask again", async () => {
    const id = await ask();
    await svc.rejectAccessRequest(w.admin, id, "Not on the list");
    await ask();
    expect(await prisma.accessRequest.count({ where: { status: "PENDING" } })).toBe(1);
  });

  it("the database never stores an ADMIN request or a malformed phone/email", async () => {
    const bad = (extra: object) => prisma.accessRequest.create({ data: { clerkId: "z", email: "z@example.com", fullName: "Z", phone: "9000000000", requestedRole: "SUPERVISOR", ...extra } });
    await expect(bad({ requestedRole: "ADMIN" })).rejects.toThrow();
    await expect(bad({ phone: "123" })).rejects.toThrow();
    await expect(bad({ email: "Not-Lower@Example.com" })).rejects.toThrow();
  });
});

describe("the Admin decides", () => {
  it("creates a new supervisor at a chosen site, who can then sign in by their stored Clerk id alone", async () => {
    const id = await ask("c_sup");
    await expect(svc.approveAccessRequest(w.admin, id, {})).rejects.toThrow(/choose the site/i);
    const userId = await svc.approveAccessRequest(w.admin, id, { siteId: w.sites.sB.id });
    const u = await resolveClerkUser("c_sup", { phones: [], emails: [] });
    expect(u).toMatchObject({ id: userId, name: "NEW PERSON", role: "SUPERVISOR", site_id: w.sites.sB.id });
    expect(await prisma.accessRequest.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "APPROVED", decidedBy: w.rows.admin.id, resultUserId: userId });
    expect(await prisma.audit.count({ where: { action: "ACCESS_GRANTED" } })).toBe(1);
  });

  it("a Senior Manager needs a cluster; a DGM needs nothing; the Admin can change the requested role", async () => {
    const a = await ask("c_sm", "sm@example.com", { role: "SENIOR_MANAGER" });
    await expect(svc.approveAccessRequest(w.admin, a, {})).rejects.toThrow(/choose the cluster/i);
    await svc.approveAccessRequest(w.admin, a, { clusterId: w.clusters.c2.id });
    expect((await resolveClerkUser("c_sm", { phones: [], emails: [] }))).toMatchObject({ role: "SENIOR_MANAGER", cluster_id: w.clusters.c2.id });

    const b = await ask("c_dgm", "dgm@example.com", { role: "DGM", phone: "9111111111" });
    await svc.approveAccessRequest(w.admin, b, {});
    expect((await resolveClerkUser("c_dgm", { phones: [], emails: [] }))?.role).toBe("DGM");

    const c = await ask("c_x", "x@example.com", { role: "DGM", phone: "9222222222" });
    await svc.approveAccessRequest(w.admin, c, { role: "SUPERVISOR", siteId: w.sites.sA.id });
    expect((await resolveClerkUser("c_x", { phones: [], emails: [] }))?.role).toBe("SUPERVISOR");
  });

  it("can attach the login to an EXISTING person, keeping their site, role and phone", async () => {
    await prisma.user.update({ where: { id: w.rows.supA.id }, data: { phone: "9444444444" } });
    const id = await ask("c_link", "supa@example.com", { phone: "9444444444" });
    expect((await svc.unlinkedUsers(w.admin)).some((p) => p.id === w.rows.supA.id)).toBe(true);
    await svc.approveAccessRequest(w.admin, id, { linkUserId: w.rows.supA.id });
    const u = await prisma.user.findUniqueOrThrow({ where: { id: w.rows.supA.id } });
    expect(u).toMatchObject({ email: "supa@example.com", externalAuthId: "c_link", phone: "9444444444", siteId: w.sites.sA.id, role: "SUPERVISOR" });
    expect(await prisma.user.count()).toBe(7); // nobody was created
    expect((await svc.unlinkedUsers(w.admin)).some((p) => p.id === w.rows.supA.id)).toBe(false);
  });

  it("refuses to link someone who already has a login or a different email, or an Admin", async () => {
    await prisma.user.update({ where: { id: w.rows.supA.id }, data: { externalAuthId: "someone_else" } });
    await prisma.user.update({ where: { id: w.rows.supB.id }, data: { email: "b@example.com" } });
    const id = await ask();
    await expect(svc.approveAccessRequest(w.admin, id, { linkUserId: w.rows.supA.id })).rejects.toThrow(/already has a login/i);
    await expect(svc.approveAccessRequest(w.admin, id, { linkUserId: w.rows.supB.id })).rejects.toThrow(/different email/i);
    await expect(svc.approveAccessRequest(w.admin, id, { linkUserId: w.rows.admin.id })).rejects.toThrow(/admin account/i);
    expect((await prisma.accessRequest.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING");
  });

  it("a phone or email that already belongs to another user fails cleanly and leaves the request pending", async () => {
    await prisma.user.update({ where: { id: w.rows.supC.id }, data: { phone: "9876543210" } });
    const id = await ask();
    await expect(svc.approveAccessRequest(w.admin, id, { siteId: w.sites.sA.id })).rejects.toThrow(/already belongs to another user/i);
    expect((await prisma.accessRequest.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING");
    expect(await prisma.user.count()).toBe(7);
  });

  it("a request can be decided only once, even by two Admin clicks at the same moment", async () => {
    const id = await ask();
    const r = await Promise.allSettled([svc.approveAccessRequest(w.admin, id, { siteId: w.sites.sA.id }), svc.approveAccessRequest(w.admin, id, { siteId: w.sites.sB.id })]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.user.count()).toBe(8);
    await expect(svc.rejectAccessRequest(w.admin, id, "late")).rejects.toThrow(/already been decided/i);
  });

  it("rejecting stores the note, and the person sees it", async () => {
    const id = await ask("c_rej");
    await svc.rejectAccessRequest(w.admin, id, "Please use your company email");
    expect(await svc.myLatestAccessRequest("c_rej")).toMatchObject({ status: "REJECTED", note: "Please use your company email" });
    expect(await resolveClerkUser("c_rej", { phones: [], emails: [] })).toBeNull(); // still no access
  });

  it("only the Admin can see, count, approve or reject; DGM, Senior Managers and supervisors cannot", async () => {
    const id = await ask();
    expect(await svc.pendingAccessCount(w.admin)).toBe(1);
    expect(await svc.pendingAccessCount(w.dgm)).toBe(0);
    for (const u of [w.dgm, w.sm1, w.supA]) {
      await expect(svc.listAccessRequests(u)).rejects.toThrow(/only the Admin/i);
      await expect(svc.approveAccessRequest(u, id, { siteId: w.sites.sA.id })).rejects.toThrow(/only the Admin/i);
      await expect(svc.rejectAccessRequest(u, id, "")).rejects.toThrow(/only the Admin/i);
      await expect(svc.unlinkedUsers(u)).rejects.toThrow(/only the Admin/i);
    }
    expect((await svc.listAccessRequests(w.admin))).toHaveLength(1);
  });
});
