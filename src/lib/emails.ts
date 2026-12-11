// The wording of the emails the app sends. Plain functions, so they can be tested without a mail server.
import { appUrl } from "./mailer";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type BlacklistFacts = { driverName: string; driverCode: string; siteName: string | null; remark: string; byName: string; byRole: string; at: Date };

const ROLE: Record<string, string> = { DGM: "DGM", ADMIN: "Admin", SUPER_ADMIN: "Super Admin", SENIOR_MANAGER: "Senior Manager", SUPERVISOR: "Site Supervisor" };

/** Only what a supervisor at any site may already see in the blacklist check: name, ID, remark and who acted. No license or phone. */
export function blacklistEmail(f: BlacklistFacts): { subject: string; text: string; html: string } {
  const when = f.at.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const by = `${f.byName} (${ROLE[f.byRole] ?? f.byRole})`;
  const link = `${appUrl()}/check?q=${encodeURIComponent(f.driverCode)}`;
  const subject = `Driver blacklisted: ${f.driverName} (${f.driverCode})`;
  const text = [
    `A driver has been BLACKLISTED in the Driver Compliance Platform.`,
    ``,
    `Driver:        ${f.driverName}`,
    `Driver ID:     ${f.driverCode}`,
    ...(f.siteName ? [`Last site:     ${f.siteName}`] : []),
    `Blacklisted by: ${by}`,
    `Time:          ${when} IST`,
    `Remark:        ${f.remark}`,
    ``,
    `This driver is not eligible, is inactive at their site, and must not be given any task or work. They cannot be added to any site.`,
    ``,
    `Check the status in the portal: ${link}`,
    ``,
    `This is an automatic message from the Driver Compliance Platform. Please do not reply.`,
  ].join("\n");
  const row = (k: string, v: string) => `<tr><td style="padding:4px 16px 4px 0;color:#5d554e;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:4px 0">${v}</td></tr>`;
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;color:#1f1b18;max-width:560px">
<div style="background:#6f1a1a;color:#fff;padding:14px 18px;border-radius:8px;font-size:17px;font-weight:600">Driver blacklisted</div>
<table style="border-collapse:collapse;margin:18px 0">
${row("Driver", `<b>${esc(f.driverName)}</b>`)}${row("Driver ID", esc(f.driverCode))}${f.siteName ? row("Last site", esc(f.siteName)) : ""}${row("Blacklisted by", esc(by))}${row("Time", `${esc(when)} IST`)}${row("Remark", esc(f.remark))}
</table>
<p>This driver is <b>not eligible</b>, is inactive at their site, and must not be given any task or work. They cannot be added to any site.</p>
<p><a href="${esc(link)}" style="background:#c61a09;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;display:inline-block;font-weight:600">Check the status in the portal</a></p>
<p style="color:#5d554e;font-size:13px">This is an automatic message from the Driver Compliance Platform. Please do not reply.</p></div>`;
  return { subject, text, html };
}

export type EscalationFacts = { driverName: string; driverCode: string; siteName: string; clusterName: string | null; raisedBy: string; raisedAt: Date; concern: string; history: string[] };

/** The email to the VP when a concern has gone unanswered by the Senior Manager, the DGM and the Admin. */
export function concernEscalationEmail(f: EscalationFacts): { subject: string; text: string; html: string } {
  const fmt = (d: Date) => d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) + " IST";
  const link = `${appUrl()}/concerns`;
  const subject = `ESCALATED: concern about ${f.driverName} (${f.driverCode}) at ${f.siteName}: no action by Senior Manager, DGM or Admin`;
  const text = [
    `A driver concern has gone unanswered through every level of the Driver Compliance Platform and is escalated to you.`,
    ``,
    `Driver:      ${f.driverName} (${f.driverCode})`,
    `Site:        ${f.siteName}${f.clusterName ? ` (${f.clusterName})` : ""}`,
    `Raised by:   ${f.raisedBy}, ${fmt(f.raisedAt)}`,
    `Concern:     ${f.concern}`,
    ``,
    `No action was taken by:`,
    ...f.history.map((h) => `  - ${h}`),
    ``,
    `It is now with the Super Admin.`,
    `Open the concern in the portal: ${link}`,
    ``,
    `This is an automatic message from the Driver Compliance Platform. Please do not reply.`,
  ].join("\n");
  const row = (k: string, v: string) => `<tr><td style="padding:4px 16px 4px 0;color:#5d554e;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:4px 0">${v}</td></tr>`;
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;color:#1f1b18;max-width:600px">
<div style="background:#6f1a1a;color:#fff;padding:14px 18px;border-radius:8px;font-size:17px;font-weight:600">Concern escalated: no action by any authority</div>
<table style="border-collapse:collapse;margin:18px 0">
${row("Driver", `<b>${esc(f.driverName)}</b> (${esc(f.driverCode)})`)}${row("Site", esc(f.siteName) + (f.clusterName ? ` (${esc(f.clusterName)})` : ""))}${row("Raised by", `${esc(f.raisedBy)}, ${esc(fmt(f.raisedAt))}`)}${row("Concern", esc(f.concern))}
</table>
<p><b>No action was taken by:</b></p><ul>${f.history.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>
<p>It is now with the <b>Super Admin</b>.</p>
<p><a href="${esc(link)}" style="background:#c61a09;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;display:inline-block;font-weight:600">Open the concern in the portal</a></p>
<p style="color:#5d554e;font-size:13px">This is an automatic message from the Driver Compliance Platform. Please do not reply.</p></div>`;
  return { subject, text, html };
}
