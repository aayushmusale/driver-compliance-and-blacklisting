// Admin uploads an Excel sheet of supervisors, Senior Managers and DGMs. The sheet is read, checked against the database
// and shown as a preview; nothing is written until the Admin imports, and then everything is written in ONE transaction
// (or nothing, when any row has a problem). The file is parsed again on import, so the preview can never drift from what is saved.
import ExcelJS from "exceljs";
import { prisma } from "./prisma";
import { Denied, audit } from "./service";
import { isAdmin } from "./roles";
import { isValidPhone, normalizePhone } from "./status";
import type { User } from "./auth";

export const STAFF_ROLES = ["SUPERVISOR", "SENIOR_MANAGER", "DGM"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
export const STAFF_HEADERS = ["Full Name", "Role", "Email", "Contact Number", "Site", "Cluster"] as const;
export const STAFF_SHEET = "Staff";
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 500;

export type StaffRow = { row: number; name: string; role: StaffRole; email: string; phone: string; site: string | null; cluster: string | null };
export type PlanItem = {
  row: number; name: string; role: StaffRole; email: string; phone: string; where: string;
  action: "create" | "update" | "unchanged"; userId?: number; siteId?: number | null; clusterId?: number | null; note?: string;
};
export type StaffPlan = { items: PlanItem[]; errors: { row: number; message: string }[]; fileError?: string };

const squash = (v: unknown) => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim();
const cellText = (v: unknown): string => v == null ? "" : v instanceof Date ? "" : typeof v === "object" ? String((v as any).result ?? (v as any).text ?? (v as any).hyperlink ?? "") : String(v);
const key = (s: string) => squash(s).toLowerCase();

// ---------------------------------------------------------------- the template
export async function buildStaffTemplate(sites: string[], clusters: string[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(STAFF_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = [{ width: 30 }, { width: 18 }, { width: 34 }, { width: 18 }, { width: 52 }, { width: 20 }];
  const head = ws.addRow([...STAFF_HEADERS]);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F1B18" } }; c.alignment = { vertical: "middle" }; });
  head.height = 24;
  for (const col of ["C", "D"]) ws.getColumn(col).numFmt = "@"; // email and phone stay text, so Excel never turns a number into 9.8E+9

  // dropdowns, so the Admin picks from valid values instead of typing them
  const lists = wb.addWorksheet("Lists");
  lists.addRow(["Roles", "Sites", "Clusters"]).font = { bold: true };
  const n = Math.max(STAFF_ROLES.length, sites.length, clusters.length);
  for (let i = 0; i < n; i++) lists.addRow([STAFF_ROLES[i] ?? null, sites[i] ?? null, clusters[i] ?? null]);
  lists.columns = [{ width: 18 }, { width: 56 }, { width: 24 }];
  const last = (len: number) => Math.max(2, len + 1);
  // The dropdown sources live on the SAME sheet (hidden columns H to J). A same-sheet range is the one form every spreadsheet
  // program reads the same way (Excel on Windows and Mac, Excel Online, Google Sheets, LibreOffice); cross-sheet and named
  // ranges are not. The visible "Lists" sheet is only a reference for people.
  const source = (col: number, title: string, values: readonly string[]) => {
    ws.getCell(1, col).value = title;
    values.forEach((v, i) => { ws.getCell(i + 2, col).value = v; });
    ws.getColumn(col).hidden = true;
  };
  source(8, "RolesList", STAFF_ROLES); source(9, "SitesList", sites); source(10, "ClustersList", clusters);
  // ONE rule per column over the whole range (cell-by-cell rules overlapped and Excel dropped them).
  const dropdown = (range: string, list: string, title: string, error: string) =>
    (ws as any).dataValidations.add(range, /* exceljs: range-level API, missing from its typings */ { type: "list", allowBlank: true, formulae: [list], showErrorMessage: true, errorTitle: title, error });
  dropdown("B2:B301", `$H$2:$H$${last(STAFF_ROLES.length)}`, "Role", "Choose SUPERVISOR, SENIOR_MANAGER or DGM.");
  dropdown("E2:E301", `$I$2:$I$${last(sites.length)}`, "Site", "Choose a site from the list (see the Lists sheet).");
  dropdown("F2:F301", `$J$2:$J$${last(clusters.length)}`, "Cluster", "Choose a cluster from the list (see the Lists sheet).");

  const help = wb.addWorksheet("Instructions");
  help.columns = [{ width: 24 }, { width: 100 }];
  help.addRow(["How to fill the Staff sheet"]).font = { bold: true, size: 14 };
  help.addRow([]);
  const rows: [string, string][] = [
    ["Full Name *", "The person's full name, as on their ID."],
    ["Role *", "SUPERVISOR, SENIOR_MANAGER or DGM. Pick from the dropdown."],
    ["Email *", "The email address the person will sign in with (Google or an email code). Each email can belong to only one person."],
    ["Contact Number *", "10-digit mobile number. +91 and spaces are accepted. Each number can belong to only one person."],
    ["Site", "Required for a SUPERVISOR: the one site they are responsible for. Pick from the dropdown. Leave empty for others."],
    ["Cluster", "Required for a SENIOR_MANAGER: the cluster they are responsible for. Pick from the dropdown. Leave empty for others."],
    ["", ""],
    ["Existing people", "If a person with the same name and role (and site or cluster) is already in the system without an email, the sheet adds their email and number to that record instead of creating a duplicate."],
    ["If someone is waiting", "If the person already asked for access with the same email, importing the sheet grants it and closes the request."],
    ["Dropdowns", "Role, Site and Cluster have dropdowns: click the cell and use the small arrow. If you see no arrow, click Enable Editing on the yellow bar at the top of Excel (a downloaded file opens in Protected View first), or type the value exactly as it appears on the Lists sheet."],
    ["Checking first", "After you upload, you see a preview. Nothing is saved until you press Import. If any row has a problem, nothing is imported; fix the rows named in the list and upload again."],
    ["Limits", "Use this .xlsx file, keep the header row as it is, at most 500 people per upload. Do not add or rename columns."],
  ];
  rows.forEach((r) => help.addRow(r));
  help.getColumn(2).alignment = { wrapText: true, vertical: "top" };
  help.getColumn(1).font = { bold: true };
  wb.views = [{ x: 0, y: 0, width: 10000, height: 20000, firstSheet: 0, activeTab: 0, visibility: "visible" }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------------------------------------------------------------- reading the sheet
export async function readStaffSheet(buf: Buffer): Promise<{ rows: StaffRow[]; errors: { row: number; message: string }[]; fileError?: string }> {
  if (buf.length === 0) return { rows: [], errors: [], fileError: "The file is empty." };
  if (buf.length > MAX_BYTES) return { rows: [], errors: [], fileError: "The file is larger than 2 MB." };
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) return { rows: [], errors: [], fileError: "This is not an Excel .xlsx file." }; // an .xlsx is a zip: starts with "PK"
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as any); } catch { return { rows: [], errors: [], fileError: "The file could not be read as an Excel .xlsx workbook." }; }
  const ws = wb.getWorksheet(STAFF_SHEET) ?? wb.worksheets[0];
  if (!ws) return { rows: [], errors: [], fileError: "The workbook has no sheets." };

  const header = (ws.getRow(1).values as unknown[]).map((v) => key(cellText(v)));
  const col: Record<string, number> = {};
  for (const h of STAFF_HEADERS) {
    const i = header.indexOf(key(h));
    if (i < 1) return { rows: [], errors: [], fileError: `Column "${h}" is missing. Use the template: the first row must be ${STAFF_HEADERS.join(", ")}.` };
    col[h] = i;
  }

  const rows: StaffRow[] = [], errors: { row: number; message: string }[] = [];
  let seen = 0;
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const v = (h: string) => squash(cellText((r.values as unknown[])[col[h]]));
    const [name, roleRaw, email, phoneRaw, site, cluster] = [v("Full Name"), v("Role"), v("Email"), v("Contact Number"), v("Site"), v("Cluster")];
    if (!name && !roleRaw && !email && !phoneRaw && !site && !cluster) return; // blank line
    if (++seen > MAX_ROWS) { if (seen === MAX_ROWS + 1) errors.push({ row: n, message: `Too many rows: the limit is ${MAX_ROWS} people per upload.` }); return; }
    const bad = (message: string) => errors.push({ row: n, message });

    const role = roleRaw.toUpperCase().replace(/[\s-]+/g, "_") as StaffRole;
    if (name.length < 3 || name.length > 100) bad("Full Name is required (3 to 100 characters).");
    if (!(STAFF_ROLES as readonly string[]).includes(role)) bad(`Role must be SUPERVISOR, SENIOR_MANAGER or DGM (found "${roleRaw}").`);
    const mail = email.toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) bad(`Email "${email}" is not a valid email address.`);
    const phone = normalizePhone(phoneRaw);
    if (!isValidPhone(phone)) bad(`Contact Number "${phoneRaw}" must be 10 digits.`);
    if (role === "SUPERVISOR" && !site) bad("A SUPERVISOR needs a Site.");
    if (role === "SENIOR_MANAGER" && !cluster) bad("A SENIOR_MANAGER needs a Cluster.");
    rows.push({ row: n, name: name.toUpperCase(), role, email: mail, phone, site: role === "SUPERVISOR" ? site : null, cluster: role === "SENIOR_MANAGER" ? cluster : null });
  });
  if (!rows.length && !errors.length) return { rows, errors, fileError: "The sheet has no people in it. Fill in at least one row below the header." };
  return { rows, errors };
}

// ---------------------------------------------------------------- checking against the database
export async function planStaffSheet(buf: Buffer): Promise<StaffPlan> {
  const read = await readStaffSheet(buf);
  if (read.fileError) return { items: [], errors: [], fileError: read.fileError };
  const errors = [...read.errors];
  const bad = (row: number, message: string) => errors.push({ row, message });

  const [sites, clusters, users] = await Promise.all([prisma.site.findMany(), prisma.cluster.findMany(), prisma.user.findMany()]);
  const siteBy = new Map(sites.map((s) => [key(s.name), s])), clusterBy = new Map(clusters.map((c) => [key(c.name), c]));
  const items: PlanItem[] = [];
  const emailSeen = new Map<string, number>(), phoneSeen = new Map<string, number>();

  for (const r of read.rows) {
    if (!(STAFF_ROLES as readonly string[]).includes(r.role) || !r.email.includes("@") || !isValidPhone(r.phone)) continue; // already reported
    if (emailSeen.has(r.email)) { bad(r.row, `Email ${r.email} is already used in row ${emailSeen.get(r.email)} of this sheet.`); continue; }
    if (phoneSeen.has(r.phone)) { bad(r.row, `Contact Number ${r.phone} is already used in row ${phoneSeen.get(r.phone)} of this sheet.`); continue; }
    emailSeen.set(r.email, r.row); phoneSeen.set(r.phone, r.row);

    // Exact name first. If the Admin typed a part of it (for example "Akurdi") and exactly ONE site contains every word,
    // that site is used and the preview shows which one; otherwise the row is refused with the closest names.
    const closest = (input: string, names: string[]) => { const words = key(input).split(" ").filter((x) => x.length > 1); return words.length ? names.filter((nm) => words.every((x) => key(nm).includes(x))) : []; };
    let site = r.site ? siteBy.get(key(r.site)) : undefined, cluster = r.cluster ? clusterBy.get(key(r.cluster)) : undefined;
    let resolved = "";
    if (r.site && !site) { const hit = closest(r.site, sites.map((x) => x.name)); if (hit.length === 1) { site = siteBy.get(key(hit[0])); resolved = `Site "${r.site}" matched to ${hit[0]}`; } else { bad(r.row, `Site "${r.site}" does not exist.${hit.length ? ` Did you mean: ${hit.slice(0, 3).join("; ")}?` : " Use a site from the Lists sheet."}`); continue; } }
    if (r.cluster && !cluster) { const hit = closest(r.cluster, clusters.map((x) => x.name)); if (hit.length === 1) { cluster = clusterBy.get(key(hit[0])); resolved = `Cluster "${r.cluster}" matched to ${hit[0]}`; } else { bad(r.row, `Cluster "${r.cluster}" does not exist.${hit.length ? ` Did you mean: ${hit.slice(0, 3).join("; ")}?` : " Use a cluster from the Lists sheet."}`); continue; } }
    if (r.role === "SUPERVISOR" && !site) continue;
    if (r.role === "SENIOR_MANAGER" && !cluster) continue;
    const where = r.role === "SUPERVISOR" ? site!.name : r.role === "SENIOR_MANAGER" ? cluster!.name : "All sites";

    // the same person already in the system (typically an imported supervisor without an email)?
    const same = users.filter((u) => u.role === r.role && squash(u.name).toUpperCase() === r.name && (r.role === "SUPERVISOR" ? u.siteId === site!.id : r.role === "SENIOR_MANAGER" ? u.clusterId === cluster!.id : true));
    if (same.length > 1) { bad(r.row, `${r.name} appears ${same.length} times in the system with this role and place; fix it in the database first.`); continue; }
    const target = same[0];
    const emailOwner = users.find((u) => u.email === r.email), phoneOwner = users.find((u) => u.phone === r.phone);
    if (emailOwner && emailOwner.id !== target?.id) { bad(r.row, `Email ${r.email} already belongs to ${emailOwner.name}.`); continue; }
    if (phoneOwner && phoneOwner.id !== target?.id) { bad(r.row, `Contact Number ${r.phone} already belongs to ${phoneOwner.name}.`); continue; }

    const base = { row: r.row, name: r.name, role: r.role, email: r.email, phone: r.phone, where, siteId: site?.id ?? null, clusterId: cluster?.id ?? null };
    if (!target) { items.push({ ...base, action: "create", ...(resolved ? { note: resolved } : {}) }); continue; }
    if (target.email && target.email !== r.email) { bad(r.row, `${target.name} already has a different email on record (${target.email}).`); continue; }
    const changes = !target.email || target.phone !== r.phone;
    items.push({ ...base, userId: target.id, action: changes ? "update" : "unchanged", note: changes ? `Adds ${[!target.email && "email", target.phone !== r.phone && "contact number"].filter(Boolean).join(" and ")} to the existing person` : "Already up to date" });
  }
  errors.sort((a, b) => a.row - b.row);
  return { items, errors };
}

// ---------------------------------------------------------------- writing
export async function importStaffSheet(u: User, buf: Buffer, fileName: string): Promise<{ plan: StaffPlan; created: number; updated: number; granted: number }> {
  if (!isAdmin(u)) throw new Denied("Only the Admin can upload staff sheets.");
  const plan = await planStaffSheet(buf);
  if (plan.fileError || plan.errors.length) return { plan, created: 0, updated: 0, granted: 0 };
  let created = 0, updated = 0, granted = 0;
  try {
    await prisma.$transaction(async (tx) => {
      for (const it of plan.items) {
        if (it.action === "unchanged") continue;
        let userId: number;
        if (it.action === "create") {
          const nu = await tx.user.create({ data: { name: it.name, role: it.role, email: it.email, phone: it.phone, ...(it.role === "SUPERVISOR" ? { siteId: it.siteId } : {}), ...(it.role === "SENIOR_MANAGER" ? { clusterId: it.clusterId } : {}) } });
          userId = nu.id; created++;
          await audit(u.id, "STAFF_IMPORTED", null, `Created ${it.role} ${it.name} (${it.email}) for ${it.where} from ${fileName}, row ${it.row}`, tx);
        } else {
          await tx.user.update({ where: { id: it.userId! }, data: { email: it.email, phone: it.phone } });
          userId = it.userId!; updated++;
          await audit(u.id, "STAFF_IMPORTED", null, `Updated ${it.role} ${it.name}: email and contact number from ${fileName}, row ${it.row}`, tx);
        }
        // someone who already asked for access with this exact (verified) email gets it now
        const waiting = await tx.accessRequest.findFirst({ where: { status: "PENDING", email: it.email } });
        if (waiting) {
          const linked = await tx.user.findFirst({ where: { externalAuthId: waiting.clerkId } });
          if (!linked) await tx.user.update({ where: { id: userId }, data: { externalAuthId: waiting.clerkId } });
          await tx.accessRequest.update({ where: { id: waiting.id }, data: { status: "APPROVED", decidedAt: new Date(), decidedBy: u.id, resultUserId: userId, note: "Granted by staff sheet import" } });
          granted++;
        }
      }
      await audit(u.id, "STAFF_IMPORT_BATCH", null, `${created} created, ${updated} updated, ${granted} waiting request(s) granted, ${plan.items.length - created - updated} unchanged; ${fileName}`, tx);
    }, { timeout: 60000 });
  } catch (e: any) {
    if (e?.code === "P2002") throw new Denied("Someone saved the same email, phone number or login while you were importing. Check the file again.");
    throw e;
  }
  return { plan, created, updated, granted };
}
