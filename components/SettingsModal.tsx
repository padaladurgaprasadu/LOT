"use client";

import React, { useState, useEffect } from "react";
import { X, Cpu, Check, Save, Zap, Sun, Moon, Plus, Trash2, LogOut } from "lucide-react";
import {
  getStoredMemories,
  addStoredMemory,
  removeStoredMemory,
} from "@/lib/storage";
import { LOT_MODELS } from "@/lib/nvidia";
import { getAuthHeaders } from "@/lib/authClient";

const CLEAN_DEFAULT_PERSONA =
  "You are LOT, a high-performance AI assistant and autonomous coding agent developed by LOT AI. Respond clearly in English, cite verified sources for current facts, and output complete runnable code.";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedModel?: string;
  onSelectModel?: (modelId: string) => void;
  customPrompt: string;
  onSaveCustomPrompt: (prompt: string) => void;
  theme?: "dark" | "light";
  onToggleTheme?: () => void;
  userProfile?: { name?: string; email?: string; isLoggedIn?: boolean };
  onLogout?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  selectedModel,
  onSelectModel,
  customPrompt,
  onSaveCustomPrompt,
  theme = "dark",
  onToggleTheme,
  userProfile,
  onLogout,
}) => {
  const [localPrompt, setLocalPrompt] = useState(customPrompt || CLEAN_DEFAULT_PERSONA);
  const [memories, setMemories] = useState<string[]>([]);
  const [newMemory, setNewMemory] = useState("");
  const [hfToken, setHfToken] = useState("");
  const [customMcpUrl, setCustomMcpUrl] = useState("");
  const [savedSuccess, setSavedSuccess] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setLocalPrompt(customPrompt || CLEAN_DEFAULT_PERSONA);
    setMemories(getStoredMemories());
    if (typeof window !== "undefined") {
      setHfToken(localStorage.getItem("lot_hf_mcp_token") || "");
      setCustomMcpUrl(localStorage.getItem("lot_custom_mcp_url") || "");
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose, customPrompt]);

  if (!isOpen) return null;

  const syncMemoryToCloud = async (content: string) => {
    try {
      const authHeaders = await getAuthHeaders();
      await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({ content }),
      });
    } catch {}
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveCustomPrompt(localPrompt);
    if (typeof window !== "undefined") {
      localStorage.setItem("lot_custom_prompt_v1", localPrompt);
      if (hfToken.trim()) localStorage.setItem("lot_hf_mcp_token", hfToken.trim());
      else localStorage.removeItem("lot_hf_mcp_token");
      if (customMcpUrl.trim()) localStorage.setItem("lot_custom_mcp_url", customMcpUrl.trim());
      else localStorage.removeItem("lot_custom_mcp_url");
    }
    setSavedSuccess(true);
    setTimeout(() => {
      setSavedSuccess(false);
      onClose();
    }, 800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative w-full max-w-lg bg-[#111114] border border-zinc-800 rounded-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-800 bg-zinc-900/30">
          <div className="flex items-center space-x-3">
            <div className="p-2 rounded-xl bg-zinc-900 border border-zinc-800 text-white">
              <Cpu className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white tracking-tight">LOT Settings</h2>
              <p className="text-xs text-zinc-400">Autonomous intelligence routing and persona controls</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-zinc-400 hover:text-white rounded-lg hover:bg-zinc-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSave} className="p-6 overflow-y-auto space-y-5">
          {/* Autonomous Engine Badge */}
          <div className="p-3.5 rounded-2xl bg-[#141417] border border-zinc-800 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Zap className="w-4 h-4 text-amber-400" />
                <span className="text-xs font-semibold text-white">Autonomous Dynamic Auto-Routing</span>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-950/60 text-emerald-400 border border-emerald-800/40">
                ACTIVE
              </span>
            </div>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              LOT routes your queries across LOT-1 Flash (Everyday), LOT-1 Pro (Deep Analysis), LOT-1 Code (Coding), and LOT-1 Vision with automatic failover and zero-broken-link web verification.
            </p>
            {onSelectModel && (
              <select
                value={selectedModel || LOT_MODELS[0]?.id}
                onChange={(e) => onSelectModel(e.target.value)}
                className="w-full mt-2 bg-[#0e0e10] text-zinc-200 text-xs px-3 py-2 rounded-xl border border-zinc-800 focus:border-zinc-500 focus:outline-none"
              >
                {LOT_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.provider})
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* MCP & Hugging Face BYOK Credentials */}
          <div className="p-3.5 rounded-2xl bg-[#141417] border border-zinc-800 space-y-2.5">
            <div className="text-xs font-semibold text-white">Hugging Face MCP &amp; Remote MCP (Optional BYOK)</div>
            <input
              type="password"
              value={hfToken}
              onChange={(e) => setHfToken(e.target.value)}
              placeholder="Hugging Face Token (hf_... — optional for private Spaces/Inference)"
              className="w-full bg-[#0e0e10] text-zinc-200 text-xs px-3 py-2 rounded-xl border border-zinc-800 focus:border-zinc-500 focus:outline-none font-mono"
            />
            <input
              type="url"
              value={customMcpUrl}
              onChange={(e) => setCustomMcpUrl(e.target.value)}
              placeholder="Custom Remote MCP Endpoint (https://...)"
              className="w-full bg-[#0e0e10] text-zinc-200 text-xs px-3 py-2 rounded-xl border border-zinc-800 focus:border-zinc-500 focus:outline-none font-mono"
            />
          </div>

          {/* Appearance: Dark / Light Theme Switch */}
          {onToggleTheme && (
            <div className="p-3.5 rounded-2xl bg-[#141417] border border-zinc-800 flex items-center justify-between gap-3">
              <div className="flex items-center space-x-2.5">
                {theme === "dark" ? (
                  <Moon className="w-4 h-4 text-zinc-200" />
                ) : (
                  <Sun className="w-4 h-4 text-amber-400" />
                )}
                <div>
                  <div className="text-xs font-semibold text-white">Appearance</div>
                  <div className="text-[11px] text-zinc-400">Switch matte workspace between Dark and Light mode</div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={theme === "light"}
                aria-label="Toggle Dark or Light theme"
                onClick={onToggleTheme}
                className="inline-flex items-center gap-2.5 px-2.5 py-1.5 rounded-full bg-zinc-900 border border-zinc-700 hover:border-zinc-500 text-xs font-medium text-zinc-100 transition-colors shrink-0"
              >
                {theme === "dark" ? <Moon className="w-3.5 h-3.5 text-zinc-200" /> : <Sun className="w-3.5 h-3.5 text-amber-400" />}
                <span>{theme === "dark" ? "Dark" : "Light"}</span>
                <span
                  aria-hidden="true"
                  className={`w-8 h-4 rounded-full p-0.5 flex items-center transition-colors ${
                    theme === "light" ? "bg-zinc-300 justify-end" : "bg-zinc-700 justify-start"
                  }`}
                >
                  <span className="w-3 h-3 rounded-full bg-white" />
                </span>
              </button>
            </div>
          )}

          {/* System Persona Customizer */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-zinc-200">
                Agent Persona & System Directives
              </label>
              <button
                type="button"
                onClick={() => setLocalPrompt(CLEAN_DEFAULT_PERSONA)}
                className="text-[11px] text-zinc-400 hover:text-white transition-colors"
              >
                Reset Default
              </button>
            </div>
            <textarea
              value={localPrompt}
              onChange={(e) => setLocalPrompt(e.target.value)}
              rows={7}
              placeholder="Enter system prompt directives..."
              className="w-full bg-[#141416] text-zinc-200 text-xs p-3.5 rounded-2xl border border-zinc-800 focus:border-zinc-500 focus:outline-none font-mono leading-relaxed resize-none custom-scrollbar"
            />
            <p className="text-[11px] text-zinc-500 leading-relaxed">
              Customize the sovereign persona, domain specializations, and instruction boundaries.
            </p>
          </div>

          {/* Portable Cross-Chat Memory */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-zinc-200">
                Portable Memory ({memories.length})
              </label>
              <span className="text-[10px] font-mono text-zinc-500">
                Or use /remember in chat
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newMemory}
                onChange={(e) => setNewMemory(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (newMemory.trim()) {
                      const val = newMemory.trim();
                      setMemories(addStoredMemory(val));
                      void syncMemoryToCloud(val);
                      setNewMemory("");
                    }
                  }
                }}
                placeholder="e.g. I prefer TypeScript, Next.js App Router, and concise answers"
                className="flex-1 bg-[#141416] text-zinc-200 text-xs px-3 py-2 rounded-xl border border-zinc-800 focus:border-zinc-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  if (newMemory.trim()) {
                    const val = newMemory.trim();
                    setMemories(addStoredMemory(val));
                    void syncMemoryToCloud(val);
                    setNewMemory("");
                  }
                }}
                className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-700 hover:border-zinc-500 text-xs text-zinc-200 hover:text-white flex items-center gap-1 transition-colors shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
            {memories.length > 0 && (
              <div className="max-h-32 overflow-y-auto space-y-1.5 pr-1 custom-scrollbar">
                {memories.map((mem, idx) => (
                  <div
                    key={`${idx}-${mem.slice(0, 16)}`}
                    className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#141416] border border-zinc-800/80 text-xs text-zinc-300"
                  >
                    <span className="truncate">{mem}</span>
                    <button
                      type="button"
                      onClick={() => setMemories(removeStoredMemory(idx))}
                      className="text-zinc-500 hover:text-white p-0.5 shrink-0"
                      title="Remove memory"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Footer Save Button & Account Sign Out */}
          <div className="flex items-center justify-between gap-3 pt-2">
            <div>
              {userProfile?.isLoggedIn && onLogout && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onLogout();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-300 hover:text-red-200 rounded-xl bg-red-950/40 hover:bg-red-900/50 border border-red-800/60 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign out</span>
                </button>
              )}
            </div>
            <div className="flex items-center space-x-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-zinc-400 hover:text-white transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savedSuccess}
              className="flex items-center space-x-2 px-5 py-2 bg-white text-black hover:bg-zinc-200 text-xs font-semibold rounded-xl transition-colors"
            >
              {savedSuccess ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Saved!</span>
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Persona</span>
                </>
              )}
            </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
