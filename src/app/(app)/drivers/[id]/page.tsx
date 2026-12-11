import Link from "next/link";
import { ChevronDown, FileText } from "lucide-react";
import { isAdmin, isTop } from "@/lib/roles";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import * as svc from "@/lib/service";
import { WARNING_DAYS, LICENSE_NO_HTML_PATTERN, LICENSE_NO_TITLE } from "@/lib/status";
import { LicenseBadge, BlacklistBadge, EligibilityBadge, Flash, BackLink, PageHeader, Section } from "@/components/ui";
import { Badge } from "@/components/ui/badge";
import { blacklistAction, concernAction, editDriverAction, joinAction, licenseAction, releaseAction } from "@/app/actions";

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => <div><dt>{label}</dt><dd>{children}</dd></div>;

/** Progressive disclosure for forms that are used now and then, so the record itself stays readable. */
function Disclosure({ title, defaultOpen, children }: { title: string; defaultOpen?: boolean; children: React.ReactNode }) {
  return (
    <details open={defaultOpen} className="group mt-6 border-t pt-4">
      <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold [&::-webkit-details-marker]:hidden">
        {title}<ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="pt-4">{children}</div>
    </details>
  );
}

export default async function DriverPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; err?: string }> }) {
  const u = await requireUser();
  const { id } = await params; const { ok, err } = await searchParams;
  const d = await svc.getDriver(Number(id));
  if (!d) notFound();
  const mayOpenDocument = svc.inScope(u, d); // the scan stays with the driver's site, Senior Manager, DGM and Admin
  const own = svc.isOwnSiteDriver(u, d);
  const [remark, bl, sites, lic, hold] = await Promise.all([
    d.blacklisted ? svc.latestRemark(d.id) : null,
    svc.blacklistHistory(d.id),
    svc.siteHistory(d.id),
    svc.licenseDetail(d.id),
    own ? svc.concernCooldown(d.id) : null,
  ]);
  const canViewDoc = mayOpenDocument && lic?.has_file;
  const canUpdateLicense = own || isAdmin(u);
  const canActOnBlacklist = svc.canBlacklist(u, d);

  return (
    <>
      <BackLink href="/drivers">Driver vault</BackLink>
      <Flash ok={ok} err={err} />

      {d.blacklisted ? (
        <div className="banner" role="alert">
          <p className="!text-white text-lg font-semibold">Blacklisted: ineligible and inactive</p>
          <p className="mt-1">Do not issue any task or work. This driver cannot be added to any site.</p>
          {remark && <p className="mt-3 border-t border-white/20 pt-3"><b className="text-white">Remark:</b> {remark.remark}<br /><span className="mut">By {remark.by_name} · {new Date(remark.at).toLocaleString()}</span></p>}
        </div>
      ) : null}

      <header className="mb-10">
        <div className="flex flex-wrap items-baseline gap-x-4">
          <h1 className="!mb-0">{d.name}</h1>
          <span className="font-mono text-sm text-muted-foreground">{d.driver_code}</span>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-7 gap-y-2">
          <LicenseBadge expiry={d.lic_expiry} verified={d.lic_verified} />
          <BlacklistBadge on={d.blacklisted} />
          <EligibilityBadge blacklisted={d.blacklisted} />
          {d.site_name ? <Badge variant="success">Active at {d.site_name}</Badge> : <Badge variant="neutral">Inactive, last at {d.last_site_name}</Badge>}
        </div>
        <dl className="facts mt-8 border-t pt-6">
          <Fact label="Phone">{d.phone || <span className="font-normal text-muted-foreground">Not on record</span>}</Fact>
          <Fact label="Location">{d.location || "—"}</Fact>
          <Fact label="Unit">{d.unit || <span className="font-normal text-muted-foreground">Not on record</span>}</Fact>
          <Fact label="Cluster">{d.cluster_name ?? "—"}</Fact>
          {(isTop(u) || u.role === "SENIOR_MANAGER") && d.site_name && (
            <Fact label={d.site_supervisors?.includes(",") ? "Site supervisors" : "Site supervisor"}>{d.site_supervisors ?? <span className="font-normal text-muted-foreground">None assigned</span>}</Fact>
          )}
        </dl>
      </header>

      <div className="grid gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-12">
          <Section title="License" className="mt-0">
            <dl className="facts">
              <Fact label="Number"><span className="font-mono">{d.lic_number ?? "—"}</span></Fact>
              <Fact label="Expires">{d.lic_expiry ?? "—"}{d.lic_expiry && <span className="block text-xs font-normal text-muted-foreground">Alerts start {WARNING_DAYS} days before</span>}</Fact>
              <Fact label="Added by">{lic?.added_name ?? "—"}</Fact>
              <Fact label="Verified by">{lic?.verified_name ?? "—"}{lic?.verified_at && <span className="block text-xs font-normal text-muted-foreground">{new Date(lic.verified_at).toLocaleDateString()}</span>}</Fact>
            </dl>
            {canViewDoc && <p className="mt-5"><a href={`/api/files/${d.id}`} target="_blank" className="inline-flex items-center gap-2 font-medium"><FileText className="h-4 w-4" />View license document <span className="font-normal text-muted-foreground">{lic?.file_name}</span></a></p>}
            {!mayOpenDocument && lic?.has_file && <p className="mut mt-4">The license document is visible to the driver&apos;s site and its Senior Manager.</p>}
            {canUpdateLicense && (
              <Disclosure title="Renew, update or verify the license" defaultOpen={!d.lic_number}>
                <form className="f max-w-lg" action={licenseAction}>
                  <input type="hidden" name="id" value={d.id} />
                  <label>License number (15 letters and digits)<input name="number" defaultValue={d.lic_number ?? ""} maxLength={15} minLength={15} pattern={LICENSE_NO_HTML_PATTERN} title={LICENSE_NO_TITLE} /></label>
                  <label>Expiry date<input type="date" name="expiry" defaultValue={d.lic_expiry ?? ""} /></label>
                  <label>New or updated document<input type="file" name="file" accept="image/*,application/pdf" /></label>
                  <label className="row"><input type="checkbox" name="confirm" defaultChecked={!!d.lic_verified} /> I have compared this with the document and confirm it is correct</label>
                  <div><button>Save license</button></div>
                </form>
              </Disclosure>
            )}
          </Section>

          <Section title="Site assignment">
            <table>
              <thead><tr><th>Site</th><th>Status</th><th>From</th><th>To</th></tr></thead>
              <tbody>{sites.map((a) => (
                <tr key={a.id}><td className="font-medium">{a.site_name}</td><td>{a.active ? <Badge variant="success">Active</Badge> : <Badge variant="neutral">Inactive</Badge>}</td><td className="whitespace-nowrap">{a.from_date}</td><td className="whitespace-nowrap">{a.to_date ?? "—"}</td></tr>
              ))}</tbody>
            </table>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              {svc.canRelease(u, d) && <form action={releaseAction}><input type="hidden" name="id" value={d.id} /><button className="ghost">Driver left {d.site_name}: mark inactive</button></form>}
              {u.role === "SUPERVISOR" && !d.site_id && !d.blacklisted && <form action={joinAction}><input type="hidden" name="id" value={d.id} /><button>Driver joined my site: add as active</button></form>}
              {u.role === "SUPERVISOR" && d.blacklisted && <Badge variant="danger">Cannot be added to a site: blacklisted</Badge>}
              {u.role === "SUPERVISOR" && d.site_id && d.site_id !== u.site_id && <span className="mut">Active at {d.site_name}. Their supervisor must mark them inactive before you can add them.</span>}
            </div>
          </Section>

          <Section title="Blacklist history">
            {bl.length === 0 ? <p className="mut">No blacklist events.</p> : (
              <ul className="timeline">{bl.map((e) => (
                <li key={e.id}>
                  <div className="flex flex-wrap items-center gap-x-3"><Badge variant={e.action === "BLACKLIST" ? "solidDanger" : "success"}>{e.action}</Badge><span className="text-sm text-muted-foreground">{new Date(e.at).toLocaleString()} · {e.by_name} ({e.role.replace("_", " ").toLowerCase()})</span></div>
                  <p className="mt-1">&ldquo;{e.remark}&rdquo;</p>
                </li>
              ))}</ul>
            )}
          </Section>
        </div>

        <aside className="space-y-10 lg:border-l lg:pl-10">
          {own && (
            <section>
              <h2>Raise a concern</h2>
              <p className="mut mb-4">Goes to your Senior Manager with a saved record. Be factual and professional. Only one concern per driver can be open at a time for 7 days.</p>
              {hold ? (
                <div className="msg warn !mb-0" role="status"><span>{hold.message}</span></div>
              ) : (
                <form className="f" action={concernAction}><input type="hidden" name="id" value={d.id} />
                  <textarea name="text" required placeholder="Describe the concern…" aria-label="Concern" /><div><button className="navy">Raise concern</button></div></form>
              )}
            </section>
          )}

          {canActOnBlacklist && (
            <section>
              <h2>{d.blacklisted ? "Unblock driver" : "Blacklist driver"}</h2>
              <p className="mut mb-4">{isTop(u) ? "As DGM or Admin you can act on any driver." : "You can act on drivers in your own cluster."} A remark is mandatory and is visible to supervisors at all sites.</p>
              <form className="f" action={blacklistAction}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="mode" value={d.blacklisted ? "unblock" : "blacklist"} />
                <textarea name="remark" required placeholder="Remark (factual, professional)…" aria-label="Remark" />
                <div><button className={d.blacklisted ? "" : "red"}>{d.blacklisted ? "Unblock driver" : "Blacklist and make ineligible"}</button></div></form>
            </section>
          )}

          {u.role === "SUPERVISOR" && !own && <p className="mut">You can view this driver, but only the driver&apos;s own site supervisor can update the license or raise concerns. Blacklisting is done by Senior Managers and the DGM.</p>}

          {svc.canEditDriver(u, d) && (
            <section>
              <h2>{svc.canEditAllDetails(u, d) ? "Correct driver details" : "Add the missing contact number"}</h2>
              <form className="f mt-3" action={editDriverAction}>
                <input type="hidden" name="id" value={d.id} />
                <label>Name<input name="name" defaultValue={d.name} readOnly={!svc.canEditAllDetails(u, d)} /></label>
                <label>Phone<input name="phone" defaultValue={d.phone ?? ""} required inputMode="tel" /></label>
                <label>Location<input name="location" defaultValue={d.location} readOnly={!svc.canEditAllDetails(u, d)} /></label>
                <div><button className="ghost">Save correction</button></div>
              </form>
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
