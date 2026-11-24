import { redirect } from "next/navigation";
import { SignOutButton } from "@clerk/nextjs";
import { auth, currentUser as clerkCurrentUser } from "@clerk/nextjs/server";
import { CheckCircle2, Clock, ShieldAlert, XCircle } from "lucide-react";
import { currentUser } from "@/lib/auth";
import { myLatestAccessRequest } from "@/lib/service";
import { requestAccessAction } from "@/app/actions";
import { AuthShell } from "@/components/auth-shell";

export const dynamic = "force-dynamic";

export default async function NotAuthorised({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  if (await currentUser()) redirect("/dashboard"); // a known user has no business here
  const { ok, err } = await searchParams;

  const c = await clerkCurrentUser();
  const verified = c?.emailAddresses.filter((e) => e.verification?.status === "verified") ?? [];
  const email = (verified.find((e) => e.id === c?.primaryEmailAddressId) ?? verified[0])?.emailAddress;
  const latest = await myLatestAccessRequest(userId);
  const pending = latest?.status === "PENDING";

  return (
    <AuthShell>
      <div className="w-full max-w-md">
        <ShieldAlert className="h-9 w-9 text-primary" />
        <h2 className="!mt-5 !text-2xl">{pending ? "Request sent" : "Request access"}</h2>

        {ok && <div className="msg ok mt-4" role="status"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{ok}</div>}
        {err && <div className="msg err mt-4" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" />{err}</div>}

        {pending ? (
          <>
            <p className="mt-3">Your request for access is waiting for the Admin. You can close this page. Sign in again once you have been told it is approved.</p>
            <dl className="facts mt-6 !grid-cols-1">
              <div><dt>Email</dt><dd>{latest.email}</dd></div>
              <div><dt>Name</dt><dd>{latest.fullName}</dd></div>
              <div><dt>Role asked for</dt><dd>{latest.requestedRole.replace("_", " ")}</dd></div>
            </dl>
            <p className="mut mt-5 flex items-center gap-2"><Clock className="h-4 w-4" />Sent {latest.createdAt.toLocaleString()}</p>
          </>
        ) : (
          <>
            <p className="mt-3">You are signed in{email ? <> as <b>{email}</b></> : ""}, but this account is not registered for the Driver Compliance Platform. Ask the Admin for access by filling in your details.</p>
            {latest?.status === "REJECTED" && <p className="msg err mt-4"><XCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>Your last request was not approved{latest.note ? `: ${latest.note}` : "."} You can send a new one.</span></p>}
            {!email ? (
              <p className="msg err mt-6" role="alert">This account has no verified email address, so a request cannot be sent. Sign in with Google or an email code.</p>
            ) : (
              <form className="f mt-6" action={requestAccessAction}>
                <label>Email<input value={email} readOnly aria-readonly="true" className="!bg-muted" /><span className="text-xs font-normal text-muted-foreground">Verified by your sign-in</span></label>
                <label>Full name<input name="name" required minLength={3} maxLength={100} autoComplete="name" /></label>
                <label>Contact number<input name="phone" required inputMode="tel" autoComplete="tel" placeholder="10-digit mobile number" /></label>
                <label>Role you are asking for
                  <select name="role" required defaultValue="">
                    <option value="" disabled>Select your role</option>
                    <option value="SUPERVISOR">Supervisor</option>
                    <option value="SENIOR_MANAGER">Senior Manager</option>
                    <option value="DGM">DGM</option>
                  </select>
                </label>
                <div><button>Send request to Admin</button></div>
              </form>
            )}
          </>
        )}

        <div className="mt-8 border-t pt-5"><SignOutButton redirectUrl="/sign-in"><button type="button" className="ghost">Sign out</button></SignOutButton></div>
      </div>
    </AuthShell>
  );
}
