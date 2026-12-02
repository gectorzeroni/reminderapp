"use client";

import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { AuthLayout } from "@/components/auth-layout";
import { AuthSubmitButton } from "@/components/auth-submit-button";

type AuthMethod = "magic" | "password";
type PasswordMode = "signin" | "signup";

export function SignInClient() {
  const [authMethod, setAuthMethod] = useState<AuthMethod>("magic");
  const [passwordMode, setPasswordMode] = useState<PasswordMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [canUseLocalDemo, setCanUseLocalDemo] = useState(false);
  const params = useSearchParams();

  useEffect(() => {
    if (process.env.NODE_ENV === "production") {
      setCanUseLocalDemo(false);
      return;
    }
    const host = window.location.hostname;
    setCanUseLocalDemo(host === "localhost" || host === "127.0.0.1");
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setStatus(null);
    setSubmitting(true);
    try {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error("Supabase public env vars are missing. Check .env.local and restart the dev server.");
      }

      const redirectTo =
        typeof window !== "undefined"
          ? `${window.location.origin}/auth/callback?next=/`
          : undefined;

      if (authMethod === "magic") {
        const { error: signInError } = await supabase.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: redirectTo }
        });
        if (signInError) throw signInError;
        setStatus("Magic link sent. Open your email and follow the sign-in link.");
      } else {
        if (password.length < 6) {
          throw new Error("Password must be at least 6 characters.");
        }
        if (passwordMode === "signup") {
          if (password !== confirmPassword) {
            throw new Error("Passwords do not match.");
          }
          const { data, error: signUpError } = await supabase.auth.signUp({
            email,
            password,
            options: { emailRedirectTo: redirectTo }
          });
          if (signUpError) throw signUpError;
          if (data.session) {
            window.location.href = "/";
            return;
          }
          setStatus("Account created. Check your email to confirm and continue.");
        } else {
          const { error: signInError } = await supabase.auth.signInWithPassword({
            email,
            password
          });
          if (signInError) throw signInError;
          window.location.href = "/";
          return;
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDemoLogin() {
    setError(null);
    setStatus(null);
    setDemoLoading(true);
    try {
      const res = await fetch("/api/dev/demo-login", { method: "POST" });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(body.error || "Failed to enable demo session");
      window.location.href = "/";
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to enable demo session");
      setDemoLoading(false);
    }
  }

  async function handleForgotPassword() {
    setError(null);
    setStatus(null);
    if (!email.trim()) {
      setError("Enter your email first, then click Forgot password.");
      return;
    }
    setSubmitting(true);
    try {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error("Supabase public env vars are missing. Check .env.local and restart the dev server.");
      }
      const redirectTo =
        typeof window !== "undefined"
          ? `${window.location.origin}/auth/reset-password`
          : undefined;
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo
      });
      if (resetError) throw resetError;
      setStatus("Password reset link sent. Check your email.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send reset link");
    } finally {
      setSubmitting(false);
    }
  }

  function changeMode(method: AuthMethod, mode: PasswordMode = "signin") {
    setAuthMethod(method);
    setPasswordMode(mode);
    setError(null);
    setStatus(null);
    setPassword("");
    setConfirmPassword("");
  }

  const magicLink = authMethod === "magic";
  const signingUp = !magicLink && passwordMode === "signup";

  return (
    <AuthLayout magicLink={magicLink}>
      <header className="sign-in-heading-group">
        <h1 id="sign-in-heading" className="sign-in-heading">
          {magicLink ? "EMAIL→LINK→LOGIN" : signingUp ? "YOUR USUAL STUFF FOR SIGN UP" : <>ENTER YOUR<br />PASSWORD</>}
        </h1>
        {!magicLink && !signingUp ? (
          <Image className="sign-in-password-robot" src="/auth/password-robot.svg" width={38} height={38} alt="" aria-hidden="true" />
        ) : null}
        {magicLink ? (
          <p className="sign-in-explainer">
            Enter your email and we&apos;ll send you a secure magic link. Open it on this device to sign in or create your account automatically.
          </p>
        ) : null}
      </header>

      <div className="sign-in-form-wrap">
        {params.get("error") ? <p className="sign-in-message sign-in-message--error" role="alert">Auth error: {params.get("error")}</p> : null}
        <form onSubmit={handleSubmit} className="sign-in-form" aria-label={signingUp ? "Sign up" : "Log in"}>
          <div className="sign-in-fields">
            <label className="sign-in-field">
              <span className="sr-only">Email</span>
              <input
                type="email"
                name="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="email"
                required
                className="sign-in-input"
              />
            </label>
            {!magicLink ? (
              <div className="sign-in-password-field">
                <label className="sign-in-field">
                  <span className="sr-only">Password</span>
                  <input
                    type="password"
                    name="password"
                    autoComplete={signingUp ? "new-password" : "current-password"}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="password"
                    required
                    minLength={6}
                    className="sign-in-input"
                  />
                </label>
                {!signingUp ? (
                  <button type="button" className="sign-in-forgot-btn" onClick={() => void handleForgotPassword()} disabled={submitting}>Forgot password?</button>
                ) : null}
              </div>
            ) : null}
            {signingUp ? (
              <label className="sign-in-field">
                <span className="sr-only">Confirm password</span>
                <input
                  type="password"
                  name="confirm-password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="password again"
                  required
                  minLength={6}
                  className="sign-in-input"
                />
              </label>
            ) : null}
          </div>
          <div className="sign-in-actions">
            <AuthSubmitButton disabled={submitting} aria-busy={submitting}>
              {submitting ? "Working…" : signingUp ? "sign up" : "log in"}
            </AuthSubmitButton>
            {signingUp ? (
              <button type="button" className="sign-in-button" disabled={submitting} onClick={() => changeMode("password")}>log in</button>
            ) : (
              <>
                <button type="button" className="sign-in-button" disabled={submitting} onClick={() => changeMode(magicLink ? "password" : "magic")}>
                  {magicLink ? "log in with password" : "use magic link"}
                </button>
                <button type="button" className="sign-in-button" disabled={submitting} onClick={() => changeMode("password", "signup")}>sign up</button>
              </>
            )}
          </div>
        </form>
        {status ? <p className="sign-in-message sign-in-message--success" role="status">{status}</p> : null}
        {error ? <p className="sign-in-message sign-in-message--error" role="alert">{error}</p> : null}
        {canUseLocalDemo && params.get("demo") === "1" ? (
          <button type="button" disabled={demoLoading || submitting} onClick={() => void handleDemoLogin()} className="sign-in-button">
            {demoLoading ? "Opening demo…" : "Continue as demo (localhost only)"}
          </button>
        ) : null}
      </div>
    </AuthLayout>
  );
}
