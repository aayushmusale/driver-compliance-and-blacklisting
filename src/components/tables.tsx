"use client";
// Ready-made column sets so every driver / site table in the app is filterable in the same way.
import { DataTable, type Col } from "./data-table";
import { DRIVER_PRESETS } from "./driver-presets";

const LICENSE = ["Valid", "Expiring soon", "Expired", "No expiry date"];
const WINDOW = ["Already expired", "Within 30 days", "31-60 days", "61-180 days", "Over 180 days", "No expiry date"];


export function DriversTable({ rows, showSite = true, showCluster = false, pageSize = 12, initialPreset, initialQuery, large = false }: { rows: any[]; showSite?: boolean; showCluster?: boolean; pageSize?: number; initialPreset?: string; initialQuery?: string; large?: boolean }) {
  const cols: Col[] = [
    { key: "code", label: "Driver ID", filter: "text", className: "whitespace-nowrap" },
    { key: "name", label: "Name", kind: "driver", filter: "text", className: "min-w-[11rem]" },
    { key: "phone", label: "Phone", filter: "text", className: "whitespace-nowrap" },
    ...(showCluster ? [{ key: "cluster", label: "Cluster", filter: "select", hidden: true } as Col] : []),
    ...(showSite ? [{ key: "site", label: "Site", kind: "site", filter: "select" } as Col] : []),
    { key: "unit", label: "Unit", filter: "select", className: "min-w-[9rem]" }, // shown in every driver table, with or without the Site column
    { key: "active", label: "At site", kind: "active", filter: "select", options: ["Active", "Inactive"] },
    { key: "license_status", label: "License", kind: "license", filter: "select", options: LICENSE, className: "whitespace-nowrap" },
    { key: "verification", label: "Verification", filter: "select", options: ["Verified", "Unverified"], hidden: true },
    { key: "expiry", label: "Expiry date", filter: "text", className: "whitespace-nowrap" },
    { key: "expiry_window", label: "Expiry window", filter: "select", options: WINDOW, sortKey: "days", hidden: true },
    { key: "lic_no", label: "License no.", kind: "mono", filter: "text", hidden: true },
    { key: "blacklist", label: "Blacklist", kind: "blacklist", filter: "select", options: ["Not blacklisted", "Blacklisted"] },
    { key: "eligibility", label: "Eligibility", kind: "eligibility", filter: "select", options: ["Eligible", "Not eligible"] },
  ];
  return <DataTable columns={cols} rows={rows} presets={DRIVER_PRESETS} pageSize={pageSize} initialPreset={initialPreset} initialQuery={initialQuery} large={large} noun="drivers" searchPlaceholder={large ? "Search name, driver ID, phone, license number, site or unit" : "Search any driver detail…"} empty="No drivers match the filters." />;
}

export function SitesTable({ rows, showCluster = true }: { rows: any[]; showCluster?: boolean }) {
  const cols: Col[] = [
    { key: "name", label: "Site", kind: "site", filter: "select", className: "min-w-[14rem]" },
    { key: "unit", label: "Unit", filter: "select", filterKey: "units_all", className: "min-w-[9rem]" },
    ...(showCluster ? [{ key: "cluster", label: "Cluster", filter: "select" } as Col] : []),
    { key: "total", label: "Drivers", kind: "num", filter: "num" },
    { key: "EXPIRED", label: "Expired", kind: "num", filter: "num" },
    { key: "EXPIRING", label: "Expiring", kind: "num", filter: "num" },
    { key: "UNVERIFIED", label: "Unverified", kind: "num", filter: "num" },
    { key: "blacklisted", label: "Blacklisted", kind: "num", filter: "num" },
    { key: "open_concerns", label: "Concerns", kind: "num", filter: "num" },
    { key: "mix", label: "Mix", kind: "bar", filter: "none", sortKey: "EXPIRED" },
  ];
  return <DataTable columns={cols} rows={rows} pageSize={20} searchPlaceholder="Search sites…" />;
}

export function AuditTable({ rows }: { rows: any[] }) {
  const cols: Col[] = [
    { key: "when", label: "When", filter: "text", sortKey: "at" },
    { key: "user", label: "Who", filter: "select" },
    { key: "action", label: "Action", filter: "select" },
    { key: "driver", label: "Driver", filter: "text" },
    { key: "detail", label: "Detail", filter: "text" },
  ];
  return <DataTable columns={cols} rows={rows} pageSize={15} searchPlaceholder="Search the audit trail…" />;
}
