import { Suspense } from "react";
import { AuthLayout } from "@/components/auth-layout";
import { SignInClient } from "@/components/sign-in-client";

export default function SignInPage() {
  return (
    <Suspense fallback={<AuthLayout magicLink><p id="sign-in-heading">Loading sign-in…</p></AuthLayout>}>
      <SignInClient />
    </Suspense>
  );
}
