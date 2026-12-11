import { cache } from "react";
import { redirect } from "next/navigation";
import { auth, currentUser as clerkCurrentUser } from "@clerk/nextjs/server";
import { findLinkedUser, resolveClerkUser } from "./identity";

export type Role = "SUPERVISOR" | "SENIOR_MANAGER" | "DGM" | "ADMIN" | "SUPER_ADMIN";
export type User = {
  id: number; name: string; role: Role;
  site_id: number | null; cluster_id: number | null; dashboard_access: number;
  site_name?: string | null; cluster_name?: string | null;
};

/**
 * The signed-in person, or null when not signed in OR signed in with an account we do not know ("not authorised").
 * Only identifiers Clerk has VERIFIED are used to link a first-time login to a user row.
 */
export const currentUser = cache(async (): Promise<User | null> => {
  const { userId } = await auth();
  if (!userId) return null;
  // Known account: one local query. Clerk's own API (about 0.5 s per call) is only needed for a first-time login.
  const known = await findLinkedUser(userId);
  if (known) return known;
  const c = await clerkCurrentUser();
  if (!c) return null;
  return resolveClerkUser(userId, {
    phones: c.phoneNumbers.filter((p) => p.verification?.status === "verified").map((p) => p.phoneNumber),
    emails: c.emailAddresses.filter((e) => e.verification?.status === "verified").map((e) => e.emailAddress),
  });
});

/** Pages and server actions: signed out -> sign in; signed in but unknown -> "not authorised". */
export async function requireUser(): Promise<User> {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const u = await currentUser();
  if (!u) redirect("/not-authorised");
  return u;
}

export const roleLabel = (r: string) =>
  r === "SUPER_ADMIN" ? "Super Admin" : r === "ADMIN" ? "Admin" : r === "DGM" ? "DGM" : r === "SENIOR_MANAGER" ? "Senior Manager" : "Site Supervisor";
