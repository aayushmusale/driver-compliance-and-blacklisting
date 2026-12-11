"use client";
import { useEffect, useState } from "react";
import { ClerkLoading, useAuth } from "@clerk/nextjs";
import { Loader2, WifiOff } from "lucide-react";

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

/**
 * Clerk's script comes from Clerk's own server. While it loads, show a spinner; if it has not loaded after 8 seconds
 * (offline, DNS problem, blocked), say so and offer a retry instead of leaving the half of the page where the form belongs blank.
 */
export function ClerkLoadingSpinner() {
  const { isLoaded } = useAuth();
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (isLoaded) { setStuck(false); return; }
    const t = setTimeout(() => setStuck(true), 8000);
    return () => clearTimeout(t);
  }, [isLoaded]);

  if (stuck && !isLoaded)
    return (
      <div className="w-full max-w-sm" role="alert">
        <WifiOff className="h-8 w-8 text-primary" />
        <h2 className="!mt-4 !text-xl">Cannot reach the sign-in service</h2>
        <p className="mt-2 text-sm text-muted-foreground">Your browser could not load Clerk&apos;s sign-in script. Check your internet connection. If other sites work, your DNS or a VPN, ad blocker or secure-DNS setting may be blocking <span className="font-mono text-xs">clerk.accounts.dev</span>.</p>
        <button className="mt-5" onClick={() => window.location.reload()}>Try again</button>
      </div>
    );
  return (
    <ClerkLoading>
      <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="h-5 w-5 animate-spin" />Connecting to the sign-in service…</div>
    </ClerkLoading>
  );
}
