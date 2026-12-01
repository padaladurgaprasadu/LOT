// lib/cloudSync.ts
import { supabase, isSupabaseConfigured } from "./authClient";
import {
  ChatSession,
  deleteChatSession,
  getAllChatSessions,
  saveChatSession,
} from "./chatStorage";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWN_SYNCED_IDS_PREFIX = "lot_cloud_synced_ids_v1_";
const DELETED_CLOUD_IDS_PREFIX = "lot_cloud_deleted_ids_v1_";

export interface PushSessionResult {
  ok: boolean;
  error?: string;
}

export interface SyncDetailedResult {
  sessions: ChatSession[];
  ok: boolean;
  error?: string;
}

export function isValidSupabaseUuid(userId?: string | null): userId is string {
  return Boolean(userId && UUID_REGEX.test(userId));
}

function readIdSet(key: string): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x) => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function writeIdSet(key: string, ids: Set<string>): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(ids).slice(-500)));
  } catch {}
}

function markIdSynced(userId: string, sessionId: string): void {
  const known = readIdSet(`${KNOWN_SYNCED_IDS_PREFIX}${userId}`);
  if (!known.has(sessionId)) {
    known.add(sessionId);
    writeIdSet(`${KNOWN_SYNCED_IDS_PREFIX}${userId}`, known);
  }
  const deleted = readIdSet(`${DELETED_CLOUD_IDS_PREFIX}${userId}`);
  if (deleted.delete(sessionId)) {
    writeIdSet(`${DELETED_CLOUD_IDS_PREFIX}${userId}`, deleted);
  }
}

export function markIdDeletedLocally(userId: string, sessionId: string): void {
  if (!isValidSupabaseUuid(userId) || !sessionId) return;
  const deleted = readIdSet(`${DELETED_CLOUD_IDS_PREFIX}${userId}`);
  deleted.add(sessionId);
  writeIdSet(`${DELETED_CLOUD_IDS_PREFIX}${userId}`, deleted);
  const known = readIdSet(`${KNOWN_SYNCED_IDS_PREFIX}${userId}`);
  if (known.delete(sessionId)) {
    writeIdSet(`${KNOWN_SYNCED_IDS_PREFIX}${userId}`, known);
  }
}

function getAllLocalStorageBackup(): ChatSession[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("lot_conversations_v1");
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function belongsToActiveUserOrGuest(session: any, activeUid: string): boolean {
  const pid = session?.projectId;
  return !pid || pid === "guest" || pid === `user_${activeUid}`;
}

function sanitizeMessagesForCloud(messages: any[]): any[] {
  if (!Array.isArray(messages)) return [];
  return messages.map((m) => {
    if (!m || typeof m !== "object") return m;
    const att = m.attachment;
    if (att && typeof att.dataUrl === "string" && att.dataUrl.length > 40000) {
      return {
        ...m,
        attachment: {
          ...att,
          dataUrl: "",
        },
      };
    }
    return m;
  });
}

async function resolveAuthenticatedUserId(hintUserId?: string | null): Promise<string | null> {
  if (!isSupabaseConfigured || !supabase) return null;

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const sessionUid = sessionData?.session?.user?.id;
    if (isValidSupabaseUuid(sessionUid)) {
      if (!hintUserId || !isValidSupabaseUuid(hintUserId) || sessionUid === hintUserId) {
        return sessionUid;
      }
      return null;
    }
  } catch {}

  try {
    const { data: userData } = await supabase.auth.getUser();
    const fetchedUid = userData?.user?.id;
    if (isValidSupabaseUuid(fetchedUid)) {
      if (!hintUserId || !isValidSupabaseUuid(hintUserId) || fetchedUid === hintUserId) {
        return fetchedUid;
      }
    }
  } catch {}

  return null;
}

// 1. Push a single chat session to Supabase in the background
export async function pushSessionToCloud(
  session: ChatSession,
  userId?: string | null
): Promise<PushSessionResult> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, error: "Supabase not configured" };
  }

  const effectiveUserId = await resolveAuthenticatedUserId(userId);
  if (!effectiveUserId) {
    return { ok: false, error: "No active authenticated session" };
  }

  try {
    const { error } = await supabase.from("lot_chat_sessions").upsert(
      {
        id: session.id,
        user_id: effectiveUserId,
        title: session.title || "New Chat",
        messages: sanitizeMessagesForCloud(session.messages),
        rolling_summary: session.rollingSummary || session.summary || "",
        updated_at: session.updatedAt || Date.now(),
      },
      { onConflict: "id" }
    );
    if (error) {
      console.warn("Background cloud upsert error:", error.message);
      return { ok: false, error: error.message };
    }
    markIdSynced(effectiveUserId, session.id);
    return { ok: true };
  } catch (err: any) {
    console.error("Background cloud upsert failed:", err);
    return { ok: false, error: err?.message || "Cloud upload failed" };
  }
}

// 2. Delete a chat session from Supabase
export async function deleteSessionFromCloud(
  sessionId: string,
  userId?: string | null
): Promise<void> {
  if (isValidSupabaseUuid(userId)) {
    markIdDeletedLocally(userId, sessionId);
  }
  if (!isSupabaseConfigured || !supabase) return;

  const effectiveUserId = await resolveAuthenticatedUserId(userId);
  if (!effectiveUserId) return;
  markIdDeletedLocally(effectiveUserId, sessionId);

  try {
    const { error } = await supabase
      .from("lot_chat_sessions")
      .delete()
      .eq("id", sessionId)
      .eq("user_id", effectiveUserId);
    if (error) {
      console.warn("Background cloud delete error:", error.message);
    }
  } catch (err) {
    console.error("Background cloud delete failed:", err);
  }
}

async function getMergedLocalSessions(): Promise<ChatSession[]> {
  const [idbSessions, lsSessions] = await Promise.all([
    getAllChatSessions(),
    Promise.resolve(getAllLocalStorageBackup()),
  ]);
  const combinedLocalMap = new Map<string, ChatSession>();
  for (const s of [...lsSessions, ...idbSessions]) {
    if (!s?.id) continue;
    const prev = combinedLocalMap.get(s.id);
    if (!prev || (s.updatedAt || 0) >= (prev.updatedAt || 0)) {
      combinedLocalMap.set(s.id, s);
    }
  }
  return Array.from(combinedLocalMap.values());
}

// 3. Detailed two-way merge between IndexedDB/localStorage (local) and Supabase (cloud)
export async function syncAllSessionsWithCloudDetailed(
  userId: string
): Promise<SyncDetailedResult> {
  const localSessions = await getMergedLocalSessions();

  if (!isValidSupabaseUuid(userId) || !isSupabaseConfigured || !supabase) {
    return { sessions: localSessions, ok: false, error: "Cloud sync unavailable" };
  }

  try {
    const activeUid = await resolveAuthenticatedUserId(userId);
    if (!activeUid) {
      return { sessions: localSessions, ok: false, error: "Sign-in session not ready" };
    }

    const { data: cloudRows, error } = await supabase
      .from("lot_chat_sessions")
      .select("*")
      .eq("user_id", activeUid)
      .order("updated_at", { ascending: false });

    if (error) throw error;

    const knownSyncedIds = readIdSet(`${KNOWN_SYNCED_IDS_PREFIX}${activeUid}`);
    const deletedIds = readIdSet(`${DELETED_CLOUD_IDS_PREFIX}${activeUid}`);

    const cloudMap = new Map<string, ChatSession>();
    for (const row of cloudRows || []) {
      const updatedAt = Number(row.updated_at) || Date.now();
      cloudMap.set(row.id, {
        id: row.id,
        title: row.title || "New Chat",
        messages: Array.isArray(row.messages) ? row.messages : [],
        rollingSummary: row.rolling_summary || "",
        summary: row.rolling_summary || "",
        updatedAt,
        createdAt: updatedAt,
      });
    }

    const localMap = new Map<string, ChatSession>();
    for (const local of localSessions) {
      if (belongsToActiveUserOrGuest(local, activeUid)) {
        localMap.set(local.id, local);
      }
    }

    const mergedMap = new Map<string, ChatSession>();
    const sessionsToPushUp: ChatSession[] = [];
    const nextKnownSyncedIds = new Set<string>(knownSyncedIds);

    // Compare local sessions against cloud sessions
    for (const [id, local] of localMap.entries()) {
      const cloud = cloudMap.get(id);
      if (deletedIds.has(id)) {
        // Stay deleted locally while cloud delete propagates
        await deleteChatSession(id);
        continue;
      }

      if (!cloud) {
        if (knownSyncedIds.has(id)) {
          // Was previously synced and now absent in cloud -> deleted on another device
          nextKnownSyncedIds.delete(id);
          await deleteChatSession(id);
        } else {
          // Local unsynced / migrated guest chat -> upload if it has messages
          mergedMap.set(id, local);
          if (local.messages && local.messages.length > 0) {
            sessionsToPushUp.push(local);
          }
        }
      } else if ((local.updatedAt || 0) > cloud.updatedAt) {
        mergedMap.set(id, local);
        sessionsToPushUp.push(local);
        nextKnownSyncedIds.add(id);
      } else {
        const mergedCloud: ChatSession = {
          ...cloud,
          createdAt: local.createdAt || cloud.createdAt,
          modelId: local.modelId || cloud.modelId,
        };
        mergedMap.set(id, mergedCloud);
        nextKnownSyncedIds.add(id);
        await saveChatSession(mergedCloud);
      }
    }

    // Pull any cloud sessions from other devices (phone/laptop) into local IndexedDB
    for (const [id, cloud] of cloudMap.entries()) {
      if (deletedIds.has(id)) continue;
      if (!mergedMap.has(id)) {
        mergedMap.set(id, cloud);
        nextKnownSyncedIds.add(id);
        await saveChatSession(cloud);
      }
    }

    // Batch-upload any unsynced local chats to Supabase
    let batchError: string | undefined;
    if (sessionsToPushUp.length > 0) {
      const { error: upsertErr } = await supabase.from("lot_chat_sessions").upsert(
        sessionsToPushUp.map((s) => ({
          id: s.id,
          user_id: activeUid,
          title: s.title || "New Chat",
          messages: sanitizeMessagesForCloud(s.messages),
          rolling_summary: s.rollingSummary || s.summary || "",
          updated_at: s.updatedAt || Date.now(),
        })),
        { onConflict: "id" }
      );
      if (upsertErr) {
        console.warn("Batch cloud sync upsert error:", upsertErr.message);
        batchError = upsertErr.message;
      } else {
        for (const s of sessionsToPushUp) {
          nextKnownSyncedIds.add(s.id);
          deletedIds.delete(s.id);
        }
      }
    }

    writeIdSet(`${KNOWN_SYNCED_IDS_PREFIX}${activeUid}`, nextKnownSyncedIds);
    writeIdSet(`${DELETED_CLOUD_IDS_PREFIX}${activeUid}`, deletedIds);

    const unified = Array.from(mergedMap.values());
    unified.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return {
      sessions: unified,
      ok: !batchError,
      error: batchError,
    };
  } catch (err: any) {
    console.error("Two-way cloud sync failed, using local IndexedDB:", err);
    return {
      sessions: localSessions,
      ok: false,
      error: err?.message || "Two-way cloud sync failed",
    };
  }
}

export async function syncAllSessionsWithCloud(userId: string): Promise<ChatSession[]> {
  const res = await syncAllSessionsWithCloudDetailed(userId);
  return res.sessions;
}
