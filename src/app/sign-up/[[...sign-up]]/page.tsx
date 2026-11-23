import { SignUp } from "@clerk/nextjs";
import { Suspense } from "react";
import { ClerkLoadingSpinner, HardRedirectWhenSignedIn } from "@/components/auth-page-helpers";

export default function SignUpPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4">
      <ClerkLoadingSpinner />
      <HardRedirectWhenSignedIn to="/dashboard" />
      <Suspense>
        <SignUp forceRedirectUrl="/dashboard" />
      </Suspense>
    </div>
  );
}
