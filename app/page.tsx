"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { Header } from "../components/Header";
import { Sidebar } from "../components/Sidebar";
import { CognitiveStream } from "../components/CognitiveStream";
import { WorkspaceErrorBoundary } from "../components/canvases/WorkspaceErrorBoundary";
import { ScheduleTasksModal } from "../components/ScheduleTasksModal";
import { ProjectsModal } from "../components/ProjectsModal";
import { AuthModal } from "../components/AuthModal";
import { SettingsModal } from "../components/SettingsModal";
import { ShareModal } from "../components/ShareModal";
import { MeetingAssistantModal } from "../components/MeetingAssistantModal";
import { SkillsMarketplaceModal } from "../components/SkillsMarketplaceModal";
import { PluginsModal } from "../components/PluginsModal";
import { LotAgentIDE, VerificationReport } from "../components/LotAgentIDE";
import { LotBrowserAgent } from "../components/LotBrowserAgent";
import { AgentFile } from "@/lib/lotSuperAgent";
import { validateCodeSyntax } from "@/lib/agent/selfHealingLoop";
import type { CodingStreamEvent } from "@/lib/agent/codingStreamProtocol";
import {
  IdeAgentSessionState,
  createInitialIdeSessionState,
  beginIdeTransaction,
  applyCodingStreamEvent,
  applyLegacyMarkupToSession,
  applyExternalPatchToSession,
  setHunkStatus,
  setAllHunksStatus,
  rollbackTransaction,
  toLotAgentIdeDiffs,
} from "@/lib/ide/diffState";
import { LotUser, getLocalUser, setLocalUser, supabase, isSupabaseConfigured, extractFirstName, getAuthHeaders } from "@/lib/authClient";
import {
  saveChatSession,
  deleteChatSession,
  getAllChatSessions,
  getActiveSessionId,
  setActiveSessionId,
  clearAllChatSessions,
  isTabSessionExplicitlyCleared,
} from "@/lib/chatStorage";
import { extractMermaidAndDiagramToIr } from "@/lib/diagrams/diagramVerifier";
import { shouldActivateCodingAgent } from "@/lib/intelligence/modelPrediction";
import {
  pushSessionToCloud,
  deleteSessionFromCloud,
  syncAllSessionsWithCloudDetailed,
  isValidSupabaseUuid,
  mergeChatSessions,
} from "@/lib/cloudSync";
import { subscribeCrossDeviceSync } from "@/lib/lotSyncClient";
import { LearnedSkill, selectRelevantSkills } from "@/lib/scannerEngine";
import {
  DEFAULT_USER,
  getStoredModel,
  setStoredModel,
  getStoredUserProfile,
  setStoredUserProfile,
  getStoredConversations,
  setStoredConversations,
  getStoredProjects,
  setStoredProjects,
  getStoredTasks,
  setStoredTasks,
  getStoredMemories,
  addStoredMemory,
} from "../lib/storage";
import {
  Conversation,
  Message,
  Project,
  ScheduledTask,
  UserProfile,
  Attachment,
  EntityHeroData,
  IndustryFocus,
} from "../lib/types";
import { LotOsMode, LOT_OS_MODES } from "@/lib/lot-os/types";
import { planAgentSwarmPipeline } from "@/lib/lotSwarmOrchestrator";
import { DEFAULT_MODEL_ID, LOT_SYSTEM_PROMPT } from "../lib/nvidia";
import { migrateGuestConversationsToUser, saveInputDraft, getInputDraft, clearInputDraft } from "../lib/session";

let messageCounter = 0;
function nextMessageId(): string {
  messageCounter += 1;
  return `msg_${Date.now().toString(36)}_${messageCounter}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function Home() {
  // Sidebar & Modals state
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scheduleTasksOpen, setScheduleTasksOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [meetingAssistantOpen, setMeetingAssistantOpen] = useState(false);
  const [skillsMarketplaceOpen, setSkillsMarketplaceOpen] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [authInitialized, setAuthInitialized] = useState(false);
  const [authReason, setAuthReason] = useState<string | undefined>();
  const [user, setUser] = useState<LotUser | null>(null);
  const [syncStatus, setSyncStatus] = useState<"idle" | "syncing" | "synced" | "error">("idle");
  const [syncError, setSyncError] = useState<string | null>(null);
  const userIdRef = useRef<string | null>(null);
  useEffect(() => {
    userIdRef.current = user?.id || null;
  }, [user?.id]);
  const [shareOpen, setShareOpen] = useState(false);

  // App data state
  const [selectedModel, setSelectedModel] = useState(DEFAULT_MODEL_ID);
  const [searchFocus, setSearchFocus] = useState<IndustryFocus>("all");
  const [deepResearch, setDeepResearch] = useState(false);
  const [forceWebSearch, setForceWebSearch] = useState(false);
  const [editorialDiagram, setEditorialDiagram] = useState(false);
  const [hfMcpEnabled, setHfMcpEnabled] = useState(false);
  const [customMcpUrl, setCustomMcpUrl] = useState("");
  const [meetilyTriggerNonce, setMeetilyTriggerNonce] = useState(0);
  const [customPrompt, setCustomPrompt] = useState("");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [userProfile, setUserProfile] = useState<UserProfile>(DEFAULT_USER);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [inputDraft, setInputDraft] = useState("");
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editNonce, setEditNonce] = useState(0);

  // LOT-OS Conversation Mode State
  const [activeMode, setActiveMode] = useState<LotOsMode>("chat");

  // LOT Super-Agent Closed-Loop IDE State
  const [ideSession, setIdeSession] = useState<IdeAgentSessionState>(() =>
    createInitialIdeSessionState()
  );
  const ideSessionRef = useRef<IdeAgentSessionState>(ideSession);
  const activeConvIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<Conversation[]>([]);
  const streamingConvIdRef = useRef<string | null>(null);
  const persistSeqRef = useRef<Map<string, number>>(new Map());
  const persistIdeToStorage = useCallback(
    (convId: string | null, state: IdeAgentSessionState) => {
      if (typeof window === "undefined" || !convId) return;
      try {
        const key = `lot_ide_session_v1_${convId}`;
        const hasContent =
          Object.keys(state.files || {}).length > 0 ||
          Object.keys(state.fileDiffs || {}).length > 0 ||
          (state.planSteps || []).length > 0;
        if (!hasContent) {
          localStorage.removeItem(key);
          return;
        }
        const compact: IdeAgentSessionState = {
          ...state,
          timeline: (state.timeline || []).slice(-40),
          transactions: (state.transactions || []).slice(-8),
        };
        localStorage.setItem(key, JSON.stringify(compact));
      } catch {}
    },
    []
  );
  const restoreIdeFromStorage = useCallback(
    (convId: string | null): IdeAgentSessionState => {
      if (typeof window === "undefined" || !convId) {
        return createInitialIdeSessionState();
      }
      try {
        const raw = localStorage.getItem(`lot_ide_session_v1_${convId}`);
        if (!raw) return createInitialIdeSessionState();
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.files) {
          return {
            ...createInitialIdeSessionState(),
            ...parsed,
            pendingHitl: null,
          };
        }
      } catch {}
      return createInitialIdeSessionState();
    },
    []
  );
  const updateIdeSession = useCallback(
    (updater: (prev: IdeAgentSessionState) => IdeAgentSessionState) => {
      setIdeSession((prev) => {
        const next = updater(prev);
        ideSessionRef.current = next;
        persistIdeToStorage(activeConvIdRef.current, next);
        return next;
      });
    },
    [persistIdeToStorage]
  );
  const [isAgentWorkspaceOpen, setIsAgentWorkspaceOpen] = useState<boolean>(false);
  const [isBrowserAgentOpen, setIsBrowserAgentOpen] = useState<boolean>(false);
  const [verificationReport, setVerificationReport] = useState<VerificationReport | null>(null);
  const [autoHealAttempts, setAutoHealAttempts] = useState<number>(0);

  const agentFiles = ideSession.files;
  const agentDiffs = toLotAgentIdeDiffs(ideSession);
  const agentPlanSteps = ideSession.planSteps;
  const latestTransactionId =
    ideSession.transactions.length > 0
      ? ideSession.transactions[ideSession.transactions.length - 1].transactionId
      : undefined;
  const canRollback =
    ideSession.transactions.length > 0 ||
    Object.keys(ideSession.fileDiffs).length > 0;

  const handleApplyChatPatch = useCallback(
    (filePath: string, content: string) => {
      updateIdeSession((prev) =>
        applyExternalPatchToSession(prev, filePath, content)
      );
      setIsAgentWorkspaceOpen(true);
    },
    [updateIdeSession]
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onApplyPatchEvent = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ filePath?: string; content?: string }>
      ).detail;
      if (!detail || typeof detail.content !== "string") return;
      handleApplyChatPatch(detail.filePath || "src/App.tsx", detail.content);
    };
    window.addEventListener("lot:apply-code-patch", onApplyPatchEvent);
    return () => {
      window.removeEventListener("lot:apply-code-patch", onApplyPatchEvent);
    };
  }, [handleApplyChatPatch]);

  // Streaming generation & mid-run steering queue state
  const [isLoading, setIsLoading] = useState(false);
  const isLoadingRef = useRef<boolean>(false);
  useEffect(() => {
    isLoadingRef.current = isLoading;
  }, [isLoading]);
  const [queuedFollowUp, setQueuedFollowUp] = useState<{
    content: string;
    attachment?: Attachment;
    overrideFocus?: IndustryFocus;
    options?: {
      forceWebSearch?: boolean;
      deepResearch?: boolean;
      editorialDiagram?: boolean;
      goldfishReview?: boolean;
      reviewTargetContent?: string;
      reviewUserGoal?: string;
    };
  } | null>(null);
  const queuedFollowUpRef = useRef<typeof queuedFollowUp>(null);
  useEffect(() => {
    queuedFollowUpRef.current = queuedFollowUp;
  }, [queuedFollowUp]);
  const abortControllerRef = useRef<AbortController | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Load state and check server session on mount
  useEffect(() => {
    let isMounted = true;

    setSelectedModel(getStoredModel());

    if (typeof window !== "undefined") {
      const savedTheme = localStorage.getItem("lot_theme");
      const nextTheme = savedTheme === "light" ? "light" : "dark";
      setTheme(nextTheme);
      document.documentElement.dataset.theme = nextTheme;

      // Inspect OAuth PKCE code and query/hash error parameters on landing
      try {
        const currentUrl = new URL(window.location.href);
        const searchParams = currentUrl.searchParams;
        const rawHash = window.location.hash.startsWith("#")
          ? window.location.hash.slice(1)
          : window.location.hash;
        const hashParams = new URLSearchParams(rawHash);

        const rawAuthError =
          searchParams.get("auth_error") ||
          searchParams.get("error_description") ||
          hashParams.get("error_description") ||
          searchParams.get("error") ||
          hashParams.get("error");
        const pkceCode = searchParams.get("code");

        if (rawAuthError) {
          let decodedError = rawAuthError;
          try {
            decodedError = decodeURIComponent(rawAuthError.replace(/\+/g, " "));
          } catch {
            decodedError = rawAuthError.replace(/\+/g, " ");
          }
          setAuthReason(decodedError);
          setAuthOpen(true);

          searchParams.delete("auth_error");
          searchParams.delete("error");
          searchParams.delete("error_description");
          searchParams.delete("error_code");
          searchParams.delete("code");
          hashParams.delete("error");
          hashParams.delete("error_description");
          hashParams.delete("error_code");
          const nextSearch = searchParams.toString();
          const nextHash = hashParams.toString();
          const cleanUrl = `${currentUrl.pathname}${
            nextSearch ? `?${nextSearch}` : ""
          }${nextHash ? `#${nextHash}` : ""}`;
          window.history.replaceState({}, document.title, cleanUrl);
        } else if (pkceCode) {
          searchParams.delete("code");
          searchParams.delete("state");
          const nextSearch = searchParams.toString();
          const cleanUrl = `${currentUrl.pathname}${
            nextSearch ? `?${nextSearch}` : ""
          }${window.location.hash || ""}`;
          window.history.replaceState({}, document.title, cleanUrl);

          if (supabase) {
            supabase.auth
              .exchangeCodeForSession(pkceCode)
              .then(async ({ data, error }) => {
                if (!isMounted) return;
                if (error) {
                  const sessionCheck = await supabase?.auth.getSession().catch(() => null);
                  if (!isMounted) return;
                  if (sessionCheck?.data?.session?.user) {
                    const u = sessionCheck.data.session.user;
                    const cleanName =
                      u.user_metadata?.full_name ||
                      extractFirstName(null, u.email) ||
                      "John";
                    const supaUser: LotUser = {
                      id: u.id,
                      email: u.email || "",
                      name: cleanName,
                      plan: "free",
                    };
                    setUser(supaUser);
                    setLocalUser(supaUser);
                    setUserProfile({
                      id: supaUser.id,
                      name: supaUser.name,
                      email: supaUser.email,
                      isLoggedIn: true,
                    });
                    return;
                  }
                  setAuthReason(
                    error.message || "Sign-in failed. Please try again."
                  );
                  setAuthOpen(true);
                  return;
                }

                const sessionUser = data?.session?.user;
                if (sessionUser) {
                  const cleanName =
                    sessionUser.user_metadata?.full_name ||
                    extractFirstName(null, sessionUser.email) ||
                    "John";
                  const supaUser: LotUser = {
                    id: sessionUser.id,
                    email: sessionUser.email || "",
                    name: cleanName,
                    plan: "free",
                  };
                  setUser(supaUser);
                  setLocalUser(supaUser);
                  setUserProfile({
                    id: supaUser.id,
                    name: supaUser.name,
                    email: supaUser.email,
                    isLoggedIn: true,
                  });
                }
              })
              .catch((err) => {
                if (!isMounted) return;
                setAuthReason(
                  err instanceof Error
                    ? err.message
                    : "OAuth sign-in failed. Please try again."
                );
                setAuthOpen(true);
              });
          }
        }
      } catch {
        // Ignore malformed URL edge cases
      }
    }

    // Restore local user ONLY when offline/unconfigured OR when backed by a valid Supabase UUID
    const local = getLocalUser();
    const hasCloudLocal = Boolean(local && (!isSupabaseConfigured || isValidSupabaseUuid(local.id)));
    if (local && hasCloudLocal) {
      setUser(local);
      setUserProfile({
        id: local.id,
        name: local.name,
        email: local.email,
        isLoggedIn: true,
      });
    } else if (local && isSupabaseConfigured && !isValidSupabaseUuid(local.id)) {
      // Clear legacy local_* placeholder so user knows to sign into Supabase for cross-device sync
      setLocalUser(null);
    }

    let supaSubscription: { unsubscribe: () => void } | null = null;
    if (supabase) {
      supabase.auth.getUser().then(({ data, error }) => {
        if (!isMounted) return;
        if (data?.user) {
          const cleanName =
            data.user.user_metadata?.full_name ||
            extractFirstName(null, data.user.email) ||
            "John";
          const supaUser: LotUser = {
            id: data.user.id,
            email: data.user.email || "",
            name: cleanName,
            plan: "free",
          };
          setUser(supaUser);
          setLocalUser(supaUser);
          setUserProfile({
            id: supaUser.id,
            name: supaUser.name,
            email: supaUser.email,
            isLoggedIn: true,
          });
        } else if (
          !error ||
          error.status === 400 ||
          error.status === 401 ||
          error.status === 403 ||
          error.name === "AuthSessionMissingError"
        ) {
          setUser(null);
          setLocalUser(null);
          setUserProfile(DEFAULT_USER);
          setStoredUserProfile(DEFAULT_USER);
        }
        setAuthInitialized(true);
      });

      const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
        if (!isMounted) return;
        if (session?.user) {
          const cleanName =
            session.user.user_metadata?.full_name ||
            extractFirstName(null, session.user.email) ||
            "John";
          const supaUser: LotUser = {
            id: session.user.id,
            email: session.user.email || "",
            name: cleanName,
            plan: "free",
          };
          setUser(supaUser);
          setLocalUser(supaUser);
          setUserProfile({
            id: supaUser.id,
            name: supaUser.name,
            email: supaUser.email,
            isLoggedIn: true,
          });
        } else if (_event === "SIGNED_OUT") {
          setUser(null);
          setLocalUser(null);
          setUserProfile(DEFAULT_USER);
        }
      });
      supaSubscription = authListener.subscription;
    }

    fetch("/api/auth/me")
      .then((res) => res.json())
      .then((data) => {
        if (!isMounted) return;
        if (data.authenticated && data.user) {
          const profile: UserProfile = {
            id: data.user.id,
            name: data.user.name,
            email: data.user.email,
            isLoggedIn: true,
          };
          setUserProfile(profile);
          setStoredUserProfile(profile);
        } else if (!isSupabaseConfigured && !local) {
          setUserProfile(DEFAULT_USER);
          setStoredUserProfile(DEFAULT_USER);
        }
        if (!supabase) setAuthInitialized(true);
      })
      .catch(() => {
        if (isMounted && !local) {
          const stored = getStoredUserProfile();
          setUserProfile(stored || DEFAULT_USER);
        }
        if (isMounted && !supabase) setAuthInitialized(true);
      });

    const storedConvs = getStoredConversations();
    const storedConvId = getActiveSessionId();
    const tabExplicitlyCleared = isTabSessionExplicitlyCleared();
    const storedTasks = getStoredTasks();
    const storedProjects = getStoredProjects();
    const storedDraft = getInputDraft(storedConvId);

    conversationsRef.current = storedConvs;
    setConversations(storedConvs);
    setTasks(storedTasks);
    setProjects(storedProjects);
    if (storedDraft) setInputDraft(storedDraft);

    let resolvedInitialId = false;
    if (typeof window !== "undefined") {
      const savedPrompt = localStorage.getItem("lot_custom_prompt_v1");
      if (savedPrompt) setCustomPrompt(savedPrompt);
      const savedCustomMcp = localStorage.getItem("lot_custom_mcp_url");
      if (savedCustomMcp) setCustomMcpUrl(savedCustomMcp);

      const shareParam = new URLSearchParams(window.location.search).get("share");
      if (shareParam) {
        try {
          const b64 = shareParam.replace(/-/g, "+").replace(/_/g, "/");
          const decoded = JSON.parse(decodeURIComponent(escape(atob(b64))));
          if (decoded?.id) {
            const existingMatch = storedConvs.find((c) => c.id === decoded.id);
            if (existingMatch) {
              activeConvIdRef.current = existingMatch.id;
              setActiveConvId(existingMatch.id);
              setActiveSessionId(existingMatch.id);
              resolvedInitialId = true;
            } else if (Array.isArray(decoded.messages) && decoded.messages.length > 0) {
              const importedConv: Conversation = {
                id: `shared_${decoded.id}`,
                title: decoded.title || "Shared LOT Session",
                modelId: DEFAULT_MODEL_ID,
                createdAt: decoded.ts || Date.now(),
                updatedAt: Date.now(),
                messages: decoded.messages.map((m: any, i: number) => ({
                  id: `shared_msg_${i}_${Date.now()}`,
                  role: m.role === "assistant" ? "assistant" : "user",
                  content: String(m.content || ""),
                  timestamp: Date.now(),
                })),
              };
              const merged = [importedConv, ...storedConvs];
              conversationsRef.current = merged;
              setConversations(merged);
              setStoredConversations(merged);
              activeConvIdRef.current = importedConv.id;
              setActiveConvId(importedConv.id);
              setActiveSessionId(importedConv.id);
              resolvedInitialId = true;
            }
          }
        } catch {}
      }
    }

    if (!resolvedInitialId && storedConvId && storedConvs.some((c) => c.id === storedConvId)) {
      activeConvIdRef.current = storedConvId;
      setActiveConvId(storedConvId);
    }

    // Hydrate richer/fuller chat sessions from IndexedDB before selecting any fallback conversation
    getAllChatSessions()
      .then((idbSessions) => {
        if (!isMounted) return;
        const map = new Map<string, Conversation>();
        for (const c of idbSessions || []) {
          if (c?.id) map.set(c.id, c as Conversation);
        }
        for (const c of conversationsRef.current) {
          if (!c?.id) continue;
          const prev = map.get(c.id);
          if (!prev || (c.updatedAt || 0) > (prev.updatedAt || 0)) {
            map.set(c.id, c);
          }
        }
        const merged = Array.from(map.values()).sort(
          (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
        );
        conversationsRef.current = merged;
        setConversations(merged);

        if (!activeConvIdRef.current && !tabExplicitlyCleared) {
          if (storedConvId && merged.some((c) => c.id === storedConvId)) {
            activeConvIdRef.current = storedConvId;
            setActiveConvId(storedConvId);
          } else if (merged.length > 0) {
            activeConvIdRef.current = merged[0].id;
            setActiveConvId(merged[0].id);
            setActiveSessionId(merged[0].id);
          }
        }
      })
      .catch(() => {
        if (!isMounted) return;
        if (!activeConvIdRef.current && !tabExplicitlyCleared && storedConvs.length > 0) {
          activeConvIdRef.current = storedConvs[0].id;
          setActiveConvId(storedConvs[0].id);
          setActiveSessionId(storedConvs[0].id);
        }
      });

    // Cross-tab storage listener: refresh non-streaming conversations from IndexedDB when another tab writes
    const handleCrossTabStorage = (ev: StorageEvent) => {
      if (!isMounted || ev.key !== "lot_conversations_v1" || isLoadingRef.current) return;
      getAllChatSessions()
        .then((idbSessions) => {
          if (!isMounted || isLoadingRef.current || !Array.isArray(idbSessions)) return;
          const map = new Map<string, Conversation>();
          for (const c of idbSessions) {
            if (c?.id) map.set(c.id, c as Conversation);
          }
          for (const c of conversationsRef.current) {
            if (!c?.id) continue;
            const remote = map.get(c.id);
            if (!remote) {
              map.set(c.id, c);
            } else {
              map.set(c.id, mergeChatSessions(c as any, remote as any) as Conversation);
            }
          }
          const next = Array.from(map.values()).sort(
            (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
          );
          conversationsRef.current = next;
          setConversations(next);
        })
        .catch(() => {});
    };
    if (typeof window !== "undefined") {
      window.addEventListener("storage", handleCrossTabStorage);
    }

    return () => {
      isMounted = false;
      supaSubscription?.unsubscribe();
      if (typeof window !== "undefined") {
        window.removeEventListener("storage", handleCrossTabStorage);
      }
    };
  }, []);

  const persistConversationSnapshot = useCallback((session?: Conversation | null) => {
    if (!session?.id) return;
    const nextSeq = (persistSeqRef.current.get(session.id) || 0) + 1;
    persistSeqRef.current.set(session.id, nextSeq);

    saveChatSession(session as any);
    const activeUid = userIdRef.current;
    if (isValidSupabaseUuid(activeUid)) {
      pushSessionToCloud(session as any, activeUid).then((res) => {
        if ((persistSeqRef.current.get(session.id) || 0) !== nextSeq) return;
        if (res.ok) {
          setSyncStatus("synced");
          setSyncError(null);
        } else if (res.error) {
          setSyncStatus("error");
          setSyncError(res.error);
        }
      });
    }
  }, []);

  const updateConversations = useCallback(
    (
      updater: (prev: Conversation[]) => Conversation[],
      options?: { persistId?: string | null; syncLocalStorage?: boolean }
    ): Conversation[] => {
      const next = updater(conversationsRef.current);
      conversationsRef.current = next;
      setConversations(next);
      if (options?.syncLocalStorage !== false) {
        setStoredConversations(next);
      }
      if (options?.persistId) {
        const target = next.find((c) => c.id === options.persistId);
        if (target) {
          persistConversationSnapshot(target);
        }
      }
      return next;
    },
    [persistConversationSnapshot]
  );

  const hasConversationsDiff = useCallback((prev: Conversation[], synced: Conversation[]): boolean => {
    if (prev.length !== synced.length) return true;
    return synced.some((s, idx) => {
      const p = prev[idx];
      if (!p || p.id !== s.id || p.title !== s.title || p.updatedAt !== s.updatedAt) {
        return true;
      }
      const pMsgs = p.messages || [];
      const sMsgs = s.messages || [];
      if (pMsgs.length !== sMsgs.length) return true;
      for (let i = 0; i < sMsgs.length; i++) {
        const pm = pMsgs[i];
        const sm = sMsgs[i];
        if (
          !pm ||
          pm.id !== sm.id ||
          pm.content !== sm.content ||
          (pm.reasoning || "") !== (sm.reasoning || "") ||
          (pm.heroImage?.imageUrl || "") !== (sm.heroImage?.imageUrl || "")
        ) {
          return true;
        }
      }
      return false;
    });
  }, []);

  const runCloudSyncForUser = useCallback(
    (uid?: string | null) => {
      if (!isValidSupabaseUuid(uid) || isLoadingRef.current) return;
      setSyncStatus("syncing");
      syncAllSessionsWithCloudDetailed(uid).then((result) => {
        if (result.ok) {
          setSyncStatus("synced");
          setSyncError(null);
        } else if (result.error === "Sign-in session not ready") {
          setSyncStatus("idle");
          setSyncError(null);
        } else {
          setSyncStatus("error");
          setSyncError(result.error || "Cloud sync failed");
        }

        if (!result.ok && result.sessions.length === 0) return;
        // Re-check streaming state when async sync finishes so active generation is never overwritten
        if (isLoadingRef.current || streamingConvIdRef.current) return;

        const synced = result.sessions as Conversation[];
        if (!hasConversationsDiff(conversationsRef.current, synced)) return;
        conversationsRef.current = synced;
        setConversations(synced);
        setStoredConversations(synced);
      });
    },
    [hasConversationsDiff]
  );

  // Trigger two-way local-first cloud sync + live Realtime WebSocket + tab-focus + periodic active-tab sync
  useEffect(() => {
    if (!isValidSupabaseUuid(user?.id)) return;
    let isMounted = true;
    const runCloudMerge = () => {
      if (!isMounted || isLoadingRef.current) return;
      runCloudSyncForUser(user.id);
    };
    runCloudMerge();

    const handleVisibilityOrFocus = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        runCloudMerge();
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("focus", handleVisibilityOrFocus);
      window.addEventListener("online", handleVisibilityOrFocus);
      document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    }

    const syncInterval = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        runCloudMerge();
      }
    }, 12000);

    const unsubscribeRealtime = subscribeCrossDeviceSync(user.id, {
      onSessionUpsert: (snapshot) => {
        if (!isMounted || !snapshot?.id) return;
        // Never overwrite an actively streaming conversation with Realtime echoes
        if (
          isLoadingRef.current &&
          (snapshot.id === activeConvIdRef.current || snapshot.id === streamingConvIdRef.current)
        ) {
          return;
        }
        const incomingConv: Conversation = {
          id: snapshot.id,
          title: snapshot.title || "New Chat",
          messages: Array.isArray(snapshot.messages) ? snapshot.messages : [],
          rollingSummary: snapshot.rolling_summary || "",
          summary: snapshot.rolling_summary || "",
          updatedAt: Number(snapshot.updated_at) || Date.now(),
          createdAt: Number(snapshot.updated_at) || Date.now(),
          projectId: `user_${user.id}`,
          modelId: selectedModel,
        };
        const existing = conversationsRef.current.find((c) => c.id === incomingConv.id);
        if (existing && existing.updatedAt > incomingConv.updatedAt) {
          return;
        }
        const merged = existing
          ? (mergeChatSessions(existing as any, incomingConv as any) as Conversation)
          : incomingConv;
        if (existing && !hasConversationsDiff([existing], [merged])) {
          return;
        }
        saveChatSession(merged as any);
        updateConversations((prev) => {
          const filtered = prev.filter((c) => c.id !== merged.id);
          return [merged, ...filtered].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        });
      },
      onSessionDelete: (deletedId) => {
        if (!isMounted || !deletedId) return;
        if (isLoadingRef.current && deletedId === streamingConvIdRef.current) return;
        deleteChatSession(deletedId);
        updateConversations((prev) => prev.filter((c) => c.id !== deletedId));
      },
    });

    return () => {
      isMounted = false;
      clearInterval(syncInterval);
      unsubscribeRealtime();
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", handleVisibilityOrFocus);
        window.removeEventListener("online", handleVisibilityOrFocus);
        document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      }
    };
  }, [user?.id, selectedModel, runCloudSyncForUser, updateConversations, hasConversationsDiff]);

  // Switch mode handler: updates conversational mode
  const handleSelectMode = (newMode: LotOsMode) => {
    setActiveMode(newMode);
  };

  // Active conversation helper
  const activeConversation = conversations.find((c) => c.id === activeConvId) || null;
  useEffect(() => {
    activeConvIdRef.current = activeConvId;
  }, [activeConvId]);

  // Restore saved IDE workspace for the active conversation on initial load / reload
  const initialIdeRestoredRef = useRef<boolean>(false);
  useEffect(() => {
    if (initialIdeRestoredRef.current || !activeConvId) return;
    initialIdeRestoredRef.current = true;
    const restored = restoreIdeFromStorage(activeConvId);
    if (Object.keys(restored.files || {}).length > 0) {
      ideSessionRef.current = restored;
      setIdeSession(restored);
    }
  }, [activeConvId, restoreIdeFromStorage]);

  // Conversations operations
  const handleSelectConversation = (id: string) => {
    if (abortControllerRef.current && activeConvIdRef.current !== id) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      isLoadingRef.current = false;
      setIsLoading(false);
      streamingConvIdRef.current = null;
    }
    queuedFollowUpRef.current = null;
    setQueuedFollowUp(null);
    activeConvIdRef.current = id;
    setActiveConvId(id);
    setActiveSessionId(id);
    const restored = restoreIdeFromStorage(id);
    ideSessionRef.current = restored;
    setIdeSession(restored);
    setVerificationReport(null);
    setAutoHealAttempts(0);
    setIsAgentWorkspaceOpen(Object.keys(restored.files || {}).length > 0);
    setEditingMessageId(null);
    setInputDraft("");
    setSidebarOpen(false);
  };

  const handleNewChat = () => {
    const prevConvId = activeConvIdRef.current;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    isLoadingRef.current = false;
    setIsLoading(false);
    streamingConvIdRef.current = null;
    queuedFollowUpRef.current = null;
    setQueuedFollowUp(null);
    activeConvIdRef.current = null;
    setActiveConvId(null);
    setActiveSessionId(null);
    setSidebarOpen(false);
    setEditingMessageId(null);
    clearInputDraft(prevConvId);
    setInputDraft("");
    updateIdeSession(() => createInitialIdeSessionState());
    setVerificationReport(null);
    setAutoHealAttempts(0);
  };

  const handleDeleteConversation = (id: string) => {
    if (abortControllerRef.current && streamingConvIdRef.current === id) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      isLoadingRef.current = false;
      setIsLoading(false);
      streamingConvIdRef.current = null;
    }
    const updated = updateConversations((prev) => prev.filter((c) => c.id !== id));
    deleteChatSession(id);
    deleteSessionFromCloud(id, user?.id);
    if (activeConvIdRef.current === id) {
      const nextId = updated.length > 0 ? updated[0].id : null;
      activeConvIdRef.current = nextId;
      setActiveConvId(nextId);
      setActiveSessionId(nextId);
    }
  };

  const handleRenameConversation = (id: string, newTitle: string) => {
    updateConversations(
      (prev) =>
        prev.map((c) =>
          c.id === id ? { ...c, title: newTitle, updatedAt: Date.now() } : c
        ),
      { persistId: id }
    );
  };

  const handleUpdateModel = (modelId: string) => {
    setSelectedModel(modelId);
    setStoredModel(modelId);
  };

  const handleToggleTheme = () => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem("lot_theme", next);
        } catch {}
        document.documentElement.dataset.theme = next;
      }
      return next;
    });
  };

  const handleUpdateUserProfile = (profile: UserProfile) => {
    setUserProfile(profile);
    setStoredUserProfile(profile);
    if (profile.isLoggedIn) {
      migrateGuestConversationsToUser(profile.id);
      const migrated = getStoredConversations();
      migrated.forEach((c) => {
        saveChatSession(c as any);
      });
      if (migrated.length > 0) {
        updateConversations((prev) => {
          const map = new Map<string, Conversation>();
          for (const c of prev) map.set(c.id, c);
          for (const c of migrated) {
            const existing = map.get(c.id);
            if (!existing || (c.updatedAt || 0) >= (existing.updatedAt || 0)) {
              map.set(c.id, c);
            }
          }
          return Array.from(map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        });
      }
      if (isValidSupabaseUuid(profile.id)) {
        userIdRef.current = profile.id;
        runCloudSyncForUser(profile.id);
      }
    }
  };

  const handleSaveTask = (taskData: Omit<ScheduledTask, "id" | "createdAt"> & { id?: string }) => {
    if (taskData.id) {
      const updated = tasks.map((t) =>
        t.id === taskData.id ? ({ ...t, ...taskData } as ScheduledTask) : t
      );
      setTasks(updated);
      setStoredTasks(updated);
    } else {
      const newTask: ScheduledTask = {
        ...taskData,
        id: `task_${Date.now()}`,
        createdAt: Date.now(),
      };
      const updated = [newTask, ...tasks];
      setTasks(updated);
      setStoredTasks(updated);
    }
  };

  const handleDeleteTask = (id: string) => {
    const updated = tasks.filter((t) => t.id !== id);
    setTasks(updated);
    setStoredTasks(updated);
  };

  const handleToggleTask = (id: string) => {
    const updated = tasks.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t));
    setTasks(updated);
    setStoredTasks(updated);
  };

  useEffect(() => {
    if (tasks.length === 0) return;
    const timer = setInterval(() => {
      if (isLoadingRef.current) return;
      const now = Date.now();
      const due = tasks.find((t) => {
        if (!t.enabled) return false;
        const intervalMs =
          t.repeat === "hourly"
            ? 60 * 60 * 1000
            : t.repeat === "weekly"
            ? 7 * 24 * 60 * 60 * 1000
            : t.repeat === "once"
            ? Infinity
            : 24 * 60 * 60 * 1000;
        if (t.repeat === "once" && t.lastRun) return false;
        if (t.lastRun && now - t.lastRun < intervalMs) return false;
        return t.lastRun !== undefined || now - t.createdAt >= intervalMs;
      });
      if (due) {
        const nextTasks = tasks.map((t) =>
          t.id === due.id ? { ...t, lastRun: now, enabled: t.repeat === "once" ? false : t.enabled } : t
        );
        setTasks(nextTasks);
        setStoredTasks(nextTasks);
        void handleSendMessage(`[Scheduled Task: ${due.title}] ${due.prompt}`);
      }
    }, 60000);
    return () => clearInterval(timer);
  }, [tasks]);

  const handleSaveProject = (projectData: Omit<Project, "id" | "createdAt"> & { id?: string }) => {
    if (projectData.id) {
      const updated = projects.map((p) =>
        p.id === projectData.id ? ({ ...p, ...projectData } as Project) : p
      );
      setProjects(updated);
      setStoredProjects(updated);
    } else {
      const newProj: Project = {
        ...projectData,
        id: `proj_${Date.now()}`,
        createdAt: Date.now(),
        conversationsCount: 0,
      };
      const updated = [newProj, ...projects];
      setProjects(updated);
      setStoredProjects(updated);
    }
  };

  const handleDeleteProject = (id: string) => {
    const updated = projects.filter((p) => p.id !== id);
    setProjects(updated);
    setStoredProjects(updated);
  };

  const handleSelectProject = (projectId: string) => {
    const projConvs = conversationsRef.current.filter((c) => c.projectId === projectId);
    if (projConvs.length > 0) {
      activeConvIdRef.current = projConvs[0].id;
      setActiveConvId(projConvs[0].id);
      setActiveSessionId(projConvs[0].id);
    } else {
      handleNewChat();
    }
  };

  const LEARNED_SKILLS_KEY = "lot_learned_skills_v1";

  const getStoredLearnedSkills = (): LearnedSkill[] => {
    if (typeof window === "undefined") return [];
    try {
      const raw = localStorage.getItem(LEARNED_SKILLS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const recordVerifiedLearning = async (payload: {
    taskSummary: string;
    initialError?: string;
    verifiedSolution: string;
    signal: "UserThumbsUp" | "UserCorrection" | "TestsPassed" | "QuoteHashVerified";
  }) => {
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch("/api/learn", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({
          userId: user?.id || userProfile.email || "guest",
          ...payload,
        }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.accepted && data?.skill && typeof window !== "undefined") {
        const existing = getStoredLearnedSkills();
        const next = [
          data.skill as LearnedSkill,
          ...existing.filter((s) => s.rule !== data.skill.rule),
        ].slice(0, 60);
        localStorage.setItem(LEARNED_SKILLS_KEY, JSON.stringify(next));
      }
    } catch {
      // Non-blocking test-time learning trace
    }
  };

  const handleMessageFeedback = (msg: Message, isPositive: boolean, userPrompt?: string) => {
    if (!isPositive || !msg.content.trim()) return;
    recordVerifiedLearning({
      taskSummary: userPrompt?.trim() || msg.content.slice(0, 120),
      verifiedSolution: msg.content.slice(0, 600),
      signal: "UserThumbsUp",
    });
  };

  const handleEditMessage = (messageId: string, content: string) => {
    // Track which turn is being edited so submitting replaces it and regenerates from that point
    setEditingMessageId(messageId);
    setInputDraft(content);
    setEditNonce((n) => n + 1);
  };

  const handleCancelEdit = () => {
    setEditingMessageId(null);
    setInputDraft("");
  };

  const handleStopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    streamingConvIdRef.current = null;
    isLoadingRef.current = false;
    setIsLoading(false);
  };

  const handleReviewMessage = (msg: Message, userPrompt?: string) => {
    if (!msg?.content?.trim()) return;
    handleSendMessage("Goldfish Review: fresh-eyes critique of this response", undefined, undefined, {
      goldfishReview: true,
      reviewTargetContent: msg.content,
      reviewUserGoal: userPrompt,
    });
  };

  const handleUpgradeDiagramToEditorial = (mermaidCode: string) => {
    const ir = extractMermaidAndDiagramToIr(mermaidCode, "mermaid");
    if (!ir.trim()) return;
    handleSendMessage(
      `Redraw this Mermaid diagram from scratch as a crisp 4px-grid dark Editorial SVG:\n\n${ir}`,
      undefined,
      undefined,
      { editorialDiagram: true }
    );
  };

  // Send Message & Cognitive Stream Runner
  const handleSendMessage = async (
    content: string,
    attachment?: Attachment,
    overrideFocus?: IndustryFocus,
    options?: {
      forceWebSearch?: boolean;
      deepResearch?: boolean;
      editorialDiagram?: boolean;
      goldfishReview?: boolean;
      reviewTargetContent?: string;
      reviewUserGoal?: string;
    }
  ) => {
    if (!content.trim() && !attachment) return;

    // Mid-run follow-up steering queue (only one queued prompt at a time; newer replaces)
    if (isLoadingRef.current) {
      const nextQueued = { content, attachment, overrideFocus, options };
      queuedFollowUpRef.current = nextQueued;
      setQueuedFollowUp(nextQueued);
      return;
    }

    // Strict mandatory authentication gate: require verified sign-in before executing any prompt
    const hasVerifiedSession = Boolean(
      (userProfile.isLoggedIn || user) &&
        (!isSupabaseConfigured || isValidSupabaseUuid(user?.id))
    );
    if (!hasVerifiedSession) {
      setAuthReason("Sign in is required to access LOT AI.");
      setAuthOpen(true);
      return;
    }

    // Detect prompt intent to sync conversational mode automatically
    const lowerContent = content.toLowerCase();
    if (/biryani|swiggy|zomato|order food/i.test(lowerContent)) {
      setActiveMode("agent");
    } else if (/pcb|schematic|circuit|tscircuit|gerber/i.test(lowerContent)) {
      setActiveMode("pcb");
    } else if (/app dev|react|sandpack|frontend|mobile app|android/i.test(lowerContent)) {
      setActiveMode("app");
    } else if (/meeting|transcript|minutes|speech|diarization/i.test(lowerContent)) {
      setActiveMode("meeting");
    } else if (/arxiv|equation|katex|mermaid|latex|research paper/i.test(lowerContent)) {
      setActiveMode("academic");
    }

    const activeFocus = overrideFocus || searchFocus;
    const activeEditId = editingMessageId;
    setEditingMessageId(null);
    clearInputDraft(activeConvIdRef.current);
    setInputDraft("");

    // Instant client + cloud save for `/remember <fact>` command
    const slashRememberMatch = content.trim().match(/^\/remember\s+([\s\S]+)$/i);
    if (slashRememberMatch && slashRememberMatch[1].trim()) {
      const fact = slashRememberMatch[1].trim();
      addStoredMemory(fact);
      if (user?.id) {
        getAuthHeaders()
          .then((headers) =>
            fetch("/api/memory", {
              method: "POST",
              headers: { "Content-Type": "application/json", ...headers },
              body: JSON.stringify({ content: fact, metadata: { source: "slash_remember" } }),
            })
          )
          .catch(() => {});
      }
      const prevConvId = activeConvIdRef.current;
      const confirmConvId =
        prevConvId ||
        `conv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const userMsg: Message = {
        id: nextMessageId(),
        role: "user",
        content: content.trim(),
        timestamp: Date.now(),
      };
      const ackMsg: Message = {
        id: nextMessageId(),
        role: "assistant",
        content: `Saved to LOT Portable Memory:\n\n> ${fact}\n\nI will keep this context active across your sessions. You can inspect or edit saved memories anytime in **Settings**.`,
        timestamp: Date.now(),
      };
      updateConversations(
        (prev) => {
          const exists = prev.some((c) => c.id === confirmConvId);
          return exists
            ? prev.map((c) =>
                c.id === confirmConvId
                  ? { ...c, updatedAt: Date.now(), messages: [...c.messages, userMsg, ackMsg] }
                  : c
              )
            : [
                {
                  id: confirmConvId,
                  title: `Memory: ${fact.slice(0, 28)}`,
                  messages: [userMsg, ackMsg],
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                  projectId: userIdRef.current ? `user_${userIdRef.current}` : "guest",
                  modelId: selectedModel,
                },
                ...prev,
              ];
        },
        { persistId: confirmConvId }
      );
      if (!prevConvId) {
        activeConvIdRef.current = confirmConvId;
        setActiveConvId(confirmConvId);
        setActiveSessionId(confirmConvId);
      }
      return;
    }

    // Automatically capture natural "remember that ..." statements into portable memory too
    const inlineRemember = content.trim().match(
      /^(?:please\s+)?(?:remember(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?|save\s+to\s+memory[:\s]+)\s*(.+)$/i
    );
    if (inlineRemember && inlineRemember[1]?.trim().length >= 4) {
      addStoredMemory(inlineRemember[1].trim());
    }

    // Always read activeConvIdRef.current rather than stale closure state
    let targetConvId = activeConvIdRef.current;
    let currentConv = targetConvId
      ? conversationsRef.current.find((c) => c.id === targetConvId) || null
      : null;

    if (!currentConv) {
      const generatedTitle =
        content.trim().slice(0, 32) + (content.trim().length > 32 ? "..." : "") || "New Chat";
      const newConv: Conversation = {
        id: `conv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: generatedTitle,
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        projectId: userIdRef.current ? `user_${userIdRef.current}` : "guest",
        modelId: selectedModel,
      };
      targetConvId = newConv.id;
      currentConv = newConv;
      activeConvIdRef.current = newConv.id;
      setActiveConvId(newConv.id);
      setActiveSessionId(newConv.id);
      updateConversations((prev) => [newConv, ...prev]);
    }

    const editIndex =
      activeEditId && currentConv
        ? currentConv.messages.findIndex((m) => m.id === activeEditId)
        : -1;
    const baseMessages =
      editIndex >= 0 ? currentConv.messages.slice(0, editIndex) : currentConv.messages;

    // Gated UserCorrection test-time self-learning when editing a prior prompt
    if (editIndex >= 0 && currentConv && content.trim()) {
      const priorUserPrompt = currentConv.messages[editIndex]?.content || "";
      const priorAssistantReply =
        currentConv.messages[editIndex + 1]?.role === "assistant"
          ? currentConv.messages[editIndex + 1]?.content || ""
          : "";
      if (priorUserPrompt && priorAssistantReply) {
        recordVerifiedLearning({
          taskSummary: priorUserPrompt,
          initialError: priorAssistantReply.slice(0, 220),
          verifiedSolution: content.trim(),
          signal: "UserCorrection",
        });
      }
    }

    const userMessage: Message = {
      id: nextMessageId(),
      role: "user",
      content,
      timestamp: Date.now(),
      attachment,
    };

    const likelyWebQuery =
      Boolean(options?.forceWebSearch) ||
      Boolean(options?.deepResearch) ||
      /\b(latest|news|today|weather|gold|price|stock|who is|current|update|report|2025|2026)\b/i.test(content);

    const assistantMessageId = nextMessageId();
    const initialAssistantMessage: Message = {
      id: assistantMessageId,
      role: "assistant",
      content: "",
      reasoning: "",
      streamStatus: likelyWebQuery ? "searching" : "thinking",
      searchQueries: likelyWebQuery ? [content.slice(0, 80)] : undefined,
      timestamp: Date.now(),
      model: selectedModel,
    };

    updateConversations(
      (prev) =>
        prev.map((c) => {
          if (c.id !== targetConvId) return c;
          return {
            ...c,
            messages: [...baseMessages, userMessage, initialAssistantMessage],
            updatedAt: Date.now(),
          };
        }),
      { persistId: targetConvId }
    );

    isLoadingRef.current = true;
    setIsLoading(true);
    streamingConvIdRef.current = targetConvId;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    let resolvedHeroData: EntityHeroData | null = null;

    const isTechnicalQuery =
      /\b(code|coding|program|programming|python|javascript|typescript|java|c\+\+|c#|rust|golang|html|css|sql|react|vue|angular|nextjs|node|django|flask|loop|for\s+loop|while|if|else|if\s+else|switch|case|function|def|class|variable|array|object|json|api|sdk|algorithm|data\s+structure|git|github|debug|bug|error|exception|syntax|install|import|export|npm|pip|tutorial|how\s+to|what\s+is|explain|write|create|build|make|run|compile|test|math|equation|calculate|formula|time|date|gold|silver|rate|price|weather|stock|usd|inr)\b/i.test(
        content.trim()
      );

    // Entity Hero background check (Only for real physical entities, places, and people — NEVER for code/tech or Goldfish reviews)
    if (!options?.goldfishReview && !isTechnicalQuery && content.trim().length > 2 && content.trim().length < 80) {
      getAuthHeaders()
        .then((heroAuthHeaders) =>
          fetch("/api/entity-hero", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...heroAuthHeaders },
            body: JSON.stringify({ query: content.trim() }),
            signal: controller.signal,
          })
        )
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (controller.signal.aborted || activeConvIdRef.current !== targetConvId) return;
          if (data && data.hero) {
            const targetSession = conversationsRef.current.find((c) => c.id === targetConvId);
            const targetMsg = targetSession?.messages.find((m) => m.id === assistantMessageId);
            if (targetMsg?.content && targetMsg.content.includes("```")) {
              return;
            }
            resolvedHeroData = data.hero;
            updateConversations(
              (prev) =>
                prev.map((c) => {
                  if (c.id !== targetConvId) return c;
                  return {
                    ...c,
                    updatedAt: Date.now(),
                    messages: c.messages.map((m) =>
                      m.id === assistantMessageId ? { ...m, heroImage: data.hero } : m
                    ),
                  };
                }),
              { persistId: targetConvId }
            );
          }
        })
        .catch(() => {});
    }

    let pacerInterval: any = null;
    let streamedRaw = "";
    let incomingTokenQueue = "";
    let displayedContent = "";
    let pacerActive = false;

    const hasProseInStreamedRaw = (raw: string): boolean => {
      if (!raw) return false;
      return (
        raw
          .replace(/\[LOT_SOURCES\][\s\S]*?(?:\[\/LOT_SOURCES\]|$)/g, "")
          .replace(/\[DEEP_STEP\][\s\S]*?(?:\[\/DEEP_STEP\]|$)/g, "")
          .trim().length > 0
      );
    };

    const extractThinkAndContent = (
      raw: string,
      existingReasoning?: string
    ): { content: string; reasoning: string } => {
      const hasClosedThink = /<\/think>/i.test(raw);
      const thinkMatch = raw.match(/<think>([\s\S]*?)(?:<\/think>|$)/i);
      const strippedNoThink = raw
        .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "")
        .replace(/<\/think>/gi, "")
        .trim();
      const unclosedThinkBody =
        !hasClosedThink && !strippedNoThink && thinkMatch ? thinkMatch[1].trim() : "";
      const reasoning = unclosedThinkBody
        ? existingReasoning || ""
        : thinkMatch
        ? thinkMatch[1].trim()
        : existingReasoning || "";
      return {
        content: strippedNoThink || unclosedThinkBody,
        reasoning,
      };
    };

    try {
      const currentAgentFiles = ideSessionRef.current.files;

      // Check if this is an autonomous coding agent query or self-healing patch
      // (strict mutual-exclusion gate: never hijack plain nouns/places like "Tirupati")
      const isAutoHealTurn = content.startsWith("[AUTONOMOUS SELF-HEAL]");
      const hasExplicitNonCodingIntent =
        Boolean(options?.forceWebSearch) ||
        Boolean(options?.deepResearch) ||
        Boolean(options?.editorialDiagram) ||
        Boolean(options?.goldfishReview) ||
        /^\s*\/(?:web|deep|editorial|diagram|review|remember)\b/i.test(content);
      const isWorkspaceArtifactPrompt =
        /\b(build|create|code|make|develop|implement|write|generate|refactor|debug)\s+(?:a|an|the|my|this|that|some)?\s*(?:[a-z0-9._-]+\s+){0,5}?\b(app|web\s*app|game|tool|timer|stopwatch|calculator|dashboard|site|website|ui|component|page|project|form|card|modal|table|chart|widget)\b/i.test(
          content
        );
      const isWorkspaceScopedCodeEdit =
        /\b(refactor|debug)\b/i.test(content) &&
        (/\b[a-z0-9_/-]+\.(?:tsx?|jsx?|css|html?|py|json|md)\b/i.test(content) ||
          /\b(?:in|for|across)\s+(?:the|this|my|our)\s+(?:repo|workspace|codebase|project|app|file)\b/i.test(content));
      const isCodingAgentQuery =
        !hasExplicitNonCodingIntent &&
        (isWorkspaceArtifactPrompt ||
          isWorkspaceScopedCodeEdit ||
          shouldActivateCodingAgent(content, Object.keys(currentAgentFiles), {
            forceWebSearch: options?.forceWebSearch,
            deepResearch: options?.deepResearch,
            editorialDiagram: options?.editorialDiagram,
            goldfishReview: options?.goldfishReview,
            likelyWebQuery,
          }));

      if (isAutoHealTurn) {
        setAutoHealAttempts((prev) => prev + 1);
      } else if (isCodingAgentQuery) {
        setAutoHealAttempts(0);
      }

      // Save atomic transaction checkpoint for 1-Click Rollback before starting coding turn
      if (isCodingAgentQuery) {
        updateIdeSession((prev) =>
          beginIdeTransaction(prev, `Turn: ${content.slice(0, 30)}`)
        );
      }

      // Dynamic intent-driven Swarm Collaboration detection based on prompt intent:
      const plannedAgents = planAgentSwarmPipeline(content);
      const isExplicitSwarmRequested =
        /\b(swarm|multi-?agent|collaborate|collaborative agents|pipeline handoff)\b/i.test(content) ||
        content.includes("[SWARM:");
      const isMultiAgentIntent =
        isExplicitSwarmRequested ||
        (plannedAgents.length > 1 &&
          /\b(full\s*stack|saas|end-to-end|end to end|both frontend and backend|hardware and firmware|sensor and edge|model and embed|audit and fix)\b/i.test(
            content
          ));

      const isGoldfishReview = options?.goldfishReview === true;
      const latestAssistantText =
        [...baseMessages]
          .reverse()
          .find((m) => m.role === "assistant" && m.content.trim().length > 0)?.content || "";
      const goldfishTargetContent = options?.reviewTargetContent
        ? options.reviewTargetContent
        : content.trim() === "/review"
        ? latestAssistantText
        : content.trim();

      if (isGoldfishReview && !goldfishTargetContent.trim()) {
        throw new Error(
          "Nothing to review yet — ask a question first or run `/review <code or text>`."
        );
      }

      const isDeepResearch = !isGoldfishReview && options?.deepResearch === true;

      const endpoint = isGoldfishReview
        ? "/api/review"
        : isDeepResearch
        ? "/api/deep-research"
        : isMultiAgentIntent
        ? "/api/swarm"
        : isCodingAgentQuery
        ? "/api/agent"
        : "/api/chat";

      const portableMemories = getStoredMemories();

      const hfToken =
        typeof window !== "undefined" ? localStorage.getItem("lot_hf_mcp_token") || undefined : undefined;
      const customServers =
        customMcpUrl && /^https:\/\//i.test(customMcpUrl.trim())
          ? [{ name: "Custom Remote MCP", url: customMcpUrl.trim(), enabled: true }]
          : undefined;
      const mcpConfig =
        hfMcpEnabled || (customServers && customServers.length > 0)
          ? { hfMcpEnabled, hfToken, customServers }
          : undefined;

      const requestBody = isGoldfishReview
        ? {
            targetContent: goldfishTargetContent,
            userGoal: options?.reviewUserGoal,
            sessionId: targetConvId,
          }
        : isDeepResearch
        ? {
            query: content,
            searchFocus: activeFocus,
            portableMemories,
            messages: [...baseMessages, userMessage].map((m) => ({
              role: m.role,
              content: m.content,
            })),
          }
        : isMultiAgentIntent
        ? {
            prompt: content,
            files: currentAgentFiles,
          }
        : isCodingAgentQuery
        ? {
            messages: [...baseMessages, userMessage].map((m) => ({
              role: m.role,
              content:
                m.role === "user"
                  ? m.content.replace(/^\s*(?:\[Coder Mode\]:\s*|\/code\s+)/i, "").trim() || m.content
                  : m.content,
            })),
            files: currentAgentFiles,
            mode: "act",
            runVerification: true,
            streamEvents: true,
            useReactEngine: true,
            learnedSkills: selectRelevantSkills(getStoredLearnedSkills(), content, 3),
            mcpConfig,
          }
        : {
            messages: [...baseMessages, userMessage].map((m) => ({
              role: m.role,
              content: m.content,
            })),
            summary: editIndex >= 0 ? "" : currentConv.summary || "",
            model: selectedModel,
            mode: activeMode,
            customPrompt,
            attachment,
            learnedSkills: selectRelevantSkills(getStoredLearnedSkills(), content, 3),
            portableMemories,
            searchFocus: activeFocus,
            forceWebSearch: options?.forceWebSearch,
            deepResearch: options?.deepResearch ?? deepResearch,
            thinkingMode: (options?.deepResearch ?? deepResearch) ? "deep_analysis" : "thinking",
            editorialDiagram: options?.editorialDiagram,
            mcpConfig,
            stream: true,
          };

      // Connect to unified /api/chat or specialized /api/agent with 3-attempt automatic SSE reconnect
      const authHeaders = await getAuthHeaders();
      const MAX_SSE_RECONNECT_ATTEMPTS = 3;
      let response: Response | null = null;
      let lastFetchErr: unknown = null;
      for (let attempt = 1; attempt <= MAX_SSE_RECONNECT_ATTEMPTS; attempt++) {
        try {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Accept": "text/event-stream, application/json",
              ...authHeaders,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
          });
          if (res.status < 500 || attempt === MAX_SSE_RECONNECT_ATTEMPTS) {
            response = res;
            break;
          }
        } catch (fetchErr: any) {
          lastFetchErr = fetchErr;
          if (fetchErr?.name === "AbortError" || controller.signal.aborted || attempt === MAX_SSE_RECONNECT_ATTEMPTS) {
            throw fetchErr;
          }
        }
        await new Promise((r) => setTimeout(r, 350 * attempt));
      }
      if (!response) {
        throw lastFetchErr instanceof Error ? lastFetchErr : new Error("Failed to connect to LOT stream");
      }

      if (response.status === 401) {
        const errJson = await response.json().catch(() => ({}));
        const reason =
          errJson?.error || "Authentication required. Please sign in or create an account.";
        setAuthReason(reason);
        setAuthOpen(true);
        throw new Error(reason);
      }

      if (!response.ok) {
        const errJson = await response.json().catch(() => ({ error: "Request failed" }));
        throw new Error(errJson.error || `HTTP ${response.status}`);
      }

      if (!response.body) {
        throw new Error("No response body received from server");
      }

      const contentType = response.headers.get("content-type") || "";

      // Fast-path handler for direct JSON responses (guarantees zero-hang on non-streaming responses)
      if (contentType.includes("application/json")) {
        const json = await response.json();
        if (controller.signal.aborted) return;
        const jsonContent = json.message || "";
        const jsonReasoning = json.reasoning || "";

        if (json.hero) resolvedHeroData = json.hero;
        if (json.summary) {
          updateConversations(
            (prev) =>
              prev.map((c) => (c.id === targetConvId ? { ...c, summary: json.summary } : c)),
            { syncLocalStorage: false }
          );
        }
        if (json.actionCard) {
          setActiveMode("agent");
        }
        if (json.artifacts) {
          if (json.artifacts.reactApp) {
            setActiveMode("app");
          } else if (json.artifacts.pcbSpec) {
            setActiveMode("pcb");
          } else if (json.artifacts.autonomousAction) {
            setActiveMode("agent");
          }
        }
        if (json.intent) {
          if (json.intent === "APP_PREVIEW") { setActiveMode("app"); }
          else if (json.intent === "PCB_HARDWARE") { setActiveMode("pcb"); }
          else if (json.intent === "AUTONOMOUS_ACTION") { setActiveMode("agent"); }
          else if (json.intent === "MEETING_ASSISTANT") { setActiveMode("meeting"); }
          else if (json.intent === "ACADEMIC_RESEARCH") { setActiveMode("academic"); }
        }

        const allowHero = !jsonContent.includes("```");
        updateConversations(
          (prev) =>
            prev.map((c) => {
              if (c.id !== targetConvId) return c;
              return {
                ...c,
                updatedAt: Date.now(),
                messages: c.messages.map((m) =>
                  m.id === assistantMessageId
                    ? {
                        ...m,
                        content: jsonContent || "Hello! I am LOT. How can I assist you today?",
                        reasoning: jsonReasoning,
                        heroImage: allowHero ? m.heroImage || resolvedHeroData || undefined : undefined,
                      }
                    : m
                ),
              };
            }),
          { persistId: targetConvId }
        );

        if (jsonContent) {
          if (/function\s+App\s*\(|export\s+default\s+function\s+App/i.test(jsonContent)) {
            setActiveMode("app");
          } else if (/<board|<resistor|<capacitor|@tscircuit/i.test(jsonContent)) {
            setActiveMode("pcb");
          } else if (/biryani|swiggy|zomato/i.test(jsonContent) && /order|status|dispatch/i.test(jsonContent)) {
            setActiveMode("agent");
          }
        }
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      // Smooth Pacer Queue State (Maintains smooth 25ms human reading pace, absorbs GPU token bursts)
      pacerActive = true;
      let networkDone = false;
      let receivedStructuredCodingEvents = false;

      pacerInterval = setInterval(() => {
        if (!pacerActive || controller.signal.aborted) {
          clearInterval(pacerInterval);
          pacerActive = false;
          return;
        }

        if (incomingTokenQueue.length > 0) {
          // Dynamic step: 2 to 8 characters per tick (smoothly accelerates when buffer grows, never falls behind)
          const step = Math.max(2, Math.min(8, Math.ceil(incomingTokenQueue.length / 15)));
          const slice = incomingTokenQueue.slice(0, step);
          incomingTokenQueue = incomingTokenQueue.slice(step);
          displayedContent += slice;

          const isAgentMarkup = /<lot(?:Plan|File|Diff)\b/i.test(displayedContent);

          let cleanContent: string;
          if (isAgentMarkup) {
            if (!receivedStructuredCodingEvents) {
              let legacyClean = "";
              updateIdeSession((prev) => {
                const res = applyLegacyMarkupToSession(prev, displayedContent);
                legacyClean = res.cleanChatText;
                return res.nextState;
              });
              cleanContent = legacyClean;
              setIsAgentWorkspaceOpen(true);
            } else {
              cleanContent = applyLegacyMarkupToSession(
                ideSessionRef.current,
                displayedContent
              ).cleanChatText;
            }
          } else {
            cleanContent = displayedContent
              .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "")
              .trimStart();
          }

          const thinkMatch = displayedContent.match(/<think>([\s\S]*?)(?:<\/think>|$)/i);
          const extractedReasoning = thinkMatch ? thinkMatch[1].trim() : "";

          updateConversations(
            (prev) =>
              prev.map((c) => {
                if (c.id !== targetConvId) return c;
                return {
                  ...c,
                  updatedAt: Date.now(),
                  messages: c.messages.map((m) =>
                    m.id === assistantMessageId
                      ? {
                          ...m,
                          content: isAgentMarkup
                            ? cleanContent
                            : cleanContent || (extractedReasoning ? "" : displayedContent),
                          reasoning: extractedReasoning || m.reasoning,
                          heroImage:
                            !displayedContent.includes("```")
                              ? m.heroImage || resolvedHeroData || undefined
                              : undefined,
                        }
                      : m
                  ),
                };
              }),
            { syncLocalStorage: false }
          );
        } else if (networkDone) {
          clearInterval(pacerInterval);
          pacerActive = false;
        }
      }, 25);

      const handleLines = (lines: string[]) => {
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          let data: any = null;
          if (trimmed.startsWith("data:")) {
            const dataStr = trimmed.replace(/^data:\s*/, "");
            if (dataStr === "[DONE]") continue;
            try {
              data = JSON.parse(dataStr);
            } catch {
              continue;
            }
          } else if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
            try {
              data = JSON.parse(trimmed);
            } catch {
              continue;
            }
          } else {
            // Raw text chunk fallback
            streamedRaw += trimmed + "\n";
            incomingTokenQueue += trimmed + "\n";
            continue;
          }

          if (!data) continue;

          try {
            // Direct Hero payload
            if (data.hero) {
              resolvedHeroData = data.hero;
            }

            // Rolling Context Summary payload from server
            if (data.summary) {
              updateConversations(
                (prev) =>
                  prev.map((c) => (c.id === targetConvId ? { ...c, summary: data.summary } : c)),
                { syncLocalStorage: false }
              );
            }

            // Direct ActionCard payload from server
            if (data.actionCard) {
              setActiveMode("agent");
            }

            // Artifacts extraction payload from server
            if (data.artifacts) {
              if (data.artifacts.reactApp) {
                setActiveMode("app");
              } else if (data.artifacts.pcbSpec) {
                setActiveMode("pcb");
              } else if (data.artifacts.autonomousAction) {
                setActiveMode("agent");
              }
            }

            // Real-time stream phase status ("searching" -> "thinking") and reasoning trace
            if (data.type === "status" && (data.phase === "searching" || data.phase === "thinking")) {
              updateConversations(
                (prev) =>
                  prev.map((c) =>
                    c.id !== targetConvId
                      ? c
                      : {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === assistantMessageId
                              ? {
                                  ...m,
                                  streamStatus: data.phase,
                                  streamSite:
                                    typeof data.site === "string" && data.site.trim()
                                      ? data.site.trim()
                                      : m.streamSite,
                                  searchQueries:
                                    Array.isArray(data.queries) && data.queries.length > 0
                                      ? data.queries
                                      : m.searchQueries,
                                }
                              : m
                          ),
                        }
                  ),
                { syncLocalStorage: false }
              );
              continue;
            }

            if (data.type === "reasoning") {
              if (typeof data.delta === "string" && data.delta) {
                updateConversations(
                  (prev) =>
                    prev.map((c) =>
                      c.id !== targetConvId
                        ? c
                        : {
                            ...c,
                            messages: c.messages.map((m) =>
                              m.id === assistantMessageId
                                ? { ...m, streamStatus: "thinking", reasoning: `${m.reasoning || ""}${data.delta}` }
                                : m
                            ),
                          }
                    ),
                  { syncLocalStorage: false }
                );
              }
              continue;
            }

            // Structured CodingStreamEvent handling (plan_step, thought, tool_call, tool_result, diff_hunk, diff_generated, verification, checkpoint, hitl_request, delta, error, done)
            if (
              data.type === "plan_step" ||
              data.type === "thought" ||
              data.type === "tool_call" ||
              data.type === "tool_result" ||
              data.type === "diff_hunk" ||
              data.type === "diff_generated" ||
              data.type === "verification" ||
              data.type === "checkpoint" ||
              data.type === "hitl_request"
            ) {
              receivedStructuredCodingEvents = true;
              updateIdeSession((prev) =>
                applyCodingStreamEvent(prev, data as CodingStreamEvent)
              );
              if (
                data.type === "diff_hunk" ||
                data.type === "diff_generated" ||
                data.type === "hitl_request"
              ) {
                setIsAgentWorkspaceOpen(true);
              }
              if (data.type === "verification" && data.verification) {
                const seenErrKeys = new Set<string>();
                const parsedErrors: Array<{ file: string; line?: number; message: string }> = [];
                for (const rawMsg of data.verification.errors || []) {
                  const msg = String(rawMsg || "").trim();
                  if (!msg) continue;
                  const locMatch = msg.match(/\(([^():\s]+):(\d+)(?::\d+)?\)/);
                  const file = data.filePath || locMatch?.[1] || "workspace";
                  const line = locMatch ? Number(locMatch[2]) : undefined;
                  const dedupeKey = `${file}:${line ?? ""}:${msg}`;
                  if (seenErrKeys.has(dedupeKey)) continue;
                  seenErrKeys.add(dedupeKey);
                  parsedErrors.push({ file, line, message: msg });
                }
                setVerificationReport({
                  status:
                    data.verification.status === "passed"
                      ? "passed"
                      : data.verification.status === "failed"
                      ? "failed"
                      : "running",
                  totalChecks: 3,
                  passedChecks:
                    (data.verification.syntaxOk ? 1 : 0) +
                    (data.verification.lintTypecheckOk ? 1 : 0) +
                    (data.verification.testsOk ? 1 : 0),
                  syntaxErrors: parsedErrors,
                  runtimeErrors: data.stderr ? [data.stderr] : [],
                  timestamp: Date.now(),
                });
              }
              continue;
            }

            if (data.type === "metadata" && typeof data.fallbackUsed === "boolean") {
              updateIdeSession((prev) =>
                applyCodingStreamEvent(prev, data as CodingStreamEvent)
              );
            }

            if (data.type === "done" && isCodingAgentQuery) {
              updateIdeSession((prev) =>
                applyCodingStreamEvent(prev, data as CodingStreamEvent)
              );
              if (!hasProseInStreamedRaw(streamedRaw) && (data.summary || data.message)) {
                const summaryText = String(data.summary || data.message);
                streamedRaw += summaryText;
                incomingTokenQueue += summaryText;
              }
              continue;
            }

            if (data.type === "error" && isCodingAgentQuery) {
              updateIdeSession((prev) =>
                applyCodingStreamEvent(prev, data as CodingStreamEvent)
              );
              if (data.message) {
                const errChunk = `\n\n⚠️ ${data.message}`;
                streamedRaw += errChunk;
                incomingTokenQueue += errChunk;
              }
              continue;
            }

            // Capture model + mode metadata from SSE stream
            if (data.type === "metadata" && data.model) {
              const modeLabel = isDeepResearch
                ? "Deep Research"
                : options?.forceWebSearch
                ? "Web Grounded"
                : data.intent === "APP_PREVIEW" || data.intent === "PCB_HARDWARE" || isCodingAgentQuery
                ? "Code & Complex"
                : "Everyday";
              updateConversations(
                (prev) =>
                  prev.map((c) =>
                    c.id !== targetConvId
                      ? c
                      : {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === assistantMessageId
                              ? { ...m, model: data.model, modeLabel }
                              : m
                          ),
                        }
                  ),
                { syncLocalStorage: false }
              );
            }

            // Dynamic Intent Routing from server
            if (data.intent) {
              if (data.intent === "APP_PREVIEW") {
                setActiveMode("app");
              } else if (data.intent === "PCB_HARDWARE") {
                setActiveMode("pcb");
              } else if (data.intent === "AUTONOMOUS_ACTION") {
                setActiveMode("agent");
              } else if (data.intent === "MEETING_ASSISTANT") {
                setActiveMode("meeting");
              } else if (data.intent === "ACADEMIC_RESEARCH") {
                setActiveMode("academic");
              }
            }

            const delta = data.choices?.[0]?.delta;
            const isContentEvent =
              !data.type ||
              data.type === "content" ||
              data.type === "text" ||
              data.type === "delta";
            const chunk =
              delta?.content ??
              (isContentEvent ? data.delta : null) ??
              (data.message && !hasProseInStreamedRaw(streamedRaw) ? data.message : null);
            if (chunk) {
              streamedRaw += chunk;
              // Push incoming network chunk into smooth pacer queue
              incomingTokenQueue += chunk;
            }
          } catch {
            // ignore chunk parse boundary
          }
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        handleLines(lines);
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        handleLines(buffer.split("\n"));
      }

      // If buffer still had raw JSON message or streamedRaw has no prose, parse fallback
      if (!hasProseInStreamedRaw(streamedRaw) && buffer.trim()) {
        try {
          const fallbackData = JSON.parse(buffer.trim());
          if (fallbackData.message) {
            streamedRaw += fallbackData.message;
            incomingTokenQueue += fallbackData.message;
          }
        } catch {}
      }

      // Signal network completion and wait for pacer queue to drain smoothly
      networkDone = true;
      let drainWaitMs = 0;
      while (incomingTokenQueue.length > 0 && pacerActive && drainWaitMs < 5000) {
        if (controller.signal.aborted) break;
        await new Promise((r) => setTimeout(r, 25));
        drainWaitMs += 25;
      }
      clearInterval(pacerInterval);
      pacerActive = false;

      if (controller.signal.aborted) {
        return;
      }

      const isAgentMarkupFinal = /<lot(?:Plan|File|Diff)\b/i.test(streamedRaw);
      updateConversations(
        (prev) =>
          prev.map((c) => {
            if (c.id !== targetConvId) return c;
            return {
              ...c,
              updatedAt: Date.now(),
              messages: c.messages.map((m) => {
                if (m.id === assistantMessageId) {
                  const extracted = extractThinkAndContent(streamedRaw, m.reasoning);
                  const finalContent = isAgentMarkupFinal
                    ? applyLegacyMarkupToSession(ideSessionRef.current, streamedRaw).cleanChatText
                    : extracted.content;
                  const resolvedContent =
                    finalContent ||
                    (isAgentMarkupFinal
                      ? "Workspace updated. Inspect live files & preview in LOT CODE."
                      : extracted.reasoning
                      ? "(Reasoning complete)"
                      : streamedRaw) ||
                    "Hello! I am LOT. How can I assist you today?";
                  const allowHero = !resolvedContent.includes("```");
                  return {
                    ...m,
                    content: resolvedContent,
                    reasoning: extracted.reasoning,
                    heroImage: allowHero ? m.heroImage || resolvedHeroData || undefined : undefined,
                  };
                }
                return m;
              }),
            };
          }),
        { persistId: targetConvId }
      );

      // Ensure final legacy markup files are parsed into workspace if structured events missed any streamed files
      if (/<lot(?:Plan|File|Diff)\b/i.test(streamedRaw)) {
        updateIdeSession((prev) => {
          if (!receivedStructuredCodingEvents) {
            return applyLegacyMarkupToSession(prev, streamedRaw).nextState;
          }
          const parsedLegacy = applyLegacyMarkupToSession(prev, streamedRaw).nextState;
          let addedMissing = false;
          const mergedFiles = { ...prev.files };
          const mergedDiffs = { ...prev.fileDiffs };
          for (const [p, file] of Object.entries(parsedLegacy.files)) {
            if (!mergedFiles[p] && !mergedDiffs[p]) {
              mergedFiles[p] = file;
              if (parsedLegacy.fileDiffs[p]) mergedDiffs[p] = parsedLegacy.fileDiffs[p];
              addedMissing = true;
            }
          }
          return addedMissing
            ? { ...prev, files: mergedFiles, fileDiffs: mergedDiffs }
            : prev;
        });
        setIsAgentWorkspaceOpen(true);
      }

      // Maintain active mode classification without side canvas
      const finalClean = extractThinkAndContent(streamedRaw).content;
      if (finalClean) {
        if (/function\s+App\s*\(|export\s+default\s+function\s+App/i.test(finalClean)) {
          setActiveMode("app");
        } else if (/<board|<resistor|<capacitor|@tscircuit/i.test(finalClean)) {
          setActiveMode("pcb");
        } else if (/biryani|swiggy|zomato/i.test(finalClean) && /order|status|dispatch/i.test(finalClean)) {
          setActiveMode("agent");
        }
      }
    } catch (err: any) {
      if (pacerInterval) {
        clearInterval(pacerInterval);
        pacerInterval = null;
      }
      pacerActive = false;

      // Flush any buffered pacer tokens before persisting partial or error state
      if (incomingTokenQueue.length > 0) {
        displayedContent += incomingTokenQueue;
        incomingTokenQueue = "";
      }
      const partialRaw = streamedRaw || displayedContent;
      const extracted = extractThinkAndContent(partialRaw);

      if (err?.name === "AbortError") {
        console.log("Generation stopped by user");
        if (extracted.content || extracted.reasoning) {
          updateConversations(
            (prev) =>
              prev.map((c) => {
                if (c.id !== targetConvId) return c;
                return {
                  ...c,
                  updatedAt: Date.now(),
                  messages: c.messages.map((m) =>
                    m.id === assistantMessageId
                      ? {
                          ...m,
                          content: extracted.content || m.content,
                          reasoning: extracted.reasoning || m.reasoning,
                        }
                      : m
                  ),
                };
              }),
            { persistId: targetConvId }
          );
        }
      } else {
        const hasSubstantialPartial = extracted.content.trim().length >= 40;
        const errorMsg = hasSubstantialPartial
          ? ""
          : `\n\n⚠️ **Error**: ${err?.message || "Failed to stream response from LOT agent."}`;
        updateConversations(
          (prev) =>
            prev.map((c) => {
              if (c.id !== targetConvId) return c;
              return {
                ...c,
                updatedAt: Date.now(),
                messages: c.messages.map((m) => {
                  if (m.id !== assistantMessageId) return m;
                  const baseContent = extracted.content || m.content || "";
                  return {
                    ...m,
                    content: baseContent + errorMsg,
                    reasoning: extracted.reasoning || m.reasoning,
                  };
                }),
              };
            }),
          { persistId: targetConvId }
        );
      }
    } finally {
      if (pacerInterval) clearInterval(pacerInterval);
      if (abortControllerRef.current === controller || abortControllerRef.current === null) {
        isLoadingRef.current = false;
        setIsLoading(false);
        abortControllerRef.current = null;
        if (streamingConvIdRef.current === targetConvId) {
          streamingConvIdRef.current = null;
        }
      }
    }
  };

  // Auto-dispatch queued mid-run follow-up right after active generation finishes
  useEffect(() => {
    if (!isLoading && queuedFollowUpRef.current) {
      const nextItem = queuedFollowUpRef.current;
      queuedFollowUpRef.current = null;
      setQueuedFollowUp(null);
      queueMicrotask(() => {
        handleSendMessage(
          nextItem.content,
          nextItem.attachment,
          nextItem.overrideFocus,
          nextItem.options
        );
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading]);

  // 1-Click Rollback Handler (surgical file or full turn transaction checkpoint)
  const handleRollback = (targetPath?: string) => {
    const currentTxs = ideSessionRef.current.transactions;
    const topTx =
      currentTxs.length > 0 ? currentTxs[currentTxs.length - 1] : null;
    updateIdeSession((prev) => rollbackTransaction(prev, targetPath));

    if (topTx && topTx.checkpoints.length > 0) {
      getAuthHeaders()
        .then((authHeaders) =>
          fetch("/api/agent/lot-code/approve", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...authHeaders,
            },
            body: JSON.stringify({
              action: "rollback",
              decision: "rollback",
              transactionId: topTx.transactionId,
              filePath: targetPath,
            }),
          })
        )
        .catch(() => {});
    }
  };

  // Interactive Hunk Review Handlers (surgical per-hunk recomputation from baseFiles)
  const handleAcceptHunk = (filePath: string, hunkId: string) => {
    updateIdeSession((prev) => setHunkStatus(prev, filePath, hunkId, "accepted"));
  };

  const handleRejectHunk = (filePath: string, hunkId: string) => {
    updateIdeSession((prev) => setHunkStatus(prev, filePath, hunkId, "rejected"));
  };

  const handleAcceptAllDiffs = () => {
    updateIdeSession((prev) => setAllHunksStatus(prev, "accepted"));
  };

  const handleRejectAllDiffs = () => {
    updateIdeSession((prev) => setAllHunksStatus(prev, "rejected"));
  };

  // Real Server Verification & Sandbox Runner (replaces toy bracket counter)
  const handleRunVerification = async () => {
    const currentFiles = ideSessionRef.current.files;
    const fileEntries = Object.entries(currentFiles);

    setVerificationReport({
      status: "running",
      totalChecks: Math.max(1, fileEntries.length),
      passedChecks: 0,
      syntaxErrors: [],
      runtimeErrors: [],
      timestamp: Date.now(),
    });
    updateIdeSession((prev) => ({
      ...prev,
      verification: {
        status: "running",
        syntaxOk: false,
        lintTypecheckOk: false,
        testsOk: false,
        attempts: (prev.verification?.attempts || 0) + 1,
        errors: [],
      },
    }));

    const syntaxErrors: Array<{ file: string; line?: number; message: string }> = [];
    for (const [path, fileObj] of fileEntries) {
      const code = fileObj.content || "";
      const ext = path.split(".").pop()?.toLowerCase() || "";
      if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "py"].includes(ext)) {
        const res = validateCodeSyntax(path, code);
        if (!res.valid) {
          for (const errMsg of res.errors) {
            syntaxErrors.push({ file: path, message: errMsg });
          }
        }
      }
    }

    const syntaxOk = syntaxErrors.length === 0;
    let sandboxStdout = "";
    let sandboxStderr = "";
    let sandboxOk = true;
    const runtimeErrors: string[] = [];

    // Execute runnable JS/TS/Python entry file in server /api/sandbox/execute
    const runnableEntry =
      fileEntries.find(([p]) => /\.(js|mjs|ts|py)$/i.test(p)) || null;
    let execCode = runnableEntry?.[1]?.content || "";
    let execLang: "javascript" | "typescript" | "python" = runnableEntry?.[0]
      .toLowerCase()
      .endsWith(".py")
      ? "python"
      : runnableEntry?.[0].toLowerCase().endsWith(".ts")
      ? "typescript"
      : "javascript";

    // If only HTML exists, extract inline <script> for server sandbox smoke check
    if (!runnableEntry) {
      const htmlFile = fileEntries.find(([p]) => /\.html?$/i.test(p));
      if (htmlFile?.[1]?.content) {
        const scriptMatches = Array.from(
          htmlFile[1].content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)
        )
          .map((m) => m[1].trim())
          .filter(Boolean);
        if (scriptMatches.length > 0) {
          execCode = scriptMatches.join("\n");
          execLang = "javascript";
        }
      }
    }

    if (execCode.trim() && syntaxOk) {
      try {
        const authHeaders = await getAuthHeaders();
        const res = await fetch("/api/sandbox/execute", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...authHeaders,
          },
          body: JSON.stringify({
            code: execCode,
            language: execLang,
            timeoutMs: 10000,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          sandboxOk = false;
          const msg = data?.error || `Sandbox HTTP ${res.status}`;
          sandboxStderr = msg;
          runtimeErrors.push(msg);
        } else {
          sandboxStdout = String(data.stdout || "");
          sandboxStderr = String(data.stderr || data.error || "");
          sandboxOk = Boolean(data.success);
          if (!sandboxOk && sandboxStderr) {
            runtimeErrors.push(sandboxStderr);
          }
        }
      } catch (err: any) {
        sandboxOk = false;
        const msg = err?.message || "Sandbox request failed";
        sandboxStderr = msg;
        runtimeErrors.push(msg);
      }
    }

    const allErrors = [
      ...syntaxErrors.map((e) => `${e.file}: ${e.message}`),
      ...runtimeErrors,
    ];
    const isPassed = syntaxOk && sandboxOk;
    const totalChecks = Math.max(1, fileEntries.length + (execCode.trim() ? 1 : 0));
    const passedChecks = isPassed
      ? totalChecks
      : Math.max(0, totalChecks - allErrors.length);

    updateIdeSession((prev) => ({
      ...prev,
      verification: {
        status: isPassed ? "passed" : "failed",
        syntaxOk,
        lintTypecheckOk: syntaxOk,
        testsOk: isPassed,
        attempts: prev.verification?.attempts || 1,
        errors: allErrors,
      },
      verificationOutput: {
        stdout: sandboxStdout,
        stderr: sandboxStderr,
      },
    }));

    setVerificationReport({
      status: isPassed ? "passed" : "failed",
      totalChecks,
      passedChecks,
      syntaxErrors,
      runtimeErrors,
      timestamp: Date.now(),
    });
  };

    const handleSignOut = () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      isLoadingRef.current = false;
      setIsLoading(false);
      streamingConvIdRef.current = null;
      queuedFollowUpRef.current = null;
      setQueuedFollowUp(null);

      supabase?.auth.signOut().catch(() => {});
      fetch("/api/auth/signout", { method: "POST" }).catch(() => {});
      userIdRef.current = null;
      activeConvIdRef.current = null;
      conversationsRef.current = [];
      setConversations([]);
      setActiveConvId(null);
      void clearAllChatSessions();

      setUser(null);
      setLocalUser(null);
      setUserProfile(DEFAULT_USER);
      setStoredUserProfile(DEFAULT_USER);
      setIsAgentWorkspaceOpen(false);
      updateIdeSession(() => createInitialIdeSessionState());
      setSyncStatus("idle");
      setSyncError(null);
      setAuthReason("You have signed out. Sign in to continue.");
      setAuthOpen(true);
    };

    const isAuthenticated = Boolean(
      userProfile.isLoggedIn &&
        (!isSupabaseConfigured || isValidSupabaseUuid(user?.id))
    );

    return (
      <div
        ref={containerRef}
        className="flex h-[100dvh] w-full overflow-hidden bg-black text-white relative select-none"
      >
        {/* Sidebar Drawer */}
        <Sidebar
          isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        activeMode={activeMode}
        onSelectMode={handleSelectMode}
        conversations={isAuthenticated ? conversations : []}
        activeConvId={activeConvId}
        onSelectConversation={handleSelectConversation}
        onNewChat={handleNewChat}
        onDeleteConversation={handleDeleteConversation}
        onRenameConversation={handleRenameConversation}
        onOpenProjects={() => setProjectsOpen(true)}
        onOpenScheduleTasks={() => setScheduleTasksOpen(true)}
        onOpenPlugins={() => setPluginsOpen(true)}
        activePluginsCount={
          (deepResearch ? 1 : 0) +
          (forceWebSearch ? 1 : 0) +
          (editorialDiagram ? 1 : 0) +
          (hfMcpEnabled ? 1 : 0) +
          (searchFocus !== "all" ? 1 : 0)
        }
        onOpenMeetingAssistant={() => setMeetingAssistantOpen(true)}
        onOpenSkillsMarketplace={() => setSkillsMarketplaceOpen(true)}
        onOpenLotCode={() => setIsAgentWorkspaceOpen(true)}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={handleSignOut}
        onOpenSettings={() => setSettingsOpen(true)}
        userProfile={userProfile}
        isCloudSynced={isValidSupabaseUuid(user?.id)}
        syncStatus={syncStatus}
        syncError={syncError}
        onSyncNow={() => runCloudSyncForUser(user?.id)}
        selectedModel={selectedModel}
      />

      {/* Main Full-Width Cognitive Workspace Container */}
      <div className="flex flex-col flex-1 h-full min-w-0 bg-black relative overflow-hidden">
        {/* OS Top Navigation Bar */}
        <Header
          isSidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
          showPreviewButton={
            isAgentWorkspaceOpen ||
            Object.keys(agentFiles).length > 0 ||
            agentPlanSteps.length > 0 ||
            agentDiffs.length > 0 ||
            activeMode === "app"
          }
          isPreviewOpen={isAgentWorkspaceOpen}
          onTogglePreview={() => setIsAgentWorkspaceOpen((prev) => !prev)}
          theme={theme}
          user={user}
          onOpenAuth={() => {
            setAuthReason(undefined);
            setAuthOpen(true);
          }}
          onLogout={handleSignOut}
          onNewChat={handleNewChat}
        />

        {/* Main Cognitive & Super-Agent Workspace */}
        <main className="flex-1 flex flex-row min-h-0 w-full overflow-hidden relative">
          <div className="flex-1 flex flex-col min-h-0 h-full overflow-hidden">
            <WorkspaceErrorBoundary
              fallbackTitle="Cognitive Stream Recovered"
              onReset={() => {
                activeConvIdRef.current = null;
                setActiveConvId(null);
                setActiveSessionId(null);
              }}
            >
              <CognitiveStream
                mode={activeMode}
                onSelectMode={handleSelectMode}
                messages={
                  isAuthenticated && activeConversation && Array.isArray(activeConversation.messages)
                    ? activeConversation.messages.filter(Boolean)
                    : []
                }
                isLoading={isLoading}
                userProfile={userProfile}
                onSendMessage={handleSendMessage}
                onStopGeneration={handleStopGeneration}
                onEditMessage={handleEditMessage}
                onShareMessage={() => setShareOpen(true)}
                onFeedback={handleMessageFeedback}
                onReviewMessage={handleReviewMessage}
                queuedMessage={queuedFollowUp ? { content: queuedFollowUp.content } : null}
                onClearQueue={() => {
                  queuedFollowUpRef.current = null;
                  setQueuedFollowUp(null);
                }}
                searchFocus={searchFocus}
                onSearchFocusChange={setSearchFocus}
                deepResearch={deepResearch}
                onDeepResearchChange={setDeepResearch}
                forceWebSearch={forceWebSearch}
                onForceWebSearchChange={setForceWebSearch}
                editorialDiagram={editorialDiagram}
                onEditorialDiagramChange={setEditorialDiagram}
                onUpgradeDiagramToEditorial={handleUpgradeDiagramToEditorial}
                meetilyTriggerNonce={meetilyTriggerNonce}
                onOpenScheduleTasks={() => setScheduleTasksOpen(true)}
                onOpenLotCode={() => setIsAgentWorkspaceOpen(true)}
                onOpenBrowserAgent={() => setIsBrowserAgentOpen(true)}
                hfMcpEnabled={hfMcpEnabled}
                onHfMcpEnabledChange={setHfMcpEnabled}
                inputDraft={inputDraft}
                editNonce={editNonce}
                isEditing={Boolean(editingMessageId)}
                onCancelEdit={handleCancelEdit}
              />
            </WorkspaceErrorBoundary>
          </div>

          {/* LOT Super-Agent Closed-Loop IDE Workspace */}
          {isAgentWorkspaceOpen && (
            <LotAgentIDE
              files={agentFiles}
              diffs={agentDiffs}
              planSteps={agentPlanSteps}
              isStreaming={isLoading}
              canRollback={canRollback}
              verificationReport={verificationReport}
              timeline={ideSession.timeline}
              pendingHitl={ideSession.pendingHitl}
              transactionId={latestTransactionId}
              verificationSummary={ideSession.verification}
              verificationStdout={ideSession.verificationOutput?.stdout || ""}
              verificationStderr={ideSession.verificationOutput?.stderr || ""}
              fallbackUsed={Boolean(ideSession.fallbackUsed)}
              autoHealAttempts={autoHealAttempts}
              maxAutoHealAttempts={2}
              onHitlResolved={(requestId, decision) => {
                if (decision === "approve") {
                  const lastUserTask =
                    [...(activeConversation?.messages || [])]
                      .reverse()
                      .find((m) => m.role === "user" && m.content.trim().length > 0)?.content ||
                    "Coding task";
                  const touched = Object.keys(ideSession.files || {}).slice(0, 5).join(", ");
                  const verifiedStatus = ideSession.verification?.status === "passed";
                  void recordVerifiedLearning({
                    taskSummary: lastUserTask.slice(0, 180),
                    verifiedSolution: `Approved coding diff (${touched || "workspace"}) cleanly.${
                      verifiedStatus ? " Verification passed with 0 errors." : ""
                    }`,
                    signal: verifiedStatus ? "TestsPassed" : "UserThumbsUp",
                  });
                }
                updateIdeSession((prev) => ({
                  ...prev,
                  pendingHitl:
                    prev.pendingHitl?.requestId === requestId
                      ? null
                      : prev.pendingHitl,
                  timeline: [
                    ...prev.timeline,
                    {
                      type: "thought",
                      message:
                        decision === "approve"
                          ? `Stage-2 HITL action approved (${requestId}).`
                          : `Stage-2 HITL action rejected (${requestId}).`,
                      timestamp: Date.now(),
                    },
                  ],
                }));
              }}
              onUpdateFile={(path, content) => {
                updateIdeSession((prev) => ({
                  ...prev,
                  files: {
                    ...prev.files,
                    [path]: {
                      path,
                      content,
                      language: path.split(".").pop() || "html",
                      lastModified: Date.now(),
                    },
                  },
                }));
              }}
              onAcceptHunk={handleAcceptHunk}
              onRejectHunk={handleRejectHunk}
              onAcceptAllDiffs={handleAcceptAllDiffs}
              onRejectAllDiffs={handleRejectAllDiffs}
              onRollback={handleRollback}
              onRunVerification={handleRunVerification}
              onTriggerAutoHeal={(autoHealPrompt) => {
                handleSendMessage(autoHealPrompt);
              }}
              onClose={() => {
                setIsAgentWorkspaceOpen(false);
              }}
            />
          )}
        </main>
      </div>

      {/* Modals & Dialogs */}
      {/* LOT Browser Agent (browser-use) Live Viewport Modal */}
      {isBrowserAgentOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="relative w-full max-w-4xl max-h-[90vh] overflow-y-auto">
            <LotBrowserAgent
              onClose={() => setIsBrowserAgentOpen(false)}
              onFinalResult={(answer) => {
                handleSendMessage(`[LOT Browser Agent Task Result]:\n${answer}`);
              }}
            />
          </div>
        </div>
      )}
      <PluginsModal
        isOpen={pluginsOpen}
        onClose={() => setPluginsOpen(false)}
        deepResearch={deepResearch}
        onToggleDeepResearch={() => setDeepResearch((prev) => !prev)}
        forceWebSearch={forceWebSearch}
        onToggleForceWebSearch={() => setForceWebSearch((prev) => !prev)}
        editorialDiagram={editorialDiagram}
        onToggleEditorialDiagram={() => setEditorialDiagram((prev) => !prev)}
        searchFocus={searchFocus}
        onSelectSearchFocus={setSearchFocus}
        onInsertPromptTemplate={(template) => {
          setInputDraft((prev) => (prev ? `${template}${prev}` : template));
          setEditNonce((n) => n + 1);
        }}
        onOpenLotCode={() => setIsAgentWorkspaceOpen(true)}
        onOpenBrowserAgent={() => setIsBrowserAgentOpen(true)}
        onOpenScheduleTasks={() => setScheduleTasksOpen(true)}
        onStartMeetily={() => setMeetilyTriggerNonce((n) => n + 1)}
        onVoiceTranscriptReady={(text) => {
          setInputDraft((prev) => (prev ? `${prev}\n\n${text}` : text));
          setEditNonce((n) => n + 1);
        }}
        onOpenSkillsCatalog={() => setSkillsMarketplaceOpen(true)}
        hfMcpEnabled={hfMcpEnabled}
        onToggleHfMcp={() => setHfMcpEnabled((prev) => !prev)}
        customMcpUrl={customMcpUrl}
        onChangeCustomMcpUrl={(url) => {
          setCustomMcpUrl(url);
          if (typeof window !== "undefined") {
            if (url.trim()) localStorage.setItem("lot_custom_mcp_url", url.trim());
            else localStorage.removeItem("lot_custom_mcp_url");
          }
        }}
      />
      <SkillsMarketplaceModal
        isOpen={skillsMarketplaceOpen}
        onClose={() => setSkillsMarketplaceOpen(false)}
      />
      <MeetingAssistantModal
        isOpen={meetingAssistantOpen}
        onClose={() => setMeetingAssistantOpen(false)}
      />
      <ScheduleTasksModal
        isOpen={scheduleTasksOpen}
        onClose={() => setScheduleTasksOpen(false)}
        tasks={tasks}
        onSaveTask={handleSaveTask}
        onDeleteTask={handleDeleteTask}
        onToggleTask={handleToggleTask}
        onRunNow={(task) => handleSendMessage(`[Scheduled Task: ${task.title}] ${task.prompt}`)}
      />
      <ProjectsModal
        isOpen={projectsOpen}
        onClose={() => setProjectsOpen(false)}
        projects={projects}
        onSaveProject={handleSaveProject}
        onDeleteProject={handleDeleteProject}
        onSelectProject={handleSelectProject}
      />
      <AuthModal
        isOpen={authOpen || (authInitialized && !isAuthenticated)}
        mandatory={!isAuthenticated}
        onClose={() => setAuthOpen(false)}
        reasonMessage={authReason}
        userProfile={userProfile}
        onSuccess={(loggedUser) => {
          userIdRef.current = loggedUser.id;
          setUser(loggedUser);
          setUserProfile({
            id: loggedUser.id,
            name: loggedUser.name,
            email: loggedUser.email,
            isLoggedIn: true,
          });
          setAuthReason(undefined);
          setAuthOpen(false);
          if (typeof window !== "undefined") {
            localStorage.removeItem("lot_guest_count");
          }
        }}
        onAuthSuccess={handleUpdateUserProfile}
      />
      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        selectedModel={selectedModel}
        onSelectModel={handleUpdateModel}
        customPrompt={customPrompt}
        onSaveCustomPrompt={(nextPrompt) => {
          setCustomPrompt(nextPrompt);
          if (typeof window !== "undefined") {
            localStorage.setItem("lot_custom_prompt_v1", nextPrompt);
          }
        }}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        userProfile={userProfile}
        onLogout={handleSignOut}
      />
      <ShareModal
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        conversation={activeConversation}
      />
    </div>
  );
}
