import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import * as svc from "@/lib/service";
import { BackLink, PageHeader, Section, StatStrip } from "@/components/ui";
import { DriversTable } from "@/components/tables";
import { Badge } from "@/components/ui/badge";
import { WARNING_DAYS } from "@/lib/status";

export default async function SitePage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const site = await svc.getSite(Number((await params).id));
  if (!site) notFound();
  if (!svc.canViewSite(u, site)) return <PageHeader title="No access">This site is outside your responsibility.</PageHeader>;

  const drivers = await svc.driversInSites([site.id]);
  const rows = svc.driverRows(u, drivers);
  const counts = { total: 0, EXPIRED: 0, EXPIRING: 0, UNVERIFIED: 0 };
  rows.filter((r) => r.active === "Active").forEach((r) => {
    counts.total++;
    if (r.license_status === "Expired") counts.EXPIRED++;
    else if (r.license_status === "Expiring soon") counts.EXPIRING++;
    if (r.verification === "Unverified") counts.UNVERIFIED++;
  });
  const blacklisted = rows.filter((r) => r.blacklisted_n).length;
  const concerns = (await svc.listConcerns(u)).filter((c) => c.site_id === site.id);
  const moves = await svc.siteMovements(site.id);

  return (
    <>
      {u.role !== "SUPERVISOR" && <BackLink href="/dashboard">Dashboard</BackLink>}
      <PageHeader title={site.name}>
        {site.cluster_name} · Supervisor: {site.supervisor ?? "none assigned"} · Senior Manager: {site.manager ?? "none assigned"}
      </PageHeader>

      <StatStrip items={[
        { value: counts.total, label: "Active drivers" },
        { value: counts.EXPIRED, label: "Licenses expired", tone: "red" },
        { value: counts.EXPIRING, label: `Expiring within ${WARNING_DAYS} days`, tone: "amber" },
        { value: counts.UNVERIFIED, label: "Unverified, no scan confirmed", tone: "gray" },
        { value: blacklisted, label: "Blacklisted, last at this site", tone: "red" },
        { value: concerns.filter((c) => c.status === "OPEN").length, label: "Open concerns", tone: "amber" },
      ]} />

      <Section title="Drivers" meta={`${rows.length} in total`} className="mt-14">
        <DriversTable rows={rows} showSite={false} />
      </Section>

      <div className="mt-14 grid gap-x-16 gap-y-12 lg:grid-cols-2">
        <Section title="Concerns from this site" meta={<Link href="/concerns" className="inline-flex items-center gap-1 font-medium">Inbox <ArrowRight className="h-3.5 w-3.5" /></Link>} className="mt-0">
          {concerns.length === 0 ? <p className="mut">None raised.</p> : (
            <ul className="list !border-t-0">
              {concerns.slice(0, 6).map((c) => (
                <li key={c.id} className="space-y-1">
                  <div className="flex items-center gap-3"><Badge variant={c.status === "OPEN" ? "warning" : "neutral"}>{c.status}</Badge><b className="font-semibold">{c.driver_name}</b></div>
                  <p className="text-sm text-foreground/80">{c.text.length > 120 ? c.text.slice(0, 120) + "…" : c.text}</p>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="Recent joins and exits" className="mt-0">
          {moves.length === 0 ? <p className="mut">No movement yet.</p> : (
            <ul className="timeline">{moves.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-x-3">
                <Link href={`/drivers/${m.driver_id}`} className="font-medium text-foreground no-underline hover:text-primary hover:underline">{m.driver_name}</Link>
                {m.active ? <Badge variant="success">Joined {m.from_date}</Badge> : <Badge variant="neutral">Left {m.to_date}</Badge>}
              </li>
            ))}</ul>
          )}
        </Section>
      </div>
    </>
  );
}
