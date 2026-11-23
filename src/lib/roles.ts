/** Only the ADMIN: audit trail, Admin page (cluster mapping, access), correcting any driver's details and licenses. */
export const isAdmin = (u: { role: string }) => u.role === "ADMIN";

/** DGM and ADMIN see every site. The DGM otherwise has the same authority as a Senior Manager, just across all sites. */
export const isTop = (u: { role: string }) => u.role === "DGM" || u.role === "ADMIN";
