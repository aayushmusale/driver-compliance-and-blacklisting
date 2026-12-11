import { requireUser, roleLabel } from "@/lib/auth";
import { isAdmin, isTop } from "@/lib/roles";
import { adminData, listAccessRequests, unlinkedUsers } from "@/lib/service";
import { emailOverview } from "@/lib/outbox";
import { accessAction, addSiteMappingAction, approveAccessAction, moveSiteAction, rejectAccessAction, removeSiteMappingAction, runCheckAction, sendEmailsNowAction } from "@/app/actions";
import { Flash, PageHeader, Section } from "@/components/ui";
import { Badge } from "@/components/ui/badge";
import { SheetUpload } from "@/components/sheet-upload";
import { listSiteMappings, listSiteUnits } from "@/lib/sfm-import";

export default async function Admin({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const u = await requireUser();
  const { ok, err } = await searchParams;
  if (!isAdmin(u)) return <PageHeader title="Admin">Admin is available to the Admin only.</PageHeader>;
  const a = await adminData();
  const requests = await listAccessRequests(u);
  const pending = requests.filter((r) => r.status === "PENDING");
  const decided = requests.filter((r) => r.status !== "PENDING").slice(0, 10);
  const people = pending.length ? await unlinkedUsers(u) : [];
  const mail = await emailOverview();
  const [mappings, siteUnits] = await Promise.all([listSiteMappings(), listSiteUnits()]);
  return (
    <>
      <PageHeader title="Admin">Site and cluster mapping, who can open the dashboard, and the license expiry check.</PageHeader>
      <Flash ok={ok} err={err} />

      <Section title="Access requests" meta={pending.length ? `${pending.length} waiting` : "Nobody is waiting"} className="mt-0">
        {pending.length === 0 ? (
          <p className="mut">People who sign in with an email we do not know can ask for access. Their requests appear here.</p>
        ) : (
          <ul className="list">
            {pending.map((r) => {
              const match = people.find((p) => p.phone === r.phone);
              return (
                <li key={r.id} className="!py-6">
                  <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                    <span className="font-display text-lg font-semibold">{r.full_name}</span>
                    <span className="text-sm text-muted-foreground">{r.email} · {r.phone} · asks for {r.requested_role.replace("_", " ").toLowerCase()} · {new Date(r.created_at).toLocaleString()}</span>
                  </div>
                  <p className="mut mt-1">Email is verified by sign-in. The phone number is as typed and not verified.</p>
                  <form className="f mt-5 max-w-3xl" action={approveAccessAction}>
                    <input type="hidden" name="rid" value={r.id} />
                    <label>Is this a person already in the system?
                      <select name="link" defaultValue={match?.id ?? ""}>
                        <option value="">No: create a new user</option>
                        {people.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.role.replace("_", " ").toLowerCase()} · {p.site_name ?? p.cluster_name ?? "no site"}{p.phone === r.phone ? " · same phone number" : ""}</option>)}
                      </select>
                      <span className="text-xs font-normal text-muted-foreground">{match ? `Matched by phone number: ${match.name}. Choose "No" if this is a different person.` : "Choosing an existing person keeps their site, role and history, and attaches this login to them."}</span>
                    </label>
                    <div className="grid gap-4 sm:grid-cols-3">
                      <label>Role, if creating a new user
                        <select name="role" defaultValue={r.requested_role}>
                          <option value="SUPERVISOR">Supervisor</option><option value="SENIOR_MANAGER">Senior Manager</option><option value="DGM">DGM</option>
                        </select>
                      </label>
                      <label>Site, for a supervisor
                        <select name="site" defaultValue=""><option value="">Choose a site</option>{a.sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
                      </label>
                      <label>Cluster, for a Senior Manager
                        <select name="cluster" defaultValue=""><option value="">Choose a cluster</option>{a.clusters.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-3"><button>Approve access</button></div>
                  </form>
                  <form className="mt-3 flex max-w-3xl flex-wrap items-center gap-2" action={rejectAccessAction}>
                    <input type="hidden" name="rid" value={r.id} />
                    <input name="note" placeholder="Reason, shown to the person (optional)" aria-label="Reason for rejecting" className="!w-72" />
                    <button className="ghost">Reject</button>
                  </form>
                </li>
              );
            })}
          </ul>
        )}
        {decided.length > 0 && (
          <div className="mt-8 overflow-x-auto">
            <h3>Recent decisions</h3>
            <table>
              <thead><tr><th>Person</th><th>Email</th><th>Asked for</th><th>Decision</th><th>By</th><th>When</th></tr></thead>
              <tbody>{decided.map((r) => (
                <tr key={r.id}><td className="font-medium">{r.full_name}</td><td>{r.email}</td><td>{r.requested_role.replace("_", " ").toLowerCase()}</td>
                  <td>{r.status === "APPROVED" ? <Badge variant="success">Approved</Badge> : <Badge variant="danger">Rejected</Badge>}{r.note && <span className="ml-2 text-xs text-muted-foreground">{r.note}</span>}</td>
                  <td>{r.decided_by_name ?? "—"}</td><td className="whitespace-nowrap">{r.decided_at ? new Date(r.decided_at).toLocaleString() : "—"}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Upload a sheet" meta="Drivers, units, supervisors and staff in one place">
        <p className="mut mb-5 max-w-[68ch]">You see a preview first; nothing is saved until you import, and then everything is saved together or not at all.</p>
        <SheetUpload />
      </Section>

      <Section title="Sheet to site mapping" meta="How the sheet's Customer Name and Unit Name decide the site">
        <p className="mut mb-5 max-w-[68ch]">Leave Unit empty to send every row of a customer to one site. A customer with several sites (Bajaj, Tata Motors) needs one line per Unit Name. Units themselves are created from the sheet and listed under each site.</p>
        <div className="overflow-x-auto">
          <table>
            <thead><tr><th>Customer Name (sheet)</th><th>Unit Name (sheet)</th><th>Site</th><th></th></tr></thead>
            <tbody>
              {mappings.map((m) => (
                <tr key={m.id}>
                  <td className="font-medium">{m.customer}</td><td>{m.unit ?? <span className="text-muted-foreground">Any unit</span>}</td><td>{m.site.name}</td>
                  <td><form action={removeSiteMappingAction}><input type="hidden" name="id" value={m.id} /><button className="ghost btn-sm">Remove</button></form></td>
                </tr>
              ))}
              <tr>
                <td colSpan={4}>
                  <form action={addSiteMappingAction} className="flex flex-wrap items-center gap-2">
                    <input name="customer" placeholder="Customer Name" aria-label="Customer Name" className="!w-60" required />
                    <input name="unit" placeholder="Unit Name (optional)" aria-label="Unit Name" className="!w-52" />
                    <select name="site" defaultValue="" aria-label="Site" className="!w-64" required><option value="" disabled>Choose a site</option>{a.sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
                    <button className="btn-sm">Add mapping</button>
                  </form>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="mt-8 overflow-x-auto">
          <table>
            <thead><tr><th>Site</th><th>Driver ID prefix</th><th>Units</th></tr></thead>
            <tbody>{siteUnits.map((s) => (
              <tr key={s.id}><td className="font-medium">{s.name}</td><td className="font-mono text-[0.78rem]">{s.code ?? <span className="text-red-700">not set</span>}</td><td>{s.units.length ? s.units.map((x) => x.name).join(", ") : <span className="text-muted-foreground">None yet</span>}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </Section>

      <Section title="Email notifications" meta="Blacklisting is emailed to every user who has an email address">
        {!mail.configured ? (
          <div className="msg err !mb-4" role="alert"><span><b>Email sending is not set up yet.</b> Blacklist emails are being saved and will be sent automatically once the mail server settings (<span className="font-mono text-xs">SMTP_HOST</span>, <span className="font-mono text-xs">MAIL_FROM</span> and a login) are added to the server configuration.</span></div>
        ) : (
          <p className="mut mb-4">Sending from <b className="text-foreground">{mail.from}</b>.</p>
        )}
        <dl className="facts">
          <div><dt>Waiting to send</dt><dd>{mail.pending}</dd></div>
          <div><dt>Sent in the last 7 days</dt><dd>{mail.sent7d}</dd></div>
          <div><dt>Failed after 5 tries</dt><dd className={mail.failed ? "text-red-700" : ""}>{mail.failed}</dd></div>
          <div><dt>Users without an email</dt><dd>{mail.usersWithoutEmail}</dd></div>
        </dl>
        {mail.usersWithoutEmail > 0 && <p className="mut mt-3">People without an email address cannot be emailed. Add their emails with the staff template in the upload above.</p>}
        {mail.recentFailures.length > 0 && (
          <ul className="list mt-5 text-sm">{mail.recentFailures.map((f, i) => (
            <li key={i} className="!py-2"><b className="font-semibold">{f.toEmail}</b> <span className="text-muted-foreground">· {f.subject} · {f.status === "FAILED" ? "failed" : `retrying (try ${f.attempts})`}</span><br /><span className="text-muted-foreground">{f.lastError}</span></li>
          ))}</ul>
        )}
        <form action={sendEmailsNowAction} className="mt-5"><button className="ghost">Send waiting emails now</button></form>
      </Section>

      <Section title="Expiry check">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="mut max-w-[62ch]">Runs automatically and creates in-app alerts for each site supervisor when a license is expired or within 60 days of expiry. Safe to run again: it never creates duplicates.</p>
          <form action={runCheckAction}><button className="ghost">Run the check now</button></form>
        </div>
      </Section>

      <Section title="Sites and clusters" meta="Move a site to another cluster to change which Senior Manager sees it">
        <div className="overflow-x-auto">
          <table>
            <thead><tr><th>Site</th><th>Supervisor</th><th>Cluster</th><th>Senior Manager</th><th>Move to cluster</th></tr></thead>
            <tbody>{a.sites.map((s) => (
              <tr key={s.id}>
                <td className="font-medium">{s.name}</td><td>{s.supervisor ?? "—"}</td><td>{s.cluster_name ?? <span className="text-muted-foreground">Unassigned</span>}</td><td>{a.clusters.find((c) => c.id === s.cluster_id)?.manager ?? "—"}</td>
                <td>
                  <form action={moveSiteAction} className="flex items-center gap-2"><input type="hidden" name="site" value={s.id} />
                    <select name="cluster" defaultValue={s.cluster_id ?? ""} aria-label={`Cluster for ${s.name}`} className="!w-36">{a.clusters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                    <button className="ghost btn-sm">Save</button></form>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Section>

      <Section title="Users and dashboard access" meta="Senior Managers see their own cluster; the DGM sees every site">
        <div className="overflow-x-auto">
          <table>
            <thead><tr><th>User</th><th>Role</th><th>Site or cluster</th><th>Dashboard access</th></tr></thead>
            <tbody>{a.users.filter((x) => x.role !== "SUPERVISOR").map((x) => (
              <tr key={x.id}>
                <td className="font-medium">{x.name}</td><td>{roleLabel(x.role)}</td><td>{x.cluster_name ?? "All"}</td>
                <td>
                  <form action={accessAction} className="flex items-center gap-3"><input type="hidden" name="uid" value={x.id} />
                    {x.dashboard_access
                      ? <><Badge variant="success">Granted</Badge><button className="ghost btn-sm" name="on" value="0" disabled={isTop(x)}>Revoke</button></>
                      : <><Badge variant="danger">Revoked</Badge><button className="btn-sm" name="on" value="1">Grant</button></>}
                  </form>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Section>
    </>
  );
}
