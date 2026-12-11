import { prisma } from "@/lib/prisma";
import * as svc from "@/lib/service";
import type { User } from "@/lib/auth";

export { prisma };

/** Safety net: these helpers wipe tables, so they refuse to run on anything but the test database. */
function assertTestDb() {
  if (!/\/app_test(\?|$)/.test(String(process.env.DATABASE_URL))) throw new Error("Refusing to wipe a database that is not app_test.");
}

export async function resetDb() {
  assertTestDb();
  await prisma.$executeRawUnsafe(
    "TRUNCATE email_outbox, access_requests, clusters, sites, users, drivers, assignments, licenses, license_documents, blacklist_events, concerns, notifications, audit RESTART IDENTITY CASCADE",
  );
}

type Row = { id: number; name: string; role: any; siteId?: number | null; clusterId?: number | null };
const asUser = (r: Row, site?: { name: string } | null, cluster?: { name: string } | null): User => ({
  id: r.id, name: r.name, role: r.role, site_id: r.siteId ?? null, cluster_id: r.clusterId ?? null,
  dashboard_access: 1, site_name: site?.name ?? null, cluster_name: cluster?.name ?? null,
});

/**
 * A small company: two clusters, three sites (A and B in cluster 1, C in cluster 2), a DGM,
 * a Senior Manager per cluster and one supervisor per site. Wipes the database first.
 */
export async function world() {
  await resetDb();
  const c1 = await prisma.cluster.create({ data: { name: "Cluster 1" } });
  const c2 = await prisma.cluster.create({ data: { name: "Cluster 2" } });
  const sA = await prisma.site.create({ data: { name: "Site A", clusterId: c1.id } });
  const sB = await prisma.site.create({ data: { name: "Site B", clusterId: c1.id } });
  const sC = await prisma.site.create({ data: { name: "Site C", clusterId: c2.id } });
  const mk = (name: string, role: string, extra: object = {}) => prisma.user.create({ data: { name, role: role as any, ...extra } });
  const [dgm, admin, sm1, sm2, supA, supB, supC] = await Promise.all([
    mk("DGM", "DGM"), mk("Admin", "ADMIN"), mk("Senior Manager 1", "SENIOR_MANAGER", { clusterId: c1.id }), mk("Senior Manager 2", "SENIOR_MANAGER", { clusterId: c2.id }),
    mk("Supervisor A", "SUPERVISOR", { siteId: sA.id }), mk("Supervisor B", "SUPERVISOR", { siteId: sB.id }), mk("Supervisor C", "SUPERVISOR", { siteId: sC.id }),
  ]);
  return {
    clusters: { c1, c2 }, sites: { sA, sB, sC },
    rows: { dgm, admin, sm1, sm2, supA, supB, supC },
    dgm: asUser(dgm), admin: asUser(admin), sm1: asUser(sm1, null, c1), sm2: asUser(sm2, null, c2),
    supA: asUser(supA, sA), supB: asUser(supB, sB), supC: asUser(supC, sC),
  };
}
export type World = Awaited<ReturnType<typeof world>>;

/** The Super Admin (not part of world(), so the other tests' user counts stay as they are). */
export async function addSuperAdmin() {
  const row = await prisma.user.create({ data: { name: "Super Admin", role: "SUPER_ADMIN" } });
  return { row, user: asUser(row) };
}

export const photo = () => ({ name: "license.jpg", buf: Buffer.from("fake-image-bytes") });

/** Valid add-driver form data. Override any field. */
export const form = (over: Partial<{ code: string; name: string; phone: string; location: string; number: string; expiry: string; confirm: boolean; file: any }> = {}) => ({
  code: "BCP1-0001", name: "RAVI KUMAR", phone: "9876543210", location: "Chakan", number: "MH1420090067439",
  expiry: "2030-05-01", confirm: true, file: photo(), ...over,
});

/** Date string `n` days from today (YYYY-MM-DD). */
export const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

/** A driver created straight in the database, the way the importer will: no scan, license PENDING. */
export async function importedDriver(siteId: number, over: { code?: string; name?: string; number?: string; expiry?: string } = {}) {
  return prisma.driver.create({
    data: {
      driverCode: over.code ?? "BCP1-0099", name: over.name ?? "IMPORTED ONE", phone: "9000000001", location: "Chakan", source: "IMPORT",
      assignments: { create: { siteId, active: true, fromDate: new Date("2026-01-01T00:00:00Z") } },
      license: { create: { number: over.number ?? "MH1420090099999", expiry: new Date((over.expiry ?? "2026-03-21") + "T00:00:00Z"), status: "PENDING" } },
    },
  });
}

/**
 * Test fixture: a driver at the given person's site. Drivers are added by the Admin only (site supervisors cannot), so the Admin
 * adds them and the site comes from whoever the test names (a supervisor's site).
 */
export const addDriver = (w: World, at: { site_id: number | null }, f: ReturnType<typeof form>) => svc.addDriver(w.admin, { ...f, siteId: at.site_id! });
