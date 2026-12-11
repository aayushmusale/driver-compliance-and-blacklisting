"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, FilterX, Search, SlidersHorizontal } from "lucide-react";
import { LicenseBadge, BlacklistBadge, EligibilityBadge, StatusBar } from "@/components/ui";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type Kind = "text" | "driver" | "site" | "license" | "blacklist" | "eligibility" | "active" | "bar" | "num" | "mono";
export type Col = {
  key: string; label: string; kind?: Kind;
  filter?: "text" | "select" | "num" | "none";
  options?: string[];            // fixed order for select filters (otherwise derived from the data)
  sortKey?: string;              // row field used for sorting (defaults to key)
  className?: string;            // extra classes for this column's header and cells (width, nowrap)
  filterKey?: string;            // select filter over a row field that holds a LIST (e.g. every unit of a site): a row matches if any item is chosen
  hidden?: boolean;              // hidden until the user turns it on in "Columns" (filters on it still work)
};
export type Preset = { label: string; filters: Record<string, string> }; // select values may be "A|B" (any of)
type Row = Record<string, any>;

const ALL = "";

function matchNum(v: number, expr: string) {
  const m = expr.trim().match(/^(>=|<=|>|<|=)?\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return true;
  const n = Number(m[2]);
  switch (m[1]) { case ">": return v > n; case "<": return v < n; case ">=": return v >= n; case "<=": return v <= n; default: return v === n; }
}

function Cell({ col, row }: { col: Col; row: Row }) {
  const v = row[col.key];
  switch (col.kind) {
    case "driver": return <Link href={`/drivers/${row.id}`} className="font-semibold text-foreground no-underline hover:text-primary hover:underline">{v}</Link>;
    case "site": return row.site_id && row.site_link !== false ? <Link href={`/sites/${row.site_id}`} className="font-semibold text-foreground no-underline hover:text-primary hover:underline">{v}</Link> : <>{v}</>;
    case "license": return <LicenseBadge expiry={row.expiry_raw} verified={row.verified} />;
    case "blacklist": return <BlacklistBadge on={row.blacklisted_n} compact />;
    case "eligibility": return <EligibilityBadge blacklisted={row.blacklisted_n} />;
    case "active": return <Badge variant={v === "Active" ? "success" : "neutral"}>{v}</Badge>;
    case "bar": return <StatusBar c={row.mix} />;
    case "mono": return <span className="font-mono text-[0.78rem] tracking-tight text-foreground/80">{v}</span>;
    default: return <>{v}</>;
  }
}

export function DataTable({ columns, rows, presets = [], pageSize = 12, searchPlaceholder = "Search this table…", empty = "No rows match the filters.", initialPreset, initialQuery = "", large = false, noun = "rows" }:
  { columns: Col[]; rows: Row[]; presets?: Preset[]; pageSize?: number; searchPlaceholder?: string; empty?: string; initialPreset?: string; initialQuery?: string; large?: boolean; noun?: string }) {
  const [f, setF] = useState<Record<string, string>>(() => presets.find((p) => p.label === initialPreset)?.filters ?? {});
  const [q, setQ] = useState(initialQuery);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [page, setPage] = useState(0);
  const [off, setOff] = useState<Set<string>>(() => new Set(columns.filter((c) => c.hidden).map((c) => c.key)));
  const shown = columns.filter((c) => !off.has(c.key));
  const togglable = columns.slice(1); // the first column always stays

  const options = useMemo(() => {
    const o: Record<string, string[]> = {};
    for (const c of columns) if (c.filter === "select") o[c.key] = c.options ?? [...new Set(rows.flatMap((r) => (c.filterKey ? (r[c.filterKey] as string[]) : [String(r[c.key])])))].sort();
    return o;
  }, [columns, rows]);

  const filtered = useMemo(() => {
    const out = rows.filter((r) => {
      for (const c of columns) {
        const val = f[c.key];
        if (!val) continue;
        if (c.filter === "select") { const have = c.filterKey ? (r[c.filterKey] as string[]) : [String(r[c.key])]; if (!val.split("|").some((x) => have.includes(x))) return false; }
        else if (c.filter === "num") { if (!matchNum(Number(r[c.key]), val)) return false; }
        else if (!String(r[c.key]).toLowerCase().includes(val.toLowerCase())) return false;
      }
      if (q) {
        const hay = columns.map((c) => String(r[c.key])).join(" ").toLowerCase();
        if (!hay.includes(q.toLowerCase())) return false;
      }
      return true;
    });
    if (sort) {
      const col = columns.find((c) => c.key === sort.key)!;
      const k = col.sortKey ?? col.key;
      out.sort((a, b) => {
        const x = a[k], y = b[k];
        return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir;
      });
    }
    return out;
  }, [rows, columns, f, q, sort]);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const cur = Math.min(page, pages - 1);
  const view = filtered.slice(cur * pageSize, cur * pageSize + pageSize);
  const active = Object.values(f).some(Boolean) || !!q;
  const setFilter = (k: string, v: string) => { setF((p) => ({ ...p, [k]: v })); setPage(0); };
  const clear = () => { setF({}); setQ(""); setPage(0); };
  const presetOn = (p: Preset) => Object.keys(p.filters).length === Object.values(f).filter(Boolean).length && Object.entries(p.filters).every(([k, v]) => f[k] === v);

  return (
    <div>
      {/* Finding (search, count, columns) is one row; narrowing by status (quick filters) is a second row directly under it. */}
      <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-3", presets.length ? "mb-3" : "mb-5")}>
        <div className={cn("relative min-w-0 flex-1", large ? "basis-full sm:basis-[22rem] sm:max-w-xl" : "basis-64 sm:max-w-xs")}>
          <Search className={cn("pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground", large ? "left-3.5 h-4 w-4" : "left-3 h-4 w-4")} />
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder={searchPlaceholder} aria-label={searchPlaceholder} className={large ? "!min-h-12 !pl-10 !text-base" : "!pl-9"} />
        </div>
        {active && <button type="button" onClick={clear} className="plain btn-sm !text-muted-foreground"><FilterX className="h-3.5 w-3.5" />Clear</button>}
        <div className="ml-auto flex items-center gap-4">
          <span className="text-sm text-muted-foreground tabular-nums">{filtered.length === rows.length ? `${rows.length} ${noun}` : `${filtered.length} of ${rows.length} ${noun}`}</span>
          {columns.some((c) => c.hidden) && (
            <details className="relative">
              <summary className="btn ghost btn-sm cursor-pointer list-none [&::-webkit-details-marker]:hidden"><SlidersHorizontal className="h-3.5 w-3.5" />Columns</summary>
              <div className="absolute right-0 z-20 mt-2 max-h-80 w-56 overflow-y-auto rounded-xl border bg-card p-2 shadow-lg">
                {togglable.map((c) => (
                  <label key={c.key} className="row !flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm font-normal hover:bg-muted">
                    <input type="checkbox" checked={!off.has(c.key)} onChange={() => setOff((p) => { const n = new Set(p); n.has(c.key) ? n.delete(c.key) : n.add(c.key); return n; })} />{c.label}
                  </label>
                ))}
              </div>
            </details>
          )}
        </div>
      </div>
      {presets.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center gap-2" role="group" aria-label="Quick filters">
          {presets.map((p) => (
            <button key={p.label} type="button" aria-pressed={presetOn(p)} onClick={() => { setF(presetOn(p) ? {} : p.filters); setPage(0); }}
              className={cn("btn-sm", presetOn(p) ? "navy" : "ghost")}>{p.label}</button>
          ))}
        </div>
      )}

      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>{shown.map((c) => {
              const on = sort?.key === c.key;
              const Icon = !on ? ArrowUpDown : sort!.dir === 1 ? ArrowUp : ArrowDown;
              return (
                <th key={c.key} className={c.className}>
                  <button type="button" onClick={() => setSort(on && sort!.dir === -1 ? null : { key: c.key, dir: on ? -1 : 1 })}
                    className={cn("plain !inline-flex !gap-1 !text-xs !font-semibold", on ? "!text-foreground" : "!text-muted-foreground")}>
                    {c.label}<Icon className={`h-3 w-3 ${on ? "text-primary" : "opacity-40"}`} />
                  </button>
                </th>
              );
            })}</tr>
            <tr>{shown.map((c) => (
              <th key={c.key} className={cn("!h-auto !pb-2 !pt-0", c.className)}>
                {c.filter === "select" ? (
                  <select value={f[c.key] ?? ALL} onChange={(e) => setFilter(c.key, e.target.value)} className="filter-in !min-w-[104px]" aria-label={`Filter ${c.label}`}>
                    <option value={ALL}>All</option>
                    {options[c.key].map((o) => <option key={o} value={o}>{o}</option>)}
                    {f[c.key]?.includes("|") && <option value={f[c.key]}>{f[c.key].split("|").length} selected</option>}
                  </select>
                ) : c.filter === "none" ? null : (
                  <input value={f[c.key] ?? ""} onChange={(e) => setFilter(c.key, e.target.value)} placeholder={c.filter === "num" ? ">2, =0…" : "Filter…"} className="filter-in !min-w-[76px]" aria-label={`Filter ${c.label}`} />
                )}
              </th>
            ))}</tr>
          </thead>
          <tbody>
            {view.map((r, i) => (
              <tr key={r.id ?? i} className={r.blacklisted_n ? "bl" : ""}>
                {shown.map((c) => <td key={c.key} className={c.className}><Cell col={c} row={r} /></td>)}
              </tr>
            ))}
            {view.length === 0 && <tr><td colSpan={shown.length} className="py-8 text-center text-muted-foreground">{empty}</td></tr>}
          </tbody>
        </table>
      </div>

      {pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-3 text-sm text-muted-foreground">
          <button type="button" className="ghost btn-sm !px-2" aria-label="Previous page" disabled={cur === 0} onClick={() => setPage(cur - 1)}><ChevronLeft className="h-4 w-4" /></button>
          <span className="tabular-nums">Page {cur + 1} of {pages}</span>
          <button type="button" className="ghost btn-sm !px-2" aria-label="Next page" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}><ChevronRight className="h-4 w-4" /></button>
        </div>
      )}
    </div>
  );
}
