import { requireUser } from "@/lib/auth";
import { isAdmin } from "@/lib/roles";
import { auditLog } from "@/lib/service";
import { AuditTable } from "@/components/tables";
import { PageHeader } from "@/components/ui";

export default async function Audit() {
  const u = await requireUser();
  if (!isAdmin(u)) return <PageHeader title="Audit trail">The audit trail is available to the Admin only.</PageHeader>;
  const rows = (await auditLog(u)).map((r) => ({ id: r.id, at: r.at.toISOString(), when: new Date(r.at).toLocaleString(), user: r.user_name ?? "System", action: r.action, driver: r.driver_name ?? "—", detail: r.detail ?? "" }));
  return (
    <>
      <PageHeader title="Audit trail">An append-only record of who did what and when. It shows the latest 200 entries; filter any column.</PageHeader>
      <AuditTable rows={rows} />
    </>
  );
}
