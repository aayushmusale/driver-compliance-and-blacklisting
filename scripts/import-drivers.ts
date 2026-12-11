// Imports one site's driver sheet (Excel) into the database.
//
//   npx tsx scripts/import-drivers.ts "<file.xlsx>" --site "BAJAJ CHAKAN PLANT 1" --prefix BCP1        (dry run: writes nothing)
//   npx tsx scripts/import-drivers.ts "<file.xlsx>" --site "BAJAJ CHAKAN PLANT 1" --prefix BCP1 --commit
//
// Column mapping (header text in the sheet -> database):
//   Sr no            -> drivers.driver_code   (prefix + zero-padded number, e.g. BCP1-0001)
//   Driver name      -> drivers.name
//   Licence          -> licenses.number       (spaces/hyphens removed, upper-cased, must be 15 letters+digits)
//   Driver mob no    -> drivers.phone         (10 digits)
//   Licence exp-Date -> licenses.expiry
//   Birthdate        -> drivers.birth_date
//
// Imported licenses are PENDING (no scan on file). Rows that fail validation are reported and skipped, never "fixed" silently.
// Safe to rerun: rows already in the database (same Driver ID and license) are skipped.
import "dotenv/config";
import path from "path";
import ExcelJS from "exceljs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { isValidPhone, licenseNoError, normalizePhone } from "../src/lib/status";

const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a) => a.toLowerCase().endsWith(".xlsx"));
const siteName = flag("--site");
const prefix = flag("--prefix");
const commit = args.includes("--commit");
if (!file || !siteName || !prefix) {
  console.error('Usage: tsx scripts/import-drivers.ts "<file.xlsx>" --site "<SITE NAME>" --prefix <CODE> [--commit]');
  process.exit(1);
}

const HEADERS = { sr: "sr no", name: "driver name", lic: "licence", phone: "driver mob no", exp: "licence exp-date", dob: "birthdate" } as const;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dateOnly = (s: string) => new Date(s + "T00:00:00.000Z");
const todayIso = iso(new Date());

/** Excel date cell or "dd-mm-yyyy" text -> "YYYY-MM-DD", or null if unreadable. */
function toIsoDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) return iso(v); // exceljs gives UTC midnight for date cells
  if (typeof v === "string") {
    const m = v.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (!m) return null;
    const [d, mo, y] = [+m[1], +m[2], +m[3]];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? iso(dt) : null;
  }
  return null;
}
const cellText = (v: unknown) => (v == null ? "" : v instanceof Date ? iso(v) : typeof v === "object" ? String((v as any).text ?? (v as any).result ?? "") : String(v)).trim();
const yearsBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / (365.25 * 86400000);

type Row = { line: number; code: string; name: string; phone: string; number: string; expiry: string; birth: string | null; rawLic: string };
type Problem = { line: number; name: string; why: string };

async function readSheet(): Promise<{ rows: Row[]; rejected: Problem[]; flags: Problem[] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path.resolve(file!));
  const ws = wb.worksheets[0];
  // find the header row by its text, so a title row above it does not matter
  let headerRow = 0; const col: Record<string, number> = {};
  ws.eachRow((r, n) => {
    if (headerRow) return;
    const cells = r.values as unknown[];
    const lower = cells.map((c) => cellText(c).toLowerCase());
    if (lower.includes(HEADERS.name) && lower.includes(HEADERS.lic)) {
      headerRow = n;
      for (const [k, h] of Object.entries(HEADERS)) col[k] = lower.indexOf(h);
    }
  });
  if (!headerRow) throw new Error("Could not find the header row (Sr no / Driver name / Licence ...).");
  const missing = Object.entries(col).filter(([, i]) => i < 1).map(([k]) => HEADERS[k as keyof typeof HEADERS]);
  if (missing.length) throw new Error("Missing column(s): " + missing.join(", "));

  const rows: Row[] = [], rejected: Problem[] = [], flags: Problem[] = [];
  ws.eachRow((r, n) => {
    if (n <= headerRow) return;
    const v = (k: string) => (r.values as unknown[])[col[k]];
    const name = cellText(v("name")).replace(/\s+/g, " ").toUpperCase();
    if (!name && !cellText(v("lic"))) return; // blank line
    const sr = cellText(v("sr"));
    const why: string[] = [];
    if (!/^\d+$/.test(sr)) why.push(`Sr no "${sr}" is not a number`);
    if (!name) why.push("name is empty");

    const rawLic = cellText(v("lic"));
    const number = rawLic.replace(/[\s-]/g, "").toUpperCase();
    const licErr = licenseNoError(number);
    if (licErr) why.push(`license "${rawLic}" -> "${number}" (${number.length} characters): ${licErr}`);

    const phone = normalizePhone(cellText(v("phone")));
    if (!isValidPhone(phone)) why.push(`mobile "${cellText(v("phone"))}" is not a 10-digit number`);

    const expiry = toIsoDate(v("exp"));
    if (!expiry) why.push(`license expiry "${cellText(v("exp"))}" is not a readable date`);

    const birth = toIsoDate(v("dob"));
    if (!birth) why.push(`birthdate "${cellText(v("dob"))}" is not a readable date`);

    if (why.length) { rejected.push({ line: n, name, why: why.join("; ") }); return; }

    // readable but worth a human look (imported as-is, per the brief)
    if (yearsBetween(birth!, todayIso) < 18) flags.push({ line: n, name, why: `driver is under 18 (born ${birth})` });
    if (yearsBetween(todayIso, expiry!) > 20) flags.push({ line: n, name, why: `license expiry ${expiry} is more than 20 years away; likely a typo` });
    if (expiry! < todayIso) flags.push({ line: n, name, why: `license expired on ${expiry}` });
    rows.push({ line: n, code: `${prefix}-${sr.padStart(4, "0")}`, name, phone, number, expiry: expiry!, birth, rawLic });
  });

  // duplicates inside the file: reject the later rows, they would collide in the database
  const seen = { code: new Map<string, number>(), lic: new Map<string, number>() };
  const clean: Row[] = [];
  for (const r of rows) {
    const dupCode = seen.code.get(r.code), dupLic = seen.lic.get(r.number);
    if (dupCode || dupLic) { rejected.push({ line: r.line, name: r.name, why: dupCode ? `Driver ID ${r.code} repeats row ${dupCode}` : `license ${r.number} repeats row ${dupLic}` }); continue; }
    seen.code.set(r.code, r.line); seen.lic.set(r.number, r.line); clean.push(r);
  }
  const byPhone = new Map<string, Row[]>(), byName = new Map<string, Row[]>();
  for (const r of clean) { byPhone.set(r.phone, [...(byPhone.get(r.phone) ?? []), r]); byName.set(r.name, [...(byName.get(r.name) ?? []), r]); }
  for (const g of [...byPhone.values(), ...byName.values()]) if (g.length > 1) for (const r of g) flags.push({ line: r.line, name: r.name, why: `shares ${g[0].phone === r.phone && byPhone.get(r.phone)!.length > 1 ? "mobile number" : "name"} with row(s) ${g.filter((x) => x !== r).map((x) => x.line).join(", ")}` });
  return { rows: clean, rejected, flags };
}

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
    console.log(`File     : ${path.basename(file!)}`);
    console.log(`Site     : ${siteName}   Driver ID prefix: ${prefix}`);
    console.log(`Database : ${dbName}   Mode: ${commit ? "COMMIT (writes)" : "DRY RUN (writes nothing)"}\n`);

    const site = await prisma.site.findUnique({ where: { name: siteName! } });
    if (!site) throw new Error(`Site "${siteName}" does not exist. Run "npx prisma db seed" or create it first.`);

    const { rows, rejected, flags } = await readSheet();
    const totalRead = rows.length + rejected.length;

    // compare with what is already in the database
    const existing = await prisma.driver.findMany({ where: { OR: [{ driverCode: { in: rows.map((r) => r.code) } }, { license: { number: { in: rows.map((r) => r.number) } } }] }, include: { license: true } });
    const byCode = new Map(existing.map((d) => [d.driverCode, d]));
    const byLic = new Map(existing.filter((d) => d.license).map((d) => [d.license!.number, d]));
    const toInsert: Row[] = [], already: Row[] = [];
    for (const r of rows) {
      const a = byCode.get(r.code), b = byLic.get(r.number);
      if (a && b && a.id === b.id) already.push(r);
      else if (a || b) rejected.push({ line: r.line, name: r.name, why: `conflicts with an existing driver (${a ? `Driver ID ${r.code} is used by ${a.name}` : `license ${r.number} belongs to ${b!.name} (${b!.driverCode})`})` });
      else toInsert.push(r);
    }

    console.log(`Rows read                 : ${totalRead}`);
    console.log(`  ready to import         : ${toInsert.length}`);
    console.log(`  already in database     : ${already.length}`);
    console.log(`  REJECTED (not imported) : ${rejected.length}`);
    for (const p of rejected) console.log(`    row ${p.line} ${p.name}: ${p.why}`);
    console.log(`  flagged (imported as-is, please review): ${flags.length}`);
    for (const p of flags) console.log(`    row ${p.line} ${p.name}: ${p.why}`);

    if (!commit) { console.log("\nDry run only. Nothing was written. Add --commit to import."); return; }
    if (!toInsert.length) { console.log("\nNothing to import."); return; }

    const batch = `${prefix}-${todayIso}-${path.basename(file!, ".xlsx").replace(/[^A-Za-z0-9]+/g, "_").slice(0, 40)}`;
    const today = dateOnly(todayIso);
    await prisma.$transaction(async (tx) => {
      for (const r of toInsert) {
        const d = await tx.driver.create({
          data: {
            driverCode: r.code, name: r.name, phone: r.phone, location: siteName!, birthDate: dateOnly(r.birth!), source: "IMPORT", importBatch: batch,
            assignments: { create: { siteId: site.id, active: true, fromDate: today } },
            license: { create: { number: r.number, expiry: dateOnly(r.expiry), status: "PENDING" } }, // no scan on file, so not verified
          },
        });
        await tx.audit.create({ data: { action: "DRIVER_IMPORTED", driverId: d.id, detail: `Imported ${r.name} (${r.code}) to ${siteName}, license ${r.number} expiry ${r.expiry} (unverified), batch ${batch}` } });
      }
      await tx.audit.create({ data: { action: "IMPORT_BATCH", detail: `${toInsert.length} drivers imported from ${path.basename(file!)} to ${siteName}; ${rejected.length} rejected; batch ${batch}` } });
    }, { timeout: 60000 });

    // post-load check: count what is actually in the database for this batch
    const inDb = await prisma.driver.count({ where: { importBatch: batch } });
    const active = await prisma.assignment.count({ where: { siteId: site.id, active: true, driver: { importBatch: batch } } });
    const lic = await prisma.license.count({ where: { status: "PENDING", driver: { importBatch: batch } } });
    console.log(`\nImported batch ${batch}`);
    console.log(`  drivers in database for this batch: ${inDb} (expected ${toInsert.length})`);
    console.log(`  active at ${siteName}: ${active}   licenses PENDING: ${lic}`);
    if (inDb !== toInsert.length || active !== toInsert.length || lic !== toInsert.length) { console.error("COUNT MISMATCH"); process.exitCode = 2; }
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error("Import failed:", e.message ?? e); process.exit(1); });
