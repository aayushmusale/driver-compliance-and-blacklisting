import { SignIn } from "@clerk/nextjs";
import { Suspense } from "react";
import { AuthShell } from "@/components/auth-shell";
import { ClerkLoadingSpinner, HardRedirectWhenSignedIn } from "@/components/auth-page-helpers";

export default function SignInPage() {
  return (
    <AuthShell>
      <ClerkLoadingSpinner />
      <HardRedirectWhenSignedIn to="/dashboard" />
      <Suspense>
        <SignIn forceRedirectUrl="/dashboard" />
      </Suspense>
    </AuthShell>
  );
}
