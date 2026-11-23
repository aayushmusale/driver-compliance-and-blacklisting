import { requireUser, roleLabel } from "@/lib/auth";
import { isAdmin, isTop } from "@/lib/roles";
import { adminData } from "@/lib/service";
import { accessAction, moveSiteAction, runCheckAction } from "@/app/actions";
import { Flash, PageHeader, Section } from "@/components/ui";
import { Badge } from "@/components/ui/badge";

export default async function Admin({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const u = await requireUser();
  const { ok, err } = await searchParams;
  if (!isAdmin(u)) return <PageHeader title="Admin">Admin is available to the Admin only.</PageHeader>;
  const a = await adminData();
  return (
    <>
      <PageHeader title="Admin">Site and cluster mapping, who can open the dashboard, and the license expiry check.</PageHeader>
      <Flash ok={ok} err={err} />

      <Section title="Expiry check" className="mt-0">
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
