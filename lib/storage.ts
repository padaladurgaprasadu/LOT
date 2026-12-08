import { Conversation, Project, ScheduledTask, UserProfile } from "./types";
import { DEFAULT_MODEL_ID } from "./nvidia";

const KEYS = {
  CONVERSATIONS: "lot_conversations_v1",
  CURRENT_CONV_ID: "lot_current_conv_id_v1",
  PROJECTS: "lot_projects_v1",
  TASKS: "lot_tasks_v1",
  USER_PROFILE: "lot_user_profile_v1",
  SELECTED_MODEL: "lot_selected_model_v1",
  CUSTOM_PROMPT: "lot_custom_system_prompt_v1",
  PORTABLE_MEMORIES: "lot_user_memories_v1",
};

export const DEFAULT_USER: UserProfile = {
  id: "guest",
  name: "",
  email: "",
  isLoggedIn: false,
};

export function getStoredModel(): string {
  if (typeof window === "undefined") return DEFAULT_MODEL_ID;
  return localStorage.getItem(KEYS.SELECTED_MODEL) || DEFAULT_MODEL_ID;
}

export function safeLocalStorageSet(key: string, value: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function compactConversationForLocalStorage<T extends { messages?: any[] }>(
  conv: T,
  maxMessages = 60
): T {
  if (!conv || !Array.isArray(conv.messages)) return conv;
  const recentMessages =
    conv.messages.length > maxMessages ? conv.messages.slice(-maxMessages) : conv.messages;

  return {
    ...conv,
    messages: recentMessages.map((m) => {
      if (!m || typeof m !== "object") return m;
      const nextMsg: any = { ...m };
      if (nextMsg.attachment && typeof nextMsg.attachment === "object") {
        const att = { ...nextMsg.attachment };
        if (typeof att.dataUrl === "string" && att.dataUrl.length > 2048) {
          att.dataUrl = "";
        }
        if (typeof att.extractedText === "string" && att.extractedText.length > 4000) {
          att.extractedText = att.extractedText.slice(0, 4000);
        }
        nextMsg.attachment = att;
      }
      if (typeof nextMsg.content === "string" && nextMsg.content.length > 32000) {
        nextMsg.content = nextMsg.content.slice(0, 32000);
      }
      if (nextMsg.heroImage && Array.isArray(nextMsg.heroImage.images)) {
        nextMsg.heroImage = {
          ...nextMsg.heroImage,
          images: nextMsg.heroImage.images.slice(0, 3),
        };
      }
      return nextMsg;
    }),
  };
}

export function setStoredModel(modelId: string): void {
  safeLocalStorageSet(KEYS.SELECTED_MODEL, modelId);
}

export function getStoredUserProfile(): UserProfile {
  if (typeof window === "undefined") return DEFAULT_USER;
  try {
    const raw = localStorage.getItem(KEYS.USER_PROFILE);
    if (!raw) return DEFAULT_USER;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed;
    }
    return DEFAULT_USER;
  } catch {
    return DEFAULT_USER;
  }
}

export function setStoredUserProfile(profile: UserProfile): void {
  safeLocalStorageSet(KEYS.USER_PROFILE, JSON.stringify(profile));
}

export function getStoredConversations(): Conversation[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEYS.CONVERSATIONS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((c) => c && typeof c === "object" && typeof c.id === "string")
      .map((c) => ({
        ...c,
        title: typeof c.title === "string" ? c.title : "New Chat",
        messages: Array.isArray(c.messages)
          ? c.messages.filter((m: any) => m && typeof m === "object" && typeof m.content === "string")
          : [],
        createdAt: Number(c.createdAt) || Date.now(),
        updatedAt: Number(c.updatedAt) || Date.now(),
        modelId: typeof c.modelId === "string" ? c.modelId : DEFAULT_MODEL_ID,
      }));
  } catch {
    return [];
  }
}

export function setStoredConversations(conversations: Conversation[]): void {
  if (typeof window === "undefined") return;
  const safeList = Array.isArray(conversations) ? conversations : [];
  const caps = Array.from(
    new Set([Math.min(safeList.length, 30), 15, 8, 3, 1].filter((n) => n >= 0))
  );

  for (const cap of caps) {
    const slice = safeList.slice(0, cap).map((c) => compactConversationForLocalStorage(c, 50));
    try {
      localStorage.setItem(KEYS.CONVERSATIONS, JSON.stringify(slice));
      return;
    } catch {
      // Progressively evict oldest entries until storage quota fits without crashing UI
    }
  }

  // Last-resort minimal current conversation slice (latest 6 text-only messages)
  if (safeList.length > 0) {
    const minimal = [compactConversationForLocalStorage(safeList[0], 6)];
    safeLocalStorageSet(KEYS.CONVERSATIONS, JSON.stringify(minimal));
  }
}

export function getStoredCurrentConvId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(KEYS.CURRENT_CONV_ID);
  } catch {
    return null;
  }
}

export function setStoredCurrentConvId(id: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (id) {
      localStorage.setItem(KEYS.CURRENT_CONV_ID, id);
    } else {
      localStorage.removeItem(KEYS.CURRENT_CONV_ID);
    }
  } catch {}
}

export function getStoredProjects(): Project[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEYS.PROJECTS);
    if (!raw) {
      const defaultProjects: Project[] = [
        {
          id: "proj_lot_core",
          name: "LOT AI Agent Core",
          description: "Core features, architecture, and sovereign agent capabilities",
          color: "#ffffff",
          createdAt: Date.now(),
        },
      ];
      setStoredProjects(defaultProjects);
      return defaultProjects;
    }
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export function setStoredProjects(projects: Project[]): void {
  safeLocalStorageSet(KEYS.PROJECTS, JSON.stringify(projects));
}

export function getStoredTasks(): ScheduledTask[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEYS.TASKS);
    if (!raw) return [];
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export function setStoredTasks(tasks: ScheduledTask[]): void {
  safeLocalStorageSet(KEYS.TASKS, JSON.stringify(tasks));
}

export function getStoredMemories(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEYS.PORTABLE_MEMORIES);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m): m is string => typeof m === "string" && m.trim().length > 0)
      .map((m) => m.trim().slice(0, 360))
      .slice(0, 25);
  } catch {
    return [];
  }
}

export function setStoredMemories(memories: string[]): void {
  if (typeof window === "undefined") return;
  const clean = memories
    .filter((m) => typeof m === "string" && m.trim().length > 0)
    .map((m) => m.trim().slice(0, 360))
    .slice(0, 25);
  safeLocalStorageSet(KEYS.PORTABLE_MEMORIES, JSON.stringify(clean));
}

export function addStoredMemory(fact: string): string[] {
  const clean = (fact || "").trim().slice(0, 360);
  if (!clean) return getStoredMemories();
  const existing = getStoredMemories();
  const deduped = [clean, ...existing.filter((m) => m.toLowerCase() !== clean.toLowerCase())].slice(0, 25);
  setStoredMemories(deduped);
  return deduped;
}

export function removeStoredMemory(index: number): string[] {
  const existing = getStoredMemories();
  const next = existing.filter((_, i) => i !== index);
  setStoredMemories(next);
  return next;
}

// Re-export Platform Storage for backward compatibility
export * from "./platform/storage";
