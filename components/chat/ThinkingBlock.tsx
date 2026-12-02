"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

export interface ThinkingBlockProps {
  reasoning: string;
  isStreaming?: boolean;
  isGeneratingAnswer?: boolean;
  durationMs?: number;
  defaultOpen?: boolean;
  className?: string;
}

const PROMPT_LEAK_LINE_RE =
  /\b(?:HERO\s+tag|\[HERO:|FOLLOWUPS|follow-?up\s+questions\s+at\s+the\s+end|no\s+internal\s+thought\s+process|formatting\s+rules|verified\s+url|exact\s+format|system\s+prompt|english\s+only|strict\s+rules)\b/i;

export function sanitizeVisibleReasoning(reasoning?: string | null): string {
  if (!reasoning) return "";
  return reasoning
    .split(/\r?\n/)
    .filter((line) => !PROMPT_LEAK_LINE_RE.test(line))
    .join("\n")
    .trim();
}

export const ThinkingBlock: React.FC<ThinkingBlockProps> = ({
  reasoning,
  isStreaming = false,
  isGeneratingAnswer = false,
  defaultOpen = false,
  className = "",
}) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const cleaned = sanitizeVisibleReasoning(reasoning);

  // Only show inline progress while streaming (`Thinking >` or `Here is your answer >`).
  // Once finished, hide unnecessary post-answer thought clutter cleanly.
  if (!isStreaming && !isGeneratingAnswer) {
    return null;
  }

  const label = isGeneratingAnswer ? "Here is your answer" : "Thinking";

  return (
    <div className={`my-1 text-xs ${className}`}>
      <button
        type="button"
        onClick={() => cleaned && setIsOpen((prev) => !prev)}
        className="inline-flex items-center gap-1 py-0.5 text-zinc-400 hover:text-zinc-200 transition-colors select-none text-left font-medium"
        aria-expanded={cleaned ? isOpen : false}
      >
        <span>{label}</span>
        {isOpen && cleaned ? (
          <ChevronDown className="w-3.5 h-3.5 text-zinc-500" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
        )}
      </button>

      {isOpen && cleaned && (
        <div className="mt-1.5 ml-0.5 pl-3 border-l border-white/10 font-mono text-[11px] leading-relaxed text-zinc-400 max-h-56 overflow-y-auto whitespace-pre-wrap">
          {cleaned}
        </div>
      )}
    </div>
  );
};
