/**
 * LOT AI — Cross-Device Email Auth, Postgres Sync, Live Realtime WebSockets & Authenticated Backend Client
 */

import type { RealtimeChannel, Session } from "@supabase/supabase-js";
import { supabase, isSupabaseConfigured } from "./authClient";

export interface SyncedThread {
  id: string;
  user_id: string;
  title: string;
  mode: string;
  updated_at?: string;
}

export interface SyncedMessage {
  id: string;
  thread_id: string;
  user_id: string;
  role: string;
  content: string;
  created_at?: string;
}

export interface SyncedSessionSnapshot {
  id: string;
  user_id: string;
  title: string;
  messages: any[];
  rolling_summary?: string;
  updated_at: number;
}

export interface CrossDeviceSyncCallbacks {
  onThreadUpsert?: (thread: SyncedThread) => void;
  onThreadDelete?: (threadId: string) => void;
  onMessageInsert?: (message: SyncedMessage) => void;
  onSessionUpsert?: (snapshot: SyncedSessionSnapshot) => void;
  onSessionDelete?: (sessionId: string) => void;
}

export async function getActiveSession(): Promise<Session | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session || null;
}

export async function signUpWithEmail(email: string, password: string, fullName?: string) {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase URL & Anon Key are not configured.");
  }
  return supabase.auth.signUp({
    email,
    password,
    options: fullName ? { data: { full_name: fullName } } : undefined,
  });
}

export async function signInWithEmail(email: string, password: string) {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase URL & Anon Key are not configured.");
  }
  return supabase.auth.signInWithPassword({ email, password });
}

export async function fetchUserThreads(userId: string): Promise<SyncedThread[]> {
  if (!isSupabaseConfigured || !supabase || !userId) return [];
  const { data, error } = await supabase
    .from("threads")
    .select("*")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });
  if (error || !data) return [];
  return data as SyncedThread[];
}

/**
 * Live WebSocket cross-device sync across phone, tablet, and desktop signed in with the same email.
 * Listens to Postgres Changes on `threads`, `messages`, and `lot_chat_sessions`.
 */
export function subscribeCrossDeviceSync(
  userId: string,
  callbacks: CrossDeviceSyncCallbacks
): () => void {
  if (!isSupabaseConfigured || !supabase || !userId) {
    return () => {};
  }

  const client = supabase;
  const channel: RealtimeChannel = client
    .channel(`lot-sync-${userId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "lot_chat_sessions", filter: `user_id=eq.${userId}` },
      (payload) => callbacks.onSessionUpsert?.(payload.new as SyncedSessionSnapshot)
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "lot_chat_sessions", filter: `user_id=eq.${userId}` },
      (payload) => callbacks.onSessionUpsert?.(payload.new as SyncedSessionSnapshot)
    )
    .on(
      "postgres_changes",
      { event: "DELETE", schema: "public", table: "lot_chat_sessions", filter: `user_id=eq.${userId}` },
      (payload) => callbacks.onSessionDelete?.((payload.old as { id: string }).id)
    )
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "threads", filter: `user_id=eq.${userId}` },
      (payload) => callbacks.onThreadUpsert?.(payload.new as SyncedThread)
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "threads", filter: `user_id=eq.${userId}` },
      (payload) => callbacks.onThreadUpsert?.(payload.new as SyncedThread)
    )
    .on(
      "postgres_changes",
      { event: "DELETE", schema: "public", table: "threads", filter: `user_id=eq.${userId}` },
      (payload) => callbacks.onThreadDelete?.((payload.old as { id: string }).id)
    )
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "messages", filter: `user_id=eq.${userId}` },
      (payload) => callbacks.onMessageInsert?.(payload.new as SyncedMessage)
    )
    .subscribe();

  return () => {
    client.removeChannel(channel);
  };
}

/**
 * Calls the Rust axum backend (when NEXT_PUBLIC_LOT_API_URL is set) or local Next.js `/api/chat`
 * with the verified Supabase Bearer JWT so backend Postgres & sync remain strictly user-isolated.
 */
export async function streamLotChat(
  mode: "everyday" | "analysis" | "code" | "vision",
  messages: Array<{ role: string; content: string }>,
  liveWeb = true
): Promise<Response> {
  const session = await getActiveSession();
  const baseUrl = (process.env.NEXT_PUBLIC_LOT_API_URL || "").trim().replace(/\/+$/, "");

  if (baseUrl) {
    if (!session?.access_token) {
      throw new Error("Please sign in first to sync and stream with LOT.");
    }
    return fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ mode, messages, live_web: liveWeb }),
    });
  }

  return fetch("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: JSON.stringify({
      mode,
      messages,
      enableGrounding: liveWeb,
      stream: true,
    }),
  });
}
