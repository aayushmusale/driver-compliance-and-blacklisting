import Link from "next/link";
import { Search } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { blacklistCheck } from "@/lib/service";
import { addDriverAction } from "@/app/actions";
import { Flash, PageHeader, Section } from "@/components/ui";
import { CheckResults } from "@/components/check-results";
import { AddDriverForm } from "@/components/add-driver-form";

export default async function NewDriver({ searchParams }: { searchParams: Promise<{ q?: string; err?: string }> }) {
  const u = await requireUser();
  const { q = "", err } = await searchParams;
  if (u.role !== "SUPERVISOR") return <PageHeader title="Add a driver">Only site supervisors add drivers.</PageHeader>;
  const res = await blacklistCheck(u, q);
  const blocked = res.rows.some((r) => r.status === "BLACKLISTED");
  return (
    <>
      <PageHeader title={`Add a driver to ${u.site_name}`}>Every new driver starts with a blacklist check. Only a driver who is not already in the company vault is added as a new entry.</PageHeader>
      <Flash err={err} />

      <div className="max-w-3xl">
        <Section title="1. Blacklist check" meta="Always first" className="mt-0">
          <form className="flex items-center gap-2" role="search">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input name="q" defaultValue={q} placeholder="Driver ID, name or license number" aria-label="Driver ID, name or license number" className="!min-h-12 !pl-10 !text-base" />
            </div>
            <button className="!min-h-12 !px-6">Check</button>
            {q && <Link href="/drivers/new" className="btn ghost !min-h-12">Clear</Link>}
          </form>
          <p className="mut mt-3">Use the exact Driver ID, name or license number. Blacklisted drivers cannot be added to any site.</p>
          <div className="mt-6"><CheckResults q={q} rows={res.rows} error={res.error} /></div>
        </Section>

        {blocked ? (
          <div className="msg err mt-12" role="alert"><span><b>A matching driver is blacklisted.</b> If this is a different person, change the search (for example the driver ID) and check again before adding.</span></div>
        ) : (
          <Section title="2. New driver and license" meta="For drivers not yet in the vault">
            <AddDriverForm action={addDriverAction} defaultCode={/^\w+$/.test(q) ? q : ""} />
          </Section>
        )}
      </div>
    </>
  );
}
