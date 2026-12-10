"use client";

import React, { useState, useMemo } from "react";
import {
  SquarePen,
  CalendarClock,
  Search,
  X,
  Settings,
  Trash2,
  Edit2,
  PanelLeftClose,
  PanelLeft,
  MessageSquare,
  Sparkles,
  RefreshCw,
  LogOut,
  Puzzle,
  Code2,
} from "lucide-react";
import { Conversation, UserProfile } from "@/lib/types";
import { LotOsMode } from "@/lib/lot-os/types";

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  activeMode?: LotOsMode;
  onSelectMode?: (mode: LotOsMode) => void;
  conversations: Conversation[];
  activeConvId: string | null;
  onSelectConversation: (id: string) => void;
  onNewChat: () => void;
  onDeleteConversation: (id: string) => void;
  onRenameConversation: (id: string, newTitle: string) => void;
  onOpenProjects?: () => void;
  onOpenScheduleTasks?: () => void;
  onOpenPlugins?: () => void;
  activePluginsCount?: number;
  onOpenMeetingAssistant?: () => void;
  onOpenSkillsMarketplace?: () => void;
  onOpenLotCode?: () => void;
  onOpenCinemaStudio?: () => void;
  onOpenAuth: () => void;
  onLogout?: () => void;
  onOpenSettings: () => void;
  userProfile: UserProfile;
  isCloudSynced?: boolean;
  syncStatus?: "idle" | "syncing" | "synced" | "error";
  syncError?: string | null;
  onSyncNow?: () => void;
  isCanvasVisible?: boolean;
  onToggleCanvas?: () => void;
  rightCanvasTab?: "workspace" | "diff" | "python";
  onSelectRightCanvasTab?: (tab: "workspace" | "diff" | "python") => void;
  selectedModel?: string;
}

interface GroupedConversations {
  today: Conversation[];
  yesterday: Conversation[];
  lastWeek: Conversation[];
  older: Conversation[];
}

function formatChatTime(timestamp?: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const now = new Date();
  const isToday =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();

  if (isToday) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getDate() === yesterday.getDate() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getFullYear() === yesterday.getFullYear();

  if (isYesterday) {
    return "Yesterday";
  }

  const isCurrentYear = date.getFullYear() === now.getFullYear();
  if (isCurrentYear) {
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "2-digit" });
}

function groupConversations(convs: Conversation[]): GroupedConversations {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfLastWeek = startOfToday - 7 * 24 * 60 * 60 * 1000;

  const groups: GroupedConversations = {
    today: [],
    yesterday: [],
    lastWeek: [],
    older: [],
  };

  for (const conv of convs) {
    const time = conv.updatedAt || conv.createdAt || 0;
    if (time >= startOfToday) {
      groups.today.push(conv);
    } else if (time >= startOfYesterday) {
      groups.yesterday.push(conv);
    } else if (time >= startOfLastWeek) {
      groups.lastWeek.push(conv);
    } else {
      groups.older.push(conv);
    }
  }

  return groups;
}

export const Sidebar: React.FC<SidebarProps> = ({
  isOpen,
  onClose,
  conversations,
  activeConvId,
  onSelectConversation,
  onNewChat,
  onDeleteConversation,
  onRenameConversation,
  onOpenScheduleTasks,
  onOpenProjects,
  onOpenMeetingAssistant,
  onOpenPlugins,
  activePluginsCount = 0,
  onOpenLotCode,
  onOpenCinemaStudio,
  onOpenAuth,
  onLogout,
  onOpenSettings,
  userProfile,
  isCloudSynced = false,
  syncStatus = "idle",
  syncError = null,
  onSyncNow,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  const handleStartRename = (conv: Conversation, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingConvId(conv.id);
    setEditingTitle(conv.title);
  };

  const handleSaveRename = (id: string, e: React.FormEvent) => {
    e.preventDefault();
    if (editingTitle.trim()) {
      onRenameConversation(id, editingTitle.trim());
    }
    setEditingConvId(null);
  };

  // Sort conversations chronologically (most recently updated first)
  const sortedConversations = useMemo(() => {
    return [...conversations].sort((a, b) => {
      const timeA = a.updatedAt || a.createdAt || 0;
      const timeB = b.updatedAt || b.createdAt || 0;
      return timeB - timeA;
    });
  }, [conversations]);

  // Filter conversations across both titles AND full message history
  const { filteredConversations, snippetByConvId } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return {
        filteredConversations: sortedConversations,
        snippetByConvId: new Map<string, string>(),
      };
    }

    const snippets = new Map<string, string>();
    const matches = sortedConversations.filter((conv) => {
      if ((conv.title || "").toLowerCase().includes(q)) return true;
      for (const msg of conv.messages || []) {
        const text = typeof msg.content === "string" ? msg.content : "";
        const idx = text.toLowerCase().indexOf(q);
        if (idx !== -1) {
          const start = Math.max(0, idx - 24);
          const snippet = `${start > 0 ? "..." : ""}${text
            .slice(start, start + 76)
            .replace(/\s+/g, " ")
            .trim()}`;
          snippets.set(conv.id, snippet);
          return true;
        }
      }
      return false;
    });

    return { filteredConversations: matches, snippetByConvId: snippets };
  }, [sortedConversations, searchQuery]);

  const grouped = useMemo(() => {
    return groupConversations(filteredConversations);
  }, [filteredConversations]);

  const renderConversationItem = (conv: Conversation) => {
    const isActive = conv.id === activeConvId;
    const isEditing = conv.id === editingConvId;
    const timeFormatted = formatChatTime(conv.updatedAt || conv.createdAt);
    const matchedSnippet = searchQuery.trim() ? snippetByConvId.get(conv.id) : undefined;

    return (
      <div
        key={conv.id}
        onClick={() => {
          onSelectConversation(conv.id);
          onClose();
        }}
        className={`group relative flex items-center justify-between px-3 py-2 rounded-lg text-[13.5px] cursor-pointer transition-colors ${
          isActive
            ? "bg-zinc-900 text-white font-medium"
            : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/60"
        }`}
      >
        <div className="flex items-center space-x-2.5 min-w-0 flex-1">
          <MessageSquare
            className={`w-3.5 h-3.5 shrink-0 transition-colors ${
              isActive ? "text-white" : "text-zinc-500 group-hover:text-zinc-400"
            }`}
          />
          {isEditing ? (
            <form
              onSubmit={(e) => handleSaveRename(conv.id, e)}
              onClick={(e) => e.stopPropagation()}
              className="flex-1"
            >
              <input
                type="text"
                value={editingTitle}
                onChange={(e) => setEditingTitle(e.target.value)}
                onBlur={() => setEditingConvId(null)}
                autoFocus
                className="w-full bg-zinc-900 text-white text-xs px-2 py-1 rounded border border-zinc-700 focus:outline-none"
              />
            </form>
          ) : (
            <div className="flex flex-col min-w-0 flex-1">
              <span className="truncate leading-snug">{conv.title || "New Chat"}</span>
              {matchedSnippet ? (
                <span className="text-[10px] text-zinc-400 truncate leading-none mt-0.5">
                  {matchedSnippet}
                </span>
              ) : (
                timeFormatted && (
                  <span className="text-[10px] text-zinc-600 font-mono leading-none mt-0.5">
                    {timeFormatted}
                  </span>
                )
              )}
            </div>
          )}
        </div>

        {/* Hover / Touch Action Buttons: Rename & Delete */}
        {!isEditing && (
          <div className="opacity-70 sm:opacity-0 sm:group-hover:opacity-100 flex items-center space-x-1 transition-opacity shrink-0 ml-1.5">
            <button
              type="button"
              onClick={(e) => handleStartRename(conv, e)}
              className="p-1 text-zinc-400 hover:text-white rounded hover:bg-zinc-800 transition-colors"
              title="Rename chat"
            >
              <Edit2 className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDeleteConversation(conv.id);
              }}
              className="p-1 text-zinc-400 hover:text-white rounded hover:bg-zinc-800 transition-colors"
              title="Delete chat"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderSection = (title: string, items: Conversation[]) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-0.5 mb-3">
        <div className="px-3 py-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase font-mono">
          {title}
        </div>
        <div>{items.map(renderConversationItem)}</div>
      </div>
    );
  };

  return (
    <>
      {/* Backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/70 backdrop-blur-sm z-40 transition-opacity"
          onClick={onClose}
        />
      )}

      {/* Main Professional Sidebar Shell */}
      <aside
        aria-hidden={!isOpen}
        style={{
          paddingTop: "env(safe-area-inset-top, 0px)",
          paddingBottom: "env(safe-area-inset-bottom, 0px)",
        }}
        className={`fixed top-0 bottom-0 left-0 z-50 w-[min(17.5rem,82vw)] sm:w-64 bg-[#09090b] border-r border-zinc-900 flex flex-col transition-transform duration-200 ease-in-out select-none ${
          isOpen ? "translate-x-0 visible" : "-translate-x-full invisible pointer-events-none"
        }`}
      >
        {/* Top Header with Undisturbed Logo & Toggle Switch */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-900">
          <div className="flex items-center space-x-3 select-none">
            <img
              src="/lot-logo.png"
              alt="LOT Logo"
              className="w-7 h-7 sm:w-8 sm:h-8 object-contain"
              loading="eager"
            />
            <span className="text-sm font-bold tracking-tight text-white font-sans">
              LOT AI
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-white rounded hover:bg-zinc-850 transition-colors"
            title="Close Drawer"
          >
            <PanelLeftClose className="w-4 h-4 text-zinc-400 hover:text-white" />
          </button>
        </div>

        {/* Action Controls: Container-free seamless rows */}
        <div className="px-2 pt-2.5 pb-2 space-y-0.5 border-b border-zinc-900">
          {/* New Chat Row */}
          <button
            type="button"
            onClick={() => {
              onNewChat();
              onClose();
            }}
            className="w-full flex items-center justify-between px-3 py-2 text-zinc-300 hover:text-white hover:bg-zinc-900/80 rounded-lg text-xs font-medium transition-colors"
          >
            <div className="flex items-center space-x-2.5">
              <SquarePen className="w-4 h-4 text-zinc-400" />
              <span>New chat</span>
            </div>
            <span className="text-[10px] text-zinc-600 font-mono">Ctrl+N</span>
          </button>

          {/* Unified LOT CODE Workspace Row */}
          {onOpenLotCode && (
            <button
              type="button"
              onClick={() => {
                onOpenLotCode();
                onClose();
              }}
              className="w-full flex items-center justify-between px-3 py-2 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/80 rounded-lg text-xs font-medium transition-colors"
            >
              <div className="flex items-center space-x-2.5">
                <Code2 className="w-4 h-4 text-zinc-500" />
                <span>LOT CODE Workspace</span>
              </div>
              <span className="text-[10px] text-zinc-500 font-mono">IDE</span>
            </button>
          )}

          {/* Open-Higgsfield Cinema Studio Row */}
          {onOpenCinemaStudio && (
            <button
              type="button"
              onClick={() => {
                onOpenCinemaStudio();
                onClose();
              }}
              className="w-full flex items-center justify-between px-3 py-2 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/80 rounded-lg text-xs font-medium transition-colors"
            >
              <div className="flex items-center space-x-2.5">
                <Sparkles className="w-4 h-4 text-zinc-500" />
                <span>Cinema Studio</span>
              </div>
              <span className="text-[10px] text-zinc-500 font-mono">Studio</span>
            </button>
          )}

          {/* Projects & Meeting Intelligence Rows */}
          {onOpenProjects && (
            <button
              type="button"
              onClick={() => {
                onOpenProjects();
                onClose();
              }}
              className="w-full flex items-center justify-between px-3 py-2 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/80 rounded-lg text-xs font-medium transition-colors"
            >
              <div className="flex items-center space-x-2.5">
                <MessageSquare className="w-4 h-4 text-zinc-500" />
                <span>Projects</span>
              </div>
              <span className="text-[10px] text-zinc-500 font-mono">Spaces</span>
            </button>
          )}

          {onOpenMeetingAssistant && (
            <button
              type="button"
              onClick={() => {
                onOpenMeetingAssistant();
                onClose();
              }}
              className="w-full flex items-center justify-between px-3 py-2 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/80 rounded-lg text-xs font-medium transition-colors"
            >
              <div className="flex items-center space-x-2.5">
                <RefreshCw className="w-4 h-4 text-zinc-500" />
                <span>Meeting Assistant</span>
              </div>
              <span className="text-[10px] text-zinc-500 font-mono">Meetily</span>
            </button>
          )}

          {/* Plugins Row (Research, Focus, Agents, Schedule & Voice) */}
          {onOpenPlugins ? (
            <button
              type="button"
              onClick={() => {
                onOpenPlugins();
                onClose();
              }}
              className="w-full flex items-center justify-between px-3 py-2 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/80 rounded-lg text-xs font-medium transition-colors"
            >
              <div className="flex items-center space-x-2.5">
                <Puzzle className="w-4 h-4 text-zinc-500" />
                <span>Plugins</span>
              </div>
              <span className="text-[10px] text-zinc-500 font-mono">
                {activePluginsCount > 0 ? `${activePluginsCount} active` : "Tools"}
              </span>
            </button>
          ) : (
            onOpenScheduleTasks && (
              <button
                type="button"
                onClick={() => {
                  onOpenScheduleTasks();
                  onClose();
                }}
                className="w-full flex items-center justify-between px-3 py-2 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/80 rounded-lg text-xs font-medium transition-colors"
              >
                <div className="flex items-center space-x-2.5">
                  <CalendarClock className="w-4 h-4 text-zinc-500" />
                  <span>Scheduled</span>
                </div>
                <span className="text-[10px] text-zinc-600 font-mono">Tasks</span>
              </button>
            )
          )}

          {/* Search Symbol & Input Row (Container-free) */}
          <div className="relative flex items-center px-3 py-2 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/50 rounded-lg transition-colors">
            <Search className="w-4 h-4 text-zinc-500 shrink-0 mr-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search titles & messages..."
              className="w-full bg-transparent text-zinc-200 text-xs placeholder-zinc-500 focus:outline-none border-none p-0"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="text-zinc-500 hover:text-white p-0.5 ml-1"
                title="Clear search"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* Chat History List with Timestamps */}
        <div className="flex-1 overflow-y-auto px-2 py-2 custom-scrollbar">
          {filteredConversations.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-48 text-center px-4">
              <MessageSquare className="w-6 h-6 text-zinc-700 mb-2 opacity-50" />
              <p className="text-xs text-zinc-500 font-medium">
                {searchQuery ? "No matching chats found" : "No conversations yet"}
              </p>
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="mt-2 text-[11px] text-zinc-400 hover:text-white underline font-mono"
                >
                  Clear search
                </button>
              )}
            </div>
          ) : searchQuery.trim() ? (
            <div className="space-y-0.5">
              <div className="px-3 py-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase font-mono">
                Search Results ({filteredConversations.length})
              </div>
              <div>{filteredConversations.map(renderConversationItem)}</div>
            </div>
          ) : (
            <>
              {renderSection("Today", grouped.today)}
              {renderSection("Yesterday", grouped.yesterday)}
              {renderSection("Previous 7 Days", grouped.lastWeek)}
              {renderSection("Older", grouped.older)}
            </>
          )}
        </div>

        {/* Bottom Section: User Profile & Settings */}
        <div className="p-2 border-t border-zinc-900 bg-black">
          <div className="flex items-center justify-between p-2 rounded-lg hover:bg-zinc-900/60 transition-colors">
            <div
              onClick={userProfile.isLoggedIn ? onOpenSettings : onOpenAuth}
              title={userProfile.isLoggedIn ? "Account settings" : "Sign in or create account"}
              className="flex items-center space-x-2.5 min-w-0 flex-1 cursor-pointer"
            >
              <div className="w-7 h-7 rounded-full bg-zinc-800 border border-zinc-700/60 flex items-center justify-center text-[11px] font-bold text-white shrink-0">
                {userProfile.isLoggedIn && userProfile.name
                  ? userProfile.name.charAt(0).toUpperCase()
                  : "G"}
              </div>
              <div className="flex flex-col min-w-0 flex-1">
                <span className="text-xs font-medium text-zinc-200 truncate leading-snug">
                  {userProfile.isLoggedIn
                    ? userProfile.name || "User"
                    : "Guest User"}
                </span>
                <span
                  className={`text-[10px] font-medium truncate leading-none ${
                    syncStatus === "error" ? "text-zinc-300" : "text-zinc-500"
                  }`}
                  title={syncError || undefined}
                >
                  {userProfile.isLoggedIn
                    ? isCloudSynced
                      ? syncStatus === "syncing"
                        ? `Syncing • ${userProfile.email}`
                        : syncStatus === "error"
                          ? `Sync paused • Tap retry`
                          : `Synced • ${userProfile.email}`
                      : `Local only • Sign in to sync`
                    : "Signed Out"}
                </span>
              </div>
            </div>

            <div className="flex items-center pl-1 gap-0.5">
              {isCloudSynced && onSyncNow && (
                <button
                  type="button"
                  onClick={onSyncNow}
                  className="p-1.5 text-zinc-400 hover:text-white rounded-md hover:bg-zinc-800 transition-colors"
                  title={
                    syncError
                      ? `Sync error (${syncError}) — click to retry`
                      : "Sync chats across devices now"
                  }
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncStatus === "syncing" ? "animate-spin" : ""}`} />
                </button>
              )}
              <button
                type="button"
                onClick={onOpenSettings}
                className="p-1.5 text-zinc-400 hover:text-white rounded-md hover:bg-zinc-800 transition-colors"
                title="Settings"
              >
                <Settings className="w-4 h-4" />
              </button>
              {userProfile.isLoggedIn && onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  className="p-1.5 text-zinc-400 hover:text-white rounded-md hover:bg-zinc-800 transition-colors"
                  title="Sign out"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </aside>
    </>
  );
};

export default Sidebar;
