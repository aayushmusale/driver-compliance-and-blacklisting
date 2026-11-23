import Link from "next/link";
import { Search, X } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { searchDrivers, driversInSites, driverRows } from "@/lib/service";
import { PageHeader, Section } from "@/components/ui";
import { DriversTable } from "@/components/tables";

export default async function Drivers({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const u = await requireUser();
  const { q = "" } = await searchParams;
  const supervisor = u.role === "SUPERVISOR";
  // A site supervisor only ever receives their own site's drivers; the company vault is for Senior Managers and the DGM.
  const rows = driverRows(u, supervisor ? await driversInSites([u.site_id!]) : await searchDrivers(q));
  return (
    <>
      <PageHeader title={supervisor ? `Drivers of ${u.site_name}` : "Driver vault"}>
        {supervisor
          ? <>You see only your own site&apos;s drivers. To check whether anyone else is blacklisted, use <Link href="/check">Blacklist check</Link>.</>
          : "Search the whole company vault by name, driver ID, contact number or license number, then refine with the column filters."}
      </PageHeader>

      {!supervisor && (
        <form className="mb-10 flex max-w-2xl items-center gap-2" role="search">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input name="q" defaultValue={q} placeholder="Name, driver ID, phone or license number" aria-label="Search the driver vault" className="!min-h-12 !pl-10 !text-base" />
          </div>
          <button className="!min-h-12 !px-6">Search</button>
          {q && <Link href="/drivers" className="btn ghost !min-h-12" aria-label="Clear search"><X className="h-4 w-4" /></Link>}
        </form>
      )}

      <Section meta={q ? `Results for “${q}”` : `${rows.length} drivers`}>
        <DriversTable rows={rows} showSite={!supervisor} showCluster={!supervisor} />
      </Section>
    </>
  );
}
