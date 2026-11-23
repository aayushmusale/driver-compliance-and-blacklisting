import Link from "next/link";
import { Inbox } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { listConcerns } from "@/lib/service";
import { resolveConcernAction } from "@/app/actions";
import { Flash, PageHeader } from "@/components/ui";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export default async function Concerns({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; status?: string; site?: string }> }) {
  const u = await requireUser();
  const { ok, err, status = "", site = "" } = await searchParams;
  const all = await listConcerns(u);
  const rows = all.filter((c) => (!status || c.status === status) && (!site || c.site_name === site));
  const sites = [...new Set(all.map((c) => c.site_name))];
  const reviewer = u.role !== "SUPERVISOR";
  const href = (s: string, st: string) => `/concerns?${new URLSearchParams({ ...(s ? { status: s } : {}), ...(st ? { site: st } : {}) })}`;
  const chip = (label: string, s: string, st: string) => {
    const on = s === status && st === site;
    return <Link key={label} href={href(s, st)} aria-current={on ? "true" : undefined} className={cn("btn btn-sm", on ? "navy" : "ghost")}>{label}</Link>;
  };
  return (
    <>
      <PageHeader title={reviewer ? "Concerns inbox" : "Concerns I raised"}>
        {reviewer ? "Concerns raised by site supervisors, routed to the Senior Manager of the cluster." : "Concerns you raised about drivers at your site, and how they were handled."}
      </PageHeader>
      <Flash ok={ok} err={err} />

      <div className="mb-8 flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
          {chip("All", "", site)}{chip("Open", "OPEN", site)}{chip("Resolved", "RESOLVED", site)}{chip("Dismissed", "DISMISSED", site)}
        </div>
        {reviewer && sites.length > 1 && (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by site">
            {chip("All sites", status, "")}{sites.map((s) => chip(s, status, s))}
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="flex flex-col items-center gap-3 border-y py-16 text-center">
          <Inbox className="h-8 w-8 text-muted-foreground/60" />
          <p className="font-medium">No concerns here</p>
          <p className="mut max-w-sm">{u.role === "SUPERVISOR" ? "Open a driver at your site and use “Raise a concern” to report something." : "Nothing matches this filter."}</p>
        </div>
      ) : (
        <ul className="list">
          {rows.map((c) => (
            <li key={c.id} className="!py-6">
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <Badge variant={c.status === "OPEN" ? "warning" : "neutral"}>{c.status}</Badge>
                <Link href={`/drivers/${c.driver_id}`} className="font-display text-lg font-semibold text-foreground no-underline hover:text-primary hover:underline">{c.driver_name}</Link>
                <span className="text-sm text-muted-foreground">{c.site_name} · raised by {c.raised_name} · {new Date(c.created_at).toLocaleString()}</span>
              </div>
              <p className="mt-2 max-w-[70ch]">{c.text}</p>
              {c.resolution && <p className="mut mt-2 max-w-[70ch]"><b className="font-semibold text-foreground">Resolution:</b> {c.resolution}</p>}
              {reviewer && c.status === "OPEN" && (
                <form className="f mt-5 max-w-xl" action={resolveConcernAction}>
                  <input type="hidden" name="cid" value={c.id} />
                  <textarea name="note" required placeholder="Resolution note, for example: blacklisted after review, or no action needed" aria-label="Resolution note" />
                  <div className="flex flex-wrap items-center gap-2">
                    <button name="status" value="RESOLVED">Mark resolved</button>
                    <button name="status" value="DISMISSED" className="ghost">Dismiss, no action</button>
                    <Link className="btn red" href={`/drivers/${c.driver_id}`}>Open driver to blacklist</Link>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
