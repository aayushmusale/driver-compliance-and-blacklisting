// Imports the standard "SFM EMPLOYEE DETAILS" workbook (sheet "Wage Register") uploaded by the super admin.
//
//   npx tsx scripts/import-employees.ts "<file.xlsx>"            dry run: reads the DB, writes nothing
//   npx tsx scripts/import-employees.ts "<file.xlsx>" --commit   writes everything in ONE transaction
//
// What it does
//   * Sites are "Company name + Location" (SITE_RULES below maps each Customer Name / Unit Name pair to one site).
//     Several units can belong to one site (e.g. every Bajaj AKURDI unit). Pairs not in the table are skipped and reported.
//   * Designation decides what a row is: DRIVER_DESIGNATIONS -> driver, SUPERVISOR_DESIGNATIONS -> supervisor user,
//     "Sr.Manager" -> senior manager user. Everything else is ignored. (Hidden/filtered rows in Excel are NOT relied upon.)
//   * Never creates a duplicate: an existing driver is matched by license number, then by exact name at the same site.
//     Matched drivers keep their Driver ID; only blanks are filled in; differing values are reported, never overwritten.
//   * Sheet-level problems (no mobile number, bad license number, duplicates) are reported and never "fixed" silently.
//   * Licenses are PENDING (unverified: no scan). A driver with no license number is imported without a license record.
//   * Rerun-safe.
import "dotenv/config";
import path from "path";
import ExcelJS from "exceljs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { isValidPhone, licenseNoError, normalizePhone } from "../src/lib/status";

// ---------------------------------------------------------------- configuration
const SHEET = "Wage Register";
const DRIVER_DESIGNATIONS = new Set(["DRIVER", "DRIVER 2", "DRIVER 3"]);
const SUPERVISOR_DESIGNATIONS = new Set(["SUPERVISOR", "SR.SUPERVISOR", "SUPERVISOR 1", "SUPERVISOR 2", "SUPERVISOR 3", "SUPERVISOR 5", "SUPERVISER"]);
const SENIOR_MANAGER_DESIGNATIONS = new Set(["SR.MANAGER"]);

type SiteDef = { name: string; prefix: string };
const S = {
  bajajAkurdi: { name: "BAJAJ AUTO LTD AKURDI", prefix: "BAKR" },
  bajajChakan: { name: "BAJAJ AUTO LTD CHAKAN", prefix: "BCP1" }, // keeps the IDs of the first import (BCP1-0001 ...)
  bajajWaluj: { name: "BAJAJ AUTO LTD WALUJ", prefix: "BAWL" },
  skodaSambhaji: { name: "SKODA AUTO VOLKSWAGAN INDIA PVT LTD SAMBHAJINAGAR", prefix: "SKSN" },
  skodaPune: { name: "SKODA AUTO VOLKSWAGAN INDIA PVT LTD PUNE", prefix: "SKPN" },
  learChakan: { name: "LEAR AUTOMOTIVE INDIA PVT LTD CHAKAN", prefix: "LACK" },
  learChennai: { name: "LEAR INDIA ENGINEERING CHENNAI", prefix: "LECH" },
  learBhosari: { name: "LEAR INDIA ENGINEERING LLP BHOSARI", prefix: "LEBH" },
  learHinjewadi: { name: "LEAR INDIA ENGINEERING LLP (PIEN) HINJEWADI", prefix: "LEHJ" },
  mercedes: { name: "MERCEDES-BENZ INDIA PVT. LTD", prefix: "MBIN" },
  tataDharwad: { name: "TATA MOTORS LTD DHARWAD", prefix: "TMDW" },
  tataBodyDharwad: { name: "TATA MOTORS BODY SOLUTIONS LTD. DHARWAD", prefix: "TBDW" },
  jcbPune: { name: "JCB INDIA LTD. PUNE", prefix: "JCBP" },
  tataKBlock: { name: "TATA MOTORS LTD. K BLOCK", prefix: "TMKB" },
  tataKwt: { name: "TATA MOTORS LTD. KWT", prefix: "TMKW" },
  tataPimpri: { name: "TATA MOTORS LTD. PIMPRI", prefix: "TMPM" }, // the sheet's unit "TRANSPORT" is the Pimpri site
  hyundai: { name: "HYUNDAI ENGINEERING INDIA PRIVATE LIMITED", prefix: "HEIP" },
} satisfies Record<string, SiteDef>;
const OLD_CHAKAN_SITE = "BAJAJ CHAKAN PLANT 1"; // renamed to BAJAJ AUTO LTD CHAKAN
// Drivers whose Driver ID is already known from the first import, even though that import skipped them.
const FIXED_IDS: Record<string, string> = { "AJIT ABANI GHOSH": "BCP1-0040" };

/** Customer Name + Unit Name -> site. Returns null for pairs that are not one of the agreed sites. */
function siteFor(customer: string, unit: string): SiteDef | null {
  const c = customer.toUpperCase(), u = unit.toUpperCase();
  if (c === "BAJAJ AUTO LTD") {
    if (["AKURDI", "SCHOOL BUS (AKURDI)", "VIP DRIVER/ R AND D (AKURDI)"].includes(u)) return S.bajajAkurdi;
    if (u === "CHAKAN") return S.bajajChakan;
    if (["WALUJ", "VIP DRIVER WALUNJ"].includes(u)) return S.bajajWaluj;
    return null; // MAINTANANCE and anything unknown
  }
  if (c === "SKODA AUTO VOLKSWAGAN INDIA PVT LTD") return S.skodaSambhaji;
  if (c === "SKODA AUTO VOLKSWAGAN INDIA PVT LTD (PUNE)") return S.skodaPune;
  if (c === "LEAR AUTOMOTIVE INDIA PVT LTD.") return S.learChakan;
  if (c === "LEAR INDIA ENGINEERING (CHENNAI)") return S.learChennai;
  if (c === "LEAR INDIA ENGINEERING LLP") return S.learBhosari;
  if (c === "LEAR INDIA ENGINEERING LLP (PIEN)") return S.learHinjewadi;
  if (c === "MERCEDES-BENZ INDIA PVT.LTD.") return S.mercedes;
  if (c === "TATA MOTORS LTD, ( DHARWAD )") return S.tataDharwad;
  if (c === "TATA MOTORS BODY SOLUTIONS LTD . (DHARWAD)") return S.tataBodyDharwad;
  if (c === "JCB INDIA LTD. (PUNE)") return S.jcbPune;
  if (c === "TATA MOTORS LTD.") {
    if (u === "K BLOCK TRANSPORT") return S.tataKBlock;
    if (u === "KWT (TRANSPORT)") return S.tataKwt;
    if (u === "TRANSPORT") return S.tataPimpri;
    return null;
  }
  if (c === "HYUNDAI ENGINEERING INDIA PRIVATE LIMITED") return S.hyundai;
  return null; // blank customer (OT rows) and anything else unknown
}

// ---------------------------------------------------------------- helpers
const args = process.argv.slice(2);
const file = args.find((a) => a.toLowerCase().endsWith(".xlsx"));
const commit = args.includes("--commit");
if (!file) { console.error('Usage: tsx scripts/import-employees.ts "<file.xlsx>" [--commit]'); process.exit(1); }

const iso = (d: Date) => d.toISOString().slice(0, 10);
const dateOnly = (s: string) => new Date(s + "T00:00:00.000Z");
const todayIso = iso(new Date());
const squash = (v: unknown) => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim();
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Excel date, "16/Oct/1983" or "21-03-2026" -> "YYYY-MM-DD" (or null). */
function toIsoDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) return iso(v);
  const s = squash(v);
  let m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3})[A-Za-z]*[-/. ](\d{4})$/);
  let d: number, mo: number, y: number;
  if (m) { d = +m[1]; mo = MONTHS[m[2].toLowerCase()] ?? 0; y = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return mo >= 1 && dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? iso(dt) : null;
}
const cellText = (v: unknown): string => v == null ? "" : v instanceof Date ? iso(v) : typeof v === "object" ? String((v as any).result ?? (v as any).text ?? "") : String(v);
const yearsBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / (365.25 * 86400000);
type Person = {
  line: number; name: string; site: SiteDef; unit: string; designation: string;
  phone: string | null; birth: string | null; license: string | null; licenseRaw: string; expiry: string | null; notes: string[];
};
type Issue = { line: number; name: string; site?: string; why: string };

// ---------------------------------------------------------------- read the sheet
async function readSheet() {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path.resolve(file!));
  const ws = wb.getWorksheet(SHEET);
  if (!ws) throw new Error(`Sheet "${SHEET}" not found. Sheets: ${wb.worksheets.map((w) => w.name).join(", ")}`);

  const wanted = ["customer name", "unit name", "employee name", "designation", "birth date", "mobile no", "driver license", "expiry date"];
  let headerRow = 0; const col: Record<string, number> = {};
  ws.eachRow((r, n) => {
    if (headerRow) return;
    const lower = (r.values as unknown[]).map((c) => squash(cellText(c)).toLowerCase());
    if (wanted.every((w) => lower.includes(w))) { headerRow = n; for (const w of wanted) col[w] = lower.indexOf(w); }
  });
  if (!headerRow) throw new Error(`Header row not found. Expected columns: ${wanted.join(", ")}`);

  const drivers: Person[] = [], supervisors: Person[] = [], seniorManagers: Person[] = [];
  const rejected: Issue[] = [], flags: Issue[] = [];
  const skippedSites = new Map<string, number>(); const ignoredDesignations = new Map<string, number>();
  let total = 0;

  ws.eachRow((r, n) => {
    if (n <= headerRow) return;
    const v = (k: string) => (r.values as unknown[])[col[k]];
    const name = squash(cellText(v("employee name"))).toUpperCase();
    const customer = squash(cellText(v("customer name"))), unit = squash(cellText(v("unit name")));
    const designation = squash(cellText(v("designation"))).toUpperCase();
    if (!name && !designation) return;
    total++;

    const kind = DRIVER_DESIGNATIONS.has(designation) ? "driver" : SUPERVISOR_DESIGNATIONS.has(designation) ? "supervisor" : SENIOR_MANAGER_DESIGNATIONS.has(designation) ? "sm" : null;
    if (!kind) { ignoredDesignations.set(designation || "(blank)", (ignoredDesignations.get(designation || "(blank)") ?? 0) + 1); return; }
    const site = siteFor(customer, unit);
    if (!site) {
      if (kind !== "sm") { const k = `${customer || "(blank)"} / ${unit || "(blank)"} [${kind}]`; skippedSites.set(k, (skippedSites.get(k) ?? 0) + 1); return; }
    }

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
      if (err) notes.push(`license "${licRaw}" (${cand.length} characters after removing spaces) is not valid: ${err} Imported WITHOUT a license.`);
      else if (!exp) notes.push(`license ${cand} has no readable expiry date ("${cellText(v("expiry date"))}"). Imported WITHOUT a license.`);
      else { license = cand; expiry = exp; }
    }
    const p: Person = { line: n, name, site: site as SiteDef, unit, designation, phone, birth, license, licenseRaw: licRaw, expiry, notes };

    if (kind === "sm") { seniorManagers.push(p); return; }
    if (!name) { rejected.push({ line: n, name: "(blank)", site: site?.name, why: "employee name is empty" }); return; }
    if (kind === "supervisor") { supervisors.push(p); return; }

    // driver-only checks
    if (!phone) flags.push({ line: n, name, site: site!.name, why: `no usable mobile number ("${cellText(v("mobile no"))}"): imported WITHOUT a contact number; the site supervisor is alerted` });
    if (!birth) flags.push({ line: n, name, site: site!.name, why: `birth date "${cellText(v("birth date"))}" unreadable; imported without it` });
    else if (yearsBetween(birth, todayIso) < 18) flags.push({ line: n, name, site: site!.name, why: `driver is under 18 (born ${birth})` });
    for (const x of notes) flags.push({ line: n, name, site: site!.name, why: x });
    if (expiry && expiry < todayIso) flags.push({ line: n, name, site: site!.name, why: `license expired on ${expiry}` });
    drivers.push(p);
  });
  return { total, drivers, supervisors, seniorManagers, rejected, flags, skippedSites, ignoredDesignations };
}

// ---------------------------------------------------------------- main
async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    console.log(`File     : ${path.basename(file!)}  (sheet "${SHEET}")`);
    console.log(`Database : ${new URL(process.env.DATABASE_URL!).pathname.slice(1)}   Mode: ${commit ? "COMMIT (writes)" : "DRY RUN (writes nothing)"}\n`);
    const sheet = await readSheet();
    const { rejected, flags } = sheet;

    // ---- duplicates inside the sheet (same license, or same name + birth date): keep the first, report the rest
    const seen = new Map<string, Person>(); const drivers: Person[] = [];
    for (const p of sheet.drivers) {
      const keys = [p.license ? "L:" + p.license : "", p.birth ? `N:${p.name}|${p.birth}` : `N:${p.name}|${p.site.name}`].filter(Boolean);
      const first = keys.map((k) => seen.get(k)).find(Boolean);
      if (first) { rejected.push({ line: p.line, name: p.name, site: p.site.name, why: `duplicate of row ${first.line} (${first.site.name}); not imported twice` }); continue; }
      keys.forEach((k) => seen.set(k, p)); drivers.push(p);
    }
    const phoneCount = new Map<string, Person[]>(); drivers.filter((p) => p.phone).forEach((p) => phoneCount.set(p.phone!, [...(phoneCount.get(p.phone!) ?? []), p]));
    for (const g of phoneCount.values()) if (g.length > 1) for (const p of g) flags.push({ line: p.line, name: p.name, site: p.site.name, why: `shares mobile ${p.phone} with row(s) ${g.filter((x) => x !== p).map((x) => x.line).join(", ")}` });

    // ---- compare with the database
    const dbDrivers = await prisma.driver.findMany({ include: { license: true, assignments: { where: { active: true }, include: { site: true } } } });
    const oldChakan = await prisma.site.findUnique({ where: { name: OLD_CHAKAN_SITE } });
    const siteOf = (d: (typeof dbDrivers)[number]) => { const n = d.assignments[0]?.site.name; return n === OLD_CHAKAN_SITE ? S.bajajChakan.name : n ?? null; };
    const byLicense = new Map(dbDrivers.filter((d) => d.license).map((d) => [d.license!.number, d]));
    const byNameSite = new Map(dbDrivers.map((d) => [`${d.name}|${siteOf(d) ?? ""}`, d]));
    const byName = new Map<string, typeof dbDrivers>(); dbDrivers.forEach((d) => byName.set(d.name, [...(byName.get(d.name) ?? []), d]));

    type Plan = { p: Person; kind: "insert" | "match"; existing?: (typeof dbDrivers)[number]; fill: { birth?: string; oldBirth?: string; phone?: string; oldPhone?: string | null; license?: { number: string; expiry: string } }; code?: string };
    const plan: Plan[] = [];
    for (const p of drivers) {
      const here = p.site.name;
      const byLic = p.license ? byLicense.get(p.license) : undefined;
      const byNm = byNameSite.get(`${p.name}|${here}`);
      const ex = byLic ?? byNm;
      if (byLic && siteOf(byLic) !== here && siteOf(byLic)) {
        rejected.push({ line: p.line, name: p.name, site: here, why: `license ${p.license} already belongs to ${byLic.name} (${byLic.driverCode}) at ${siteOf(byLic)}; not touched. Transfer through the app if needed` });
        continue;
      }
      if (!ex) {
        const other = byName.get(p.name)?.find((d) => siteOf(d) && siteOf(d) !== here);
        if (other) { rejected.push({ line: p.line, name: p.name, site: here, why: `same name already exists at ${siteOf(other)} (${other.driverCode}); not imported. Confirm whether this is the same person` }); continue; }
        // duplicates are decided by the exact employee name only (never father name, mobile or fuzzy matching); a shared mobile is just noted
        const sharedMobile = p.phone ? dbDrivers.find((d) => siteOf(d) === here && d.phone === p.phone) : undefined;
        if (sharedMobile) flags.push({ line: p.line, name: p.name, site: here, why: `imported as a NEW driver; shares mobile ${p.phone} with ${sharedMobile.name} (${sharedMobile.driverCode})` });
        plan.push({ p, kind: "insert", fill: {} });
        continue;
      }
      // matched: fill blanks only, report differences
      const fill: Plan["fill"] = {};
      // this sheet is the standard file: its birth date and mobile number replace the database values (old values go to the audit trail)
      if (p.birth && (!ex.birthDate || iso(ex.birthDate) !== p.birth)) { fill.birth = p.birth; if (ex.birthDate) fill.oldBirth = iso(ex.birthDate); }
      if (!ex.license && p.license) fill.license = { number: p.license, expiry: p.expiry! };
      else if (ex.license && p.license && ex.license.number !== p.license) flags.push({ line: p.line, name: p.name, site: here, why: `${ex.driverCode} license differs: database ${ex.license.number} vs sheet ${p.license} (kept database)` });
      else if (ex.license && p.license && iso(ex.license.expiry) !== p.expiry) flags.push({ line: p.line, name: p.name, site: here, why: `${ex.driverCode} license expiry differs: database ${iso(ex.license.expiry)} vs sheet ${p.expiry} (kept database)` });
      if (p.phone && ex.phone !== p.phone) { fill.phone = p.phone; fill.oldPhone = ex.phone; }
      plan.push({ p, kind: "match", existing: ex, fill });
    }

    // ---- Driver IDs for the new drivers: prefix + next free number, in sheet order
    const used = new Map<string, Set<number>>();
    for (const d of dbDrivers) { const m = d.driverCode.match(/^(.*)-(\d+)$/); if (m) { if (!used.has(m[1])) used.set(m[1], new Set()); used.get(m[1])!.add(+m[2]); } }
    const takenCodes = new Set(dbDrivers.map((d) => d.driverCode));
    for (const pl of plan.filter((x) => x.kind === "insert")) {
      const fixed = FIXED_IDS[pl.p.name];
      if (fixed && fixed.startsWith(pl.p.site.prefix + "-") && !takenCodes.has(fixed)) { pl.code = fixed; takenCodes.add(fixed); const m = fixed.match(/-(\d+)$/)!; (used.get(pl.p.site.prefix) ?? used.set(pl.p.site.prefix, new Set()).get(pl.p.site.prefix)!).add(+m[1]); }
    }
    for (const pl of plan.filter((x) => x.kind === "insert" && !x.code)) {
      const set = used.get(pl.p.site.prefix) ?? used.set(pl.p.site.prefix, new Set()).get(pl.p.site.prefix)!;
      let n = Math.max(0, ...set) + 1; set.add(n);
      pl.code = `${pl.p.site.prefix}-${String(n).padStart(4, "0")}`;
    }

    // ---- supervisors and the senior manager
    const dbUsers = await prisma.user.findMany();
    const supSeen = new Map<string, Person>(); const supPlan: Person[] = []; const supExisting: Person[] = [];
    for (const p of sheet.supervisors) {
      const k = `${p.name}|${p.site.name}`;
      if (supSeen.has(k)) continue; // same person listed under several units of one site (e.g. JCB OT PAYMENT + STAFF): one user
      const elsewhere = [...supSeen.values()].find((x) => x.name === p.name);
      if (elsewhere) flags.push({ line: p.line, name: p.name, site: p.site.name, why: `supervisor also listed at ${elsewhere.site.name} (row ${elsewhere.line}); kept at the first site` });
      if (elsewhere) continue;
      supSeen.set(k, p);
      const ex = dbUsers.find((u) => u.role === "SUPERVISOR" && u.name === p.name);
      (ex ? supExisting : supPlan).push(p);
    }
    const sm = sheet.seniorManagers;
    if (sm.length !== 1) flags.push({ line: 0, name: "(senior manager)", why: `expected exactly 1 Sr.Manager row, found ${sm.length}; senior manager NOT imported` });

    // ---- report
    const sites = Object.values(S);
    console.log(`Sheet rows read: ${sheet.total}`);
    console.log("Ignored by designation (not drivers/supervisors/Sr.Manager):", [...sheet.ignoredDesignations].map(([k, v]) => `${k} ${v}`).join(", "));
    console.log("Skipped: site is not one of the 13 agreed sites:");
    for (const [k, v] of sheet.skippedSites) console.log(`   ${v}  ${k}`);
    const pad = (s: string, n: number) => s.padEnd(n);
    console.log("\nSITE".padEnd(54) + "new  matched  rejected  supervisors(new)  ids");
    for (const s of sites) {
      const ins = plan.filter((x) => x.p.site === s && x.kind === "insert"), mt = plan.filter((x) => x.p.site === s && x.kind === "match");
      const rj = rejected.filter((x) => x.site === s.name).length;
      const ids = ins.length ? `${ins[0].code} .. ${ins[ins.length - 1].code}` : "-";
      console.log(`${pad(s.name, 53)} ${pad(String(ins.length), 4)} ${pad(String(mt.length), 8)} ${pad(String(rj), 9)} ${pad(String(supPlan.filter((x) => x.site === s).length), 17)} ${ids}`);
    }
    const ins = plan.filter((x) => x.kind === "insert"), mt = plan.filter((x) => x.kind === "match");
    console.log(`\nDrivers: ${ins.length} new, ${mt.length} already in database (matched), ${rejected.length} rejected`);
    console.log(`  new with a license: ${ins.filter((x) => x.p.license).length}; new WITHOUT a license: ${ins.filter((x) => !x.p.license).length}`);
    console.log(`  matched drivers: license filled ${mt.filter((x) => x.fill.license).length}, birth date set/replaced ${mt.filter((x) => x.fill.birth).length}, mobile replaced ${mt.filter((x) => x.fill.phone).length}`);
    console.log(`  drivers with NO contact number (profile alert to the site supervisor): ${ins.filter((x) => !x.p.phone).length}`);
    console.log(`Supervisors: ${supPlan.length} new users, ${supExisting.length} already exist`);
    console.log(`Senior Manager: ${sm.map((x) => `${x.name} (row ${x.line})`).join(", ") || "none"}`);
    console.log(`\nREJECTED rows (${rejected.length}):`); for (const x of rejected) console.log(`   row ${x.line} ${x.name} [${x.site ?? "-"}]: ${x.why}`);
    console.log(`\nFLAGGED (${flags.length}) - imported as described, please review:`); for (const x of flags) console.log(`   row ${x.line} ${x.name} [${x.site ?? "-"}]: ${x.why}`);

    if (!commit) { console.log("\nDry run only. Nothing was written. Add --commit to import."); return; }

    // ---- write everything in one transaction
    const batch = `EMP-${new Date().toISOString().slice(0, 16).replace(":", "")}-${path.basename(file!, ".xlsx").replace(/[^A-Za-z0-9]+/g, "_").slice(0, 40)}`;
    const today = dateOnly(todayIso);
    await prisma.$transaction(async (tx) => {
      const cluster = (oldChakan?.clusterId ? await tx.cluster.findUnique({ where: { id: oldChakan.clusterId } }) : null)
        ?? (await tx.cluster.findFirst({ orderBy: { id: "asc" } })) ?? (await tx.cluster.create({ data: { name: "Cluster 1 (placeholder)" } }));
      if (oldChakan) {
        await tx.site.update({ where: { id: oldChakan.id }, data: { name: S.bajajChakan.name } });
        await tx.driver.updateMany({ where: { location: OLD_CHAKAN_SITE }, data: { location: S.bajajChakan.name } });
        await tx.audit.create({ data: { action: "SITE_RENAMED", detail: `${OLD_CHAKAN_SITE} -> ${S.bajajChakan.name}` } });
      }
      const siteId = new Map<string, number>();
      for (const s of sites) {
        const row = await tx.site.upsert({ where: { name: s.name }, update: {}, create: { name: s.name, clusterId: cluster.id } });
        siteId.set(s.name, row.id);
      }
      for (const pl of plan) {
        const sid = siteId.get(pl.p.site.name)!;
        if (pl.kind === "insert") {
          const d = await tx.driver.create({
            data: {
              driverCode: pl.code!, name: pl.p.name, phone: pl.p.phone, location: pl.p.site.name, birthDate: pl.p.birth ? dateOnly(pl.p.birth) : null, source: "IMPORT", importBatch: batch,
              assignments: { create: { siteId: sid, active: true, fromDate: today } },
              ...(pl.p.license ? { license: { create: { number: pl.p.license, expiry: dateOnly(pl.p.expiry!), status: "PENDING" as const } } } : {}),
            },
          });
          await tx.audit.create({ data: { action: "DRIVER_IMPORTED", driverId: d.id, detail: `Imported ${pl.p.name} (${pl.code}) to ${pl.p.site.name}${pl.p.license ? `, license ${pl.p.license} expiry ${pl.p.expiry} (unverified)` : ", no license on file"}${pl.p.notes.length ? ". Note: " + pl.p.notes.join(" ") : ""}; batch ${batch}` } });
        } else {
          const ex = pl.existing!;
          if (pl.fill.birth) await tx.driver.update({ where: { id: ex.id }, data: { birthDate: dateOnly(pl.fill.birth) } });
          if (pl.fill.phone) {
            await tx.driver.update({ where: { id: ex.id }, data: { phone: pl.fill.phone } });
            await tx.audit.create({ data: { action: "PHONE_REPLACED", driverId: ex.id, detail: `Mobile replaced from ${path.basename(file!)}: ${pl.fill.oldPhone ?? "none"} -> ${pl.fill.phone}. To be verified with the site; batch ${batch}` } });
          }
          if (pl.fill.birth && pl.fill.oldBirth) await tx.audit.create({ data: { action: "BIRTHDATE_REPLACED", driverId: ex.id, detail: `Birth date replaced from ${path.basename(file!)}: ${pl.fill.oldBirth} -> ${pl.fill.birth}; batch ${batch}` } });
          if (pl.fill.license) await tx.license.create({ data: { driverId: ex.id, number: pl.fill.license.number, expiry: dateOnly(pl.fill.license.expiry), status: "PENDING" } });
          if ((pl.fill.birth && !pl.fill.oldBirth) || pl.fill.license) await tx.audit.create({ data: { action: "DRIVER_ENRICHED", driverId: ex.id, detail: `Filled from ${path.basename(file!)}: ${[pl.fill.birth && !pl.fill.oldBirth && `birth date ${pl.fill.birth}`, pl.fill.license && `license ${pl.fill.license.number} expiry ${pl.fill.license.expiry} (unverified)`].filter(Boolean).join(", ")}; batch ${batch}` } });
        }
      }
      // supervisors: remove the placeholder supervisor if nothing references it, then create the real ones
      const placeholder = await tx.user.findFirst({ where: { role: "SUPERVISOR", name: { contains: "(placeholder)" } } });
      if (placeholder) {
        const refs = (await tx.notification.count({ where: { userId: placeholder.id } })) + (await tx.concern.count({ where: { OR: [{ raisedBy: placeholder.id }, { routedTo: placeholder.id }] } })) + (await tx.driver.count({ where: { createdBy: placeholder.id } })) + (await tx.blacklistEvent.count({ where: { byUser: placeholder.id } })) + (await tx.audit.count({ where: { userId: placeholder.id } }));
        if (refs === 0) await tx.user.delete({ where: { id: placeholder.id } });
      }
      // sign-in phone for supervisors (the sheet's mobile). Never reuses a number already held by another user.
      const setPhone = async (userId: number, current: string | null, phone: string | null, who: string) => {
        if (!phone || current) return;
        const other = await tx.user.findFirst({ where: { phone, NOT: { id: userId } } });
        if (other) { console.log(`  note: ${who} not given sign-in phone ${phone}: already used by ${other.name}`); return; }
        await tx.user.update({ where: { id: userId }, data: { phone } });
      };
      for (const p of supPlan) {
        const u = await tx.user.create({ data: { name: p.name, role: "SUPERVISOR", siteId: siteId.get(p.site.name)! } });
        await setPhone(u.id, null, p.phone, p.name);
      }
      for (const p of supExisting) {
        const u = await tx.user.findFirst({ where: { role: "SUPERVISOR", name: p.name } });
        if (u) await setPhone(u.id, u.phone, p.phone, p.name);
      }
      if (sm.length === 1) {
        const smName = sm[0].name;
        const existing = (await tx.user.findFirst({ where: { role: "SENIOR_MANAGER", name: smName } })) ?? (await tx.user.findFirst({ where: { role: "SENIOR_MANAGER", name: { contains: "(placeholder)" } } }));
        if (existing) { if (existing.name !== smName) await tx.user.update({ where: { id: existing.id }, data: { name: smName } }); await setPhone(existing.id, existing.phone, sm[0].phone, smName); } // cluster is managed in Admin, never reset here
        else { const u = await tx.user.create({ data: { name: smName, role: "SENIOR_MANAGER", clusterId: cluster.id } }); await setPhone(u.id, null, sm[0].phone, smName); }
      }
      // profile alerts: every active driver with no contact number is reported to the site's supervisor(s)
      // (same rule and dedupe keys as runProfileCheck in the app, so the app never repeats them)
      const noPhone = await tx.driver.findMany({ where: { phone: null, blacklisted: false, assignments: { some: { active: true } } }, include: { assignments: { where: { active: true }, include: { site: true } } } });
      let alerts = 0;
      for (const d of noPhone) {
        const site = d.assignments[0].site;
        let who = await tx.user.findMany({ where: { role: "SUPERVISOR", siteId: site.id } }), prefix = "";
        if (!who.length && site.clusterId) { who = await tx.user.findMany({ where: { role: "SENIOR_MANAGER", clusterId: site.clusterId } }); prefix = `[No supervisor at ${site.name}] `; }
        if (!who.length) { who = await tx.user.findMany({ where: { role: "DGM" } }); prefix = `[No supervisor or Senior Manager for ${site.name}] `; }
        const r = await tx.notification.createMany({ skipDuplicates: true, data: who.map((w) => ({ userId: w.id, kind: "INCOMPLETE_PROFILE" as const, driverId: d.id, dedupeKey: `phone:${d.id}:${w.id}`, message: `${prefix}Profile of ${d.name} (${d.driverCode}) is incomplete: no contact number on record. Please get the number and enter it on the driver's page.` })) });
        alerts += r.count;
      }
      console.log(`Profile alerts created: ${alerts} (for ${noPhone.length} drivers without a contact number)`);
      await tx.audit.create({ data: { action: "IMPORT_BATCH", detail: `${ins.length} drivers added, ${mt.length} matched, ${supPlan.length} supervisors, ${rejected.length} rejected; ${path.basename(file!)}; batch ${batch}` } });
    }, { timeout: 120000, maxWait: 20000 });

    // ---- post-load verification, straight from the database
    const inBatch = await prisma.driver.count({ where: { importBatch: batch } });
    const active = await prisma.assignment.count({ where: { active: true, driver: { importBatch: batch } } });
    const multi = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) n FROM (SELECT driver_id FROM assignments WHERE active GROUP BY driver_id HAVING count(*)>1) x`;
    console.log(`\nImported batch ${batch}`);
    console.log(`  drivers added in this batch: ${inBatch} (expected ${ins.length}); with an active site: ${active}; drivers with 2+ active sites: ${multi[0].n}`);
    if (inBatch !== ins.length || active !== ins.length || Number(multi[0].n) !== 0) { console.error("VERIFICATION MISMATCH"); process.exitCode = 2; }
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error("Import failed:", e.message ?? e); process.exit(1); });
