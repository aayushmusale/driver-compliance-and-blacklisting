import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma, Prisma } from "./prisma";

export type User = {
  id: number; name: string; role: "SUPERVISOR" | "SENIOR_MANAGER" | "DGM";
  site_id: number | null; cluster_id: number | null; dashboard_access: number;
  site_name?: string | null; cluster_name?: string | null;
};

const USER_SQL = Prisma.sql`
  SELECT u.id, u.name, u.role::text AS role, u.site_id, u.cluster_id, u.dashboard_access::int AS dashboard_access,
         s.name AS site_name, c.name AS cluster_name
  FROM users u LEFT JOIN sites s ON s.id=u.site_id LEFT JOIN clusters c ON c.id=u.cluster_id`;

/** All accounts, for the prototype user switcher on the login page. */
export const listUsers = () => prisma.$queryRaw<User[]>(Prisma.sql`${USER_SQL} ORDER BY u.id`);

// PROTOTYPE AUTH: a demo user switcher stored in a cookie. In the real build this is replaced by Clerk,
// keeping this same local `users` table for roles, sites and clusters (Phase 3).
export async function currentUser(): Promise<User | null> {
  const id = Number((await cookies()).get("uid")?.value);
  if (!Number.isInteger(id) || id <= 0) return null;
  return (await prisma.$queryRaw<User[]>(Prisma.sql`${USER_SQL} WHERE u.id=${id}`))[0] ?? null;
}

export async function requireUser(): Promise<User> {
  const u = await currentUser();
  if (!u) redirect("/login");
  return u;
}

export const roleLabel = (r: string) =>
  r === "DGM" ? "DGM" : r === "SENIOR_MANAGER" ? "Senior Manager" : "Site Supervisor";
