import { requireUser } from "@/lib/auth";
import { searchDrivers, driverRows } from "@/lib/service";
import { PageHeader } from "@/components/ui";
import { DriversTable } from "@/components/tables";

export default async function Drivers({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const u = await requireUser();
  const { q = "" } = await searchParams;
  // The driver vault is the complete list of drivers, open to every signed-in user. Acting on a driver is still limited by role and site.
  // Everything is loaded once; the search box in the table filters it as you type (a link with ?q= opens it pre-filled).
  const rows = driverRows(u, await searchDrivers(""));
  return (
    <>
      <PageHeader title="Driver vault">
        Every driver in the company, with license status and whether they are blacklisted.{u.role === "SUPERVISOR" ? " You can act only on drivers at your own site." : ""}
      </PageHeader>
      <DriversTable key={q} rows={rows} showSite showCluster large initialQuery={q} />
    </>
  );
}
