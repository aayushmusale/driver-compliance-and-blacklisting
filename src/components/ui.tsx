import Link from "next/link";
import { ArrowLeft, Ban, CheckCircle2, Info, ShieldCheck, ShieldX, XCircle } from "lucide-react";
import { licenseStatus, LICENSE_LABEL, daysLeft, type LicenseStatus } from "@/lib/status";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const LIC_VARIANT = { VALID: "success", EXPIRING: "warning", EXPIRED: "danger", PENDING: "neutral" } as const;

/** License status comes from the date; "Unverified" is a quiet second word, never a second pill. */
export function LicenseBadge({ expiry, verified }: { expiry?: string | null; verified?: number | null }) {
  const st: LicenseStatus = licenseStatus({ expiry, verified });
  const d = daysLeft(expiry);
  const extra = st === "EXPIRING" ? ` · ${d}d left` : st === "EXPIRED" ? ` · ${-d!}d ago` : "";
  return (
    <span className="inline-flex flex-nowrap items-center gap-x-2.5">
      <Badge variant={LIC_VARIANT[st]}>{LICENSE_LABEL[st]}{extra}</Badge>
      {!verified && <span className="text-xs text-muted-foreground" title="Not yet confirmed against a license scan">Unverified</span>}
    </span>
  );
}

// The normal state is quiet; only the exception is loud.
export const BlacklistBadge = ({ on, compact }: { on: number; compact?: boolean }) =>
  on ? <Badge variant="solidDanger"><Ban className="h-3 w-3" />Blacklisted</Badge>
    : compact ? <span className="text-muted-foreground" title="Not blacklisted">&mdash;<span className="sr-only">Not blacklisted</span></span>
    : <span className="text-[0.8rem] text-muted-foreground">Not blacklisted</span>;

export const EligibilityBadge = ({ blacklisted }: { blacklisted: number }) =>
  blacklisted
    ? <span className="inline-flex items-center gap-1.5 text-[0.8rem] font-semibold text-red-800"><ShieldX className="h-3.5 w-3.5" />Not eligible</span>
    : <span className="inline-flex items-center gap-1.5 text-[0.8rem] font-medium text-success"><ShieldCheck className="h-3.5 w-3.5" />Eligible</span>;

export function Flash({ ok, err }: { ok?: string; err?: string }) {
  if (!ok && !err) return null;
  const Icon = err ? XCircle : CheckCircle2;
  return <div className={`msg ${err ? "err" : "ok"}`} role={err ? "alert" : "status"}><Icon className="mt-0.5 h-4 w-4 shrink-0" />{err ?? ok}</div>;
}

/** Title block at the top of every page. */
export function PageHeader({ title, children, actions }: { title: React.ReactNode; children?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="page-head">
      <div><h1>{title}</h1>{children && <p>{children}</p>}</div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** A titled group on a hairline rule. Replaces the boxed card. */
export function Section({ title, meta, children, id, className }: { title?: React.ReactNode; meta?: React.ReactNode; children: React.ReactNode; id?: string; className?: string }) {
  return (
    <section id={id} className={cn("sec scroll-mt-6", className)}>
      {title && <div className="sec-h"><h2>{title}</h2>{meta && <div className="meta">{meta}</div>}</div>}
      {children}
    </section>
  );
}

export const BackLink = ({ href, children }: { href: string; children: React.ReactNode }) =>
  <Link href={href} className="back"><ArrowLeft className="h-4 w-4" />{children}</Link>;

export type Stat = { label: string; value: number | string; tone?: "default" | "red" | "amber" | "gray" | "green"; href?: string };
const DOT: Record<NonNullable<Stat["tone"]>, string> = { default: "bg-foreground/40", red: "bg-red-600", amber: "bg-amber-500", gray: "bg-stone-400", green: "bg-emerald-600" };

/** The headline counts as one ruled strip. Each figure can open the filtered list it counts. */
export function StatStrip({ items }: { items: Stat[] }) {
  return (
    <dl className="stats">
      {items.map((s) => {
        const body = (
          <>
            <dd className={cn("stat-v", Number(s.value) > 0 && s.tone === "red" && "text-red-700", Number(s.value) > 0 && s.tone === "amber" && "text-amber-700")}>{s.value}</dd>
            <dt className="stat-l"><i className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOT[s.tone ?? "default"])} />{s.label}</dt>
          </>
        );
        return s.href
          ? <Link key={s.label} href={s.href} className="stat stat-link">{body}</Link>
          : <div key={s.label} className="stat">{body}</div>;
      })}
    </dl>
  );
}

export function StatusBar({ c }: { c: { VALID: number; EXPIRING: number; EXPIRED: number; PENDING: number; total: number } }) {
  const t = Math.max(c.total, 1);
  const seg = (n: number, color: string) => <i style={{ width: `${(n / t) * 100}%`, background: color }} title={String(n)} />;
  return <div className="bar">{seg(c.EXPIRED, "#c2281c")}{seg(c.EXPIRING, "#d98a14")}{seg(c.PENDING, "#b8b0a6")}{seg(c.VALID, "#2e8a5b")}</div>;
}

export const DriverLink = ({ id, children }: { id: number; children: React.ReactNode }) => <Link href={`/drivers/${id}`} className="font-semibold text-foreground no-underline hover:text-primary hover:underline">{children}</Link>;

export const Note = ({ children }: { children: React.ReactNode }) =>
  <div className="mb-4 flex items-start gap-2 text-sm text-muted-foreground"><Info className="mt-0.5 h-4 w-4 shrink-0" />{children}</div>;
