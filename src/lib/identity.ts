// Links a signed-in Clerk account to one of OUR users (the rows that carry role, site and cluster).
// Rule: access is granted ONLY when a user row exists. A person Clerk has verified but we do not know gets nothing.
import { prisma, Prisma } from "./prisma";
import { normalizePhone, isValidPhone } from "./status";
import type { User } from "./auth";

export type ClerkIdentity = { phones: string[]; emails: string[] }; // VERIFIED identifiers only

export const normalizeEmail = (e: string) => e.trim().toLowerCase();

const USER_SQL = Prisma.sql`
  SELECT u.id, u.name, u.role::text AS role, u.site_id, u.cluster_id, u.dashboard_access::int AS dashboard_access,
         s.name AS site_name, c.name AS cluster_name
  FROM users u LEFT JOIN sites s ON s.id=u.site_id LEFT JOIN clusters c ON c.id=u.cluster_id`;

export const userById = async (id: number): Promise<User | null> =>
  (await prisma.$queryRaw<User[]>(Prisma.sql`${USER_SQL} WHERE u.id=${id}`))[0] ?? null;

/**
 * 1. Already linked: the Clerk id is stored on a user row -> that user.
 * 2. First login: the verified phone/email matches EXACTLY ONE user who is not linked to anyone else -> link and return.
 * 3. Anything else (no match, several matches, row already linked to a different Clerk account) -> null = not authorised.
 */
/** Fast path: the Clerk id is already stored on a user row (one local query, no call to Clerk). */
export async function findLinkedUser(clerkId: string): Promise<User | null> {
  const linked = await prisma.user.findUnique({ where: { externalAuthId: clerkId }, select: { id: true } });
  return linked ? userById(linked.id) : null;
}

export async function resolveClerkUser(clerkId: string, ident: ClerkIdentity): Promise<User | null> {
  const known = await findLinkedUser(clerkId);
  if (known) return known;

  const phones = [...new Set(ident.phones.map(normalizePhone).filter(isValidPhone))];
  const emails = [...new Set(ident.emails.map(normalizeEmail).filter(Boolean))];
  if (!phones.length && !emails.length) return null;

  const matches = await prisma.user.findMany({
    where: { OR: [...(phones.length ? [{ phone: { in: phones } }] : []), ...(emails.length ? [{ email: { in: emails } }] : [])] },
    select: { id: true, externalAuthId: true },
  });
  if (matches.length !== 1 || matches[0].externalAuthId) return null;

  // atomic: only link a row that is still unlinked, so two simultaneous first logins cannot both claim it
  const claimed = await prisma.user.updateMany({ where: { id: matches[0].id, externalAuthId: null }, data: { externalAuthId: clerkId } });
  if (claimed.count !== 1) return null;
  await prisma.audit.create({ data: { userId: matches[0].id, action: "LOGIN_LINKED", detail: "Clerk account linked to this user on first sign-in" } });
  return userById(matches[0].id);
}
