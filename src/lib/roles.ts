/** ADMIN and DGM both see and may act on everything; ADMIN is the highest role (it alone will run data uploads). */
export const isTop = (u: { role: string }) => u.role === "DGM" || u.role === "ADMIN";
