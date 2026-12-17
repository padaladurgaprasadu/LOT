// lib/chatStorage.ts
import { Message } from "./types";
import { compactConversationForLocalStorage, setStoredConversations } from "./storage";

export interface ChatSession {
  id: string;
  title: string;
  messages: Message[];
  rollingSummary?: string;
  summary?: string;
  updatedAt: number;
  createdAt?: number;
  modelId?: string;
  projectId?: string;
}

const DB_NAME = "lot_local_chat_db";
const DB_VERSION = 1;
const STORE_NAME = "chat_sessions";
const ACTIVE_SESSION_KEY = "lot_active_session_id";
const CURRENT_CONV_KEY = "lot_current_conv_id_v1";
const LOCAL_STORAGE_BACKUP_KEY = "lot_conversations_v1";
const TAB_NONE_SENTINEL = "__NONE__";

const saveQueueBySession = new Map<string, Promise<void>>();

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function getDB(): Promise<IDBDatabase | null> {
  if (!isBrowser() || !window.indexedDB) {
    return Promise.resolve(null);
  }

  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = window.indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = (e) => {
          const db = (e.target as IDBOpenDBRequest).result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
            store.createIndex("updatedAt", "updatedAt", { unique: false });
          }
        };

        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          console.warn("IndexedDB open failed, using localStorage fallback");
          resolve(null);
        };
      } catch (err) {
        console.warn("IndexedDB error:", err);
        resolve(null);
      }
    });
  }

  return dbPromise;
}

export async function saveChatSession(session: ChatSession): Promise<void> {
  if (!isBrowser() || !session?.id) return;

  const prevTask = saveQueueBySession.get(session.id) || Promise.resolve();
  const nextTask = prevTask
    .catch(() => {})
    .then(async () => {
      // 1. Sync compact preview safely to localStorage without clobbering newer snapshots
      try {
        const raw = localStorage.getItem(LOCAL_STORAGE_BACKUP_KEY);
        const list: ChatSession[] = raw ? JSON.parse(raw) : [];
        const compacted = compactConversationForLocalStorage(session, 50);
        const idx = list.findIndex((s) => s.id === compacted.id);
        if (idx >= 0) {
          const existing = list[idx];
          if ((existing.updatedAt || 0) <= (compacted.updatedAt || 0)) {
            list[idx] = compacted;
          }
        } else {
          list.unshift(compacted);
        }
        list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        setStoredConversations(list as any);
      } catch (e) {
        console.warn("localStorage save fallback skipped:", e);
      }

      // 2. Save to IndexedDB (asynchronous high-capacity storage)
      const db = await getDB();
      if (!db) return;

      await new Promise<void>((resolve, reject) => {
        try {
          const tx = db.transaction(STORE_NAME, "readwrite");
          const store = tx.objectStore(STORE_NAME);
          const getReq = store.get(session.id);
          getReq.onsuccess = () => {
            const existing = getReq.result as ChatSession | undefined;
            if (existing && (existing.updatedAt || 0) > (session.updatedAt || 0)) {
              resolve();
              return;
            }
            const putReq = store.put(session);
            putReq.onsuccess = () => resolve();
            putReq.onerror = () => reject(putReq.error);
          };
          getReq.onerror = () => {
            const putReq = store.put(session);
            putReq.onsuccess = () => resolve();
            putReq.onerror = () => reject(putReq.error);
          };
        } catch {
          resolve(); // Gracefully resolve on transaction error
        }
      });
    });

  saveQueueBySession.set(session.id, nextTask);
  try {
    await nextTask;
  } finally {
    if (saveQueueBySession.get(session.id) === nextTask) {
      saveQueueBySession.delete(session.id);
    }
  }
}

export async function getChatSession(id: string): Promise<ChatSession | null> {
  if (!isBrowser()) return null;

  const db = await getDB();
  if (db) {
    try {
      const session = await new Promise<ChatSession | null>((resolve) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      if (session) return session;
    } catch {}
  }

  // Fallback to localStorage
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_BACKUP_KEY);
    if (raw) {
      const list: ChatSession[] = JSON.parse(raw);
      return list.find((s) => s.id === id) || null;
    }
  } catch {}

  return null;
}

export async function getAllChatSessions(): Promise<ChatSession[]> {
  if (!isBrowser()) return [];

  // Check localStorage first
  let localList: ChatSession[] = [];
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_BACKUP_KEY);
    if (raw) {
      localList = JSON.parse(raw);
    }
  } catch {}

  const db = await getDB();
  if (!db) return localList;

  try {
    const idbList = await new Promise<ChatSession[]>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });

    if (idbList.length > 0) {
      idbList.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return idbList;
    }
  } catch {}

  return localList;
}

export async function deleteChatSession(id: string): Promise<void> {
  if (!isBrowser()) return;

  // 1. Remove from localStorage
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_BACKUP_KEY);
    if (raw) {
      const list: ChatSession[] = JSON.parse(raw);
      const filtered = list.filter((s) => s.id !== id);
      localStorage.setItem(LOCAL_STORAGE_BACKUP_KEY, JSON.stringify(filtered));
    }
  } catch {}

  // 2. Remove from IndexedDB
  const db = await getDB();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function isTabSessionExplicitlyCleared(): boolean {
  if (!isBrowser()) return false;
  try {
    return window.sessionStorage.getItem(CURRENT_CONV_KEY) === TAB_NONE_SENTINEL;
  } catch {
    return false;
  }
}

export function getActiveSessionId(): string | null {
  if (!isBrowser()) return null;
  try {
    const tabVal =
      window.sessionStorage.getItem(CURRENT_CONV_KEY) ??
      window.sessionStorage.getItem(ACTIVE_SESSION_KEY);
    if (tabVal === TAB_NONE_SENTINEL) return null;
    if (tabVal) return tabVal;
  } catch {}
  try {
    const sharedVal =
      localStorage.getItem(CURRENT_CONV_KEY) || localStorage.getItem(ACTIVE_SESSION_KEY);
    if (sharedVal) {
      // Pin this tab to the fallback ID so other tabs switching chats don't hijack this tab
      try {
        window.sessionStorage.setItem(CURRENT_CONV_KEY, sharedVal);
        window.sessionStorage.setItem(ACTIVE_SESSION_KEY, sharedVal);
      } catch {}
      return sharedVal;
    }
  } catch {}
  return null;
}

export function setActiveSessionId(id: string | null): void {
  if (!isBrowser()) return;
  try {
    if (id) {
      window.sessionStorage.setItem(ACTIVE_SESSION_KEY, id);
      window.sessionStorage.setItem(CURRENT_CONV_KEY, id);
    } else {
      window.sessionStorage.removeItem(ACTIVE_SESSION_KEY);
      window.sessionStorage.setItem(CURRENT_CONV_KEY, TAB_NONE_SENTINEL);
    }
  } catch {}
  try {
    if (id) {
      localStorage.setItem(ACTIVE_SESSION_KEY, id);
      localStorage.setItem(CURRENT_CONV_KEY, id);
    } else {
      localStorage.removeItem(ACTIVE_SESSION_KEY);
      localStorage.removeItem(CURRENT_CONV_KEY);
    }
  } catch {}
}

export async function clearAllChatSessions(): Promise<void> {
  if (!isBrowser()) return;
  try {
    localStorage.removeItem(LOCAL_STORAGE_BACKUP_KEY);
    localStorage.removeItem(CURRENT_CONV_KEY);
    localStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {}
  try {
    window.sessionStorage.removeItem(CURRENT_CONV_KEY);
    window.sessionStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {}

  const db = await getDB();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.clear();
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
