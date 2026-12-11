import { SignUp } from "@clerk/nextjs";
import { Suspense } from "react";
import { AuthShell } from "@/components/auth-shell";
import { ClerkLoadingSpinner, HardRedirectWhenSignedIn } from "@/components/auth-page-helpers";

export default function SignUpPage() {
  return (
    <AuthShell>
      <ClerkLoadingSpinner />
      <HardRedirectWhenSignedIn to="/dashboard" />
      <Suspense>
        <SignUp forceRedirectUrl="/dashboard" />
      </Suspense>
    </AuthShell>
  );
}
