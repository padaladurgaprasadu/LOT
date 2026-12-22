"use client";

import React from "react";

export type LotActivityPhase = "thinking" | "searching" | "loading";

export function detectActivityPhase(statusText: string): LotActivityPhase {
  const s = statusText.toLowerCase();
  if (
    s.includes("search") ||
    s.includes("web") ||
    s.includes("fetch") ||
    s.includes("crawl") ||
    s.includes("feed")
  ) {
    return "searching";
  }
  if (
    s.includes("think") ||
    s.includes("decompos") ||
    s.includes("analy") ||
    s.includes("verif") ||
    s.includes("reason")
  ) {
    return "thinking";
  }
  return "loading";
}

interface LotStatusIndicatorProps {
  statusText: string;
  phase?: LotActivityPhase;
}

export function LotStatusIndicator({ statusText, phase }: LotStatusIndicatorProps) {
  const activePhase = phase ?? detectActivityPhase(statusText);

  return (
    <div className="my-1.5" role="status" aria-live="polite">
      <div className="inline-flex max-w-full items-center gap-2 px-3 py-1 rounded-full border border-zinc-800 bg-[#111113] text-xs font-mono text-zinc-400">
        {activePhase === "searching" ? (
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0 text-zinc-200"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        ) : (
          <span className="inline-flex items-center gap-1 shrink-0" aria-hidden="true">
            <span className="w-1 h-1 rounded-full bg-zinc-300" />
            <span className="w-1 h-1 rounded-full bg-zinc-500" />
            <span className="w-1 h-1 rounded-full bg-zinc-300" />
          </span>
        )}
        <span className="whitespace-nowrap truncate">{statusText}</span>
      </div>
    </div>
  );
}

export default LotStatusIndicator;
