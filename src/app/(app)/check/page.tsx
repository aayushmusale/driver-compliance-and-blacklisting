import Link from "next/link";
import { ArrowRight, Search } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { blacklistCheck } from "@/lib/service";
import { CheckResults } from "@/components/check-results";
import { PageHeader } from "@/components/ui";

export default async function Check({ searchParams }: { searchParams: Promise<{ q?: string; err?: string }> }) {
  const u = await requireUser();
  const { q = "", err } = await searchParams;
  const res = await blacklistCheck(u, q);
  return (
    <>
      <PageHeader title="Blacklist check">
        Before adding a driver, check whether they are blacklisted. Search by exact Driver ID, name or license number. You see only the blacklist status and remark; other sites&apos; driver records stay private.
      </PageHeader>
      {err && <div className="msg err" role="alert">{err}</div>}

      <form className="mb-10 flex max-w-2xl items-center gap-2" role="search">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input name="q" defaultValue={q} placeholder="Driver ID, name or license number" aria-label="Driver ID, name or license number" className="!min-h-12 !pl-10 !text-base" autoFocus />
        </div>
        <button className="!min-h-12 !px-6">Check</button>
        {q && <Link href="/check" className="btn ghost !min-h-12">Clear</Link>}
      </form>

      <div className="max-w-3xl">
        <CheckResults q={q} rows={res.rows} error={res.error} />
        {u.role === "SUPERVISOR" && q && res.rows.every((r) => r.status !== "BLACKLISTED") && !res.error && (
          <p className="mt-8"><Link href="/drivers/new" className="btn">Continue to add a new driver <ArrowRight className="h-4 w-4" /></Link></p>
        )}
      </div>
    </>
  );
}
