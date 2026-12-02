"use client";

import React, { useState, useEffect, useRef } from "react";
import { ChevronDown, ChevronRight, Copy, Check } from "lucide-react";

export interface ThinkingBlockProps {
  reasoning: string;
  isStreaming?: boolean;
  isGeneratingAnswer?: boolean;
  durationMs?: number;
  defaultOpen?: boolean;
  className?: string;
}

export const ThinkingBlock: React.FC<ThinkingBlockProps> = ({
  reasoning,
  isStreaming = false,
  isGeneratingAnswer = false,
  durationMs,
  defaultOpen = false,
  className = "",
}) => {
  // Always stay collapsed by default so raw reasoning monologue never floods the chat
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState(false);
  const [liveElapsedMs, setLiveElapsedMs] = useState(durationMs || 0);
  const startTimeRef = useRef<number>(Date.now());

  useEffect(() => {
    if (isStreaming) {
      startTimeRef.current = Date.now();
      const interval = setInterval(() => {
        setLiveElapsedMs(Date.now() - startTimeRef.current);
      }, 150);
      return () => clearInterval(interval);
    } else if (durationMs !== undefined) {
      setLiveElapsedMs(durationMs);
    }
  }, [isStreaming, durationMs]);

  const trimmed = reasoning ? reasoning.trim() : "";
  if (!trimmed && !isStreaming) {
    return null;
  }

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!trimmed) return;
    navigator.clipboard.writeText(trimmed);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const formattedDuration = `${(Math.max(liveElapsedMs, 100) / 1000).toFixed(1)}s`;
  const label = isStreaming
    ? "Thinking"
    : isGeneratingAnswer
      ? "Here is your answer"
      : `Thought for ${formattedDuration}`;

  return (
    <div className={`my-1 text-xs ${className}`}>
      <div className="inline-flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className="inline-flex items-center gap-1 py-0.5 text-zinc-400 hover:text-zinc-200 transition-colors select-none text-left font-medium"
          aria-expanded={isOpen}
        >
          <span>{label}</span>
          {isOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-zinc-500" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
          )}
        </button>

        {isOpen && trimmed && (
          <button
            type="button"
            onClick={handleCopy}
            title="Copy thinking trace"
            className="p-0.5 text-zinc-500 hover:text-zinc-200 transition-colors"
          >
            {copied ? <Check className="w-3 h-3 text-zinc-200" /> : <Copy className="w-3 h-3" />}
          </button>
        )}
      </div>

      {isOpen && (
        <div className="mt-1.5 ml-0.5 pl-3 border-l border-white/10 font-mono text-[11px] leading-relaxed text-zinc-400 max-h-64 overflow-y-auto whitespace-pre-wrap">
          {trimmed || "Thinking..."}
        </div>
      )}
    </div>
  );
};
