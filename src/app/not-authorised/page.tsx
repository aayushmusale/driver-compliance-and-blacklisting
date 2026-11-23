import { redirect } from "next/navigation";
import { SignOutButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { ShieldAlert } from "lucide-react";
import { currentUser } from "@/lib/auth";
import { AuthShell } from "@/components/auth-shell";

export const dynamic = "force-dynamic";

export default async function NotAuthorised() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  if (await currentUser()) redirect("/dashboard"); // a known user has no business here
  return (
    <AuthShell>
      <div className="w-full max-w-sm">
        <ShieldAlert className="h-9 w-9 text-primary" />
        <h2 className="!mt-5 !text-2xl">Not authorised</h2>
        <p className="mt-3">You are signed in, but this account is not registered for the Driver Compliance Platform, so the application stays closed.</p>
        <p className="mut mt-3">Ask your administrator to add your email address, then sign in again.</p>
        <div className="mt-8"><SignOutButton redirectUrl="/sign-in"><button>Sign out</button></SignOutButton></div>
      </div>
    </AuthShell>
  );
}
