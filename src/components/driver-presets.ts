// Quick filters for driver tables. A plain module (not a client file) so server pages can read the labels too.
import type { Preset } from "./data-table";

export const DRIVER_PRESETS: Preset[] = [
  { label: "Action needed", filters: { license_status: "Expired|Expiring soon" } },
  { label: "Expired", filters: { license_status: "Expired" } },
  { label: "Expiring soon", filters: { license_status: "Expiring soon" } },
  { label: "Unverified", filters: { verification: "Unverified" } },
  { label: "Eligible", filters: { eligibility: "Eligible" } },
  { label: "Not eligible", filters: { eligibility: "Not eligible" } },
  { label: "Blacklisted", filters: { blacklist: "Blacklisted" } },
];
