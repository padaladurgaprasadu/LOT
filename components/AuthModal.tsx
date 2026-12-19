// components/AuthModal.tsx
import React, { useState, useEffect, useRef } from "react";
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
  initialError?: string | null;
  mandatory?: boolean;
}

export function AuthModal({
  isOpen,
  onClose,
  onSuccess,
  onAuthSuccess,
  userProfile: _userProfile,
  reasonMessage,
  initialError,
  mandatory = false,
}: AuthModalProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError || null);
  const [notice, setNotice] = useState<string | null>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setError(initialError || null);
      setNotice(null);
      setShowPassword(false);
    }
  }, [isOpen, initialError]);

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

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    const trimmedEmail = email.trim();

    try {
      if (isSupabaseConfigured && supabase) {
        const originUrl =
          typeof window !== "undefined" ? window.location.origin : "https://lot-ai.vercel.app";
        if (mode === "signup") {
          const cleanName = name.trim() || extractFirstName(null, trimmedEmail) || "John";
          const { data, error: signUpErr } = await supabase.auth.signUp({
            email: trimmedEmail,
            password,
            options: {
              data: { full_name: cleanName },
              emailRedirectTo: `${originUrl}/auth/callback`,
            },
          });
          if (signUpErr) throw signUpErr;

          if (data.user && !data.session) {
            setNotice(
              `Account created! Check your inbox (${trimmedEmail}) to confirm, then click the link to return to ${originUrl}.`
            );
            setMode("login");
            return;
          }

          if (data.user) {
            const loggedUser: LotUser = {
              id: data.user.id,
              email: data.user.email || trimmedEmail,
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
              email: trimmedEmail,
              password,
            });
          if (signInErr) throw signInErr;

          if (data.user) {
            const cleanName =
              data.user.user_metadata?.full_name ||
              extractFirstName(null, trimmedEmail) ||
              "John";
            const loggedUser: LotUser = {
              id: data.user.id,
              email: data.user.email || trimmedEmail,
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

  const handleForgotPassword = async () => {
    setError(null);
    setNotice(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Enter your email address first, then click Forgot password.");
      emailInputRef.current?.focus();
      return;
    }
    if (!isSupabaseConfigured || !supabase) {
      setError("Password recovery email requires Supabase Auth configuration.");
      return;
    }
    setResetLoading(true);
    try {
      const originUrl =
        typeof window !== "undefined" ? window.location.origin : "https://lot-ai.vercel.app";
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(trimmedEmail, {
        redirectTo: `${originUrl}/auth/callback`,
      });
      if (resetErr) throw resetErr;
      setNotice(
        `Password reset email sent to ${trimmedEmail}. Check your inbox (and spam folder).`
      );
    } catch (err: any) {
      setError(
        isNetworkFailure(err)
          ? "Network error while sending reset email. Please try again."
          : err?.message || "Could not send password reset email."
      );
    } finally {
      setResetLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex min-h-screen w-full bg-black text-white overflow-y-auto">
      {/* Left Brand / Architecture Flashscreen (uses present /lot-logo.png) */}
      <div
        className="hidden lg:flex lg:w-1/2 flex-col justify-between p-10 xl:p-14 border-r border-zinc-900 bg-[#070709]"
        style={{
          backgroundImage: "radial-gradient(rgba(255,255,255,0.08) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }}
      >
        <div className="flex items-center gap-3 select-none">
          <img
            src="/lot-logo.png"
            alt="LOT Logo"
            className="w-9 h-9 object-contain shrink-0"
          />
          <span className="text-base font-semibold tracking-tight text-white">LOT AI</span>
          <span className="text-xs font-mono text-zinc-500">LOTai.in</span>
        </div>

        <div className="max-w-lg space-y-5">
          <p className="text-[11px] font-mono uppercase tracking-[0.22em] text-zinc-500">
            PRECISION INTELLIGENCE · ZERO NOISE
          </p>
          <h1 className="text-3xl xl:text-4xl font-semibold tracking-tight leading-tight text-white">
            Engineered for clarity, verified facts, and zero data leakage.
          </h1>
          <p className="text-sm leading-relaxed text-zinc-400">
            Rust core orchestration, bounded agent loops, strict input/output guardrails, and
            tenant-isolated memory—wrapped in a calm monochrome workspace.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-6 pt-6 border-t border-zinc-900">
          <div>
            <div className="text-sm font-mono font-semibold text-white">25ms</div>
            <div className="text-xs text-zinc-500 mt-0.5">Tenant RAG</div>
          </div>
          <div>
            <div className="text-sm font-mono font-semibold text-white">0%</div>
            <div className="text-xs text-zinc-500 mt-0.5">Chromatic Noise</div>
          </div>
          <div>
            <div className="text-sm font-mono font-semibold text-white">RLS + PKCE</div>
            <div className="text-xs text-zinc-500 mt-0.5">Fail-Closed Auth</div>
          </div>
        </div>
      </div>

      {/* Right Strict Auth Panel */}
      <div className="flex-1 flex flex-col items-center justify-center bg-black p-6 sm:p-10 relative">
        {!mandatory && (
          <button
            type="button"
            onClick={onClose}
            className="absolute right-6 top-6 text-zinc-500 hover:text-white text-sm"
            title="Close modal"
          >
            ✕
          </button>
        )}

        <div className="w-full max-w-sm">
          {/* Mobile Brand Header */}
          <div className="flex lg:hidden items-center gap-2.5 mb-8 select-none">
            <img src="/lot-logo.png" alt="LOT Logo" className="w-8 h-8 object-contain" />
            <span className="text-base font-semibold tracking-tight text-white">LOT AI</span>
            <span className="text-xs font-mono text-zinc-500">LOTai.in</span>
          </div>

          <div className="mb-6">
            <h2 className="text-xl font-semibold tracking-tight text-white">
              {mode === "login" ? "Sign in to LOT AI" : "Create your LOT AI account"}
            </h2>
            <p className="mt-1 text-xs text-zinc-500">
              {reasonMessage || "Supabase Auth · PKCE · Strict Session Isolation"}
            </p>
          </div>

          {/* Minimal Underlined Tabs */}
          <div className="mb-6 flex items-center gap-6 border-b border-zinc-900">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
                setNotice(null);
              }}
              className={`pb-2.5 text-xs font-medium transition border-b-2 -mb-px ${
                mode === "login"
                  ? "border-white text-white"
                  : "border-transparent text-zinc-500 hover:text-zinc-300"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("signup");
                setError(null);
                setNotice(null);
              }}
              className={`pb-2.5 text-xs font-medium transition border-b-2 -mb-px ${
                mode === "signup"
                  ? "border-white text-white"
                  : "border-transparent text-zinc-500 hover:text-zinc-300"
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleEmailAuth} className="space-y-4">
            {mode === "signup" && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">Username</label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="John"
                  className="w-full rounded-xl border border-zinc-800 bg-[#0d0d10] px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 outline-none focus:border-zinc-500"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">Email</label>
              <input
                ref={emailInputRef}
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-xl border border-zinc-800 bg-[#0d0d10] px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 outline-none focus:border-zinc-500"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="block text-xs text-zinc-400">Password</label>
                {mode === "login" && (
                  <button
                    type="button"
                    disabled={resetLoading}
                    onClick={handleForgotPassword}
                    className="text-[11px] font-mono text-zinc-500 hover:text-white transition disabled:opacity-50"
                  >
                    {resetLoading ? "Sending..." : "Forgot password?"}
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={6}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-zinc-800 bg-[#0d0d10] px-3.5 py-2.5 pr-10 text-sm text-white placeholder-zinc-600 outline-none focus:border-zinc-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  title={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-500 hover:text-white transition"
                >
                  {showPassword ? (
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="h-4 w-4"
                      aria-hidden="true"
                    >
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                      <path d="m1 1 22 22" />
                      <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                    </svg>
                  ) : (
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="h-4 w-4"
                      aria-hidden="true"
                    >
                      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>
            </div>

            {notice && (
              <p className="rounded-lg bg-zinc-900 border border-zinc-700 px-3 py-2 text-xs text-zinc-200">
                {notice}
              </p>
            )}

            {error && (
              <p className="rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-2 text-xs text-zinc-200">
                {error}
              </p>
            )}

            <div className="flex items-center justify-between pt-1 text-[11px] font-mono text-zinc-500">
              <span>Strict Email + Password Auth</span>
              <span>HttpOnly JWT</span>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-white py-2.5 text-xs font-semibold text-black hover:bg-zinc-200 disabled:opacity-50 transition active:scale-[0.99]"
            >
              {loading ? "Please wait..." : "Continue"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export default AuthModal;
