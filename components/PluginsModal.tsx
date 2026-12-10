"use client";

import React, { useState } from "react";
import {
  X,
  Puzzle,
  Sparkles,
  Globe,
  Check,
  Code2,
  Cpu,
  Newspaper,
  FileCode,
  CalendarClock,
  Video,
  Music,
  SlidersHorizontal,
  Shapes,
} from "lucide-react";
import { IndustryFocus } from "@/lib/types";
import { getAuthHeaders } from "@/lib/authClient";

interface PluginsModalProps {
  isOpen: boolean;
  onClose: () => void;
  deepResearch: boolean;
  onToggleDeepResearch: () => void;
  forceWebSearch: boolean;
  onToggleForceWebSearch: () => void;
  editorialDiagram?: boolean;
  onToggleEditorialDiagram?: () => void;
  searchFocus: IndustryFocus;
  onSelectSearchFocus: (focus: IndustryFocus) => void;
  onInsertPromptTemplate: (template: string) => void;
  onOpenLotCode: () => void;
  onOpenBrowserAgent: () => void;
  onOpenScheduleTasks: () => void;
  onStartMeetily: () => void;
  onVoiceTranscriptReady: (text: string) => void;
  onOpenSkillsCatalog?: () => void;
  onOpenCinemaStudio?: () => void;
  hfMcpEnabled?: boolean;
  onToggleHfMcp?: () => void;
  customMcpUrl?: string;
  onChangeCustomMcpUrl?: (url: string) => void;
}

const FOCUS_OPTIONS: Array<{ id: IndustryFocus; label: string; icon: React.ReactNode }> = [
  { id: "all", label: "All Web Grounding", icon: <Globe className="w-3.5 h-3.5 text-zinc-400" /> },
  { id: "dev", label: "Dev & Code Specs", icon: <Code2 className="w-3.5 h-3.5 text-zinc-400" /> },
  { id: "hardware", label: "Hardware & Silicon", icon: <Cpu className="w-3.5 h-3.5 text-zinc-400" /> },
  { id: "news", label: "Live News 2026", icon: <Newspaper className="w-3.5 h-3.5 text-zinc-400" /> },
];

export const PluginsModal: React.FC<PluginsModalProps> = ({
  isOpen,
  onClose,
  deepResearch,
  onToggleDeepResearch,
  forceWebSearch,
  onToggleForceWebSearch,
  editorialDiagram = false,
  onToggleEditorialDiagram,
  searchFocus,
  onSelectSearchFocus,
  onInsertPromptTemplate,
  onOpenLotCode,
  onOpenBrowserAgent,
  onOpenScheduleTasks,
  onStartMeetily,
  onVoiceTranscriptReady,
  onOpenSkillsCatalog,
  onOpenCinemaStudio,
  hfMcpEnabled = false,
  onToggleHfMcp,
  customMcpUrl = "",
  onChangeCustomMcpUrl,
}) => {
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleAudioUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsTranscribing(true);
    setVoiceError(null);
    try {
      const formData = new FormData();
      formData.append("audio", file, file.name);
      const authHeaders = await getAuthHeaders();
      const res = await fetch("/api/voice", {
        method: "POST",
        headers: authHeaders,
        body: formData,
      });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        const transcript = typeof data?.text === "string" ? data.text.trim() : "";
        if (transcript) {
          onVoiceTranscriptReady(`[Transcribed from ${file.name} via LOT Voice]:\n"${transcript}"\n`);
          onClose();
        } else {
          setVoiceError("No speech detected in audio file.");
        }
      } else {
        setVoiceError(data?.error || `Audio transcription failed (HTTP ${res.status}).`);
      }
    } catch (err: any) {
      setVoiceError(err?.message || "Network error during audio transcription.");
    } finally {
      setIsTranscribing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl border border-zinc-800 bg-[#0d0d10] text-zinc-100 overflow-hidden"
      >
        {/* Clean Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-800/80">
          <div className="flex items-center gap-2.5">
            <Puzzle className="w-4 h-4 text-zinc-300" />
            <h2 className="text-sm font-semibold tracking-tight text-white">Plugins</h2>
            <span className="text-[11px] font-mono text-zinc-500">Tools &amp; Modes</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800/70 transition-colors"
            title="Close Plugins"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 custom-scrollbar">
          {/* 1. Research & Web Modes */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
              Research &amp; Web Modes
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onToggleDeepResearch}
                className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-left text-xs transition-colors ${
                  deepResearch
                    ? "border-zinc-500 bg-zinc-900 text-white"
                    : "border-zinc-800/90 bg-[#121215] text-zinc-300 hover:border-zinc-700 hover:text-white"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Sparkles className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                  <span className="truncate font-medium">Deep Research (Multi-Round)</span>
                </div>
                {deepResearch && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
              </button>

              <button
                type="button"
                onClick={onToggleForceWebSearch}
                className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-left text-xs transition-colors ${
                  forceWebSearch
                    ? "border-zinc-500 bg-zinc-900 text-white"
                    : "border-zinc-800/90 bg-[#121215] text-zinc-300 hover:border-zinc-700 hover:text-white"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Globe className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                  <span className="truncate font-medium">Force Live Web Search</span>
                </div>
                {forceWebSearch && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
              </button>

              {onToggleEditorialDiagram && (
                <button
                  type="button"
                  onClick={onToggleEditorialDiagram}
                  className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-left text-xs transition-colors ${
                    editorialDiagram
                      ? "border-zinc-500 bg-zinc-900 text-white"
                      : "border-zinc-800/90 bg-[#121215] text-zinc-300 hover:border-zinc-700 hover:text-white"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Shapes className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                    <span className="truncate font-medium">
                      Editorial SVG Diagrams (4px Grid)
                    </span>
                  </div>
                  {editorialDiagram && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
                </button>
              )}

              {onToggleHfMcp && (
                <button
                  type="button"
                  onClick={onToggleHfMcp}
                  className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-left text-xs transition-colors ${
                    hfMcpEnabled
                      ? "border-zinc-500 bg-zinc-900 text-white"
                      : "border-zinc-800/90 bg-[#121215] text-zinc-300 hover:border-zinc-700 hover:text-white"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Sparkles className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                    <span className="truncate font-medium">
                      Hugging Face MCP (Hub &amp; Spaces)
                    </span>
                  </div>
                  {hfMcpEnabled && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
                </button>
              )}

              {onChangeCustomMcpUrl && (
                <div className="sm:col-span-2 flex items-center gap-2 rounded-xl border border-zinc-800/90 bg-[#121215] px-3 py-2">
                  <span className="text-[11px] font-mono text-zinc-400 shrink-0">Custom MCP URL</span>
                  <input
                    type="url"
                    value={customMcpUrl}
                    onChange={(e) => onChangeCustomMcpUrl(e.target.value)}
                    placeholder="https://your-mcp-server.example/mcp"
                    className="flex-1 bg-transparent text-xs text-zinc-200 placeholder-zinc-600 outline-none"
                  />
                </div>
              )}
            </div>
            {voiceError && (
              <p className="text-[11px] text-red-300 bg-red-950/40 border border-red-800/60 rounded-lg px-3 py-1.5">
                {voiceError}
              </p>
            )}
          </section>

          {/* 2. Search Grounding Focus */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
              Search Grounding Focus
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {FOCUS_OPTIONS.map((item) => {
                const active = searchFocus === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectSearchFocus(item.id)}
                    className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-left text-xs transition-colors ${
                      active
                        ? "border-zinc-500 bg-zinc-900 text-white"
                        : "border-zinc-800/90 bg-[#121215] text-zinc-300 hover:border-zinc-700 hover:text-white"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {item.icon}
                      <span className="truncate font-medium">{item.label}</span>
                    </div>
                    {active && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
                  </button>
                );
              })}
            </div>
            {voiceError && (
              <p className="text-[11px] text-red-300 bg-red-950/40 border border-red-800/60 rounded-lg px-3 py-1.5">
                {voiceError}
              </p>
            )}
          </section>

          {/* 3. Agents, Coding & Automation */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
              Agents &amp; Developer Workflows
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  onOpenLotCode();
                  onClose();
                }}
                className="flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-800/90 bg-[#121215] hover:border-zinc-700 text-xs text-zinc-300 hover:text-white text-left transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Sparkles className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                  <span className="font-medium truncate">LOT CODE Agent</span>
                </div>
                <span className="text-[10px] font-mono text-zinc-500 shrink-0">IDE</span>
              </button>

              {onOpenCinemaStudio && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenCinemaStudio();
                    onClose();
                  }}
                  className="flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-800/90 bg-[#121215] hover:border-zinc-700 text-xs text-zinc-300 hover:text-white text-left transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Video className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                    <span className="font-medium truncate">Cinema Studio</span>
                  </div>
                  <span className="text-[10px] font-mono text-zinc-500 shrink-0">Higgsfield</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  onOpenBrowserAgent();
                  onClose();
                }}
                className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-800/90 bg-[#121215] hover:border-zinc-700 text-xs text-zinc-300 hover:text-white text-left transition-colors"
              >
                <Globe className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                <span className="font-medium">LOT Browser Agent</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onInsertPromptTemplate(
                    "[Coder Mode]: Generate a clean Unified Diff patch to refactor and implement:\n"
                  );
                  onClose();
                }}
                className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-800/90 bg-[#121215] hover:border-zinc-700 text-xs text-zinc-300 hover:text-white text-left transition-colors"
              >
                <FileCode className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                <span className="font-medium">Code Refactor &amp; Diff</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onInsertPromptTemplate(
                    "[Debug & Self-Heal]: Diagnose the error, pinpoint the root cause, and output the fix:\n"
                  );
                  onClose();
                }}
                className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-800/90 bg-[#121215] hover:border-zinc-700 text-xs text-zinc-300 hover:text-white text-left transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                <span className="font-medium">Debug &amp; Self-Heal</span>
              </button>
            </div>
            {voiceError && (
              <p className="text-[11px] text-red-300 bg-red-950/40 border border-red-800/60 rounded-lg px-3 py-1.5">
                {voiceError}
              </p>
            )}
          </section>

          {/* 4. Schedule, Voice & Skills */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
              Schedule, Audio &amp; Skills
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  onOpenScheduleTasks();
                  onClose();
                }}
                className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-800/90 bg-[#121215] hover:border-zinc-700 text-xs text-zinc-300 hover:text-white text-left transition-colors"
              >
                <CalendarClock className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                <span className="font-medium">Schedule Task</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onStartMeetily();
                  onClose();
                }}
                className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-800/90 bg-[#121215] hover:border-zinc-700 text-xs text-zinc-300 hover:text-white text-left transition-colors"
              >
                <Video className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                <span className="font-medium">Meetily: Record Meet / Zoom</span>
              </button>

              <label className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-800/90 bg-[#121215] hover:border-zinc-700 text-xs text-zinc-300 hover:text-white cursor-pointer transition-colors">
                <Music className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                <span className="font-medium">
                  {isTranscribing ? "Transcribing audio..." : "LOT Voice Transcribe"}
                </span>
                <input
                  type="file"
                  onChange={handleAudioUpload}
                  className="hidden"
                  accept=".mp3,.wav,.m4a,.ogg,.webm"
                  disabled={isTranscribing}
                />
              </label>

              {onOpenSkillsCatalog && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSkillsCatalog();
                  }}
                  className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-800/90 bg-[#121215] hover:border-zinc-700 text-xs text-zinc-300 hover:text-white text-left transition-colors"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
                  <span className="font-medium">Extension Skills</span>
                </button>
              )}
            </div>
            {voiceError && (
              <p className="text-[11px] text-red-300 bg-red-950/40 border border-red-800/60 rounded-lg px-3 py-1.5">
                {voiceError}
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};

export default PluginsModal;
