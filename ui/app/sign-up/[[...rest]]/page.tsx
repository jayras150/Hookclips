import { SignUp } from "@clerk/nextjs";
import { Suspense } from "react";

export default function SignUpPage() {
  return (
    <div className="grid-paper flex min-h-svh flex-1 flex-col items-center justify-center gap-4 bg-background p-6">
      <span className="kicker">ACCESS / 02</span>
      <div className="w-full max-w-md rounded-md border border-border bg-card p-1">
        <Suspense>
          <SignUp fallbackRedirectUrl="/dashboard" signInUrl="/sign-in" />
        </Suspense>
      </div>
    </div>
  );
}
