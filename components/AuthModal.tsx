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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError || null);
  const [notice, setNotice] = useState<string | null>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setError(initialError || null);
      setNotice(null);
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

    try {
      if (isSupabaseConfigured && supabase) {
        const originUrl =
          typeof window !== "undefined" ? window.location.origin : "https://lot-ai.vercel.app";
        if (mode === "signup") {
          const cleanName = name.trim() || extractFirstName(null, email) || "John";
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
              "John";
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-md p-4 animate-in fade-in duration-200">
      <div className="relative w-full max-w-md rounded-2xl border border-neutral-800 bg-neutral-950 p-6 text-white">
        {/* Close Button (hidden when strict authentication is mandatory) */}
        {!mandatory && (
          <button
            type="button"
            onClick={onClose}
            className="absolute right-4 top-4 text-neutral-500 hover:text-white text-sm"
            title="Close modal"
          >
            ✕
          </button>
        )}

        {/* Brand Header */}
        <div className="mb-5 text-center">
          <h2 className="text-xl font-semibold tracking-tight">
            {mode === "login" ? "Welcome back to LOT" : "Create your LOT account"}
          </h2>
          <p className="mt-1 text-xs text-neutral-400">
            {reasonMessage ||
              (mandatory
                ? "Sign in is required to access LOT AI."
                : "Sign in with your LOT account to sync chats and access coding agents.")}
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

        {/* Strict Email & Password Authentication */}
        <form onSubmit={handleEmailAuth} className="space-y-3">
          {mode === "signup" && (
            <div>
              <label className="block text-xs text-neutral-400 mb-1">
                Username
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="John"
                className="w-full rounded-xl border border-neutral-800 bg-neutral-900 px-3.5 py-2.5 text-sm text-white placeholder-neutral-500 outline-none focus:border-neutral-600"
              />
            </div>
          )}

          <div>
            <label className="block text-xs text-neutral-400 mb-1">
              Email Address
            </label>
            <input
              ref={emailInputRef}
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
            <p className="rounded-lg bg-red-950/60 border border-red-800/70 px-3 py-2 text-xs text-red-300">
              {error}
            </p>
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
