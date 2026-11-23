import { requireUser } from "@/lib/auth";
import { isAdmin } from "@/lib/roles";
import { auditLog } from "@/lib/service";
import { AuditTable } from "@/components/tables";

export default async function Audit() {
  const u = await requireUser();
  if (!isAdmin(u)) return <div className="card">The audit trail is available to the Admin only.</div>;
  const rows = (await auditLog(u)).map((r) => ({ id: r.id, at: r.at.toISOString(), when: new Date(r.at).toLocaleString(), user: r.user_name ?? "System", action: r.action, driver: r.driver_name ?? "—", detail: r.detail ?? "" }));
  return (
    <>
      <h1>Audit trail</h1>
      <p className="mut">Append-only record of who did what and when. Filter any column.</p>
      <div className="card"><AuditTable rows={rows} /></div>
    </>
  );
}
