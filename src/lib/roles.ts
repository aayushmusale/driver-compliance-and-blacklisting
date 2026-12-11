/** The SUPER_ADMIN has authority over everything, the audit trail included. */
export const isSuperAdmin = (u: { role: string }) => u.role === "SUPER_ADMIN";

/** Audit trail, Admin page, sheet uploads, correcting any driver's details and licenses: the ADMIN and the SUPER_ADMIN. */
export const isAdmin = (u: { role: string }) => u.role === "ADMIN" || u.role === "SUPER_ADMIN";

/** DGM, ADMIN and SUPER_ADMIN see every site. The DGM otherwise has the same authority as a Senior Manager, just across all sites. */
export const isTop = (u: { role: string }) => u.role === "DGM" || u.role === "ADMIN" || u.role === "SUPER_ADMIN";

// Concern escalation: Senior Manager (48 h) -> DGM (48 h) -> Admin (48 h) -> Super Admin + the VP's email.
// A concern's `level` is the highest rung it has reached; a person sees and may act on a concern once it has reached their rung.
export const CONCERN_RANK: Record<string, number> = { SENIOR_MANAGER: 1, DGM: 2, ADMIN: 3, SUPER_ADMIN: 4 };
export const LEVEL_NAME = ["", "Senior Manager", "DGM", "Admin", "Super Admin"];
export const LEVEL_ROLE = ["SENIOR_MANAGER", "SENIOR_MANAGER", "DGM", "ADMIN", "SUPER_ADMIN"] as const;
export const ESCALATION_HOURS = 48;
/** After a concern about a driver is raised, no new one can be raised about that driver while it is still open, for this many days. */
export const CONCERN_COOLDOWN_DAYS = 7;
