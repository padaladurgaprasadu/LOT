"use client";

import React, { useRef, useEffect } from "react";
import { Message, UserProfile, Attachment, IndustryFocus } from "@/lib/types";
import { LotOsMode, ActionCardPayload } from "@/lib/lot-os/types";
import { ModeSelector } from "./ModeSelector";
import { ThinkingBlock } from "./ThinkingBlock";
import { MessageItem } from "@/components/MessageItem";
import { WelcomeHero } from "@/components/WelcomeHero";
import { ChatInput } from "@/components/ChatInput";
import {
  Sparkles,
  ExternalLink,
  Bot,
  Terminal,
  FileCode2,
  CheckCircle2,
  Clock,
  AlertTriangle,
  PanelRight,
  PanelRightClose,
  UtensilsCrossed,
} from "lucide-react";

const MODE_LABEL_MAP: Record<LotOsMode, string> = {
  chat: "Cognitive Chat",
  pcb: "Hardware / PCB",
  app: "Web / App Dev",
  agent: "Autonomous Agent",
  meeting: "Meeting Co-pilot",
  academic: "Academic Research",
};

export interface CognitiveStreamProps {
  mode: LotOsMode;
  onSelectMode: (mode: LotOsMode) => void;
  messages: Message[];
  isLoading: boolean;
  userProfile?: UserProfile;
  onSendMessage: (message: string, attachment?: Attachment, searchFocus?: IndustryFocus) => void;
  onStopGeneration?: () => void;
  onEditMessage?: (id: string, text: string) => void;
  onShareMessage?: (msg: Message) => void;
  onOpenActionInCanvas?: (actionPayload: any) => void;
  searchFocus?: IndustryFocus;
  onSearchFocusChange?: (focus: IndustryFocus) => void;
  onOpenScheduleTasks?: () => void;
  onOpenLotCode?: () => void;
  inputDraft?: string;
  isCanvasVisible?: boolean;
  onToggleCanvas?: () => void;
}

/**
 * Extracts action payloads or code intent from message text if present.
 */
function extractActionPreview(content: string): {
  type: "food" | "write" | "command" | "pcb" | "app";
  title: string;
  summary: string;
  rawPayload?: any;
} | null {
  if (!content) return null;

  // 1. Food action (Biryani / Swiggy / Zomato)
  if (
    /biryani|swiggy|zomato|order food|restaurant/i.test(content) &&
    /mcp|dispatch|deliver|order id|cart|status/i.test(content)
  ) {
    return {
      type: "food",
      title: "Autonomous Food Dispatch (Swiggy MCP)",
      summary: "Hyderabadi Dum Biryani order ready for autonomous dispatch & tracking",
    };
  }

  // 2. JSON action card block
  const jsonActionMatch = content.match(/```(?:json-action|action)\s*([\s\S]*?)```/i);
  if (jsonActionMatch) {
    try {
      const parsed = JSON.parse(jsonActionMatch[1]);
      return {
        type: parsed.tier === "COMMAND_EXECUTION" ? "command" : "write",
        title: parsed.title || "Agent Execution Request",
        summary: parsed.task || "Structured action payload awaiting runtime execution",
        rawPayload: parsed,
      };
    } catch {
      // ignore JSON parse error in snippet
    }
  }

  // 3. Diff write block
  if (/```diff\s*[\s\S]*?```/i.test(content) || /<<<<<<<|======|\+\+\+ b\//i.test(content)) {
    return {
      type: "write",
      title: "Workspace Patch (Diff Review)",
      summary: "Unified code diff prepared for Human-in-the-Loop review",
    };
  }

  // 4. TSCircuit Hardware block
  if (
    /import.*from\s+['"]@tscircuit/i.test(content) ||
    /<resistor|<capacitor|<board|<chip/i.test(content)
  ) {
    return {
      type: "pcb",
      title: "Hardware Circuit Synthesis",
      summary: "TSCircuit schematic & 2D PCB multilayer layout generated",
    };
  }

  return null;
}

export const CognitiveStream: React.FC<CognitiveStreamProps> = ({
  mode,
  onSelectMode,
  messages,
  isLoading,
  userProfile,
  onSendMessage,
  onStopGeneration,
  onEditMessage,
  onShareMessage,
  onOpenActionInCanvas,
  searchFocus = "all",
  onSearchFocusChange,
  onOpenScheduleTasks,
  onOpenLotCode,
  inputDraft = "",
  isCanvasVisible = true,
  onToggleCanvas,
}) => {
  const bottomScrollRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const shouldStickToBottomRef = useRef<boolean>(true);
  const prevMsgCountRef = useRef<number>(0);

  const handleContainerScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 72) {
      shouldStickToBottomRef.current = false;
    } else if (distanceFromBottom <= 36) {
      shouldStickToBottomRef.current = true;
    }
  };

  // Stick to bottom ONLY while user stays pinned at bottom during streaming or new message append
  useEffect(() => {
    const el = scrollContainerRef.current;
    const msgCount = Array.isArray(messages) ? messages.length : 0;
    const addedNewMessage = msgCount > prevMsgCountRef.current;
    prevMsgCountRef.current = msgCount;

    if (!el || !shouldStickToBottomRef.current) return;
    if (isLoading || addedNewMessage) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, isLoading]);

  return (
    <div className="flex flex-col h-full w-full min-w-0 bg-[#000000] text-white relative overflow-hidden select-text">
      {/* Main Cognitive Message Stream (Clean UI with zero clutter) */}
      <div
        ref={scrollContainerRef}
        onScroll={handleContainerScroll}
        className="flex-1 overflow-y-auto custom-scrollbar px-3 sm:px-4 py-4 space-y-4"
      >
      {(() => {
        const safeMessages = Array.isArray(messages)
          ? messages.filter((m): m is Message => Boolean(m && typeof m === "object" && typeof m.content === "string"))
          : [];
        const lastAssistantIdx = safeMessages.map((m) => m.role).lastIndexOf("assistant");

        if (safeMessages.length === 0) {
          return (
            <div className="h-full flex flex-col justify-center items-center">
              <WelcomeHero userProfile={userProfile} />
            </div>
          );
        }

        return safeMessages.map((message, idx) => {
          const isLastAssistant =
            isLoading && idx === safeMessages.length - 1 && message.role === "assistant";
          const actionPreview =
            message.role === "assistant" && message.content ? extractActionPreview(message.content) : null;
          const userPrompt =
            idx > 0 && safeMessages[idx - 1]?.role === "user"
              ? safeMessages[idx - 1]?.content || ""
              : "";

          // Strictly check if a new user question was started after this message
          const hasSubsequentUser = safeMessages.slice(idx + 1).some((m) => m?.role === "user");
          const isLatestAssistant =
            message.role === "assistant" &&
            idx === lastAssistantIdx;
          const showFollowUps =
            isLatestAssistant && !hasSubsequentUser && !isLoading;

          return (
            <div key={message.id || `msg-${idx}`} className="w-full space-y-2">
              {/* Standard Message Item bubble with markdown & hero card */}
              <div className="w-full max-w-4xl mx-auto">
                <MessageItem
                  message={message}
                  userPrompt={userPrompt}
                  isStreaming={isLastAssistant}
                  showFollowUps={showFollowUps}
                  onShareMessage={onShareMessage}
                  onEditMessage={onEditMessage}
                  onSelectFollowUp={(q) => onSendMessage(q)}
                />
              </div>

              {/* Embedded Action Card Preview if tool/payload detected */}
              {actionPreview && (
                <div className="w-full max-w-4xl mx-auto my-2">
                  <div className="rounded-xl border border-zinc-800 bg-gradient-to-r from-zinc-900/90 via-zinc-900/60 to-black p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-lg">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-400 shrink-0">
                        {actionPreview.type === "food" ? (
                          <UtensilsCrossed className="w-4 h-4 text-amber-400" />
                        ) : actionPreview.type === "command" ? (
                          <Terminal className="w-4 h-4 text-emerald-400" />
                        ) : actionPreview.type === "pcb" ? (
                          <FileCode2 className="w-4 h-4 text-cyan-400" />
                        ) : (
                          <Bot className="w-4 h-4 text-purple-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-zinc-200 truncate">
                            {actionPreview.title}
                          </span>
                          <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/20">
                            Active Action
                          </span>
                        </div>
                        <p className="text-xs text-zinc-400 truncate max-w-md">
                          {actionPreview.summary}
                        </p>
                      </div>
                    </div>

                      {/* Clean action status badge without side canvas trigger */}
                      <span className="text-[11px] text-zinc-500 font-mono shrink-0">
                        Ready
                      </span>
                  </div>
                </div>
              )}
            </div>
          );
        });
      })()}
        <div ref={bottomScrollRef} />
      </div>

      {/* Bottom Floating Chat Input */}
      <div className="shrink-0 w-full bg-[#000000] border-t border-zinc-900 pt-2 pb-2 px-3 sm:px-4">
        <ChatInput
          onSendMessage={onSendMessage}
          isLoading={isLoading}
          onStopGeneration={onStopGeneration}
          onOpenScheduleTasks={onOpenScheduleTasks}
          onOpenLotCode={onOpenLotCode}
          externalInput={inputDraft}
          searchFocus={searchFocus}
          onSearchFocusChange={onSearchFocusChange}
        />
      </div>
    </div>
  );
};

export default CognitiveStream;
