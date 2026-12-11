"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { auth, currentUser as clerkCurrentUser } from "@clerk/nextjs/server";
import { requireUser } from "@/lib/auth";
import { flushOutbox, retryFailedEmails } from "@/lib/outbox";
import { isAdmin } from "@/lib/roles";
import { importStaffSheet, planStaffSheet, type PlanItem } from "@/lib/staff-import";
import { addSiteMapping, detectSheet, importSfmSheet, planSfmSheet, removeSiteMapping, type SfmView } from "@/lib/sfm-import";
import * as svc from "@/lib/service";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const n = (f: FormData, k: string) => Number(f.get(k));
async function fileOf(f: FormData) {
  const x = f.get("file");
  return x instanceof File && x.size > 0 ? { name: x.name, buf: Buffer.from(await x.arrayBuffer()) } : null;
}

/** Runs a mutation; on a rule violation, sends the user back with a readable message instead of crashing. */
async function run(back: string, fn: () => unknown | Promise<unknown>, okMsg?: string, to?: (r: any) => string) {
  let dest = back, res: any;
  try {
    res = await fn();
    dest = to ? to(res) : back;
    const q = okMsg ? `ok=${encodeURIComponent(okMsg)}` : "";
    dest += (dest.includes("?") ? "&" : "?") + q;
  } catch (e: any) {
    // P2002 = unique-constraint violation (e.g. the "one active site per driver" index when two people act at once)
    const unique = e?.code === "P2002";
    if (!(e instanceof svc.Denied) && !unique) throw e;
    dest = back + (back.includes("?") ? "&" : "?") + "err=" + encodeURIComponent(unique ? "That record already exists, or the driver is already active at a site." : e.message);
  }
  revalidatePath("/", "layout");
  redirect(dest);
}


export async function editDriverAction(f: FormData) {
  const u = await requireUser(); const id = n(f, "id");
  await run(`/drivers/${id}`, () => svc.updateDriverDetails(u, id, { name: s(f, "name"), phone: s(f, "phone"), location: s(f, "location") }), "Driver details corrected.");
}
export async function licenseAction(f: FormData) {
  const u = await requireUser(); const id = n(f, "id");
  const file = await fileOf(f);
  await run(`/drivers/${id}`, () => svc.saveLicense(u, id, s(f, "number"), s(f, "expiry"), f.get("confirm") === "on", file),
    f.get("confirm") === "on" ? "License verified and database updated." : "Saved as pending verification.");
}
export async function releaseAction(f: FormData) {
  const u = await requireUser(); const id = n(f, "id");
  await run(`/drivers/${id}`, () => svc.releaseDriver(u, id), "Driver marked inactive at this site.");
}
export async function joinAction(f: FormData) {
  const u = await requireUser(); const id = n(f, "id");
  await run("/check", () => svc.addToMySite(u, id), "Driver added to your site (active).", () => `/drivers/${id}`);
}
export async function blacklistAction(f: FormData) {
  const u = await requireUser(); const id = n(f, "id");
  after(() => flushOutbox().catch(() => undefined)); // send the blacklist emails right after the response, without making the user wait
  await run(`/drivers/${id}`, () => svc.blacklist(u, id, s(f, "remark"), s(f, "mode") === "unblock"), s(f, "mode") === "unblock" ? "Driver unblocked." : "Driver blacklisted: now ineligible and inactive at their site.");
}
export async function concernAction(f: FormData) {
  const u = await requireUser(); const id = n(f, "id");
  await run(`/drivers/${id}`, () => svc.raiseConcern(u, id, s(f, "text")), "Concern raised. Your Senior Manager has been notified.");
}
export async function resolveConcernAction(f: FormData) {
  const u = await requireUser();
  await run("/concerns", () => svc.resolveConcern(u, n(f, "cid"), s(f, "status") as any, s(f, "note")), "Concern updated.");
}
export async function runCheckAction() {
  await requireUser();
  const c = await svc.runExpiryCheck();
  await run("/admin", () => c, `Daily expiry check done: ${c} new alert(s).`);
}
export async function openNotificationAction(f: FormData) {
  const u = await requireUser();
  const driverId = await svc.openNotification(u, n(f, "id"));
  revalidatePath("/", "layout"); // refreshes the unread counter in the sidebar
  redirect(driverId ? `/drivers/${driverId}` : "/notifications");
}
export async function readAllAction() {
  const u = await requireUser(); await svc.markAllRead(u);
  revalidatePath("/", "layout"); redirect("/notifications");
}
export async function moveSiteAction(f: FormData) {
  const u = await requireUser();
  await run("/admin", () => svc.moveSite(u, n(f, "site"), n(f, "cluster")), "Cluster mapping updated.");
}
export async function accessAction(f: FormData) {
  const u = await requireUser();
  await run("/admin", () => svc.setDashboardAccess(u, n(f, "uid"), f.get("on") === "1"), "Dashboard access updated.");
}

/** A signed-in person we do not know yet asks the Admin for access. The email comes from Clerk (verified), never from the form. */
export async function requestAccessAction(f: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const c = await clerkCurrentUser();
  const verified = c?.emailAddresses.filter((e) => e.verification?.status === "verified") ?? [];
  const email = (verified.find((e) => e.id === c?.primaryEmailAddressId) ?? verified[0])?.emailAddress ?? "";
  await run("/not-authorised", () => svc.submitAccessRequest(userId, email, { name: s(f, "name"), phone: s(f, "phone"), role: s(f, "role") }), "Your request was sent to the Admin.");
}
export async function approveAccessAction(f: FormData) {
  const u = await requireUser();
  await run("/admin", () => svc.approveAccessRequest(u, n(f, "rid"), {
    linkUserId: n(f, "link") || undefined, role: s(f, "role") || undefined, siteId: n(f, "site") || undefined, clusterId: n(f, "cluster") || undefined,
  }), "Access granted. The person can sign in now.");
}
export async function rejectAccessAction(f: FormData) {
  const u = await requireUser();
  await run("/admin", () => svc.rejectAccessRequest(u, n(f, "rid"), s(f, "note")), "Request rejected.");
}

/** What the sheet-upload screen shows after "Check file" or "Import". Plain data only. */
export type StaffUploadView = {
  fileError?: string; errors: { row: number; message: string }[]; items: PlanItem[];
  imported?: { created: number; updated: number; granted: number };
};
export type SheetView = { layout: "staff"; staff: StaffUploadView } | { layout: "sfm"; sfm: SfmView } | { layout: "none"; fileError: string };
const sheetFail = (fileError: string): SheetView => ({ layout: "none", fileError });

async function sheetFile(f: FormData) {
  const x = f.get("file");
  if (!(x instanceof File) || x.size === 0) return null;
  if (!x.name.toLowerCase().endsWith(".xlsx")) return { name: x.name, buf: null as Buffer | null };
  return { name: x.name, buf: Buffer.from(await x.arrayBuffer()) };
}

/** One upload for everything: the raw SFM employee workbook (drivers, units, supervisors) or the staff template (people with emails). */
export async function previewSheetAction(f: FormData): Promise<SheetView> {
  const u = await requireUser();
  if (!isAdmin(u)) return sheetFail("Only the Admin can upload sheets.");
  const file = await sheetFile(f);
  if (!file) return sheetFail("Choose an Excel (.xlsx) file first.");
  if (!file.buf) return sheetFail("Only .xlsx files are accepted.");
  const kind = await detectSheet(file.buf);
  if ("fileError" in kind) return sheetFail(kind.fileError);
  if (kind.layout === "sfm") return { layout: "sfm", sfm: await planSfmSheet(file.buf) };
  const plan = await planStaffSheet(file.buf);
  return { layout: "staff", staff: { fileError: plan.fileError, errors: plan.errors, items: plan.items } };
}

export async function importSheetAction(f: FormData): Promise<SheetView> {
  const u = await requireUser();
  const file = await sheetFile(f);
  if (!file) return sheetFail("Choose an Excel (.xlsx) file first.");
  if (!file.buf) return sheetFail("Only .xlsx files are accepted.");
  try {
    const kind = await detectSheet(file.buf);
    if ("fileError" in kind) return sheetFail(kind.fileError);
    if (kind.layout === "sfm") {
      const sfm = await importSfmSheet(u, file.buf, file.name, f.get("confirm") === "yes",
        Object.fromEntries([...f.entries()].filter(([k, v]) => k.startsWith("manager:") && Number(v) > 0).map(([k, v]) => [k.slice(8), Number(v)])));
      revalidatePath("/", "layout");
      return { layout: "sfm", sfm };
    }
    const r = await importStaffSheet(u, file.buf, file.name);
    revalidatePath("/", "layout");
    const ok = !r.plan.fileError && r.plan.errors.length === 0;
    return { layout: "staff", staff: { fileError: r.plan.fileError, errors: r.plan.errors, items: r.plan.items, imported: ok ? { created: r.created, updated: r.updated, granted: r.granted } : undefined } };
  } catch (e: any) {
    if (e instanceof svc.Denied) return sheetFail(e.message);
    throw e;
  }
}

export async function addSiteMappingAction(f: FormData) {
  const u = await requireUser();
  await run("/admin", () => addSiteMapping(u, { customer: s(f, "customer"), unit: s(f, "unit"), siteId: n(f, "site") }), "Sheet mapping added.");
}
export async function removeSiteMappingAction(f: FormData) {
  const u = await requireUser();
  await run("/admin", () => removeSiteMapping(u, n(f, "id")), "Sheet mapping removed.");
}

export async function sendEmailsNowAction() {
  const u = await requireUser();
  await run("/admin", async () => {
    if (!isAdmin(u)) throw new svc.Denied("Only the Admin can do this.");
    const requeued = await retryFailedEmails();
    const r = await flushOutbox();
    if (!r.configured) throw new svc.Denied("Email sending is not set up yet. Add the SMTP settings to the server configuration first.");
    return { requeued, ...r };
  }, "Email queue processed.");
}
