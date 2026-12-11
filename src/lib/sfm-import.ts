// The Admin uploads the standard "SFM EMPLOYEE DETAILS" workbook (sheet "Wage Register") exactly as it comes: all columns, every row.
// This is the ETL:
//   Extract   read the sheet and find the columns by their header names (the order and the extra columns do not matter)
//   Transform clean every value (names, phone, dates, license), decide what each row is (designation), which site it belongs to
//             (the site mapping table in the database), which unit it is, and whether the person already exists
//   Load      one transaction: units, new drivers, updates to existing drivers, new supervisors, audit entries. All or nothing.
// "Check file" shows the plan and writes nothing; "Import" re-reads the same file and writes it. Rows that cannot be imported are
// listed with the reason; they never stop the rest of the sheet. Nothing about sites, Driver ID prefixes or units is hard-coded:
// it all comes from the database (sites.code, site_mappings, units).
import ExcelJS from "exceljs";
import { Prisma, prisma, type Db } from "./prisma";
import { Denied, audit, notify, runProfileCheck } from "./service";
import { isAdmin } from "./roles";
import { isValidPhone, licenseNoError, normalizePhone } from "./status";
import { STAFF_HEADERS, STAFF_SHEET } from "./staff-import";
import type { User } from "./auth";

export const SFM_SHEET = "Wage Register";
const MAX_BYTES = 10 * 1024 * 1024;
const WANTED = ["customer name", "unit name", "employee name", "designation", "birth date", "mobile no", "driver license", "expiry date"] as const;
// What a row is is decided by its Designation (a business rule, not data).
const DRIVER_DESIGNATIONS = new Set(["DRIVER", "DRIVER 2", "DRIVER 3"]);
const SUPERVISOR_DESIGNATIONS = new Set(["SUPERVISOR", "SR.SUPERVISOR", "SUPERVISOR 1", "SUPERVISOR 2", "SUPERVISOR 3", "SUPERVISOR 5", "SUPERVISER"]);
const SENIOR_MANAGER_DESIGNATIONS = new Set(["SR.MANAGER"]);

const squash = (v: unknown) => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim();
const up = (v: unknown) => squash(v).toUpperCase();
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dateOnly = (s: string) => new Date(s + "T00:00:00.000Z");
const cellText = (v: unknown): string => v == null ? "" : v instanceof Date ? iso(v) : typeof v === "object" ? String((v as any).result ?? (v as any).text ?? "") : String(v);
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** An Excel date, "16/Oct/1983", "10-Nov-29" or "21-03-2026" -> "YYYY-MM-DD" (or null). A two-digit year is read as 20yy up to 69, else 19yy. */
export function toIsoDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) return iso(v);
  const s = squash(v);
  let m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3})[A-Za-z]*[-/. ](\d{4}|\d{2})$/);
  let d: number, mo: number, y: number;
  if (m) { d = +m[1]; mo = MONTHS[m[2].toLowerCase()] ?? 0; y = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  if (m[3].length === 2) y += y <= 69 ? 2000 : 1900;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return mo >= 1 && dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? iso(dt) : null;
}
const yearsBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / (365.25 * 86400000);

// ---------------------------------------------------------------- what the screen shows
export type Issue = { row: number; name: string; site?: string; why: string };
export type DriverView = { row: number; name: string; site: string; unit: string | null; code: string; action: "create" | "update" | "unchanged"; changes: string[] };
export type SupervisorView = { row: number; name: string; site: string; action: "create" | "exists"; note?: string };
export type SfmView = {
  fileError?: string; sheet?: string; rowsRead: number;
  drivers: DriverView[]; supervisors: SupervisorView[];
  skipped: Issue[]; flags: Issue[];
  newSites: { name: string; code: string; units: string[]; drivers: number; supervisors: number; manager: { id: number; name: string } | null }[];   // manager: the Senior Manager the sheet names (null = the Admin must pick one)
  managers: { id: number; name: string; cluster: string }[];   // Senior Managers the Admin can pick from   // sites the sheet would create (needs the Admin's confirmation)
  ignored: { designation: string; count: number }[];
  newUnits: { site: string; unit: string }[];
  imported?: { driversCreated: number; driversUpdated: number; supervisorsCreated: number; unitsCreated: number; sitesCreated: number; alerts: number; batch: string };
};
const empty = (fileError: string): SfmView => ({ fileError, rowsRead: 0, drivers: [], supervisors: [], skipped: [], flags: [], newSites: [], managers: [], ignored: [], newUnits: [] });

// ---------------------------------------------------------------- reading the workbook
async function load(buf: Buffer): Promise<{ wb: ExcelJS.Workbook } | { error: string }> {
  if (buf.length === 0) return { error: "The file is empty." };
  if (buf.length > MAX_BYTES) return { error: "The file is larger than 10 MB." };
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) return { error: "This is not an Excel .xlsx file." }; // an .xlsx is a zip: starts with "PK"
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as any); } catch { return { error: "The file could not be read as an Excel .xlsx workbook." }; }
  return { wb };
}

/** The sheet that holds the SFM columns (the "Wage Register" sheet first), its header row, and each wanted column's number. */
function findSfm(wb: ExcelJS.Workbook) {
  const sheets = [wb.getWorksheet(SFM_SHEET), ...wb.worksheets].filter((x): x is ExcelJS.Worksheet => !!x);
  for (const ws of sheets) {
    for (let n = 1; n <= Math.min(ws.rowCount, 25); n++) {
      const lower = (ws.getRow(n).values as unknown[]).map((c) => squash(cellText(c)).toLowerCase());
      if (WANTED.every((w) => lower.includes(w))) return { ws, headerRow: n, col: Object.fromEntries(WANTED.map((w) => [w, lower.indexOf(w)])) as Record<(typeof WANTED)[number], number> };
    }
  }
  return null;
}

/** Which kind of sheet was uploaded: the raw SFM employee workbook, or the Admin's staff template (names and emails). */
export async function detectSheet(buf: Buffer): Promise<{ layout: "sfm" | "staff" } | { fileError: string }> {
  const r = await load(buf);
  if ("error" in r) return { fileError: r.error };
  if (findSfm(r.wb)) return { layout: "sfm" };
  const ws = r.wb.getWorksheet(STAFF_SHEET) ?? r.wb.worksheets[0];
  const head = ws ? (ws.getRow(1).values as unknown[]).map((c) => squash(cellText(c)).toLowerCase()) : [];
  if (STAFF_HEADERS.every((h) => head.includes(h.toLowerCase()))) return { layout: "staff" };
  return { fileError: `This sheet is not recognised. Upload the SFM employee workbook (it needs the columns ${WANTED.map((w) => w.replace(/\b\w/g, (c) => c.toUpperCase())).join(", ")}) or the staff template.` };
}

// ---------------------------------------------------------------- the plan
type Parsed = { row: number; name: string; siteId: number; site: string; unit: string | null; designation: string; phone: string | null; birth: string | null; license: string | null; expiry: string | null; notes: string[] };
type DriverWork = { p: Parsed; kind: "create" | "update" | "unchanged"; code: string; existingId?: number; fill: { birth?: string; oldBirth?: string; phone?: string; oldPhone?: string | null; license?: { number: string; expiry: string }; unitName?: string | null; oldUnit?: string | null }; changes: string[] };
// A site the sheet introduces gets a temporary negative id until the import creates it.
type NewSite = { tmpId: number; name: string; code: string; customer: string; managerId: number | null };
type Work = { drivers: DriverWork[]; supNew: Parsed[]; supPhoneFix: { userId: number; phone: string; name: string }[]; newUnits: { siteId: number; name: string }[]; newSites: NewSite[]; managerCluster: Map<number, number>; counts: { read: number } };

/** A Driver ID prefix from a site name: initials of the words (or the first letters of a single word), made unique. */
function makeCode(name: string, taken: Set<string>): string {
  const words = name.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  let base = (words.length > 1 ? words.map((w) => w[0]).join("") : words[0] ?? "SITE").toUpperCase().slice(0, 4);
  if (base.length < 3) base = (words.join("").toUpperCase() + "XXX").slice(0, 3);
  let code = base;
  for (let i = 2; taken.has(code); i++) code = `${base}${i}`;
  return code;
}

async function plan(buf: Buffer): Promise<{ view: SfmView; work?: Work }> {
  const loaded = await load(buf);
  if ("error" in loaded) return { view: empty(loaded.error) };
  const found = findSfm(loaded.wb);
  if (!found) return { view: empty("The SFM columns were not found. The header row must contain: " + WANTED.join(", ") + ".") };
  const { ws, headerRow, col } = found;

  const [sites, mappings, units, dbDrivers, users, clusters] = await Promise.all([
    prisma.site.findMany(), prisma.siteMapping.findMany(), prisma.unit.findMany(),
    prisma.driver.findMany({ include: { license: true, assignments: { orderBy: { id: "desc" }, take: 1 } } }),
    prisma.user.findMany(), prisma.cluster.findMany(),
  ]);
  const siteById = new Map<number, { id: number; name: string; code: string | null }>(sites.map((s) => [s.id, s]));
  const mapBy = new Map(mappings.map((m) => [`${m.customer}|${m.unit ?? ""}`, m.siteId]));
  const siteByName = new Map(sites.map((s) => [up(s.name), s]));
  const takenCodes = new Set(sites.map((s) => s.code).filter(Boolean) as string[]);
  const planned = new Map<string, NewSite>();   // customer -> the site this sheet would create for it
  let tmp = 0;
  // 1) a saved mapping, 2) a site already named like the customer, 3) a NEW site named after the customer (only after the Admin confirms)
  const siteFor = (customer: string, unit: string) => {
    const id = mapBy.get(`${customer}|${unit}`) ?? mapBy.get(`${customer}|`);
    if (id) return siteById.get(id);
    if (!customer) return undefined;
    const named = siteByName.get(customer);
    if (named) return named;
    let ns = planned.get(customer);
    if (!ns) {
      ns = { tmpId: --tmp, name: customer, code: makeCode(customer, takenCodes), customer, managerId: null };
      takenCodes.add(ns.code); planned.set(customer, ns);
      siteById.set(ns.tmpId, { id: ns.tmpId, name: ns.name, code: ns.code });
    }
    return siteById.get(ns.tmpId);
  };

  const skipped: Issue[] = [], flags: Issue[] = [];
  const ignored = new Map<string, number>();
  const drivers: Parsed[] = [], supervisors: Parsed[] = [];
  let read = 0, smRows = 0;
  const smByCustomer = new Map<string, Set<string>>();   // Sr.Manager names the sheet lists per customer
  const today = iso(new Date());

  ws.eachRow((r, n) => {
    if (n <= headerRow) return;
    const v = (k: (typeof WANTED)[number]) => (r.values as unknown[])[col[k]];
    const name = up(cellText(v("employee name")));
    const customer = up(cellText(v("customer name"))), unitRaw = up(cellText(v("unit name")));
    const designation = up(cellText(v("designation")));
    if (!name && !designation) return; // blank line
    read++;

    const kind = DRIVER_DESIGNATIONS.has(designation) ? "driver" : SUPERVISOR_DESIGNATIONS.has(designation) ? "supervisor" : SENIOR_MANAGER_DESIGNATIONS.has(designation) ? "sm" : null;
    if (!kind) { const k = designation || "(blank)"; ignored.set(k, (ignored.get(k) ?? 0) + 1); return; }
    if (kind === "sm") { smRows++; if (name) smByCustomer.set(customer, (smByCustomer.get(customer) ?? new Set()).add(name)); return; }
    if (!name) { skipped.push({ row: n, name: "(blank)", why: "Employee Name is empty." }); return; }
    const site = siteFor(customer, unitRaw);
    if (!site) { skipped.push({ row: n, name, why: "Customer Name is empty, so the site cannot be decided." }); return; }

    const notes: string[] = [];
    const phoneRaw = normalizePhone(cellText(v("mobile no")));
    const phone = isValidPhone(phoneRaw) ? phoneRaw : null;
    const birth = toIsoDate(v("birth date"));
    const licRaw = squash(cellText(v("driver license")));
    let license: string | null = null, expiry: string | null = null;
    if (licRaw && !/^(NA|N\/A|NIL|-)$/i.test(licRaw)) {
      const cand = licRaw.replace(/[\s-]/g, "").toUpperCase();
      const err = licenseNoError(cand);
      const exp = toIsoDate(v("expiry date"));
      if (err) notes.push(`License "${licRaw}" is not valid: ${err} Imported WITHOUT a license.`);
      else if (!exp) notes.push(`License ${cand} has no readable expiry date ("${cellText(v("expiry date"))}"). Imported WITHOUT a license.`);
      else { license = cand; expiry = exp; }
    }
    const p: Parsed = { row: n, name, siteId: site.id, site: site.name, unit: unitRaw || null, designation, phone, birth, license, expiry, notes };
    if (kind === "supervisor") { supervisors.push(p); return; }

    if (!phone) flags.push({ row: n, name, site: site.name, why: `No usable mobile number ("${cellText(v("mobile no"))}"): imported without one; the site supervisor is alerted.` });
    if (!birth) flags.push({ row: n, name, site: site.name, why: `Birth date "${cellText(v("birth date"))}" is unreadable; imported without it.` });
    else if (yearsBetween(birth, today) < 18) flags.push({ row: n, name, site: site.name, why: `Driver is under 18 (born ${birth}).` });
    for (const x of notes) flags.push({ row: n, name, site: site.name, why: x });
    if (expiry && expiry < today) flags.push({ row: n, name, site: site.name, why: `License expired on ${expiry}.` });
    drivers.push(p);
  });
  if (read === 0) return { view: { ...empty("The sheet has no employee rows below the header."), sheet: ws.name } };

  // ---- duplicates inside the sheet: keep the first, skip the rest
  const seen = new Map<string, Parsed>(); const uniq: Parsed[] = [];
  for (const p of drivers) {
    const keys = [p.license ? "L:" + p.license : "", p.birth ? `N:${p.name}|${p.birth}` : `N:${p.name}|${p.siteId}`].filter(Boolean);
    const first = keys.map((k) => seen.get(k)).find(Boolean);
    if (first) { skipped.push({ row: p.row, name: p.name, site: p.site, why: `Same person as row ${first.row}; not imported twice.` }); continue; }
    keys.forEach((k) => seen.set(k, p)); uniq.push(p);
  }
  const phoneRows = new Map<string, Parsed[]>();
  uniq.filter((p) => p.phone).forEach((p) => phoneRows.set(p.phone!, [...(phoneRows.get(p.phone!) ?? []), p]));
  for (const g of phoneRows.values()) if (g.length > 1) for (const p of g) flags.push({ row: p.row, name: p.name, site: p.site, why: `Shares mobile ${p.phone} with row(s) ${g.filter((x) => x !== p).map((x) => x.row).join(", ")}.` });

  // ---- compare with the database
  const unitName = new Map(units.map((x) => [x.id, x.name]));
  const unitKey = (siteId: number, name: string) => `${siteId}|${name}`;
  const knownUnits = new Set(units.map((x) => unitKey(x.siteId, x.name)));
  const placeOf = (d: (typeof dbDrivers)[number]) => d.assignments[0]?.siteId ?? null; // the current site, or the last one when inactive
  const byLicense = new Map(dbDrivers.filter((d) => d.license).map((d) => [d.license!.number, d]));
  const byNameSite = new Map(dbDrivers.map((d) => [`${up(d.name)}|${placeOf(d) ?? ""}`, d]));
  const byName = new Map<string, typeof dbDrivers>(); dbDrivers.forEach((d) => byName.set(up(d.name), [...(byName.get(up(d.name)) ?? []), d]));
  const siteName = (id: number | null) => (id ? siteById.get(id)?.name ?? "another site" : "no site");

  const work: DriverWork[] = [];
  for (const p of uniq) {
    const byLic = p.license ? byLicense.get(p.license) : undefined;
    const ex = byLic ?? byNameSite.get(`${p.name}|${p.siteId}`);
    if (byLic && placeOf(byLic) && placeOf(byLic) !== p.siteId) {
      skipped.push({ row: p.row, name: p.name, site: p.site, why: `License ${p.license} already belongs to ${byLic.name} (${byLic.driverCode}) at ${siteName(placeOf(byLic))}; not touched. Transfer them through the app if needed.` });
      continue;
    }
    if (!ex) {
      // duplicates are decided by the exact employee name only (never father name, mobile or fuzzy matching)
      const other = byName.get(p.name)?.find((d) => placeOf(d) && placeOf(d) !== p.siteId);
      if (other) { skipped.push({ row: p.row, name: p.name, site: p.site, why: `A driver with this exact name already exists at ${siteName(placeOf(other))} (${other.driverCode}); not imported. Confirm whether this is the same person.` }); continue; }
      if (!siteById.get(p.siteId)!.code) { skipped.push({ row: p.row, name: p.name, site: p.site, why: `${p.site} has no Driver ID prefix set, so a new Driver ID cannot be made.` }); continue; }
      const sharedMobile = p.phone ? dbDrivers.find((d) => placeOf(d) === p.siteId && d.phone === p.phone) : undefined;
      if (sharedMobile) flags.push({ row: p.row, name: p.name, site: p.site, why: `New driver shares mobile ${p.phone} with ${sharedMobile.name} (${sharedMobile.driverCode}).` });
      work.push({ p, kind: "create", code: "", fill: {}, changes: [] });
      continue;
    }

    // an existing driver: the sheet is the standard file, so its mobile, birth date and unit replace the database values
    // (the old values go to the audit trail); a license is only filled in when there is none
    const fill: DriverWork["fill"] = {}; const changes: string[] = [];
    if (p.birth && (!ex.birthDate || iso(ex.birthDate) !== p.birth)) { fill.birth = p.birth; if (ex.birthDate) fill.oldBirth = iso(ex.birthDate); changes.push(ex.birthDate ? `birth date ${iso(ex.birthDate)} → ${p.birth}` : `birth date ${p.birth}`); }
    if (p.phone && ex.phone !== p.phone) { fill.phone = p.phone; fill.oldPhone = ex.phone; changes.push(ex.phone ? `mobile ${ex.phone} → ${p.phone}` : `mobile ${p.phone}`); }
    if (!ex.license && p.license) { fill.license = { number: p.license, expiry: p.expiry! }; changes.push(`license ${p.license} (unverified)`); }
    else if (ex.license && p.license && ex.license.number !== p.license) flags.push({ row: p.row, name: p.name, site: p.site, why: `${ex.driverCode}: license differs, database ${ex.license.number} vs sheet ${p.license} (kept database).` });
    else if (ex.license && p.license && iso(ex.license.expiry) !== p.expiry) flags.push({ row: p.row, name: p.name, site: p.site, why: `${ex.driverCode}: license expiry differs, database ${iso(ex.license.expiry)} vs sheet ${p.expiry} (kept database).` });
    const currentUnit = ex.unitId ? unitName.get(ex.unitId) ?? null : null;
    if (p.unit && currentUnit !== p.unit) { fill.unitName = p.unit; fill.oldUnit = currentUnit; changes.push(currentUnit ? `unit ${currentUnit} → ${p.unit}` : `unit ${p.unit}`); }
    if (!ex.assignments[0]?.active && !ex.blacklisted) flags.push({ row: p.row, name: p.name, site: p.site, why: `${ex.driverCode} is inactive in the system; their details are updated but they are not made active again.` });
    work.push({ p, kind: changes.length ? "update" : "unchanged", code: ex.driverCode, existingId: ex.id, fill, changes });
  }

  // ---- Driver IDs for new drivers: the site's prefix + the next free number, in sheet order
  const used = new Map<string, Set<number>>();
  for (const d of dbDrivers) { const m = d.driverCode.match(/^(.*)-(\d+)$/); if (m) { if (!used.has(m[1])) used.set(m[1], new Set()); used.get(m[1])!.add(+m[2]); } }
  for (const w of work.filter((x) => x.kind === "create")) {
    const prefix = siteById.get(w.p.siteId)!.code!;
    const set = used.get(prefix) ?? used.set(prefix, new Set()).get(prefix)!;
    const nx = Math.max(0, ...set) + 1; set.add(nx);
    w.code = `${prefix}-${String(nx).padStart(4, "0")}`;
  }

  // ---- units the sheet introduces
  const newUnits: { siteId: number; name: string }[] = [];
  for (const w of work) {
    const u = w.p.unit;
    if (u && w.kind !== "unchanged" && !knownUnits.has(unitKey(w.p.siteId, u)) && !newUnits.some((x) => x.siteId === w.p.siteId && x.name === u)) newUnits.push({ siteId: w.p.siteId, name: u });
  }
  // an unchanged driver cannot introduce a new unit (their unit already matches), so nothing else to add

  // ---- supervisors: a person once per site; an existing supervisor is never duplicated
  const supSeen = new Map<string, Parsed>(); const supNew: Parsed[] = []; const supViews: SupervisorView[] = []; const supPhoneFix: Work["supPhoneFix"] = [];
  const takenPhones = new Set(users.map((u) => u.phone).filter(Boolean) as string[]);
  for (const p of supervisors) {
    if (supSeen.has(`${p.name}|${p.siteId}`)) continue; // listed under several units of one site: still one person
    const elsewhere = [...supSeen.values()].find((x) => x.name === p.name);
    if (elsewhere) { flags.push({ row: p.row, name: p.name, site: p.site, why: `Supervisor also listed at ${elsewhere.site} (row ${elsewhere.row}); kept at the first site.` }); continue; }
    supSeen.set(`${p.name}|${p.siteId}`, p);
    const ex = users.find((u) => u.role === "SUPERVISOR" && up(u.name) === p.name);
    if (ex && ex.siteId !== p.siteId) { flags.push({ row: p.row, name: p.name, site: p.site, why: `Supervisor already exists at ${siteName(ex.siteId)}; not created again.` }); continue; }
    if (ex) {
      if (!ex.phone && p.phone && !takenPhones.has(p.phone)) { supPhoneFix.push({ userId: ex.id, phone: p.phone, name: p.name }); takenPhones.add(p.phone); }
      supViews.push({ row: p.row, name: p.name, site: p.site, action: "exists" }); continue;
    }
    supNew.push(p);
    const phone = p.phone && !takenPhones.has(p.phone) ? p.phone : null; if (phone) takenPhones.add(phone);
    p.phone = phone;
    supViews.push({ row: p.row, name: p.name, site: p.site, action: "create", note: "Has no email yet, so cannot sign in until the staff sheet adds one." });
  }
  if (smRows) flags.push({ row: 0, name: "(Sr.Manager rows)", why: `${smRows} Sr.Manager row(s) ignored here. Senior Managers and the DGM are added with the staff sheet, which carries their email.` });

  // only sites that end up with a driver or supervisor are really created (a site whose rows were all skipped is dropped)
  const usedTmp = new Set<number>([...work.map((w) => w.p.siteId), ...supNew.map((p) => p.siteId)].filter((id) => id < 0));
  const newSites = [...planned.values()].filter((x) => usedTmp.has(x.tmpId));
  // the Senior Manager of a new site: the one the sheet names (if already a user here), otherwise the Admin picks
  const sms = users.filter((x) => x.role === "SENIOR_MANAGER" && x.clusterId);
  const clusterName = new Map(clusters.map((c) => [c.id, c.name]));
  for (const ns of newSites) {
    const listed = [...(smByCustomer.get(ns.customer) ?? [])];
    ns.managerId = sms.find((x) => listed.includes(up(x.name)))?.id ?? null;
    if (listed.length && !ns.managerId) flags.push({ row: 0, name: listed.join(", "), site: ns.name, why: `Sr.Manager listed for the new site ${ns.name} is not a user here, so you must pick a Senior Manager for it. Add them with the staff sheet (it carries their email) if they are new.` });
  }

  const view: SfmView = {
    sheet: ws.name, rowsRead: read,
    drivers: work.map((w) => ({ row: w.p.row, name: w.p.name, site: w.p.site, unit: w.p.unit, code: w.code, action: w.kind, changes: w.kind === "create" ? [w.p.license ? `license ${w.p.license} (unverified)` : "no license on file"] : w.changes })),
    supervisors: supViews, skipped: skipped.sort((a, b) => a.row - b.row), flags: flags.sort((a, b) => a.row - b.row),
    newSites: newSites.map((x) => ({
      name: x.name, code: x.code,
      units: [...new Set(work.filter((w) => w.p.siteId === x.tmpId && w.p.unit).map((w) => w.p.unit!))].sort(),
      drivers: work.filter((w) => w.p.siteId === x.tmpId).length, supervisors: supNew.filter((p) => p.siteId === x.tmpId).length,
      manager: x.managerId ? { id: x.managerId, name: sms.find((m) => m.id === x.managerId)!.name } : null,
    })),
    ignored: [...ignored].map(([designation, count]) => ({ designation, count })).sort((a, b) => b.count - a.count),
    managers: sms.map((x) => ({ id: x.id, name: x.name, cluster: clusterName.get(x.clusterId!) ?? "" })),
    newUnits: newUnits.filter((x) => x.siteId > 0).map((x) => ({ site: siteName(x.siteId), unit: x.name })),   // units at sites that already exist
  };
  return { view, work: { drivers: work, supNew, supPhoneFix, newUnits, newSites, managerCluster: new Map(sms.map((x) => [x.id, x.clusterId!])), counts: { read } } };
}

/** "Check file": what would happen. Writes nothing. */
export async function planSfmSheet(buf: Buffer): Promise<SfmView> {
  return (await plan(buf)).view;
}

// ---------------------------------------------------------------- loading
export async function importSfmSheet(u: User, buf: Buffer, fileName: string, confirmed = false, managers: Record<string, number> = {}): Promise<SfmView> {
  if (!isAdmin(u)) throw new Denied("Only the Admin can upload sheets.");
  const { view, work } = await plan(buf);
  if (view.fileError || !work) return view;
  const created = work.drivers.filter((w) => w.kind === "create"), updated = work.drivers.filter((w) => w.kind === "update");
  if ((work.newSites.length || work.newUnits.length) && !confirmed) throw new Denied("This sheet creates new sites or units. Review them and confirm before importing.");
  // every new site needs a Senior Manager: the one in the sheet, or the one the Admin picked (their cluster becomes the site's cluster)
  const clusterOf = new Map<number, number>();
  for (const ns of work.newSites) {
    const mid = ns.managerId ?? managers[ns.name];
    const cl = mid ? work.managerCluster.get(mid) : undefined;
    if (!cl) throw new Denied(`Select the Senior Manager for the new site ${ns.name}.`);
    clusterOf.set(ns.tmpId, cl);
  }
  if (!created.length && !updated.length && !work.supNew.length && !work.supPhoneFix.length) return { ...view, imported: { driversCreated: 0, driversUpdated: 0, supervisorsCreated: 0, unitsCreated: 0, sitesCreated: 0, alerts: 0, batch: "" } };

  const batch = `EMP-${new Date().toISOString().slice(0, 16).replace(":", "")}-${fileName.replace(/\.xlsx$/i, "").replace(/[^A-Za-z0-9]+/g, "_").slice(0, 40)}`;
  const today = dateOnly(iso(new Date()));
  try {
    await prisma.$transaction(async (tx: Db) => {
      const realSite = new Map<number, number>();
      for (const ns of work.newSites) {
        const site = await tx.site.create({ data: { name: ns.name, code: ns.code, clusterId: clusterOf.get(ns.tmpId) } });
        realSite.set(ns.tmpId, site.id);
        await tx.siteMapping.create({ data: { customer: ns.customer, siteId: site.id } });
        await audit(u.id, "SITE_CREATED", null, `Created site ${site.name} (Driver ID prefix ${site.code}) from ${fileName}; Senior Manager ${view.managers.find((m) => m.id === (ns.managerId ?? managers[ns.name]))?.name ?? ""}; batch ${batch}`, tx);
      }
      const rs = (id: number) => (id < 0 ? realSite.get(id)! : id);
      const unitId = new Map((await tx.unit.findMany()).map((x) => [`${x.siteId}|${x.name}`, x.id]));
      for (const nu of work.newUnits) unitId.set(`${nu.siteId}|${nu.name}`, (await tx.unit.create({ data: { siteId: rs(nu.siteId), name: nu.name } })).id);
      const uid = (siteId: number, name: string | null | undefined) => (name ? unitId.get(`${siteId}|${name}`) ?? null : null);

      for (const w of work.drivers) {
        if (w.kind === "unchanged") continue;
        const p = w.p;
        if (w.kind === "create") {
          const d = await tx.driver.create({
            data: {
              driverCode: w.code, name: p.name, phone: p.phone, location: p.site, birthDate: p.birth ? dateOnly(p.birth) : null, source: "IMPORT", importBatch: batch, unitId: uid(p.siteId, p.unit),
              assignments: { create: { siteId: rs(p.siteId), active: true, fromDate: today, addedBy: u.id } },
              ...(p.license ? { license: { create: { number: p.license, expiry: dateOnly(p.expiry!), status: "PENDING" as const, addedBy: u.id } } } : {}),
            },
          });
          await audit(u.id, "DRIVER_IMPORTED", d.id, `Imported ${p.name} (${w.code}) to ${p.site}${p.unit ? `, unit ${p.unit}` : ""}${p.license ? `, license ${p.license} expiry ${p.expiry} (unverified)` : ", no license on file"}; row ${p.row} of ${fileName}; batch ${batch}`, tx);
          continue;
        }
        const id = w.existingId!, f = w.fill;
        if (f.birth || f.phone || f.unitName) await tx.driver.update({ where: { id }, data: { ...(f.birth ? { birthDate: dateOnly(f.birth) } : {}), ...(f.phone ? { phone: f.phone } : {}), ...(f.unitName ? { unitId: uid(p.siteId, f.unitName) } : {}) } });
        if (f.phone) await audit(u.id, "PHONE_REPLACED", id, `Mobile replaced from ${fileName}: ${f.oldPhone ?? "none"} -> ${f.phone}. To be verified with the site; batch ${batch}`, tx);
        if (f.birth && f.oldBirth) await audit(u.id, "BIRTHDATE_REPLACED", id, `Birth date replaced from ${fileName}: ${f.oldBirth} -> ${f.birth}; batch ${batch}`, tx);
        if (f.license) await tx.license.create({ data: { driverId: id, number: f.license.number, expiry: dateOnly(f.license.expiry), status: "PENDING", addedBy: u.id } });
        if (f.unitName) await audit(u.id, "UNIT_SET", id, `Unit ${f.oldUnit ? `${f.oldUnit} -> ` : "set to "}${f.unitName} from ${fileName}; batch ${batch}`, tx);
        if ((f.birth && !f.oldBirth) || f.license) await audit(u.id, "DRIVER_ENRICHED", id, `Filled from ${fileName}: ${[f.birth && !f.oldBirth && `birth date ${f.birth}`, f.license && `license ${f.license.number} expiry ${f.license.expiry} (unverified)`].filter(Boolean).join(", ")}; batch ${batch}`, tx);
      }
      for (const p of work.supNew) {
        const nu = await tx.user.create({ data: { name: p.name, role: "SUPERVISOR", siteId: rs(p.siteId), ...(p.phone ? { phone: p.phone } : {}) } });
        await audit(u.id, "SUPERVISOR_IMPORTED", null, `Created supervisor ${nu.name} for ${p.site} from ${fileName}, row ${p.row} (no email yet); batch ${batch}`, tx);
      }
      for (const fx of work.supPhoneFix) await tx.user.update({ where: { id: fx.userId }, data: { phone: fx.phone } });
      // tell the DGM (everything) and each Senior Manager whose cluster the import touched (their sites only)
      const per = new Map<number, { added: number; updated: number; sups: number; sites: string[]; units: number }>();
      const at = (id: number) => per.get(id) ?? per.set(id, { added: 0, updated: 0, sups: 0, sites: [], units: 0 }).get(id)!;
      for (const w of work.drivers) { if (w.kind === "create") at(rs(w.p.siteId)).added++; else if (w.kind === "update") at(rs(w.p.siteId)).updated++; }
      for (const p of work.supNew) at(rs(p.siteId)).sups++;
      for (const nu of work.newUnits) at(rs(nu.siteId)).units++;
      for (const ns of work.newSites) at(realSite.get(ns.tmpId)!).sites.push(ns.name);
      const touched = await tx.site.findMany({ where: { id: { in: [...per.keys()] } }, select: { id: true, clusterId: true } });
      const sum = (rows: { added: number; updated: number; sups: number; sites: string[]; units: number }[]) => {
        const t = rows.reduce((a, r) => ({ added: a.added + r.added, updated: a.updated + r.updated, sups: a.sups + r.sups, units: a.units + r.units, sites: [...a.sites, ...r.sites] }), { added: 0, updated: 0, sups: 0, units: 0, sites: [] as string[] });
        return [`${t.added} new driver${t.added === 1 ? "" : "s"}`, `${t.updated} updated`, t.sups && `${t.sups} supervisor${t.sups === 1 ? "" : "s"}`, t.units && `${t.units} new unit${t.units === 1 ? "" : "s"}`, t.sites.length && `new site${t.sites.length === 1 ? "" : "s"}: ${t.sites.join(", ")}`].filter(Boolean).join(", ");
      };
      if (per.size) {
        const readers = await tx.user.findMany({ where: { OR: [{ role: "DGM" }, { role: "SENIOR_MANAGER", clusterId: { in: touched.map((x) => x.clusterId).filter((x): x is number => x != null) } }] } });
        for (const r of readers) {
          const mine = r.role === "DGM" ? [...per.values()] : touched.filter((x) => x.clusterId === r.clusterId).map((x) => per.get(x.id)!);
          if (!mine.length) continue;
          await notify(r.id, "SHEET_IMPORT", `${u.name} imported ${fileName}${r.role === "DGM" ? "" : " for your cluster"}: ${sum(mine)}.`, null, `import:${batch}:${r.id}`, tx);
        }
      }
      await audit(u.id, "SFM_IMPORT_BATCH", null, `${created.length} drivers added, ${updated.length} updated, ${work.supNew.length} supervisors, ${work.newSites.length} new sites, ${work.newUnits.length} units, ${view.skipped.length} rows skipped; ${fileName}; batch ${batch}`, tx);
    }, { timeout: 120000, maxWait: 20000 });
  } catch (e: any) {
    if (e?.code === "P2002") throw new Denied("Someone saved the same site, Driver ID, license, unit or phone number while you were importing. Check the file again.");
    throw e;
  }
  const alerts = await runProfileCheck(); // drivers still without a mobile number: alert the site supervisor (idempotent)
  return { ...view, imported: { driversCreated: created.length, driversUpdated: updated.length, supervisorsCreated: work.supNew.length, unitsCreated: work.newUnits.length, sitesCreated: work.newSites.length, alerts, batch } };
}

// ---------------------------------------------------------------- the site mapping (Admin)
export const listSiteMappings = () => prisma.siteMapping.findMany({ include: { site: true }, orderBy: [{ site: { name: "asc" } }, { customer: "asc" }, { unit: "asc" }] });
export const listSiteUnits = () => prisma.site.findMany({ select: { id: true, name: true, code: true, units: { select: { name: true }, orderBy: { name: "asc" } } }, orderBy: { name: "asc" } });

export async function addSiteMapping(u: User, f: { customer: string; unit: string; siteId: number }) {
  if (!isAdmin(u)) throw new Denied("Only the Admin can change the sheet mapping.");
  const customer = up(f.customer), unit = up(f.unit);
  if (!customer) throw new Denied("Enter the Customer Name exactly as it appears in the sheet.");
  const site = await prisma.site.findUnique({ where: { id: f.siteId } }) ?? (() => { throw new Denied("Choose the site."); })();
  try {
    await prisma.$transaction(async (tx) => {
      await tx.siteMapping.create({ data: { customer, unit: unit || null, siteId: site.id } });
      await audit(u.id, "SITE_MAPPING_ADDED", null, `Sheet rows for "${customer}"${unit ? ` / unit "${unit}"` : ""} now go to ${site.name}`, tx);
    });
  } catch (e: any) {
    if (e?.code === "P2002" || e instanceof Prisma.PrismaClientKnownRequestError) throw new Denied("That Customer / Unit is already mapped to a site.");
    throw e;
  }
}

export async function removeSiteMapping(u: User, id: number) {
  if (!isAdmin(u)) throw new Denied("Only the Admin can change the sheet mapping.");
  const m = await prisma.siteMapping.findUnique({ where: { id }, include: { site: true } }) ?? (() => { throw new Denied("Mapping not found."); })();
  await prisma.$transaction(async (tx) => {
    await tx.siteMapping.delete({ where: { id } });
    await audit(u.id, "SITE_MAPPING_REMOVED", null, `Removed: "${m.customer}"${m.unit ? ` / unit "${m.unit}"` : ""} no longer goes to ${m.site.name}`, tx);
  });
}
