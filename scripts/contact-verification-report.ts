// Builds an Excel list of drivers whose contact number needs to be verified by the site, grouped by site:
//   1. mobile number replaced from the standard sheet (shows the previous number too)
//   2. no mobile number on record
//   3. the same mobile number used by more than one driver
//   npx tsx scripts/contact-verification-report.ts [output.xlsx]
import "dotenv/config";
import path from "path";
import ExcelJS from "exceljs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

const out = path.resolve(process.argv[2] ?? "data-import/reports/contact-verification.xlsx");
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

(async () => {
  const siteOf = async (driverId: number) => (await prisma.assignment.findFirst({ where: { driverId, active: true }, include: { site: true } }))?.site.name ?? "(inactive)";
  type Row = { site: string; code: string; name: string; now: string; before: string; reason: string };
  const rows: Row[] = [];

  for (const a of await prisma.audit.findMany({ where: { action: "PHONE_REPLACED" }, orderBy: { id: "asc" } })) {
    const m = a.detail?.match(/: (\S+) -> (\d+)\./); const d = await prisma.driver.findUnique({ where: { id: a.driverId! } });
    if (d) rows.push({ site: await siteOf(d.id), code: d.driverCode, name: d.name, now: d.phone ?? "", before: m?.[1] ?? "", reason: "Two sources disagree. The number now stored is from the standard employee sheet; please confirm which is correct" });
  }
  for (const d of await prisma.driver.findMany({ where: { phone: null } }))
    rows.push({ site: await siteOf(d.id), code: d.driverCode, name: d.name, now: "", before: "", reason: "No contact number in the source sheet; please provide it" });
  const shared = await prisma.$queryRaw<{ phone: string }[]>`SELECT phone FROM drivers WHERE phone IS NOT NULL GROUP BY phone HAVING count(*) > 1`;
  for (const s of shared) for (const d of await prisma.driver.findMany({ where: { phone: s.phone } }))
    rows.push({ site: await siteOf(d.id), code: d.driverCode, name: d.name, now: d.phone!, before: "", reason: "Same mobile number is recorded for more than one driver; please confirm it is correct for this driver" });

  rows.sort((a, b) => a.site.localeCompare(b.site) || a.code.localeCompare(b.code));
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Contact numbers to verify");
  ws.columns = [
    { header: "Site", key: "site", width: 48 }, { header: "Driver ID", key: "code", width: 14 }, { header: "Driver name", key: "name", width: 34 },
    { header: "Contact number now on record", key: "now", width: 24 }, { header: "Previous number (other file)", key: "before", width: 24 },
    { header: "What to check", key: "reason", width: 80 }, { header: "Verified number (to fill)", key: "fix", width: 24 },
  ];
  ws.getRow(1).font = { bold: true }; ws.views = [{ state: "frozen", ySplit: 1 }];
  rows.forEach((r) => ws.addRow(r));
  ws.autoFilter = { from: "A1", to: "G1" };
  ws.getColumn("now").numFmt = "@"; ws.getColumn("before").numFmt = "@";
  await wb.xlsx.writeFile(out);
  console.log(`${rows.length} rows written to ${out}`);
  const bySite = new Map<string, number>(); rows.forEach((r) => bySite.set(r.site, (bySite.get(r.site) ?? 0) + 1));
  for (const [k, v] of bySite) console.log(`  ${v}  ${k}`);
  await prisma.$disconnect();
})();
