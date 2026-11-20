import { redirect } from "next/navigation";
import { SignOutButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { ShieldAlert } from "lucide-react";
import { currentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function NotAuthorised() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  if (await currentUser()) redirect("/dashboard"); // a known user has no business here
  return (
    <div className="grid min-h-screen place-items-center p-6">
      <div className="card max-w-md text-center">
        <ShieldAlert className="mx-auto h-10 w-10 text-primary" />
        <h1 className="mt-3">Not authorised</h1>
        <p className="mt-2">You are signed in, but this account is not registered for the Driver Compliance Platform, so you cannot open the application.</p>
        <p className="mt-2 text-sm text-muted-foreground">Ask your administrator to add your mobile number or email address, then sign in again.</p>
        <div className="mt-4 flex justify-center">
          <SignOutButton redirectUrl="/sign-in"><button>Sign out</button></SignOutButton>
        </div>
      </div>
    </div>
  );
}
