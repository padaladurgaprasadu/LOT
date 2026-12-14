"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  supabase,
  isSupabaseConfigured,
  setLocalUser,
  buildLotUserFromSupabase,
  exchangeOAuthCodeFromUrl,
  extractOAuthErrorFromLocation,
} from "@/lib/authClient";

export default function AuthCallbackPage() {
  const router = useRouter();
  const [statusMessage, setStatusMessage] = useState("Completing sign-in...");

  useEffect(() => {
    let active = true;

    const finishWithError = (message: string) => {
      if (!active) return;
      setStatusMessage("Redirecting back to LOT...");
      router.replace(`/?auth_error=${encodeURIComponent(message)}`);
    };

    const finishSuccess = () => {
      if (!active) return;
      router.replace("/");
    };

    async function handleCallback() {
      // 1. Surface OAuth provider / Supabase errors cleanly
      const oauthError = extractOAuthErrorFromLocation();
      if (oauthError) {
        finishWithError(oauthError);
        return;
      }

      const sb = supabase;
      if (!isSupabaseConfigured || !sb) {
        finishWithError("Supabase authentication is not configured.");
        return;
      }

      const searchParams = new URLSearchParams(window.location.search);
      const code = searchParams.get("code");

      // 2. PKCE authorization code exchange (?code=...)
      if (code) {
        const { user, error } = await exchangeOAuthCodeFromUrl(code);
        if (error || !user) {
          finishWithError(error || "Failed to complete OAuth sign-in.");
          return;
        }
        finishSuccess();
        return;
      }

      // 3. Implicit hash token / magic-link session detection (#access_token=...)
      try {
        const { data, error } = await sb.auth.getSession();
        if (error) {
          finishWithError(error.message || "Authentication session error.");
          return;
        }
        if (data?.session?.user) {
          setLocalUser(buildLotUserFromSupabase(data.session.user));
          finishSuccess();
          return;
        }

        // Wait briefly for detectSessionInUrl hash parsing if access_token is present
        const hasHashToken = window.location.hash.includes("access_token=");
        if (hasHashToken) {
          const resolved = await new Promise<boolean>((resolve) => {
            const timeout = setTimeout(() => {
              sub.subscription.unsubscribe();
              resolve(false);
            }, 1500);

            const { data: sub } = sb.auth.onAuthStateChange(
              (_event: unknown, session: { user?: any } | null) => {
                if (session?.user) {
                  clearTimeout(timeout);
                  sub.subscription.unsubscribe();
                  setLocalUser(buildLotUserFromSupabase(session.user));
                  resolve(true);
                }
              }
            );
          });

          if (resolved) {
            finishSuccess();
            return;
          }
          finishWithError("Could not verify your OAuth session. Please try again.");
          return;
        }

        finishSuccess();
      } catch (err: any) {
        finishWithError(err?.message || "Unexpected error during authentication callback.");
      }
    }

    handleCallback();

    return () => {
      active = false;
    };
  }, [router]);

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-black px-4 text-white">
      <div className="w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-950 p-6 text-center">
        <h1 className="text-base font-semibold tracking-tight">LOT Authentication</h1>
        <p className="mt-2 text-xs text-neutral-400">{statusMessage}</p>
      </div>
    </div>
  );
}
