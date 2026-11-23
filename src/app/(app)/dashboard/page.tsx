import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { isTop } from "@/lib/roles";
import { requireUser } from "@/lib/auth";
import { overview, listConcerns, driversInSites, driverRows, scopeSiteIds } from "@/lib/service";
import { PageHeader, Section, StatStrip, type Stat } from "@/components/ui";
import { DriversTable, SitesTable } from "@/components/tables";
import { DRIVER_PRESETS } from "@/components/driver-presets";
import { WARNING_DAYS } from "@/lib/status";

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ preset?: string }> }) {
  const u = await requireUser();
  if (u.role !== "SUPERVISOR" && !u.dashboard_access)
    return <PageHeader title="No dashboard access">Dashboard access has not been enabled for your login. Please contact the Admin.</PageHeader>;

  const { preset } = await searchParams;
  const initialPreset = DRIVER_PRESETS.some((p) => p.label === preset) ? preset : undefined;
  const o = await overview(u);
  const openConcerns = (await listConcerns(u)).filter((c) => c.status === "OPEN");
  const rows = driverRows(u, await driversInSites(await scopeSiteIds(u)));
  const title = isTop(u) ? "All sites" : u.role === "SENIOR_MANAGER" ? `${u.cluster_name} · my sites` : u.site_name;
  const reviewer = u.role !== "SUPERVISOR";

  const stats: Stat[] = [
    { value: o.tot.total, label: "Active drivers" },
    { value: o.tot.EXPIRED, label: "Licenses expired", tone: "red", href: "/dashboard?preset=Expired#drivers" },
    { value: o.tot.EXPIRING, label: `Expiring within ${WARNING_DAYS} days`, tone: "amber", href: "/dashboard?preset=Expiring%20soon#drivers" },
    { value: o.tot.UNVERIFIED, label: "Unverified, no scan confirmed", tone: "gray", href: "/dashboard?preset=Unverified#drivers" },
    { value: o.blacklisted.length, label: "Blacklisted", tone: "red", href: "/dashboard?preset=Blacklisted#drivers" },
    ...(reviewer ? [{ value: openConcerns.length, label: "Open concerns", tone: "amber", href: "/concerns?status=OPEN" } as Stat] : []),
  ];

  return (
    <>
      <PageHeader title={title}>
        License alerts start {WARNING_DAYS} days before expiry. License status, blacklist status and eligibility are tracked separately.
      </PageHeader>

      <StatStrip items={stats} />

      {reviewer && (
        <Section title="Sites" meta="Select a site to open all its drivers" className="mt-14">
          <div className="leg">
            <span><i style={{ background: "#c2281c" }} />Expired</span><span><i style={{ background: "#d98a14" }} />Expiring soon</span>
            <span><i style={{ background: "#b8b0a6" }} />No expiry date</span><span><i style={{ background: "#2e8a5b" }} />Valid</span>
          </div>
          <SitesTable rows={o.siteRows} showCluster={isTop(u)} />
        </Section>
      )}

      <Section id="drivers" title={u.role === "SUPERVISOR" ? `Drivers at ${u.site_name}` : isTop(u) ? "All drivers" : `Drivers in ${u.cluster_name}`} meta={`${rows.length} in total`} className="mt-14">
        <DriversTable key={initialPreset ?? "all"} rows={rows} showSite={u.role !== "SUPERVISOR"} showCluster={isTop(u)} initialPreset={initialPreset} />
      </Section>

      {reviewer && openConcerns.length > 0 && (
        <Section title="Open concerns" meta={<Link href="/concerns" className="inline-flex items-center gap-1 font-medium">Review all <ArrowRight className="h-3.5 w-3.5" /></Link>} className="mt-14">
          <ul className="list">
            {openConcerns.slice(0, 5).map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <Link href={`/drivers/${c.driver_id}`} className="font-semibold text-foreground no-underline hover:text-primary hover:underline">{c.driver_name}</Link>
                <span className="text-sm text-muted-foreground">{c.site_name}</span>
                <span className="basis-full text-[0.92rem] text-foreground/80">{c.text.length > 140 ? c.text.slice(0, 140) + "…" : c.text}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
