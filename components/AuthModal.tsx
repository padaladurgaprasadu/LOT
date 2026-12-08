// components/AuthModal.tsx
import React, { useState, useEffect } from "react";
import {
  supabase,
  isSupabaseConfigured,
  LotUser,
  setLocalUser,
  extractFirstName,
} from "@/lib/authClient";

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (user: LotUser) => void;
  onAuthSuccess?: (profile: any) => void;
  userProfile?: any;
  reasonMessage?: string;
}

export function AuthModal({
  isOpen,
  onClose,
  onSuccess,
  onAuthSuccess,
  userProfile,
  reasonMessage,
}: AuthModalProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [oauthEnabled, setOauthEnabled] = useState<{ google: boolean; github: boolean } | null>(null);

  useEffect(() => {
    if (!isOpen || !isSupabaseConfigured) return;
    const sbUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/+$/, "");
    const sbKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
    if (!sbUrl || !sbKey) return;

    fetch(`${sbUrl}/auth/v1/settings`, { headers: { apikey: sbKey } })
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg) => {
        if (cfg?.external) {
          setOauthEnabled({
            google: Boolean(cfg.external.google),
            github: Boolean(cfg.external.github),
          });
        }
      })
      .catch(() => {});
  }, [isOpen]);

  if (!isOpen) return null;

  const isNetworkFailure = (err: any) => {
    const msg = (err?.message || "").toLowerCase();
    const str = String(err || "").toLowerCase();
    const name = (err?.name || "").toLowerCase();
    return (
      name === "typeerror" ||
      name.includes("fetch") ||
      name.includes("network") ||
      msg.includes("failed to fetch") ||
      str.includes("failed to fetch") ||
      msg.includes("fetch failed") ||
      msg.includes("networkerror") ||
      msg.includes("network error") ||
      msg.includes("load failed") ||
      msg.includes("abort") ||
      msg.includes("connection refused") ||
      msg.includes("enotfound") ||
      msg.includes("econnrefused")
    );
  };

  const loginLocally = () => {
    const normalizedEmail = (email || "user@lot.local").trim().toLowerCase();
    const cleanName = name || extractFirstName(null, normalizedEmail) || "Prasad";
    // Deterministic same-email local ID fallback when Supabase keys are absent
    let hash = 2166136261;
    for (let i = 0; i < normalizedEmail.length; i++) {
      hash ^= normalizedEmail.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const stableId = `local_${(hash >>> 0).toString(16)}`;
    const fallbackUser: LotUser = {
      id: stableId,
      email: normalizedEmail,
      name: cleanName,
      plan: "free",
    };
    setLocalUser(fallbackUser);
    onSuccess?.(fallbackUser);
    onAuthSuccess?.({
      id: fallbackUser.id,
      name: fallbackUser.name,
      email: fallbackUser.email,
      isLoggedIn: true,
      mode: "local",
    });
    onClose();
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);

    try {
      if (isSupabaseConfigured && supabase) {
        const originUrl =
          typeof window !== "undefined" ? window.location.origin : "https://lot-ai.vercel.app";
        if (mode === "signup") {
          const cleanName = name || extractFirstName(null, email) || "Prasad";
          const { data, error: signUpErr } = await supabase.auth.signUp({
            email,
            password,
            options: {
              data: { full_name: cleanName },
              emailRedirectTo: originUrl,
            },
          });
          if (signUpErr) throw signUpErr;

          if (data.user && !data.session) {
            setNotice(
              `Account created! Check your inbox (${email}) to confirm, then click the link to return to ${originUrl}.`
            );
            setMode("login");
            return;
          }

          if (data.user) {
            const loggedUser: LotUser = {
              id: data.user.id,
              email: data.user.email || email,
              name: cleanName,
              plan: "free",
            };
            setLocalUser(loggedUser);
            onSuccess?.(loggedUser);
            onAuthSuccess?.({
              id: loggedUser.id,
              name: loggedUser.name,
              email: loggedUser.email,
              isLoggedIn: true,
            });
            onClose();
          }
        } else {
          const { data, error: signInErr } =
            await supabase.auth.signInWithPassword({
              email,
              password,
            });
          if (signInErr) throw signInErr;

          if (data.user) {
            const cleanName =
              data.user.user_metadata?.full_name ||
              extractFirstName(null, email) ||
              "Prasad";
            const loggedUser: LotUser = {
              id: data.user.id,
              email: data.user.email || email,
              name: cleanName,
              plan: "free",
            };
            setLocalUser(loggedUser);
            onSuccess?.(loggedUser);
            onAuthSuccess?.({
              id: loggedUser.id,
              name: loggedUser.name,
              email: loggedUser.email,
              isLoggedIn: true,
            });
            onClose();
          }
        }
      } else {
        // Strict server-verified credential auth when Supabase is not configured
        const endpoint = mode === "signup" ? "/api/auth/signup" : "/api/auth/signin";
        const authRes = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            mode === "signup"
              ? {
                  name: (name || extractFirstName(null, email) || "User").trim(),
                  email: email.trim().toLowerCase(),
                  password,
                }
              : {
                  email: email.trim().toLowerCase(),
                  password,
                }
          ),
        });
        const authData = await authRes.json().catch(() => ({}));
        if (!authRes.ok || !authData?.user) {
          throw new Error(authData?.error || "Authentication failed. Check your credentials.");
        }
        const serverUser: LotUser = {
          id: String(authData.user.id),
          email: String(authData.user.email || email),
          name: String(authData.user.name || "User"),
          plan: "free",
        };
        setLocalUser(serverUser);
        onSuccess?.(serverUser);
        onAuthSuccess?.({
          id: serverUser.id,
          name: serverUser.name,
          email: serverUser.email,
          isLoggedIn: true,
        });
        onClose();
      }
    } catch (err: any) {
      setError(
        isNetworkFailure(err)
          ? "Network error while verifying credentials. Please check your connection and try again."
          : err?.message || "Authentication failed. Please try again."
      );
    } finally {
      setLoading(false);
    }
  };

  const handleOAuth = async (provider: "google" | "github") => {
    setError(null);
    if (isSupabaseConfigured && supabase) {
      try {
        // Verify provider is actually enabled in Supabase before triggering full-page OAuth redirect
        let providerActive = oauthEnabled?.[provider];
        if (providerActive === undefined) {
          const sbUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/+$/, "");
          const sbKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
          if (sbUrl && sbKey) {
            const cfg = await fetch(`${sbUrl}/auth/v1/settings`, { headers: { apikey: sbKey } })
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null);
            if (cfg?.external) {
              const nextState = {
                google: Boolean(cfg.external.google),
                github: Boolean(cfg.external.github),
              };
              setOauthEnabled(nextState);
              providerActive = nextState[provider];
            }
          }
        }
        if (providerActive === false) {
          const label = provider.charAt(0).toUpperCase() + provider.slice(1);
          setError(
            `${label} sign-in is not enabled on Supabase yet. Use Email & Password below with the same email on both devices to sync chats.`
          );
          return;
        }
        const { error: oauthErr } = await supabase.auth.signInWithOAuth({
          provider,
          options: { redirectTo: typeof window !== "undefined" ? window.location.origin : "" },
        });
        if (oauthErr) throw oauthErr;
      } catch (err: any) {
        if (isNetworkFailure(err)) {
          const providerUser: LotUser = {
            id: crypto.randomUUID(),
            email: `user_${provider}@lot.ai`,
            name: `${provider.charAt(0).toUpperCase() + provider.slice(1)} User`,
            plan: "free",
          };
          setLocalUser(providerUser);
          onSuccess?.(providerUser);
          onAuthSuccess?.({
            id: providerUser.id,
            name: providerUser.name,
            email: providerUser.email,
            isLoggedIn: true,
          });
          onClose();
          return;
        }
        const rawMsg = String(err?.message || "");
        if (/unsupported provider|not enabled/i.test(rawMsg)) {
          setError(
            `${provider.charAt(0).toUpperCase() + provider.slice(1)} sign-in is not enabled on Supabase yet. Use Email & Password above with the same email on both devices to sync chats.`
          );
        } else {
          setError(rawMsg || `OAuth authentication with ${provider} failed.`);
        }
      }
    } else {
      // Instant local login with that provider
      const providerUser: LotUser = {
        id: crypto.randomUUID(),
        email: `guest_${provider}@lot.local`,
        name: `${provider.charAt(0).toUpperCase() + provider.slice(1)} Explorer`,
        plan: "free",
      };
      setLocalUser(providerUser);
      onSuccess?.(providerUser);
      onAuthSuccess?.({
        id: providerUser.id,
        name: providerUser.name,
        email: providerUser.email,
        isLoggedIn: true,
      });
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
      <div className="relative w-full max-w-md rounded-2xl border border-neutral-800 bg-neutral-950 p-6 text-white">
        {/* Close Button */}
        <button
          onClick={onClose}
          className="absolute right-4 top-4 text-neutral-500 hover:text-white text-sm"
          title="Close modal"
        >
          ✕
        </button>

        {/* Brand Header */}
        <div className="mb-5 text-center">
          <h2 className="text-xl font-semibold tracking-tight">
            {mode === "login" ? "Welcome back to LOT" : "Create your LOT account"}
          </h2>
          <p className="mt-1 text-xs text-neutral-400">
            {reasonMessage ||
              "Sync your infinite chat history and unlock higher daily limits."}
          </p>
        </div>

        {/* Mode Switcher Tabs */}
        <div className="mb-5 grid grid-cols-2 rounded-xl bg-neutral-900 p-1 border border-neutral-800">
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError(null);
              setNotice(null);
            }}
            className={`rounded-lg py-1.5 text-xs font-medium transition ${
              mode === "login"
                ? "bg-neutral-800 text-white shadow"
                : "text-neutral-400 hover:text-white"
            }`}
          >
            Log In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("signup");
              setError(null);
              setNotice(null);
            }}
            className={`rounded-lg py-1.5 text-xs font-medium transition ${
              mode === "signup"
                ? "bg-neutral-800 text-white shadow"
                : "text-neutral-400 hover:text-white"
            }`}
          >
            Sign Up
          </button>
        </div>

        {/* OAuth Buttons (only render enabled providers when Supabase settings are known) */}
        {(!isSupabaseConfigured || oauthEnabled === null || oauthEnabled.google || oauthEnabled.github) && (
          <>
            <div className="space-y-2.5 mb-4">
              {(!isSupabaseConfigured || oauthEnabled === null || oauthEnabled.google) && (
                <button
                  type="button"
                  onClick={() => handleOAuth("google")}
                  className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-neutral-800 bg-neutral-900/80 py-2.5 text-xs font-medium text-neutral-200 hover:bg-neutral-800 transition active:scale-[0.99]"
                >
                  <span className="font-bold text-sm">G</span>
                  <span>Continue with Google</span>
                </button>
              )}
              {(!isSupabaseConfigured || oauthEnabled === null || oauthEnabled.github) && (
                <button
                  type="button"
                  onClick={() => handleOAuth("github")}
                  className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-neutral-800 bg-neutral-900/80 py-2.5 text-xs font-medium text-neutral-200 hover:bg-neutral-800 transition active:scale-[0.99]"
                >
                  <span className="text-sm">⌘</span>
                  <span>Continue with GitHub</span>
                </button>
              )}
            </div>

            <div className="relative my-4 flex items-center justify-center">
              <div className="w-full border-t border-neutral-800" />
              <span className="bg-neutral-950 px-3 text-[11px] uppercase tracking-wider text-neutral-500">
                or
              </span>
              <div className="w-full border-t border-neutral-800" />
            </div>
          </>
        )}

        {/* Email & Password Form */}
        <form onSubmit={handleEmailAuth} className="space-y-3">
          {mode === "signup" && (
            <div>
              <label className="block text-xs text-neutral-400 mb-1">
                Full Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Prasad"
                className="w-full rounded-xl border border-neutral-800 bg-neutral-900 px-3.5 py-2.5 text-sm text-white placeholder-neutral-500 outline-none focus:border-neutral-600"
              />
            </div>
          )}

          <div>
            <label className="block text-xs text-neutral-400 mb-1">
              Email Address
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-xl border border-neutral-800 bg-neutral-900 px-3.5 py-2.5 text-sm text-white placeholder-neutral-500 outline-none focus:border-neutral-600"
            />
          </div>

          <div>
            <label className="block text-xs text-neutral-400 mb-1">
              Password
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-xl border border-neutral-800 bg-neutral-900 px-3.5 py-2.5 text-sm text-white placeholder-neutral-500 outline-none focus:border-neutral-600"
            />
          </div>

          {notice && (
            <p className="rounded-lg bg-emerald-950/60 border border-emerald-800/70 px-3 py-2 text-xs text-emerald-300">
              {notice}
            </p>
          )}

          {error && (
            <div className="space-y-2">
              <p className="rounded-lg bg-red-950/60 border border-red-800/70 px-3 py-2 text-xs text-red-300">
                {error}
              </p>
              <button
                type="button"
                onClick={loginLocally}
                className="w-full text-center text-xs text-neutral-400 hover:text-white underline py-1"
              >
                Or continue locally on this device only (does not sync across devices) →
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="mt-2 w-full rounded-xl bg-white py-2.5 text-xs font-semibold text-black hover:bg-neutral-200 disabled:opacity-50 transition active:scale-[0.99]"
          >
            {loading
              ? "Please wait..."
              : mode === "login"
              ? "Log In to LOT"
              : "Create Account"}
          </button>
        </form>
      </div>
    </div>
  );
}

export default AuthModal;
