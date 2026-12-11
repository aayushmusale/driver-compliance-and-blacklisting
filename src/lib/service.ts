import { prisma, Prisma, type Db } from "./prisma";
import { CONCERN_COOLDOWN_DAYS, CONCERN_RANK, ESCALATION_HOURS, LEVEL_NAME, LEVEL_ROLE, isAdmin, isSuperAdmin, isTop } from "./roles";
import { putFile, deleteFile } from "./storage";
import { licenseStatus, daysLeft, LICENSE_LABEL, WARNING_DAYS, licenseNoError, normalizePhone, isValidPhone, PHONE_MSG } from "./status";
import type { User } from "./auth";
import { normalizeEmail } from "./identity";
import { blacklistEmail, concernEscalationEmail } from "./emails";
import { enqueueEmails, flushOutbox } from "./outbox";

// All business rules live here (server-side). Same rules as the SQLite prototype, now on PostgreSQL via Prisma:
// writes use the typed Prisma client (multi-step writes run in one transaction); the read models that the pages
// already consume (snake_case, one row per driver) are SQL queries so every page keeps the same data shape.

export class Denied extends Error {}
const deny = (m: string): never => { throw new Denied(m); };

const today = () => new Date().toISOString().slice(0, 10);
const dateOnly = (s: string) => new Date(s + "T00:00:00.000Z"); // @db.Date columns
const isoDate = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

export type DriverRow = {
  id: number; driver_code: string; name: string; phone: string | null; location: string; unit: string | null; blacklisted: number; created_by: number | null;
  birth_date: string | null; source: string;
  site_id: number | null; site_name: string | null; resp_site_id: number | null; resp_cluster_id: number | null;
  last_site_name: string | null; cluster_name: string | null; site_supervisors: string | null;
  lic_number: string | null; lic_expiry: string | null; lic_verified: number | null; lic_file: string | null;
};

const DRIVER_SQL = Prisma.sql`
SELECT d.id, d.driver_code, d.name, d.phone, d.location, un.name AS unit, d.blacklisted::int AS blacklisted, d.created_by,
  to_char(d.birth_date,'YYYY-MM-DD') AS birth_date, d.source::text AS source,
  a.site_id AS site_id, s.name AS site_name,
  COALESCE(a.site_id, (SELECT site_id FROM assignments WHERE driver_id=d.id ORDER BY id DESC LIMIT 1)) AS resp_site_id,
  rs.cluster_id AS resp_cluster_id, rc.name AS cluster_name, rs.name AS last_site_name,
  (SELECT string_agg(su.name, ', ' ORDER BY su.name) FROM users su WHERE su.role='SUPERVISOR' AND su.site_id=a.site_id) AS site_supervisors,
  l.number AS lic_number, to_char(l.expiry,'YYYY-MM-DD') AS lic_expiry, (l.status='VERIFIED')::int AS lic_verified,
  (SELECT file_name FROM license_documents WHERE license_id=l.id AND s3_key IS NOT NULL ORDER BY id DESC LIMIT 1) AS lic_file
FROM drivers d
LEFT JOIN assignments a ON a.driver_id=d.id AND a.active
LEFT JOIN sites s ON s.id=a.site_id
LEFT JOIN sites rs ON rs.id=COALESCE(a.site_id,(SELECT site_id FROM assignments WHERE driver_id=d.id ORDER BY id DESC LIMIT 1))
LEFT JOIN clusters rc ON rc.id=rs.cluster_id
LEFT JOIN licenses l ON l.driver_id=d.id
LEFT JOIN units un ON un.id=d.unit_id`;

const driverQuery = (tail: Prisma.Sql) => prisma.$queryRaw<DriverRow[]>(Prisma.sql`${DRIVER_SQL} ${tail}`);

export const audit = (userId: number | null, action: string, driverId: number | null, detail: string, db: Db = prisma) =>
  db.audit.create({ data: { userId, action, driverId, detail } });

export async function getDriver(id: number): Promise<DriverRow | undefined> {
  if (!Number.isInteger(id)) return undefined;
  return (await driverQuery(Prisma.sql`WHERE d.id=${id}`))[0];
}

export async function searchDrivers(q = ""): Promise<DriverRow[]> {
  const t = q.trim();
  if (!t) return driverQuery(Prisma.sql`ORDER BY d.driver_code`);
  const like = `%${t}%`;
  return driverQuery(Prisma.sql`WHERE d.name ILIKE ${like} OR d.driver_code ILIKE ${like} OR d.phone ILIKE ${like} OR l.number ILIKE ${like} OR un.name ILIKE ${like} ORDER BY d.driver_code`);
}

// ---------- blacklist check (the only cross-site lookup a site supervisor has) ----------
export type CheckStatus = "BLACKLISTED" | "AVAILABLE" | "AT_MY_SITE" | "ACTIVE_ELSEWHERE";
export type CheckRow = { id: number; code: string; name: string; status: CheckStatus; remark?: string; by?: string; at?: string };

/**
 * Lets a supervisor confirm whether a person is blacklisted before adding them, WITHOUT exposing other sites' driver records:
 * only ID, name, blacklist status (+ remark) and whether the driver can be added are returned. Exact match on Driver ID, Name or License Number only.
 */
export async function blacklistCheck(u: User, q: string): Promise<{ error?: string; rows: CheckRow[] }> {
  const term = q.trim();
  if (!term) return { rows: [] };
  if (term.length < 3) return { error: "Enter the full Driver ID, Driver Name or License Number.", rows: [] };
  // exact (case-insensitive) match on the three unique identifiers only: Driver ID, Driver Name, License Number
  const ds = await driverQuery(Prisma.sql`WHERE lower(d.driver_code)=lower(${term}) OR lower(d.name)=lower(${term}) OR lower(l.number)=lower(${term}) ORDER BY d.driver_code LIMIT 8`);
  await audit(u.id, "BLACKLIST_CHECK", null, `Searched "${term}" -> ${ds.length} match(es)`);
  return { rows: await Promise.all(ds.map((d) => toCheckRow(u, d))) };
}

async function toCheckRow(u: User, d: DriverRow): Promise<CheckRow> {
  const r = d.blacklisted ? await latestRemark(d.id) : null;
  const status: CheckStatus = d.blacklisted ? "BLACKLISTED" : d.site_id === u.site_id && u.site_id ? "AT_MY_SITE" : d.site_id ? "ACTIVE_ELSEWHERE" : "AVAILABLE";
  return { id: d.id, code: d.driver_code, name: d.name, status, remark: r?.remark, by: r?.by_name, at: r?.at?.toISOString() };
}

// ---------- scope helpers ----------
/** Sites a user may see in dashboards. DGM: all. Senior Manager: own cluster. Supervisor: own site. */
export async function scopeSiteIds(u: User): Promise<number[]> {
  if (u.role === "SUPERVISOR") return u.site_id ? [u.site_id] : [];
  const sites = await prisma.site.findMany({ where: isTop(u) ? {} : { clusterId: u.cluster_id ?? -1 }, select: { id: true } });
  return sites.map((s) => s.id);
}

/**
 * Can this user open the license DOCUMENT (the scan) of the driver? The rest of the driver vault is open to every user, but the
 * scan of an identity document stays with the driver's own site, the responsible Senior Manager, the DGM and the Admin.
 */
export function inScope(u: User, d: DriverRow): boolean {
  if (isTop(u)) return true;
  if (u.role === "SENIOR_MANAGER") return d.resp_cluster_id === u.cluster_id;
  return d.site_id === u.site_id;
}

export const canBlacklist = (u: User, d: DriverRow) =>
  isTop(u) || (u.role === "SENIOR_MANAGER" && d.resp_cluster_id === u.cluster_id);

export const isOwnSiteDriver = (u: User, d: DriverRow) => u.role === "SUPERVISOR" && d.site_id === u.site_id;

export const canRelease = (u: User, d: DriverRow) => d.site_id != null && (u.role !== "SUPERVISOR" ? canBlacklist(u, d) : isOwnSiteDriver(u, d));

// ---------- drivers ----------
type UploadedFile = { name: string; buf: Buffer } | null | undefined;

/** New drivers are added by the Admin only (site supervisors no longer add drivers). The site is chosen explicitly. */
export async function addDriver(u: User, f: { code: string; name: string; phone: string; location: string; number: string; expiry: string; confirm: boolean; file?: UploadedFile; siteId: number }) {
  if (!isAdmin(u)) deny("Only the Admin can add drivers.");
  const site = (await prisma.site.findUnique({ where: { id: f.siteId } })) ?? deny("Choose the site the driver works at.");
  // every field of the form is mandatory
  if (![f.code, f.name, f.phone, f.location, f.number, f.expiry].every((x) => x && x.trim())) deny("All fields are mandatory: Driver ID, name, contact number, location, license number and expiry date.");
  if (!f.file || !f.file.buf.length) deny("The license photo / scan / PDF is mandatory.");
  if (!f.confirm) deny("Please confirm that you have compared the details with the license document.");
  const licErr = licenseNoError(f.number.trim());
  if (licErr) deny(licErr);
  const number = f.number.trim().toUpperCase();
  const phone = normalizePhone(f.phone);
  if (!isValidPhone(phone)) deny(PHONE_MSG);
  if (Number.isNaN(Date.parse(f.expiry))) deny("Enter a valid license expiry date.");
  const code = f.code.trim();
  if (await prisma.driver.findFirst({ where: { driverCode: { equals: code, mode: "insensitive" } }, select: { id: true } }))
    deny("A driver with this ID already exists in the company vault.");
  if (await prisma.license.findUnique({ where: { number }, select: { id: true } }))
    deny("This license number is already registered to a driver in the company vault.");

  const key = await putFile(f.file!.name, f.file!.buf);
  try {
    return await prisma.$transaction(async (tx) => {
      const now = new Date();
      const d = await tx.driver.create({
        data: {
          driverCode: code, name: f.name.trim(), phone, location: f.location.trim(), createdBy: u.id, source: "MANUAL",
          assignments: { create: { siteId: site.id, active: true, fromDate: dateOnly(today()), addedBy: u.id } },
          license: {
            create: {
              number, expiry: dateOnly(f.expiry), status: "VERIFIED", addedBy: u.id, verifiedBy: u.id, verifiedAt: now,
              documents: { create: { s3Key: key, fileName: f.file!.name, uploadedBy: u.id } },
            },
          },
        },
      });
      await audit(u.id, "DRIVER_ADDED", d.id, `Added ${f.name} (${code}) to ${site.name}`, tx);
      await audit(u.id, "LICENSE_VERIFIED", d.id, `License —/— -> ${number}/${f.expiry} (verified)`, tx);
      return d.id;
    });
  } catch (e) {
    await deleteFile(key); // do not leave an orphan document behind
    throw e;
  }
}

/** The Admin can correct everything; a supervisor can only fill in a MISSING contact number for a driver at their own site. */
export const canEditDriver = (u: User, d: DriverRow) =>
  isAdmin(u) || (u.role === "SUPERVISOR" && !d.phone && d.site_id === u.site_id);
export const canEditAllDetails = (u: User, _d: DriverRow) => isAdmin(u);

export async function updateDriverDetails(u: User, id: number, f: { name: string; phone: string; location: string }) {
  const d = (await getDriver(id)) ?? deny("Driver not found.");
  if (!canEditDriver(u, d)) deny("You can only correct entries you added.");
  const phone = normalizePhone(f.phone);
  // someone who may only complete a missing contact number cannot change the name or location
  const name = canEditAllDetails(u, d) ? f.name.trim() : d.name, location = canEditAllDetails(u, d) ? f.location.trim() : d.location;
  if (!name || !location) deny("Name and location cannot be empty.");
  if (!isValidPhone(phone)) deny(PHONE_MSG);
  await prisma.$transaction(async (tx) => {
    await tx.driver.update({ where: { id }, data: { name, phone, location } });
    await audit(u.id, "DRIVER_CORRECTED", id, `Name/phone/location corrected (was ${d.name}, ${d.phone ?? "no phone"}, ${d.location})`, tx);
    await tx.notification.updateMany({ where: { driverId: id, kind: "INCOMPLETE_PROFILE" }, data: { read: true } }); // the profile is complete now
  });
}

// ---------- license (add / renew / verify) ----------
export async function licenseDetail(driverId: number) {
  const rows = await prisma.$queryRaw<{ added_name: string | null; verified_name: string | null; verified_at: Date | null; file_name: string | null; has_file: boolean }[]>(Prisma.sql`
    SELECT a.name AS added_name, v.name AS verified_name, l.verified_at,
      (SELECT file_name FROM license_documents WHERE license_id=l.id AND s3_key IS NOT NULL ORDER BY id DESC LIMIT 1) AS file_name,
      EXISTS (SELECT 1 FROM license_documents WHERE license_id=l.id AND s3_key IS NOT NULL) AS has_file
    FROM licenses l LEFT JOIN users a ON a.id=l.added_by LEFT JOIN users v ON v.id=l.verified_by WHERE l.driver_id=${driverId}`);
  return rows[0] ?? null;
}

/** The newest stored document of a driver's license (storage key + original file name), if any. */
export async function latestDocument(driverId: number) {
  const doc = await prisma.licenseDocument.findFirst({
    where: { license: { driverId }, s3Key: { not: null } }, orderBy: { id: "desc" }, select: { s3Key: true, fileName: true },
  });
  return doc ? { key: doc.s3Key!, name: doc.fileName ?? "license" } : null;
}

export async function saveLicense(u: User, id: number, number: string, expiry: string, confirm: boolean, file?: UploadedFile) {
  const d = (await getDriver(id)) ?? deny("Driver not found.");
  if (!(isOwnSiteDriver(u, d) || isAdmin(u))) deny("Only the supervisor of the driver's current site (or the Admin) can update this license.");
  const old = await prisma.license.findUnique({ where: { driverId: id } });
  if (number) {
    const licErr = licenseNoError(number.trim());
    if (licErr) deny(licErr);
    number = number.trim().toUpperCase();
    if (await prisma.license.findFirst({ where: { number, NOT: { driverId: id } }, select: { id: true } })) deny("This license number is already registered to another driver.");
  }
  if (expiry && Number.isNaN(Date.parse(expiry))) deny("Enter a valid license expiry date.");
  const number2 = number || old?.number, expiry2 = expiry || isoDate(old?.expiry);
  if (!number2 || !expiry2) deny("License number and expiry date are required.");
  const verified = !!confirm; // never auto-confirmed: supervisor must tick the box (BR-12)
  const hasFile = !!(file && file.buf.length);
  const key = hasFile ? await putFile(file!.name, file!.buf) : null;
  try {
    await prisma.$transaction(async (tx) => {
      const data = {
        number: number2!, expiry: dateOnly(expiry2!), status: verified ? ("VERIFIED" as const) : ("PENDING" as const),
        verifiedBy: verified ? u.id : null, verifiedAt: verified ? new Date() : null,
      };
      const lic = await tx.license.upsert({ where: { driverId: id }, update: data, create: { ...data, driverId: id, addedBy: u.id } });
      if (key) await tx.licenseDocument.create({ data: { licenseId: lic.id, s3Key: key, fileName: file!.name, uploadedBy: u.id } });
      await audit(u.id, verified ? "LICENSE_VERIFIED" : "LICENSE_SAVED_PENDING", id,
        `License ${old?.number ?? "—"}/${isoDate(old?.expiry) ?? "—"} -> ${number2}/${expiry2}${verified ? " (verified)" : " (pending verification)"}`, tx);
      // renewing/verifying the license is the action the expiry alerts ask for, so those alerts are done
      if (verified) await tx.notification.updateMany({ where: { driverId: id, kind: { in: ["EXPIRED", "EXPIRING"] } }, data: { read: true } });
    });
  } catch (e) {
    if (key) await deleteFile(key);
    throw e;
  }
}

// ---------- site assignment (active / inactive) ----------
export async function releaseDriver(u: User, id: number) {
  const d = (await getDriver(id)) ?? deny("Driver not found.");
  if (!canRelease(u, d)) deny("You cannot release this driver from the site.");
  await prisma.$transaction(async (tx) => {
    await tx.assignment.updateMany({ where: { driverId: id, active: true }, data: { active: false, toDate: dateOnly(today()), releasedBy: u.id } });
    await audit(u.id, "DRIVER_RELEASED", id, `Marked inactive at ${d.site_name}`, tx);
  });
}

export async function addToMySite(u: User, id: number) {
  if (u.role !== "SUPERVISOR" || !u.site_id) deny("Only a site supervisor adds a driver to their site.");
  const d = (await getDriver(id)) ?? deny("Driver not found.");
  if (d.blacklisted) deny("This driver is BLACKLISTED and ineligible. They cannot be added to any site.");
  if (d.site_id) deny(`Driver is currently active at ${d.site_name}. The supervisor there must mark them inactive first.`);
  await prisma.$transaction(async (tx) => {
    await tx.assignment.create({ data: { driverId: id, siteId: u.site_id!, active: true, fromDate: dateOnly(today()), addedBy: u.id } });
    await tx.driver.update({ where: { id }, data: { unitId: null } }); // the old unit belongs to the old site; the Admin's next sheet sets the new one
    await audit(u.id, "DRIVER_JOINED_SITE", id, `Added to ${u.site_name}`, tx);
  });
}

export const siteHistory = (id: number) =>
  prisma.$queryRaw<{ id: number; site_name: string; active: boolean; from_date: string; to_date: string | null; added_by_name: string | null }[]>(Prisma.sql`
    SELECT a.id, a.driver_id, a.site_id, a.active, to_char(a.from_date,'YYYY-MM-DD') AS from_date, to_char(a.to_date,'YYYY-MM-DD') AS to_date,
      s.name AS site_name, u.name AS added_by_name
    FROM assignments a JOIN sites s ON s.id=a.site_id LEFT JOIN users u ON u.id=a.added_by WHERE a.driver_id=${id} ORDER BY a.id DESC`);

// ---------- blacklist / unblock ----------
export async function blacklist(u: User, id: number, remark: string, unblock = false) {
  const d = (await getDriver(id)) ?? deny("Driver not found.");
  if (u.role === "SUPERVISOR") deny("Site supervisors cannot blacklist or unblock drivers.");
  if (!canBlacklist(u, d)) deny("This driver is outside your cluster. Only the DGM or the responsible Senior Manager can act.");
  const why = remark.trim();
  if (!why) deny("A remark is mandatory.");
  // One transaction: the event, the flag, the deactivation, the concerns and the notification all happen, or none do.
  await prisma.$transaction(async (tx) => {
    // lock the driver row and re-check, so two people acting at once cannot both succeed
    await tx.$queryRaw`SELECT id FROM drivers WHERE id=${id} FOR UPDATE`;
    const cur = await tx.driver.findUniqueOrThrow({ where: { id }, select: { blacklisted: true } });
    if (unblock && !cur.blacklisted) deny("Driver is not blacklisted.");
    if (!unblock && cur.blacklisted) deny("Driver is already blacklisted.");

    const ev = await tx.blacklistEvent.create({ data: { driverId: id, action: unblock ? "UNBLOCK" : "BLACKLIST", remark: why, byUser: u.id, role: u.role } });
    // Blacklisting is emailed to EVERY user who has an email address (supervisors, Senior Managers, DGM and Admin). The emails
    // are queued in this same transaction, so a blacklisting can never happen without its emails being queued, and vice versa.
    if (!unblock) {
      const m = blacklistEmail({ driverName: d.name, driverCode: d.driver_code, siteName: d.site_name ?? d.last_site_name, remark: why, byName: u.name, byRole: u.role, at: ev.at });
      const people = await tx.user.findMany({ where: { email: { not: null } }, select: { id: true, name: true, email: true } });
      await enqueueEmails(tx, people.map((p) => ({ to: p.email!, toName: p.name, ...m, kind: "BLACKLIST", dedupeKey: `bl:${ev.id}:${p.id}`, driverId: id })));
    }
    await tx.driver.update({ where: { id }, data: { blacklisted: !unblock } });
    // Blacklisting makes the driver ineligible AND inactive at their site. Unblocking does not re-activate:
    // a supervisor must add the driver to a site again.
    if (!unblock) {
      const r = await tx.assignment.updateMany({ where: { driverId: id, active: true }, data: { active: false, toDate: dateOnly(today()), releasedBy: u.id } });
      if (r.count) await audit(u.id, "DRIVER_DEACTIVATED", id, `Marked inactive at ${d.site_name} due to blacklisting`, tx);
    }
    await audit(u.id, unblock ? "UNBLOCK" : "BLACKLIST", id, why, tx);
    // acting on the driver (from the notification, the profile, anywhere) settles any open concerns about them
    await closeConcernsForDriver(u, id, `Closed automatically: driver ${unblock ? "unblocked" : "blacklisted"} by ${u.name}. Remark: ${why}`, tx);
    // let the supervisor of the driver's site know
    if (d.resp_site_id) {
      const sup = await tx.user.findFirst({ where: { role: "SUPERVISOR", siteId: d.resp_site_id }, select: { id: true }, orderBy: { id: "asc" } });
      if (sup) await notify(sup.id, unblock ? "UNBLOCK" : "BLACKLIST", `${d.name} was ${unblock ? "unblocked" : "BLACKLISTED"} by ${u.name}. Remark: ${why}`, id, `bl:${id}:${Date.now()}`, tx);
    }
  });
}

export const blacklistHistory = (id: number) =>
  prisma.$queryRaw<{ id: number; action: string; remark: string; role: string; at: Date; by_name: string }[]>(Prisma.sql`
    SELECT e.id, e.driver_id, e.action::text AS action, e.remark, e.role::text AS role, e.at, u.name AS by_name
    FROM blacklist_events e JOIN users u ON u.id=e.by_user WHERE e.driver_id=${id} ORDER BY e.id DESC`);

export async function latestRemark(id: number) {
  const r = await prisma.$queryRaw<{ remark: string; at: Date; by_name: string }[]>(Prisma.sql`
    SELECT e.remark, e.at, u.name AS by_name FROM blacklist_events e JOIN users u ON u.id=e.by_user
    WHERE e.driver_id=${id} AND e.action='BLACKLIST' ORDER BY e.id DESC LIMIT 1`);
  return r[0] ?? null;
}

// ---------- concerns ----------
// A concern goes to the cluster's Senior Manager ONLY. If nobody acts within 48 hours it moves to the DGM (with a note that the Senior
// Manager did not respond), then the Admin, then the Super Admin, who is told together with the VP by email (runConcernEscalation below).
// A person sees and may act on a concern once it has reached their level (a Senior Manager: always, for their own cluster).
const canActOnConcern = (u: User, c: { level: number; site: { clusterId: number | null } }) => {
  const rank = CONCERN_RANK[u.role] ?? 0;
  return rank > 0 && c.level >= rank && (u.role !== "SENIOR_MANAGER" || c.site.clusterId === u.cluster_id);
};

/**
 * A concern about a driver that is still OPEN blocks a new one for 7 days from when it was raised. Once it is closed (resolved or
 * dismissed) a new one may be raised at once. Returns the blocking concern, or null.
 */
export async function concernCooldown(driverId: number, now = new Date()) {
  const c = await prisma.concern.findFirst({ where: { driverId, status: "OPEN", createdAt: { gt: new Date(now.getTime() - CONCERN_COOLDOWN_DAYS * 86_400_000) } }, orderBy: { id: "desc" } });
  if (!c) return null;
  const daysLeft = Math.max(1, Math.ceil((c.createdAt.getTime() + CONCERN_COOLDOWN_DAYS * 86_400_000 - now.getTime()) / 86_400_000));
  const message = `A concern about this driver was already raised on ${c.createdAt.toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" })} and is still open with the ${LEVEL_NAME[c.level]}. No action has been taken yet. You can raise a concern again after ${daysLeft} more day${daysLeft === 1 ? "" : "s"}.`;
  return { concernId: c.id, raisedAt: c.createdAt, daysLeft, level: c.level, message };
}

export async function raiseConcern(u: User, id: number, text: string) {
  const d = (await getDriver(id)) ?? deny("Driver not found.");
  if (!isOwnSiteDriver(u, d)) deny("You can raise a concern only about drivers at your own site.");
  if (!text.trim()) deny("Please describe the concern.");
  const hold = await concernCooldown(id);
  if (hold) deny(hold.message);
  const site = await prisma.site.findUnique({ where: { id: u.site_id! } });
  const sms = site?.clusterId ? await prisma.user.findMany({ where: { role: "SENIOR_MANAGER", clusterId: site.clusterId }, orderBy: { id: "asc" } }) : [];
  // the cluster's Senior Manager gets it, and only them; a cluster with none starts at the DGM
  const targets = sms.length ? sms : await prisma.user.findMany({ where: { role: "DGM" }, orderBy: { id: "asc" } }); // seen in their Concerns box, with the count on the sidebar (no entry in Notifications)
  await prisma.$transaction(async (tx) => {
    const c = await tx.concern.create({ data: { driverId: id, siteId: u.site_id!, raisedBy: u.id, routedTo: targets[0]?.id ?? null, text: text.trim(), level: sms.length ? 1 : 2 } });
    if (!sms.length) await tx.concernEscalation.create({ data: { concernId: c.id, level: 2, at: c.createdAt, note: "No Senior Manager is assigned to this cluster, so it went straight to the DGM." } });
    await audit(u.id, "CONCERN_RAISED", id, text.trim(), tx);
  });
}

/** Open concerns the user may act on. Drives the number on the sidebar "Concerns" item. */
export async function openConcernCount(u: User): Promise<number> {
  const rank = CONCERN_RANK[u.role] ?? 0;
  if (!rank) return 0;
  return prisma.concern.count({ where: { status: "OPEN", level: { gte: rank }, ...(u.role === "SENIOR_MANAGER" ? { site: { clusterId: u.cluster_id ?? -1 } } : {}) } });
}

export async function resolveConcern(u: User, cid: number, status: "RESOLVED" | "DISMISSED", note: string) {
  const c = await prisma.concern.findUnique({ where: { id: cid }, include: { site: true } });
  if (!c) deny("Concern not found.");
  if (!canActOnConcern(u, c!)) deny("This concern is not routed to you.");
  if (status !== "RESOLVED" && status !== "DISMISSED") deny("Invalid status.");
  if (!note.trim()) deny("Add a resolution note.");
  await prisma.$transaction(async (tx) => {
    // lock and re-check: two people (or the escalation job) acting at once must not both win
    await tx.$queryRaw`SELECT id FROM concerns WHERE id=${cid} FOR UPDATE`;
    const cur = await tx.concern.findUniqueOrThrow({ where: { id: cid }, select: { status: true } });
    if (cur.status !== "OPEN") deny("This concern is already closed.");
    await tx.concern.update({ where: { id: cid }, data: { status, resolution: note.trim(), resolvedBy: u.id, resolvedAt: new Date() } });
    await notify(c!.raisedBy, "CONCERN_UPDATE", `Your concern about driver #${c!.driverId} was ${status.toLowerCase()}: ${note.trim()}`, c!.driverId, `concern-res:${cid}`, tx);
    await audit(u.id, "CONCERN_" + status, c!.driverId, note.trim(), tx);
  });
}


/** Resolves every open concern about a driver (used when a Senior Manager / DGM blacklists or unblocks them). */
async function closeConcernsForDriver(u: User, driverId: number, note: string, db: Db) {
  const open = await db.concern.findMany({ where: { driverId, status: "OPEN" }, select: { id: true, raisedBy: true } });
  for (const c of open) {
    await db.concern.update({ where: { id: c.id }, data: { status: "RESOLVED", resolution: note, resolvedBy: u.id, resolvedAt: new Date() } });
    await notify(c.raisedBy, "CONCERN_UPDATE", `Your concern about driver #${driverId} was resolved. ${note}`, driverId, `concern-res:${c.id}`, db);
    await audit(u.id, "CONCERN_RESOLVED", driverId, note, db);
  }
}

/**
 * Idempotent. Moves every open concern that has waited `hours` (48) at its level up one level: Senior Manager -> DGM -> Admin -> Super Admin.
 * The new level is told with a note that the level below did not act; the Super Admin is told, and the VP is emailed (queued in the same
 * transaction), with the list of every authority that did not act. A late run catches up: each step is dated from when the concern
 * reached the level, not from when this ran. Returns how many steps were taken.
 */
export async function runConcernEscalation(hours = ESCALATION_HOURS, now = new Date()): Promise<number> {
  const ms = hours * 3_600_000;
  const due = await prisma.concern.findMany({ where: { status: "OPEN", level: { lt: 4 }, levelSince: { lte: new Date(now.getTime() - ms) } }, select: { id: true } });
  let steps = 0;
  for (const { id } of due) {
    for (;;) {
      const moved = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM concerns WHERE id=${id} FOR UPDATE`;
        const c = await tx.concern.findUnique({ where: { id }, include: { site: { include: { cluster: true } }, driver: { include: { unit: true } }, raiser: true, escalations: { orderBy: { id: "asc" } } } });
        if (!c || c.status !== "OPEN" || c.level >= 4 || c.levelSince.getTime() + ms > now.getTime()) return false;
        const from = c.level, to = from + 1, at = new Date(c.levelSince.getTime() + ms);
        const holders = await tx.user.findMany({ where: { role: LEVEL_ROLE[from], ...(from === 1 ? { clusterId: c.site.clusterId ?? -1 } : {}) }, select: { name: true } });
        const note = `${LEVEL_NAME[from]}${holders.length ? ` (${holders.map((h) => h.name).join(", ")})` : ""} did not respond or act within ${hours} hours of receiving it.`;
        await tx.concern.update({ where: { id }, data: { level: to, levelSince: at } });
        await tx.concernEscalation.create({ data: { concernId: id, level: to, at, note } });
        const history = [...c.escalations.map((e) => e.note).filter((n) => !n.startsWith("No Senior Manager")), note];
        let mailed = "";
        if (to === 4) {
          const vp = process.env.ESCALATION_VP_EMAIL?.trim();
          if (vp) {
            const m = concernEscalationEmail({ driverName: c.driver.name, driverCode: c.driver.driverCode, siteName: c.site.name, clusterName: c.site.cluster?.name ?? null, raisedBy: c.raiser.name, raisedAt: c.createdAt, concern: c.text, history });
            await enqueueEmails(tx, [{ to: vp, toName: process.env.ESCALATION_VP_NAME?.trim() || "ETS VP", ...m, kind: "CONCERN_ESCALATION", dedupeKey: `concern-vp:${id}`, driverId: c.driverId }]);
            mailed = "; email to the VP queued";
          } else mailed = "; NO VP email address is configured (ESCALATION_VP_EMAIL), so no email was sent";
        }
        await audit(null, "CONCERN_ESCALATED", c.driverId, `Concern ${id} moved to ${LEVEL_NAME[to]}: ${note}${mailed}`, tx);
        return true;
      });
      if (!moved) break;
      steps++;
    }
  }
  return steps;
}

export type ConcernEscalationRow = { concern_id: number; level: number; at: Date; note: string };
/** The escalation history of the given concerns (what the Concerns page shows under each one). */
export const concernEscalations = (ids: number[]) =>
  ids.length ? prisma.concernEscalation.findMany({ where: { concernId: { in: ids } }, orderBy: { id: "asc" } }).then((r) => r.map((e) => ({ concern_id: e.concernId, level: e.level, at: e.at, note: e.note }))) : Promise.resolve([] as ConcernEscalationRow[]);

export type ConcernRow = {
  id: number; driver_id: number; site_id: number; raised_by: number; routed_to: number | null; text: string; status: string;
  resolution: string | null; resolved_by: number | null; created_at: Date; resolved_at: Date | null;
  driver_name: string; driver_code: string; driver_unit: string | null; site_name: string; raised_name: string; level: number; level_since: Date;
};
export function listConcerns(u: User) {
  const base = Prisma.sql`SELECT c.id, c.driver_id, c.site_id, c.raised_by, c.routed_to, c.text, c.status::text AS status, c.resolution, c.resolved_by,
      c.created_at, c.resolved_at, c.level, c.level_since, d.name AS driver_name, d.driver_code, un.name AS driver_unit, s.name AS site_name, r.name AS raised_name
    FROM concerns c JOIN drivers d ON d.id=c.driver_id LEFT JOIN units un ON un.id=d.unit_id JOIN sites s ON s.id=c.site_id JOIN users r ON r.id=c.raised_by`;
  const order = Prisma.sql`ORDER BY (c.status='OPEN') DESC, c.id DESC`;
  const rank = CONCERN_RANK[u.role] ?? 0;
  // a concern is visible once it has reached the person's level (a Senior Manager sees their cluster's from the start)
  if (u.role === "SENIOR_MANAGER") return prisma.$queryRaw<ConcernRow[]>(Prisma.sql`${base} WHERE s.cluster_id=${u.cluster_id ?? -1} ${order}`);
  if (rank) return prisma.$queryRaw<ConcernRow[]>(Prisma.sql`${base} WHERE c.level>=${rank} ${order}`);
  return prisma.$queryRaw<ConcernRow[]>(Prisma.sql`${base} WHERE c.site_id=${u.site_id ?? -1} ORDER BY c.id DESC`);
}

// ---------- notifications & daily expiry check ----------
type Kind = "EXPIRED" | "EXPIRING" | "BLACKLIST" | "UNBLOCK" | "CONCERN" | "CONCERN_UPDATE" | "INCOMPLETE_PROFILE" | "SHEET_IMPORT";

/** Idempotent: the unique dedupe key means the same alert is never created twice. Returns how many were created (0 or 1). */
export async function notify(userId: number, kind: Kind, message: string, driverId: number | null, key: string, db: Db = prisma): Promise<number> {
  const r = await db.notification.createMany({ data: [{ userId, kind, message, driverId, dedupeKey: key }], skipDuplicates: true });
  return r.count;
}

/**
 * Idempotent. Alerts each site's supervisor about its ACTIVE drivers whose license is expired or within the 60-day window.
 * The alert fires for any license that has an expiry date, verified or not (imported drivers have no scan yet).
 * When no license scan is on file the message is tagged "unverified", so the supervisor knows the date is unconfirmed.
 */
export async function runExpiryCheck(): Promise<number> {
  let created = 0;
  const rows = await prisma.$queryRaw<{ id: number; name: string; driver_code: string; site_id: number; expiry: string; has_doc: boolean; sup_id: number }[]>(Prisma.sql`
    SELECT d.id, d.name, d.driver_code, a.site_id, to_char(l.expiry,'YYYY-MM-DD') AS expiry, u.id AS sup_id,
      EXISTS (SELECT 1 FROM license_documents WHERE license_id=l.id AND s3_key IS NOT NULL) AS has_doc
    FROM assignments a JOIN drivers d ON d.id=a.driver_id JOIN licenses l ON l.driver_id=d.id
    JOIN users u ON u.role='SUPERVISOR' AND u.site_id=a.site_id WHERE a.active`);
  for (const r of rows) {
    const st = licenseStatus({ expiry: r.expiry, verified: 1 }); // expiry-based only: verification does not silence an alert
    if (st !== "EXPIRED" && st !== "EXPIRING") continue;
    const days = daysLeft(r.expiry)!;
    const tag = r.has_doc ? "" : " [UNVERIFIED: no license scan on file, please confirm the date against the physical license]";
    const msg = st === "EXPIRED"
      ? `License of ${r.name} EXPIRED ${-days} day(s) ago (${r.expiry}). Please renew and update the record.${tag}`
      : `License of ${r.name} expires in ${days} day(s) (${r.expiry}). Please arrange renewal and update the record.${tag}`;
    created += await notify(r.sup_id, st, msg, r.id, `exp:${r.id}:${r.expiry}:${st}`);
  }
  return created;
}

/**
 * Idempotent. Tells each site's supervisor(s) about ACTIVE drivers whose profile is incomplete (no contact number).
 * A site with no supervisor falls back to the Senior Manager of its cluster, then to the DGM, so the alert is never lost.
 * Clears itself: saving the missing number marks the alert read (see updateDriverDetails).
 */
export async function runProfileCheck(): Promise<number> {
  const rows = await prisma.$queryRaw<{ id: number; name: string; driver_code: string; site_id: number; site_name: string; cluster_id: number | null }[]>(Prisma.sql`
    SELECT d.id, d.name, d.driver_code, s.id AS site_id, s.name AS site_name, s.cluster_id
    FROM drivers d JOIN assignments a ON a.driver_id=d.id AND a.active JOIN sites s ON s.id=a.site_id
    WHERE d.phone IS NULL AND NOT d.blacklisted`);
  let created = 0;
  for (const r of rows) {
    let who = await prisma.user.findMany({ where: { role: "SUPERVISOR", siteId: r.site_id }, select: { id: true } });
    let prefix = "";
    if (!who.length && r.cluster_id) { who = await prisma.user.findMany({ where: { role: "SENIOR_MANAGER", clusterId: r.cluster_id }, select: { id: true } }); prefix = `[No supervisor at ${r.site_name}] `; }
    if (!who.length) { who = await prisma.user.findMany({ where: { role: "DGM" }, select: { id: true } }); prefix = `[No supervisor or Senior Manager for ${r.site_name}] `; }
    for (const w of who)
      created += await notify(w.id, "INCOMPLETE_PROFILE", `${prefix}Profile of ${r.name} (${r.driver_code}) is incomplete: no contact number on record. Please get the number and enter it on the driver's page.`, r.id, `phone:${r.id}:${w.id}`);
  }
  return created;
}

/**
 * Runs the expiry and incomplete-profile checks at most once per `minMs` (default 10 minutes) per server process, so
 * normal page navigation is not slowed down by them. Both checks are idempotent. Phase 6 replaces this with a scheduler.
 * Returns how many alerts were created (0 when skipped).
 */
export async function runScheduledChecks(minMs = 10 * 60 * 1000): Promise<number> {
  const g = globalThis as unknown as { __lastChecks?: number };
  if (Date.now() - (g.__lastChecks ?? 0) < minMs) return 0;
  g.__lastChecks = Date.now();
  try {
    const escalated = await runConcernEscalation(); // first, so the VP email it queues is sent in the flush below
    await flushOutbox().catch(() => undefined); // also retries emails that could not be sent earlier
    return escalated + (await runExpiryCheck()) + (await runProfileCheck());
  }
  catch (e) { g.__lastChecks = 0; throw e; } // a failed run must not delay the next attempt
}

export const myNotifications = (u: User) =>
  prisma.$queryRaw<{ id: number; user_id: number; kind: string; message: string; driver_id: number | null; read: boolean; created_at: Date }[]>(Prisma.sql`
    SELECT id, user_id, kind::text AS kind, message, driver_id, "read", created_at FROM notifications
    WHERE user_id=${u.id} ORDER BY "read" ASC, id DESC LIMIT 100`);
export const unreadCount = (u: User) => prisma.notification.count({ where: { userId: u.id, read: false } });

/** Opening a notification marks it read (own notifications only) and returns the driver it is about, if any. */
export async function openNotification(u: User, id: number): Promise<number | null> {
  if (!Number.isInteger(id)) return null;
  const n = await prisma.notification.findFirst({ where: { id, userId: u.id }, select: { driverId: true } });
  if (!n) return null;
  await prisma.notification.update({ where: { id }, data: { read: true } });
  return n.driverId;
}
export const markAllRead = (u: User) => prisma.notification.updateMany({ where: { userId: u.id }, data: { read: true } });

// ---------- dashboards ----------
export async function overview(u: User) {
  const sites = await scopeSiteIds(u);
  const everyone = await driverQuery(Prisma.sql`ORDER BY d.driver_code`);
  const all = everyone.filter((d) => d.site_id != null && sites.includes(d.site_id));
  const blacklistedPool = everyone.filter((d) => d.blacklisted);
  const siteList = (await prisma.$queryRaw<{ id: number; name: string; cluster: string; unit: string; units_all: string[] }[]>(Prisma.sql`
    SELECT s.id, s.name, COALESCE(c.name, 'No cluster yet') AS cluster,
      COALESCE((SELECT string_agg(un.name, ', ' ORDER BY un.name) FROM units un WHERE un.site_id=s.id), '—') AS unit,
      COALESCE((SELECT array_agg(un.name ORDER BY un.name) FROM units un WHERE un.site_id=s.id), '{}') AS units_all
    FROM sites s LEFT JOIN clusters c ON c.id=s.cluster_id ORDER BY s.id`)).filter((s) => sites.includes(s.id));
  const openBySite = new Map((await prisma.concern.groupBy({ by: ["siteId"], where: { status: "OPEN" }, _count: { _all: true } })).map((g) => [g.siteId, g._count._all]));
  const siteRows = siteList.map((s) => {
    const ds = all.filter((d) => d.site_id === s.id);
    const c = { VALID: 0, EXPIRING: 0, EXPIRED: 0, PENDING: 0 };
    ds.forEach((d) => c[licenseStatus({ expiry: d.lic_expiry, verified: d.lic_verified })]++);
    const unverified = ds.filter((d) => !d.lic_verified).length;
    // blacklisted drivers are inactive, so count them against the site they were last at
    const blCount = blacklistedPool.filter((d) => d.resp_site_id === s.id).length;
    const open = openBySite.get(s.id) ?? 0;
    return { ...s, site_id: s.id, total: ds.length, ...c, UNVERIFIED: unverified, blacklisted: blCount, open_concerns: open, mix: { ...c, total: ds.length } };
  });
  const tot = siteRows.reduce((a, s) => ({ total: a.total + s.total, VALID: a.VALID + s.VALID, EXPIRING: a.EXPIRING + s.EXPIRING, EXPIRED: a.EXPIRED + s.EXPIRED, PENDING: a.PENDING + s.PENDING, UNVERIFIED: a.UNVERIFIED + s.UNVERIFIED }),
    { total: 0, VALID: 0, EXPIRING: 0, EXPIRED: 0, PENDING: 0, UNVERIFIED: 0 });
  const blacklistedAll = blacklistedPool.filter((d) => d.resp_site_id != null && sites.includes(d.resp_site_id));
  const actionNeeded = all
    .map((d) => ({ d, st: licenseStatus({ expiry: d.lic_expiry, verified: d.lic_verified }) }))
    .filter((x) => x.st !== "VALID" || !x.d.lic_verified) // expired/expiring, or still waiting for verification
    .sort((a, b) => (daysLeft(a.d.lic_expiry) ?? 9999) - (daysLeft(b.d.lic_expiry) ?? 9999));
  return { siteRows, tot, blacklisted: blacklistedAll, actionNeeded };
}

// ---------- admin ----------
export async function adminData() {
  const [clusters, sites, users] = await Promise.all([
    prisma.$queryRaw<{ id: number; name: string; manager: string | null }[]>(Prisma.sql`
      SELECT c.id, c.name, (SELECT name FROM users WHERE role='SENIOR_MANAGER' AND cluster_id=c.id ORDER BY id LIMIT 1) AS manager FROM clusters c ORDER BY c.id`),
    prisma.$queryRaw<{ id: number; name: string; cluster_id: number; cluster_name: string; supervisor: string | null }[]>(Prisma.sql`
      SELECT s.id, s.name, s.cluster_id, COALESCE(c.name, 'No cluster yet') AS cluster_name, (SELECT name FROM users WHERE role='SUPERVISOR' AND site_id=s.id ORDER BY id LIMIT 1) AS supervisor
      FROM sites s LEFT JOIN clusters c ON c.id=s.cluster_id ORDER BY s.id`),
    prisma.$queryRaw<(User & { site_name: string | null; cluster_name: string | null })[]>(Prisma.sql`
      SELECT u.id, u.name, u.role::text AS role, u.site_id, u.cluster_id, u.dashboard_access::int AS dashboard_access, s.name AS site_name, c.name AS cluster_name
      FROM users u LEFT JOIN sites s ON s.id=u.site_id LEFT JOIN clusters c ON c.id=u.cluster_id ORDER BY u.id`),
  ]);
  return { clusters, sites, users };
}

export async function moveSite(u: User, siteId: number, clusterId: number) {
  if (!isAdmin(u)) deny("Only the Admin can change cluster mapping.");
  if (!Number.isInteger(siteId) || !Number.isInteger(clusterId)) deny("Choose a site and a cluster.");
  await prisma.$transaction(async (tx) => {
    await tx.site.update({ where: { id: siteId }, data: { clusterId } });
    await audit(u.id, "SITE_CLUSTER_CHANGED", null, `Site ${siteId} -> cluster ${clusterId}`, tx);
  });
}
export async function setDashboardAccess(u: User, userId: number, on: boolean) {
  if (!isAdmin(u)) deny("Only the Admin can change dashboard access.");
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { dashboardAccess: on } });
    await audit(u.id, "DASHBOARD_ACCESS", null, `User ${userId} -> ${on ? "granted" : "revoked"}`, tx);
  });
}

export type AuditRow = { id: number; at: Date; user_id: number | null; action: string; driver_id: number | null; detail: string | null; user_name: string | null; driver_name: string | null };
// Every action is written to `audit`, with no exception: the Super Admin's own actions are logged like anyone else's, so the
// company always has a complete record. What differs is who may READ the Super Admin's rows: the Admin's audit trail hides them
// (the Operations Head's oversight is not itself overseen by the Admin); the Super Admin's own view shows everything, unfiltered.
export async function auditLog(u: User): Promise<AuditRow[]> {
  if (!isAdmin(u)) deny("The audit trail is available to the Admin only.");
  const hideSuperAdmin = !isSuperAdmin(u) ? Prisma.sql`WHERE u.role IS DISTINCT FROM 'SUPER_ADMIN'` : Prisma.empty;
  return prisma.$queryRaw<AuditRow[]>(Prisma.sql`SELECT a.id, a.at, a.user_id, a.action, a.driver_id, a.detail, u.name AS user_name, d.name AS driver_name
    FROM audit a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN drivers d ON d.id=a.driver_id ${hideSuperAdmin} ORDER BY a.id DESC LIMIT 200`);
}

// ---------- filterable table rows (plain, serialisable objects for the client DataTable) ----------
const bucket = (days: number | null) =>
  days == null ? "No expiry date" : days < 0 ? "Already expired" : days <= 30 ? "Within 30 days" : days <= 60 ? "31-60 days" : days <= 180 ? "61-180 days" : "Over 180 days";
export const EXPIRY_BUCKETS = ["Already expired", "Within 30 days", "31-60 days", "61-180 days", "Over 180 days", "No expiry date"];

export function driverRows(u: User, ds: DriverRow[]) {
  return ds.map((d) => {
    const st = licenseStatus({ expiry: d.lic_expiry, verified: d.lic_verified });
    const days = daysLeft(d.lic_expiry);
    return {
      id: d.id, code: d.driver_code, name: d.name, phone: d.phone ?? "",
      site: d.last_site_name ?? "—", unit: d.unit ?? "—", site_id: d.resp_site_id,
      // a supervisor sees every site's drivers but opens only their own site's page
      site_link: d.resp_site_id != null && d.resp_cluster_id != null && canViewSite(u, { id: d.resp_site_id, cluster_id: d.resp_cluster_id }), active: d.site_id ? "Active" : "Inactive", cluster: d.cluster_name ?? "—",
      license_status: LICENSE_LABEL[st], expiry: d.lic_expiry ?? "—", expiry_raw: d.lic_expiry, verified: d.lic_verified ?? 0,
      days: days ?? 99999, expiry_window: bucket(days), verification: d.lic_verified ? "Verified" : "Unverified",
      lic_no: d.lic_number ?? "—",
      blacklist: d.blacklisted ? "Blacklisted" : "Not blacklisted", blacklisted_n: d.blacklisted,
      eligibility: d.blacklisted ? "Not eligible" : "Eligible",
    };
  });
}
export type DriverTableRow = ReturnType<typeof driverRows>[number];

/** Every driver whose current (or, if inactive, last) site is one of the given sites. */
export async function driversInSites(siteIds: number[]): Promise<DriverRow[]> {
  return (await driverQuery(Prisma.sql`ORDER BY d.driver_code`)).filter((d) => d.resp_site_id != null && siteIds.includes(d.resp_site_id));
}

// ---------- site drill-down ----------
export async function getSite(id: number) {
  if (!Number.isInteger(id)) return undefined;
  const r = await prisma.$queryRaw<{ id: number; name: string; cluster_id: number; cluster_name: string; supervisor: string | null; manager: string | null }[]>(Prisma.sql`
    SELECT s.id, s.name, s.cluster_id, COALESCE(c.name, 'No cluster yet') AS cluster_name,
      (SELECT name FROM users WHERE role='SUPERVISOR' AND site_id=s.id ORDER BY id LIMIT 1) AS supervisor,
      (SELECT name FROM users WHERE role='SENIOR_MANAGER' AND cluster_id=s.cluster_id ORDER BY id LIMIT 1) AS manager
    FROM sites s LEFT JOIN clusters c ON c.id=s.cluster_id WHERE s.id=${id}`);
  return r[0];
}
export const canViewSite = (u: User, site: { id: number; cluster_id: number }) =>
  isTop(u) || (u.role === "SENIOR_MANAGER" && site.cluster_id === u.cluster_id) || (u.role === "SUPERVISOR" && site.id === u.site_id);

export const siteMovements = (siteId: number) =>
  prisma.$queryRaw<{ id: number; driver_id: number; driver_name: string; active: boolean; from_date: string; to_date: string | null }[]>(Prisma.sql`
    SELECT a.id, a.driver_id, a.active, to_char(a.from_date,'YYYY-MM-DD') AS from_date, to_char(a.to_date,'YYYY-MM-DD') AS to_date, d.name AS driver_name
    FROM assignments a JOIN drivers d ON d.id=a.driver_id WHERE a.site_id=${siteId} ORDER BY a.id DESC LIMIT 12`);

export { licenseStatus, LICENSE_LABEL, WARNING_DAYS };

// ---------- access requests ----------
// A signed-in person with a verified email who is not (yet) one of our users can ask the Admin for access.
// The Admin approves (linking to an existing person or creating a new user) or rejects.
export const ACCESS_ROLES = ["DGM", "SENIOR_MANAGER", "SUPERVISOR"] as const;
export type AccessRole = (typeof ACCESS_ROLES)[number];
const ACCESS_PENDING_MSG = "You already have a request waiting for approval.";

export type AccessRequestRow = {
  id: number; email: string; full_name: string; phone: string; requested_role: string; status: string;
  note: string | null; created_at: Date; decided_at: Date | null; decided_by_name: string | null; result_user_name: string | null;
};

export async function submitAccessRequest(clerkId: string, email: string, f: { name: string; phone: string; role: string }) {
  const mail = normalizeEmail(email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) deny("Your account has no verified email address.");
  const name = f.name.replace(/\s+/g, " ").trim().toUpperCase();
  if (name.length < 3 || name.length > 100) deny("Enter your full name.");
  const phone = normalizePhone(f.phone);
  if (!isValidPhone(phone)) deny(PHONE_MSG);
  if (!(ACCESS_ROLES as readonly string[]).includes(f.role)) deny("Choose the role you are asking for.");
  if (await prisma.user.findUnique({ where: { email: mail }, select: { id: true } })) deny("This email already has access. Please sign in again.");
  try {
    return await prisma.$transaction(async (tx) => {
      const waiting = await tx.accessRequest.findFirst({ where: { status: "PENDING", OR: [{ clerkId }, { email: mail }] } });
      if (waiting) deny(ACCESS_PENDING_MSG);
      const r = await tx.accessRequest.create({ data: { clerkId, email: mail, fullName: name, phone, requestedRole: f.role as AccessRole } });
      await audit(null, "ACCESS_REQUESTED", null, `Access requested by ${name} (${mail}) as ${f.role}`, tx);
      return r.id;
    });
  } catch (e: any) {
    if (e?.code === "P2002") deny(ACCESS_PENDING_MSG); // two clicks at once: the unique index let only one through
    throw e;
  }
}

/** The person's latest request, so the "not authorised" page can say "pending" or "rejected". */
export const myLatestAccessRequest = (clerkId: string) =>
  prisma.accessRequest.findFirst({ where: { clerkId }, orderBy: { id: "desc" } });

export async function pendingAccessCount(u: User): Promise<number> {
  return isAdmin(u) ? prisma.accessRequest.count({ where: { status: "PENDING" } }) : 0;
}

export async function listAccessRequests(u: User): Promise<AccessRequestRow[]> {
  if (!isAdmin(u)) deny("Only the Admin can see access requests.");
  return prisma.$queryRaw<AccessRequestRow[]>(Prisma.sql`
    SELECT r.id, r.email, r.full_name, r.phone, r.requested_role::text AS requested_role, r.status::text AS status, r.note, r.created_at, r.decided_at,
           d.name AS decided_by_name, ru.name AS result_user_name
    FROM access_requests r LEFT JOIN users d ON d.id=r.decided_by LEFT JOIN users ru ON ru.id=r.result_user_id
    ORDER BY (r.status='PENDING') DESC, r.id DESC LIMIT 60`);
}

/** Existing people with no login linked yet (the imported supervisors, mostly): an approval can attach the login to them. */
export async function unlinkedUsers(u: User) {
  if (!isAdmin(u)) deny("Only the Admin can see this.");
  return prisma.$queryRaw<{ id: number; name: string; role: string; phone: string | null; site_name: string | null; cluster_name: string | null }[]>(Prisma.sql`
    SELECT u.id, u.name, u.role::text AS role, u.phone, s.name AS site_name, c.name AS cluster_name
    FROM users u LEFT JOIN sites s ON s.id=u.site_id LEFT JOIN clusters c ON c.id=u.cluster_id
    WHERE u.external_auth_id IS NULL AND u.role NOT IN ('ADMIN','SUPER_ADMIN') ORDER BY u.name`);
}

/**
 * Approve: either attach the login to an EXISTING person (keeps their site, history and role), or create a NEW user.
 * One transaction; the request row is locked so two Admins cannot decide it twice.
 */
export async function approveAccessRequest(u: User, requestId: number, o: { linkUserId?: number; role?: string; siteId?: number; clusterId?: number }) {
  if (!isAdmin(u)) deny("Only the Admin can approve access.");
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ status: string }[]>(Prisma.sql`SELECT status::text FROM access_requests WHERE id=${requestId} FOR UPDATE`);
      const row = locked[0] ?? deny("Request not found.");
      if (row.status !== "PENDING") deny("This request has already been decided.");
      const req = await tx.accessRequest.findUniqueOrThrow({ where: { id: requestId } });

      let userId: number, label: string;
      if (o.linkUserId) {
        const t = (await tx.user.findUnique({ where: { id: o.linkUserId } })) ?? deny("That person no longer exists.");
        if (t.role === "ADMIN" || t.role === "SUPER_ADMIN") deny("An Admin account cannot be linked from a request.");
        if (t.externalAuthId) deny(`${t.name} already has a login linked.`);
        if (t.email && t.email !== req.email) deny(`${t.name} already has a different email on record (${t.email}).`);
        await tx.user.update({ where: { id: t.id }, data: { email: req.email, externalAuthId: req.clerkId, ...(t.phone ? {} : { phone: req.phone }) } });
        userId = t.id; label = `linked to existing ${t.role} ${t.name}`;
      } else {
        const role = o.role ?? req.requestedRole;
        if (!(ACCESS_ROLES as readonly string[]).includes(role)) deny("Choose DGM, Senior Manager or Supervisor.");
        if (role === "SUPERVISOR" && !o.siteId) deny("Choose the site this supervisor is responsible for.");
        if (role === "SENIOR_MANAGER" && !o.clusterId) deny("Choose the cluster this Senior Manager is responsible for.");
        const nu = await tx.user.create({ data: {
          name: req.fullName, role: role as AccessRole, email: req.email, phone: req.phone, externalAuthId: req.clerkId,
          ...(role === "SUPERVISOR" ? { siteId: o.siteId } : {}), ...(role === "SENIOR_MANAGER" ? { clusterId: o.clusterId } : {}),
        } });
        userId = nu.id; label = `created as ${role}`;
      }
      await tx.accessRequest.update({ where: { id: requestId }, data: { status: "APPROVED", decidedAt: new Date(), decidedBy: u.id, resultUserId: userId } });
      await audit(u.id, "ACCESS_GRANTED", null, `Access granted to ${req.fullName} (${req.email}): ${label}`, tx);
      return userId;
    });
  } catch (e: any) {
    if (e?.code === "P2002") deny("That email, phone number or login already belongs to another user.");
    throw e;
  }
}

export async function rejectAccessRequest(u: User, requestId: number, note: string) {
  if (!isAdmin(u)) deny("Only the Admin can reject access.");
  const r = await prisma.accessRequest.updateMany({ where: { id: requestId, status: "PENDING" }, data: { status: "REJECTED", decidedAt: new Date(), decidedBy: u.id, note: note.trim() || null } });
  if (r.count !== 1) deny("This request has already been decided.");
  await audit(u.id, "ACCESS_REJECTED", null, `Access request ${requestId} rejected${note.trim() ? `: ${note.trim()}` : ""}`);
}
