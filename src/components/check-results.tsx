import Link from "next/link";
import { Ban, CheckCircle2, Info, Users } from "lucide-react";
import type { CheckRow } from "@/lib/service";
import { joinAction } from "@/app/actions";

/** Blacklist-check results for a site supervisor: status only, never another site's driver record. */
export function CheckResults({ q, rows, error }: { q: string; rows: CheckRow[]; error?: string }) {
  if (!q) return null;
  if (error) return <div className="msg err" role="alert">{error}</div>;
  if (rows.length === 0)
    return (
      <div className="msg ok"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
        <span>No driver with the Driver ID, name or license number &ldquo;{q}&rdquo; exists in the company vault, so this driver is not blacklisted. Check the spelling, then add the driver as a new entry.</span></div>
    );
  return (
    <div>
      <ul className="divide-y border-y">
        {rows.map((r) =>
          r.status === "BLACKLISTED" ? (
            <li key={r.id} className="py-5">
              <div className="banner !mb-0" role="alert">
                <div className="flex items-center gap-2 text-lg font-semibold"><Ban className="h-5 w-5" />Blacklisted: {r.name} <span className="font-mono text-sm font-normal text-white/70">{r.code}</span></div>
                <p className="mt-2">Not eligible. Do not issue any task or work, and this driver <b className="text-white">cannot be added to any site</b>.</p>
                <p className="mt-3 border-t border-white/20 pt-3"><b className="text-white">Remark:</b> {r.remark}<br /><span className="mut">By {r.by} · {r.at ? new Date(r.at).toLocaleString() : ""}</span></p>
              </div>
            </li>
          ) : (
            <li key={r.id} className="flex flex-wrap items-center gap-x-5 gap-y-3 py-5">
              <CheckCircle2 className="h-6 w-6 shrink-0 text-success" />
              <div className="min-w-[220px] flex-1">
                <div className="font-display text-lg font-semibold">{r.name} <span className="font-mono text-sm font-normal text-muted-foreground">{r.code}</span></div>
                <div className="mut">
                  {r.status === "AVAILABLE" && "Not blacklisted and not assigned to any site. You can add this driver to your site."}
                  {r.status === "ACTIVE_ELSEWHERE" && "Not blacklisted, but currently active at another site. Their site supervisor must mark them inactive before you can add them."}
                  {r.status === "AT_MY_SITE" && "Not blacklisted and already active at your site."}
                </div>
              </div>
              {r.status === "AVAILABLE" && (
                <form action={joinAction}><input type="hidden" name="id" value={r.id} /><button><Users className="h-4 w-4" />Add to my site</button></form>
              )}
              {r.status === "AT_MY_SITE" && <Link href={`/drivers/${r.id}`} className="font-medium">Open driver</Link>}
            </li>
          )
        )}
      </ul>
      <p className="mut mt-4 flex items-start gap-2"><Info className="mt-0.5 h-4 w-4 shrink-0" />Only blacklist status is shown for drivers outside your site. Their other details are not visible to you.</p>
    </div>
  );
}
