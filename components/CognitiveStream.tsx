"use client";

import React, { useRef, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Message, UserProfile, Attachment, IndustryFocus } from "@/lib/types";
import { LotOsMode } from "@/lib/lot-os/types";
import { MessageItem } from "@/components/MessageItem";
import { ThinkingBlock } from "@/components/chat/ThinkingBlock";
import { WelcomeHero } from "@/components/WelcomeHero";
import { ChatInput } from "@/components/ChatInput";
import { LotMeetilyAndVoice } from "@/components/LotMeetilyAndVoice";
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
  Cpu,
  Code2,
  Globe,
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
  onSendMessage: (
    message: string,
    attachment?: Attachment,
    searchFocus?: IndustryFocus,
    options?: {
      forceWebSearch?: boolean;
      deepResearch?: boolean;
      editorialDiagram?: boolean;
      goldfishReview?: boolean;
      reviewTargetContent?: string;
      reviewUserGoal?: string;
    }
  ) => void;
  onStopGeneration?: () => void;
  onEditMessage?: (id: string, text: string) => void;
  onShareMessage?: (msg: Message) => void;
  onFeedback?: (msg: Message, isPositive: boolean, userPrompt?: string) => void;
  onReviewMessage?: (msg: Message, userPrompt?: string) => void;
  queuedMessage?: { content: string } | null;
  onClearQueue?: () => void;
  onOpenActionInCanvas?: (actionPayload: any) => void;
  searchFocus?: IndustryFocus;
  onSearchFocusChange?: (focus: IndustryFocus) => void;
  deepResearch?: boolean;
  onDeepResearchChange?: (enabled: boolean) => void;
  forceWebSearch?: boolean;
  onForceWebSearchChange?: (enabled: boolean) => void;
  editorialDiagram?: boolean;
  onEditorialDiagramChange?: (enabled: boolean) => void;
  onUpgradeDiagramToEditorial?: (mermaidCode: string) => void;
  meetilyTriggerNonce?: number;
  onOpenScheduleTasks?: () => void;
  onOpenLotCode?: () => void;
  onOpenBrowserAgent?: () => void;
  onOpenCinemaStudio?: () => void;
  hfMcpEnabled?: boolean;
  onHfMcpEnabledChange?: (enabled: boolean) => void;
  inputDraft?: string;
  editNonce?: number;
  isEditing?: boolean;
  onCancelEdit?: () => void;
  isCanvasVisible?: boolean;
  onToggleCanvas?: () => void;
}

/**
 * Extracts action payloads or code intent from message text if present.
 */
function extractActionPreview(content: string): {
  type: "food" | "write" | "command" | "pcb" | "app" | "browser";
  title: string;
  summary: string;
  rawPayload?: any;
} | null {
  if (!content) return null;

  // 0. Browser-Use Autonomous Agent block
  if (/browser-use|browser_action|\[BROWSER_SESSION\]|cdp chromium|navigate to/i.test(content)) {
    return {
      type: "browser",
      title: "Browser-Use Autonomous Agent",
      summary: "Chromium CDP agent executing visual DOM actions with 3-Tier HITL gate",
    };
  }

  // 1. Food action (Biryani / Swiggy / Zomato / Food Ordering)
  if (
    /biryani|swiggy|zomato|order food|restaurant/i.test(content) &&
    /mcp|dispatch|deliver|order id|cart|status|food_ordering/i.test(content)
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

  // 5. App Preview block
  if (/function\s+App\s*\(|export\s+default\s+function\s+App/i.test(content)) {
    return {
      type: "app",
      title: "Interactive React App Preview",
      summary: "Sandpack live preview & Android mobile viewport ready",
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
  onFeedback,
  onReviewMessage,
  queuedMessage,
  onClearQueue,
  onOpenActionInCanvas,
  searchFocus = "all",
  onSearchFocusChange,
  deepResearch = false,
  onDeepResearchChange,
  forceWebSearch = false,
  onForceWebSearchChange,
  editorialDiagram = false,
  onEditorialDiagramChange,
  onUpgradeDiagramToEditorial,
  meetilyTriggerNonce = 0,
  onOpenScheduleTasks,
  onOpenLotCode,
  onOpenBrowserAgent,
  onOpenCinemaStudio,
  hfMcpEnabled = false,
  onHfMcpEnabledChange,
  inputDraft = "",
  editNonce = 0,
  isEditing = false,
  onCancelEdit,
  isCanvasVisible = true,
  onToggleCanvas,
}) => {
  const bottomScrollRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const shouldStickToBottomRef = useRef<boolean>(true);
  const prevMsgCountRef = useRef<number>(0);
  const [triggerMeeting, setTriggerMeeting] = useState<number>(0);

  useEffect(() => {
    if (meetilyTriggerNonce > 0) {
      setTriggerMeeting((prev) => prev + 1);
    }
  }, [meetilyTriggerNonce]);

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

  const handleEditMessageInternal = (id: string, text: string) => {
    if (onEditMessage) {
      onEditMessage(id, text);
    }
    setTimeout(() => {
      bottomScrollRef.current?.scrollIntoView({ behavior: "smooth" });
    }, 50);
  };

  const handleSendPrompt = (
    text: string,
    attachment?: Attachment,
    focus?: IndustryFocus,
    options?: {
      forceWebSearch?: boolean;
      deepResearch?: boolean;
      editorialDiagram?: boolean;
      goldfishReview?: boolean;
      reviewTargetContent?: string;
      reviewUserGoal?: string;
    }
  ) => {
    shouldStickToBottomRef.current = true;
    onSendMessage(text, attachment, focus, options);
  };

  // Stick to bottom ONLY while user is pinned at bottom during active streaming or on new user send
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
      {/* Main Cognitive Message Stream */}
      <div
        ref={scrollContainerRef}
        onScroll={handleContainerScroll}
        className="flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar px-3 sm:px-4 pt-4 pb-4 space-y-4"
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
                  onEditMessage={handleEditMessageInternal}
                  onSelectFollowUp={(q) => onSendMessage(q)}
                  onFeedback={onFeedback}
                  onReviewMessage={onReviewMessage}
                  onUpgradeDiagramToEditorial={onUpgradeDiagramToEditorial}
                />
              </div>

              {/* Embedded Action Card Preview if tool/payload detected */}
              {actionPreview && (
                  <div className="w-full max-w-4xl mx-auto my-2">
                    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="p-2 rounded-lg bg-white/[0.04] border border-white/10 text-zinc-300 shrink-0">
                          {actionPreview.type === "food" ? (
                            <UtensilsCrossed className="w-4 h-4 text-zinc-300" />
                          ) : actionPreview.type === "command" ? (
                            <Terminal className="w-4 h-4 text-zinc-300" />
                          ) : actionPreview.type === "pcb" ? (
                            <Cpu className="w-4 h-4 text-zinc-300" />
                          ) : actionPreview.type === "app" ? (
                            <Code2 className="w-4 h-4 text-zinc-300" />
                          ) : actionPreview.type === "browser" ? (
                            <Globe className="w-4 h-4 text-zinc-300" />
                          ) : (
                            <Bot className="w-4 h-4 text-zinc-300" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-zinc-200 truncate">
                              {actionPreview.title}
                            </span>
                            <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-300 border border-white/10 shrink-0">
                              Active Action
                            </span>
                          </div>
                          <p className="text-xs text-zinc-400 truncate max-w-full sm:max-w-md">
                            {actionPreview.summary}
                          </p>
                        </div>
                      </div>

                      {/* Clean action status badge without side canvas trigger */}
                      <span className="text-[11px] text-zinc-400 font-mono shrink-0">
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
      <div
        style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom, 0px))" }}
        className="shrink-0 w-full bg-[#000000] border-t border-zinc-900 pt-2 px-3 sm:px-4"
      >
        {/* Meetily Meeting Intelligence (Rendered only when active recording or doc generated) */}
        <LotMeetilyAndVoice
          triggerMeetingCapture={triggerMeeting}
          onVoicePrompt={(voiceText) => {
            handleSendPrompt(voiceText);
          }}
          onMeetingDocGenerated={(doc) => {
            if (doc && doc.trim()) {
              handleSendPrompt(
                `Summarize key decisions and next owners from these generated meeting minutes:\n\n${doc.slice(0, 6000)}`
              );
            }
          }}
        />

        <ChatInput
          onSendMessage={handleSendPrompt}
          isLoading={isLoading}
          onStopGeneration={onStopGeneration}
          onOpenScheduleTasks={onOpenScheduleTasks}
          onOpenLotCode={onOpenLotCode}
          onOpenBrowserAgent={onOpenBrowserAgent}
          onOpenCinemaStudio={onOpenCinemaStudio}
          hfMcpEnabled={hfMcpEnabled}
          onHfMcpEnabledChange={onHfMcpEnabledChange}
          externalInput={inputDraft}
          editNonce={editNonce}
          isEditing={isEditing}
          onCancelEdit={onCancelEdit}
          searchFocus={searchFocus}
          onSearchFocusChange={onSearchFocusChange}
          deepResearch={deepResearch}
          onDeepResearchChange={onDeepResearchChange}
          forceWebSearch={forceWebSearch}
          onForceWebSearchChange={onForceWebSearchChange}
          editorialDiagram={editorialDiagram}
          onEditorialDiagramChange={onEditorialDiagramChange}
          activeMode={mode}
          onSelectMode={(m) => onSelectMode(m as LotOsMode)}
          onStartMeetily={() => setTriggerMeeting((prev) => prev + 1)}
          queuedMessage={queuedMessage}
          onClearQueue={onClearQueue}
        />
      </div>
    </div>
  );
};

export default CognitiveStream;
