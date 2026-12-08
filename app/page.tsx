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
import { LotCodeModal } from "../components/LotCodeModal";
import { LotAgentIDE, VerificationReport } from "../components/LotAgentIDE";
import { LotBrowserAgent } from "../components/LotBrowserAgent";
import { AgentFile, AgentStep } from "@/lib/lotSuperAgent";
import { FileDiffRecord, parseLiveAgentStream } from "@/lib/agentPatcher";
import { LotUser, getLocalUser, setLocalUser, supabase, isSupabaseConfigured, extractFirstName, getAuthHeaders } from "@/lib/authClient";
import { saveChatSession, deleteChatSession, getAllChatSessions } from "@/lib/chatStorage";
import { extractMermaidAndDiagramToIr } from "@/lib/diagrams/diagramVerifier";
import { pushSessionToCloud, deleteSessionFromCloud, syncAllSessionsWithCloudDetailed, isValidSupabaseUuid } from "@/lib/cloudSync";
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
  getStoredCurrentConvId,
  setStoredCurrentConvId,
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
  const [authReason, setAuthReason] = useState<string | undefined>();
  const [user, setUser] = useState<LotUser | null>(null);
  const [syncStatus, setSyncStatus] = useState<"idle" | "syncing" | "synced" | "error">("idle");
  const [syncError, setSyncError] = useState<string | null>(null);
  const userIdRef = useRef<string | null>(null);
  useEffect(() => {
    userIdRef.current = user?.id || null;
  }, [user?.id]);
  const [shareOpen, setShareOpen] = useState(false);
  const [lotCodeOpen, setLotCodeOpen] = useState(false);

  // App data state
  const [selectedModel, setSelectedModel] = useState(DEFAULT_MODEL_ID);
  const [searchFocus, setSearchFocus] = useState<IndustryFocus>("all");
  const [deepResearch, setDeepResearch] = useState(false);
  const [forceWebSearch, setForceWebSearch] = useState(false);
  const [editorialDiagram, setEditorialDiagram] = useState(false);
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
  const [agentFiles, setAgentFiles] = useState<Record<string, AgentFile>>({});
  const [agentDiffs, setAgentDiffs] = useState<FileDiffRecord[]>([]);
  const [agentPlanSteps, setAgentPlanSteps] = useState<AgentStep[]>([]);
  const [isAgentWorkspaceOpen, setIsAgentWorkspaceOpen] = useState<boolean>(false);
  const [isBrowserAgentOpen, setIsBrowserAgentOpen] = useState<boolean>(false);
  const [revisionHistory, setRevisionHistory] = useState<
    Array<{ timestamp: number; label: string; files: Record<string, AgentFile> }>
  >([]);
  const [verificationReport, setVerificationReport] = useState<VerificationReport | null>(null);
  const preTurnSnapshotRef = useRef<Record<string, AgentFile> | null>(null);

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
            "Prasad";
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
      });

      const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
        if (!isMounted) return;
        if (session?.user) {
          const cleanName =
            session.user.user_metadata?.full_name ||
            extractFirstName(null, session.user.email) ||
            "Prasad";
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
      })
      .catch(() => {
        if (isMounted && !local) {
          const stored = getStoredUserProfile();
          setUserProfile(stored || DEFAULT_USER);
        }
      });

    const storedConvs = getStoredConversations();
    const storedConvId = getStoredCurrentConvId();
    const storedTasks = getStoredTasks();
    const storedProjects = getStoredProjects();
    const storedDraft = getInputDraft(storedConvId);

    setConversations(storedConvs);
    setTasks(storedTasks);
    setProjects(storedProjects);
    if (storedDraft) setInputDraft(storedDraft);

    if (storedConvId && storedConvs.some((c) => c.id === storedConvId)) {
      setActiveConvId(storedConvId);
    } else if (storedConvs.length > 0) {
      setActiveConvId(storedConvs[0].id);
    }

    // Hydrate richer/fuller chat sessions from IndexedDB when localStorage was compacted
    getAllChatSessions()
      .then((idbSessions) => {
        if (!isMounted || !Array.isArray(idbSessions) || idbSessions.length === 0) return;
        setConversations((prev) => {
          const map = new Map<string, Conversation>();
          for (const c of idbSessions) {
            if (c?.id) map.set(c.id, c as Conversation);
          }
          for (const c of prev) {
            if (c?.id && !map.has(c.id)) map.set(c.id, c);
          }
          return Array.from(map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        });
      })
      .catch(() => {});

    return () => {
      isMounted = false;
      supaSubscription?.unsubscribe();
    };
  }, []);

  const persistConversationSnapshot = useCallback((session?: Conversation | null) => {
    if (!session?.id) return;
    saveChatSession(session as any);
    const activeUid = userIdRef.current;
    if (isValidSupabaseUuid(activeUid)) {
      pushSessionToCloud(session as any, activeUid).then((res) => {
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

  const runCloudSyncForUser = useCallback((uid?: string | null) => {
    if (!isValidSupabaseUuid(uid)) return;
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

      setConversations((prev) => {
        const synced = result.sessions;
        const changed =
          prev.length !== synced.length ||
          synced.some((s, idx) => {
            const p = prev[idx];
            if (!p || p.id !== s.id || p.title !== s.title || p.updatedAt !== s.updatedAt) {
              return true;
            }
            const pMsgs = p.messages || [];
            const sMsgs = s.messages || [];
            if (pMsgs.length !== sMsgs.length) return true;
            const pLast = pMsgs[pMsgs.length - 1];
            const sLast = sMsgs[sMsgs.length - 1];
            return (pLast?.content?.length || 0) !== (sLast?.content?.length || 0);
          });
        if (!changed) return prev;
        setStoredConversations(synced as any);
        return synced as any;
      });
    });
  }, []);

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
        const incomingConv: Conversation = {
          id: snapshot.id,
          title: snapshot.title || "New Chat",
          messages: Array.isArray(snapshot.messages) ? snapshot.messages : [],
          rollingSummary: snapshot.rolling_summary || "",
          summary: snapshot.rolling_summary || "",
          updatedAt: Number(snapshot.updated_at) || Date.now(),
          createdAt: Number(snapshot.updated_at) || Date.now(),
          modelId: selectedModel,
        };
        saveChatSession(incomingConv as any);
        setConversations((prev) => {
          const existing = prev.find((c) => c.id === incomingConv.id);
          if (existing && existing.updatedAt >= incomingConv.updatedAt) {
            return prev;
          }
          const filtered = prev.filter((c) => c.id !== incomingConv.id);
          const next = [incomingConv, ...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
          setStoredConversations(next);
          return next;
        });
      },
      onSessionDelete: (deletedId) => {
        if (!isMounted || !deletedId) return;
        deleteChatSession(deletedId);
        setConversations((prev) => {
          const next = prev.filter((c) => c.id !== deletedId);
          setStoredConversations(next);
          return next;
        });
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
  }, [user?.id, selectedModel, runCloudSyncForUser]);

  // Switch mode handler: updates conversational mode
  const handleSelectMode = (newMode: LotOsMode) => {
    setActiveMode(newMode);
  };

  // Active conversation helper
  const activeConversation = conversations.find((c) => c.id === activeConvId) || null;

  // Conversations operations
  const handleSelectConversation = (id: string) => {
    setActiveConvId(id);
    setStoredCurrentConvId(id);
    setEditingMessageId(null);
    setInputDraft("");
    setSidebarOpen(false);
  };

  const handleNewChat = () => {
    setActiveConvId(null);
    setStoredCurrentConvId(null);
    setSidebarOpen(false);
    setEditingMessageId(null);
    clearInputDraft(activeConvId);
    setInputDraft("");
    setAgentFiles({});
    setAgentDiffs([]);
    setAgentPlanSteps([]);
  };

  const handleDeleteConversation = (id: string) => {
    const updated = conversations.filter((c) => c.id !== id);
    setConversations(updated);
    setStoredConversations(updated);
    deleteChatSession(id);
    deleteSessionFromCloud(id, user?.id);
    if (activeConvId === id) {
      const nextId = updated.length > 0 ? updated[0].id : null;
      setActiveConvId(nextId);
      setStoredCurrentConvId(nextId);
    }
  };

  const handleRenameConversation = (id: string, newTitle: string) => {
    const updated = conversations.map((c) =>
      c.id === id ? { ...c, title: newTitle, updatedAt: Date.now() } : c
    );
    setConversations(updated);
    setStoredConversations(updated);
    const renamed = updated.find((c) => c.id === id);
    if (renamed) {
      persistConversationSnapshot(renamed);
    }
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
      setConversations((prev) => {
        if (migrated.length === 0) return prev;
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
    const projConvs = conversations.filter((c) => c.projectId === projectId);
    if (projConvs.length > 0) {
      setActiveConvId(projConvs[0].id);
      setStoredCurrentConvId(projConvs[0].id);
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
      const res = await fetch("/api/learn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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

    // Strict Turn-1 authentication gate: require verified sign-in before executing prompts
    if (!user && !userProfile.isLoggedIn) {
      setAuthReason("Sign in or create a free LOT account to continue.");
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
    clearInputDraft(activeConvId);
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
      const confirmConvId =
        activeConvId ||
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
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === confirmConvId);
        const next = exists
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
                modelId: selectedModel,
              },
              ...prev,
            ];
        setStoredConversations(next);
        return next;
      });
      if (!activeConvId) {
        setActiveConvId(confirmConvId);
        setStoredCurrentConvId(confirmConvId);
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

    let targetConvId = activeConvId;
    let currentConv = activeConversation;

    if (!currentConv) {
      const generatedTitle =
        content.trim().slice(0, 32) + (content.trim().length > 32 ? "..." : "") || "New Chat";
      const newConv: Conversation = {
        id: `conv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: generatedTitle,
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        modelId: selectedModel,
      };
      targetConvId = newConv.id;
      currentConv = newConv;
      setActiveConvId(newConv.id);
      setStoredCurrentConvId(newConv.id);
      setConversations((prev) => {
        const next = [newConv, ...prev];
        setStoredConversations(next);
        return next;
      });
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

    setConversations((prev) => {
      const next = prev.map((c) => {
        if (c.id !== targetConvId) return c;
        return {
          ...c,
          messages: [...baseMessages, userMessage, initialAssistantMessage],
          updatedAt: Date.now(),
        };
      });
      setStoredConversations(next);
      const sessionAfterUser = next.find((c) => c.id === targetConvId);
      if (sessionAfterUser) {
        queueMicrotask(() => persistConversationSnapshot(sessionAfterUser));
      }
      return next;
    });

    isLoadingRef.current = true;
    setIsLoading(true);
    const controller = new AbortController();
    abortControllerRef.current = controller;

    let resolvedHeroData: EntityHeroData | null = null;

    const isTechnicalQuery =
      /\b(code|coding|program|programming|python|javascript|typescript|java|c\+\+|c#|rust|golang|html|css|sql|react|vue|angular|nextjs|node|django|flask|loop|for\s+loop|while|if|else|if\s+else|switch|case|function|def|class|variable|array|object|json|api|sdk|algorithm|data\s+structure|git|github|debug|bug|error|exception|syntax|install|import|export|npm|pip|tutorial|how\s+to|what\s+is|explain|write|create|build|make|run|compile|test|math|equation|calculate|formula|time|date|gold|silver|rate|price|weather|stock|usd|inr)\b/i.test(
        content.trim()
      );

    // Entity Hero background check (Only for real physical entities, places, and people — NEVER for code/tech or Goldfish reviews)
    if (!options?.goldfishReview && !isTechnicalQuery && content.trim().length > 2 && content.trim().length < 80) {
      fetch("/api/entity-hero", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: content.trim() }),
        signal: controller.signal,
      })
        .then((res) => res.json())
        .then((data) => {
          if (data && data.hero) {
            resolvedHeroData = data.hero;
            setConversations((prev) => {
              const next = prev.map((c) => {
                if (c.id !== targetConvId) return c;
                return {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMessageId ? { ...m, heroImage: data.hero } : m
                  ),
                };
              });
              setStoredConversations(next);
              const heroSession = next.find((c) => c.id === targetConvId);
              if (heroSession) {
                queueMicrotask(() => persistConversationSnapshot(heroSession));
              }
              return next;
            });
          }
        })
        .catch(() => {});
    }

    let pacerInterval: any = null;

    try {
      // Check if this is an autonomous coding agent query or self-healing patch
      const isCodingAgentQuery =
        content.startsWith("[AUTONOMOUS SELF-HEAL]") ||
        /\b(build|create|code|make|develop|implement)\s+(a|an)?\s*(app|web\s*app|game|tool|timer|calculator|dashboard|site|website|ui|component|page|project)\b/i.test(
          content
        ) ||
        content.includes("<lotDiff>") ||
        content.includes("<lotFile>") ||
        Object.keys(agentFiles).length > 0;

      // Save snapshot for 1-Click Rollback before starting coding agent turn
      if (Object.keys(agentFiles).length > 0) {
        preTurnSnapshotRef.current = { ...agentFiles };
        setRevisionHistory((prev) => [
          ...prev.slice(-15),
          {
            timestamp: Date.now(),
            label: `Turn: ${content.slice(0, 30)}`,
            files: { ...agentFiles },
          },
        ]);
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
            files: agentFiles,
          }
        : isCodingAgentQuery
        ? {
            messages: [...baseMessages, userMessage].map((m) => ({
              role: m.role,
              content: m.content,
            })),
            files: agentFiles,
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
            editorialDiagram: options?.editorialDiagram,
            stream: true,
          };

      // Connect to unified /api/chat or specialized /api/agent
      const authHeaders = await getAuthHeaders();
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "text/event-stream, application/json",
          ...authHeaders,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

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
        const jsonContent = json.message || "";
        const jsonReasoning = json.reasoning || "";

        if (json.hero) resolvedHeroData = json.hero;
        if (json.summary) {
          setConversations((prev) =>
            prev.map((c) => (c.id === targetConvId ? { ...c, summary: json.summary } : c))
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

        setConversations((prev) => {
          const next = prev.map((c) => {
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
                      heroImage: m.heroImage || resolvedHeroData || undefined,
                    }
                  : m
              ),
            };
          });
          setStoredConversations(next);
          const completedJsonSession = next.find((c) => c.id === targetConvId);
          if (completedJsonSession) {
            queueMicrotask(() => persistConversationSnapshot(completedJsonSession));
          }
          return next;
        });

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
      let streamedRaw = "";
      let buffer = "";

      // Smooth Pacer Queue State (Maintains smooth 25ms human reading pace, absorbs GPU token bursts)
      let incomingTokenQueue = "";
      let displayedContent = "";
      let pacerActive = true;
      let networkDone = false;

      pacerInterval = setInterval(() => {
        if (!pacerActive) return;

        if (incomingTokenQueue.length > 0) {
          // Dynamic step: 2 to 6 characters per tick (smoothly accelerates when buffer grows, never falls behind)
          const step = Math.max(2, Math.min(8, Math.ceil(incomingTokenQueue.length / 15)));
          const slice = incomingTokenQueue.slice(0, step);
          incomingTokenQueue = incomingTokenQueue.slice(step);
          displayedContent += slice;

          // Parse live agent stream for Super-Agent IDE
          if (
            displayedContent.includes("<lotPlan>") ||
            displayedContent.includes("<lotFile>") ||
            displayedContent.includes("<lotDiff>")
          ) {
            const parsed = parseLiveAgentStream(displayedContent, agentFiles);
            if (Object.keys(parsed.updatedFiles).length > 0) {
              setAgentFiles(parsed.updatedFiles);
            }
            if (parsed.diffs.length > 0) {
              setAgentDiffs(parsed.diffs);
            }
            if (parsed.planSteps.length > 0) {
              setAgentPlanSteps(parsed.planSteps);
            }
          }

          const thinkMatch = displayedContent.match(/<think>([\s\S]*?)(?:<\/think>|$)/i);
          const extractedReasoning = thinkMatch ? thinkMatch[1].trim() : "";
          const isAgentMarkup =
            displayedContent.includes("<lotPlan>") ||
            displayedContent.includes("<lotFile>") ||
            displayedContent.includes("<lotDiff>");

          const cleanContent = isAgentMarkup
            ? parseLiveAgentStream(displayedContent, agentFiles).cleanChatText
            : displayedContent
                .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "")
                .trimStart();

          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== targetConvId) return c;
              return {
                ...c,
                messages: c.messages.map((m) =>
                  m.id === assistantMessageId
                    ? {
                        ...m,
                        content: cleanContent || (extractedReasoning ? "" : displayedContent),
                        reasoning: extractedReasoning || m.reasoning,
                        heroImage: m.heroImage || resolvedHeroData || undefined,
                      }
                    : m
                ),
              };
            })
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
              setConversations((prev) =>
                prev.map((c) => (c.id === targetConvId ? { ...c, summary: data.summary } : c))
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
              setConversations((prev) =>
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
                                searchQueries: Array.isArray(data.queries) && data.queries.length > 0 ? data.queries : m.searchQueries,
                              }
                            : m
                        ),
                      }
                )
              );
              continue;
            }

            if (data.type === "reasoning") {
              if (typeof data.delta === "string" && data.delta) {
                setConversations((prev) =>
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
                  )
                );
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
              setConversations((prev) =>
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
                )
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
            const isContentEvent = !data.type || data.type === "content" || data.type === "text";
            const chunk =
              delta?.content ??
              (isContentEvent ? data.delta : null) ??
              (data.message && !streamedRaw ? data.message : null);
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

      // If buffer still had raw JSON message or streamedRaw is empty, parse fallback
      if (!streamedRaw && buffer.trim()) {
        try {
          const fallbackData = JSON.parse(buffer.trim());
          if (fallbackData.message) {
            streamedRaw = fallbackData.message;
            incomingTokenQueue += fallbackData.message;
          }
        } catch {}
      }

      // Signal network completion and wait for pacer queue to drain smoothly
      networkDone = true;
      let drainWaitMs = 0;
      while (incomingTokenQueue.length > 0 && pacerActive && drainWaitMs < 5000) {
        await new Promise((r) => setTimeout(r, 25));
        drainWaitMs += 25;
      }
      clearInterval(pacerInterval);
      pacerActive = false;

      setConversations((prev) => {
        const next = prev.map((c) => {
          if (c.id !== targetConvId) return c;
          return {
            ...c,
            updatedAt: Date.now(),
            messages: c.messages.map((m) => {
              if (m.id === assistantMessageId) {
                const thinkMatch = streamedRaw.match(/<think>([\s\S]*?)(?:<\/think>|$)/i);
                const finalReasoning = thinkMatch ? thinkMatch[1].trim() : m.reasoning || "";
                const isAgentMarkup =
                  streamedRaw.includes("<lotPlan>") ||
                  streamedRaw.includes("<lotFile>") ||
                  streamedRaw.includes("<lotDiff>");
                const finalContent = isAgentMarkup
                  ? parseLiveAgentStream(streamedRaw, agentFiles).cleanChatText
                  : streamedRaw
                      .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "")
                      .trim();
                return {
                  ...m,
                  content: finalContent || (finalReasoning ? "(Reasoning complete)" : streamedRaw) || "Hello! I am LOT. How can I assist you today?",
                  reasoning: finalReasoning,
                  heroImage: m.heroImage || resolvedHeroData || undefined,
                };
              }
              return m;
            }),
          };
        });
        setStoredConversations(next);
        const completedSession = next.find((c) => c.id === targetConvId);
        if (completedSession) {
          queueMicrotask(() => persistConversationSnapshot(completedSession));
        }
        return next;
      });

      // Ensure final files are parsed into workspace
      if (
        streamedRaw.includes("<lotPlan>") ||
        streamedRaw.includes("<lotFile>") ||
        streamedRaw.includes("<lotDiff>")
      ) {
        const parsed = parseLiveAgentStream(streamedRaw, agentFiles);
        if (Object.keys(parsed.updatedFiles).length > 0) {
          setAgentFiles(parsed.updatedFiles);
        }
        if (parsed.diffs.length > 0) {
          setAgentDiffs(parsed.diffs);
        }
        if (parsed.planSteps.length > 0) {
          setAgentPlanSteps(parsed.planSteps);
        }
      }

      // Maintain active mode classification without side canvas
      const finalClean = streamedRaw.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim();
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
      if (err.name === "AbortError") {
        console.log("Generation stopped by user");
      } else {
        const errorMsg = `\n\n⚠️ **Error**: ${err.message || "Failed to stream response from LOT agent."}`;
        setConversations((prev) =>
          prev.map((c) => {
            if (c.id !== targetConvId) return c;
            return {
              ...c,
              messages: c.messages.map((m) =>
                m.id === assistantMessageId ? { ...m, content: m.content + errorMsg } : m
              ),
            };
          })
        );
      }
    } finally {
      if (pacerInterval) clearInterval(pacerInterval);
      isLoadingRef.current = false;
      setIsLoading(false);
      abortControllerRef.current = null;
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

  // 1-Click Rollback Handler
  const handleRollback = (targetPath?: string) => {
    if (targetPath) {
      if (preTurnSnapshotRef.current && preTurnSnapshotRef.current[targetPath]) {
        setAgentFiles((prev) => ({
          ...prev,
          [targetPath]: preTurnSnapshotRef.current![targetPath],
        }));
      } else if (revisionHistory.length > 0) {
        for (let i = revisionHistory.length - 1; i >= 0; i--) {
          const snapFile = revisionHistory[i].files[targetPath];
          if (snapFile) {
            setAgentFiles((prev) => ({
              ...prev,
              [targetPath]: snapFile,
            }));
            break;
          }
        }
      }
    } else {
      if (revisionHistory.length > 0) {
        const lastRev = revisionHistory[revisionHistory.length - 1];
        setAgentFiles(lastRev.files);
        setRevisionHistory((prev) => prev.slice(0, -1));
        if (revisionHistory.length > 1) {
          preTurnSnapshotRef.current = revisionHistory[revisionHistory.length - 2].files;
        } else {
          preTurnSnapshotRef.current = null;
        }
      } else if (preTurnSnapshotRef.current) {
        setAgentFiles(preTurnSnapshotRef.current);
        preTurnSnapshotRef.current = null;
      }
    }
  };

  // Interactive Hunk Review Handlers
  const handleAcceptHunk = (filePath: string, hunkId: string) => {
    setAgentDiffs((prev) =>
      prev.map((d) => {
        if (d.path === filePath) {
          const hunks = (d as any).hunks;
          if (Array.isArray(hunks)) {
            return {
              ...d,
              hunks: hunks.map((h: any) =>
                h.id === hunkId ? { ...h, status: 'accepted' } : h
              ),
            };
          }
        }
        return d;
      })
    );
  };

  const handleRejectHunk = (filePath: string, hunkId: string) => {
    setAgentDiffs((prev) =>
      prev.map((d) => {
        if (d.path === filePath) {
          const hunks = (d as any).hunks;
          if (Array.isArray(hunks)) {
            return {
              ...d,
              hunks: hunks.map((h: any) =>
                h.id === hunkId ? { ...h, status: 'rejected' } : h
              ),
            };
          }
        }
        return d;
      })
    );
    if (preTurnSnapshotRef.current && preTurnSnapshotRef.current[filePath]) {
      setAgentFiles((prev) => ({
        ...prev,
        [filePath]: preTurnSnapshotRef.current![filePath],
      }));
    }
  };

  const handleAcceptAllDiffs = () => {
    setAgentDiffs((prev) =>
      prev.map((d) => {
        const hunks = (d as any).hunks;
        if (Array.isArray(hunks)) {
          return {
            ...d,
            hunks: hunks.map((h: any) => ({ ...h, status: 'accepted' })),
          };
        }
        return d;
      })
    );
  };

  const handleRejectAllDiffs = () => {
    setAgentDiffs((prev) =>
      prev.map((d) => {
        const hunks = (d as any).hunks;
        if (Array.isArray(hunks)) {
          return {
            ...d,
            hunks: hunks.map((h: any) => ({ ...h, status: 'rejected' })),
          };
        }
        return d;
      })
    );
    if (preTurnSnapshotRef.current) {
      setAgentFiles(preTurnSnapshotRef.current);
    }
  };

  // Automated Verification Runner
  const handleRunVerification = async () => {
    setVerificationReport({
      status: 'running',
      totalChecks: 0,
      passedChecks: 0,
      syntaxErrors: [],
      runtimeErrors: [],
      timestamp: Date.now(),
    });

    const syntaxErrors: Array<{ file: string; line?: number; message: string }> = [];
    const fileEntries = Object.entries(agentFiles);
    const totalChecks = fileEntries.length;

    for (const [path, fileObj] of fileEntries) {
      const code = fileObj.content || '';
      const ext = path.split('.').pop()?.toLowerCase();

      if (ext === 'json') {
        try {
          JSON.parse(code);
        } catch (e: any) {
          syntaxErrors.push({
            file: path,
            message: `Malformed JSON: ${e?.message || 'Parse error'}`,
          });
        }
      } else if (
        ext === 'js' ||
        ext === 'jsx' ||
        ext === 'ts' ||
        ext === 'tsx' ||
        ext === 'html' ||
        ext === 'css'
      ) {
        let brace = 0,
          paren = 0,
          bracket = 0;
        let inStr = false;
        let quoteChar = '';
        const lines = code.split(/\r?\n/);

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          const line = lines[lineIdx];
          for (let colIdx = 0; colIdx < line.length; colIdx++) {
            const ch = line[colIdx];
            const prev = colIdx > 0 ? line[colIdx - 1] : '';

            if (inStr) {
              if (ch === quoteChar && prev !== '\\') inStr = false;
            } else {
              if (ch === '"' || ch === "'" || ch === '`') {
                inStr = true;
                quoteChar = ch;
              } else if (ch === '{') brace++;
              else if (ch === '}') brace--;
              else if (ch === '(') paren++;
              else if (ch === ')') paren--;
              else if (ch === '[') bracket++;
              else if (ch === ']') bracket--;
            }
          }

          if (brace < 0 || paren < 0 || bracket < 0) {
            syntaxErrors.push({
              file: path,
              line: lineIdx + 1,
              message: `Mismatched closing bracket/brace/paren at line ${lineIdx + 1}`,
            });
            break;
          }
        }

        if (syntaxErrors.filter((e) => e.file === path).length === 0) {
          if (brace !== 0) {
            syntaxErrors.push({
              file: path,
              message: `Unclosed brace '{' (balance: ${brace})`,
            });
          } else if (paren !== 0) {
            syntaxErrors.push({
              file: path,
              message: `Unclosed parenthesis '(' (balance: ${paren})`,
            });
          } else if (bracket !== 0) {
            syntaxErrors.push({
              file: path,
              message: `Unclosed square bracket '[' (balance: ${bracket})`,
            });
          }
        }
      }
    }

    const passedChecks = Math.max(0, totalChecks - syntaxErrors.length);
    const isPassed = syntaxErrors.length === 0;

    setVerificationReport({
      status: isPassed ? 'passed' : 'failed',
      totalChecks,
      passedChecks,
      syntaxErrors,
      runtimeErrors: [],
      timestamp: Date.now(),
    });
  };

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
        conversations={conversations}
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
          (searchFocus !== "all" ? 1 : 0)
        }
        onOpenMeetingAssistant={() => setMeetingAssistantOpen(true)}
        onOpenSkillsMarketplace={() => setSkillsMarketplaceOpen(true)}
        onOpenLotCode={() => setLotCodeOpen(true)}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={() => {
          supabase?.auth.signOut().catch(() => {});
          fetch("/api/auth/signout", { method: "POST" }).catch(() => {});
          userIdRef.current = null;
          setUser(null);
          setLocalUser(null);
          setUserProfile(DEFAULT_USER);
          setStoredUserProfile(DEFAULT_USER);
          setSyncStatus("idle");
          setSyncError(null);
        }}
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
          onLogout={() => {
            supabase?.auth.signOut().catch(() => {});
            fetch("/api/auth/signout", { method: "POST" }).catch(() => {});
            userIdRef.current = null;
            setUser(null);
            setLocalUser(null);
            setUserProfile(DEFAULT_USER);
            setStoredUserProfile(DEFAULT_USER);
            setSyncStatus("idle");
            setSyncError(null);
          }}
        />

        {/* Main Cognitive & Super-Agent Workspace */}
        <main className="flex-1 flex flex-row min-h-0 w-full overflow-hidden relative">
          <div className="flex-1 flex flex-col min-h-0 h-full overflow-hidden">
            <WorkspaceErrorBoundary
              fallbackTitle="Cognitive Stream Recovered"
              onReset={() => {
                setActiveConvId(null);
                setStoredCurrentConvId(null);
              }}
            >
              <CognitiveStream
                mode={activeMode}
                onSelectMode={handleSelectMode}
                messages={
                  activeConversation && Array.isArray(activeConversation.messages)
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
                inputDraft={inputDraft}
                editNonce={editNonce}
                isEditing={Boolean(editingMessageId)}
                onCancelEdit={handleCancelEdit}
              />
            </WorkspaceErrorBoundary>
          </div>

          {/* LOT Super-Agent Closed-Loop IDE Workspace */}
          {(isAgentWorkspaceOpen || Object.keys(agentFiles).length > 0 || agentPlanSteps.length > 0) && (
            <LotAgentIDE
              files={agentFiles}
              diffs={agentDiffs}
              planSteps={agentPlanSteps}
              isStreaming={isLoading}
              canRollback={Boolean(preTurnSnapshotRef.current || revisionHistory.length > 0)}
              verificationReport={verificationReport}
              onUpdateFile={(path, content) => {
                setAgentFiles((prev) => ({
                  ...prev,
                  [path]: {
                    path,
                    content,
                    language: path.split(".").pop() || "html",
                    lastModified: Date.now(),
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
                setAgentFiles({});
                setAgentPlanSteps([]);
                setAgentDiffs([]);
                setVerificationReport(null);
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
      <LotCodeModal isOpen={lotCodeOpen} onClose={() => setLotCodeOpen(false)} />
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
        isOpen={authOpen}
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
        onSaveCustomPrompt={setCustomPrompt}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />
      <ShareModal
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        conversation={activeConversation}
      />
    </div>
  );
}
