"use client";
import { useEffect } from "react";
import { ClerkLoading, useAuth } from "@clerk/nextjs";
import { Loader2 } from "lucide-react";

/**
 * Once Clerk reports the user as signed in, leave the sign-in/up page with a FULL page load instead of a client-side
 * transition. A full load always carries the fresh session cookie to the server; a client-side navigation right after
 * sign-in can be answered with a 404/redirect while the server does not yet see the new session, which left a blank screen.
 * A small counter stops a redirect loop if the server keeps refusing the session.
 */
export function HardRedirectWhenSignedIn({ to = "/dashboard" }: { to?: string }) {
  const { isLoaded, isSignedIn } = useAuth();
  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let tries = 0;
    try { tries = Number(sessionStorage.getItem("post-signin-redirects") ?? "0"); sessionStorage.setItem("post-signin-redirects", String(tries + 1)); } catch {}
    if (tries < 3) window.location.replace(to);
  }, [isLoaded, isSignedIn, to]);
  return null;
}

/** Visible while Clerk's script is still loading (it comes from Clerk's server), so the page is never plain white. */
export function ClerkLoadingSpinner() {
  return (
    <ClerkLoading>
      <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="h-5 w-5 animate-spin" />Connecting to the sign-in service…</div>
    </ClerkLoading>
  );
}
