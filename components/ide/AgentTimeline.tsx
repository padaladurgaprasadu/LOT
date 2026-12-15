"use client";

import React, { useState } from "react";
import {
  FileText,
  Search,
  Terminal,
  FilePenLine,
  ShieldAlert,
  Check,
  X,
  RotateCw,
  CheckCircle2,
  AlertTriangle,
  BookmarkCheck,
  Cpu,
} from "lucide-react";
import type { AgentStep } from "@/lib/lotSuperAgent";
import type { CodingStreamEvent } from "@/lib/agent/codingStreamProtocol";
import { getAuthHeaders } from "@/lib/authClient";

export interface AgentTimelineProps {
  planSteps: AgentStep[];
  timeline: CodingStreamEvent[];
  pendingHitl: Extract<CodingStreamEvent, { type: "hitl_request" }> | null;
  transactionId?: string;
  isStreaming?: boolean;
  onHitlResolved?: (
    requestId: string,
    decision: "approve" | "reject",
    payload?: Record<string, unknown>
  ) => void;
}

function getToolIcon(toolName: string) {
  switch (toolName) {
    case "read_file":
      return <FileText className="w-3.5 h-3.5 text-neutral-300 shrink-0" />;
    case "search_code":
      return <Search className="w-3.5 h-3.5 text-neutral-300 shrink-0" />;
    case "run_bash":
      return <Terminal className="w-3.5 h-3.5 text-neutral-300 shrink-0" />;
    case "edit_file":
      return <FilePenLine className="w-3.5 h-3.5 text-neutral-300 shrink-0" />;
    default:
      return <Cpu className="w-3.5 h-3.5 text-neutral-300 shrink-0" />;
  }
}

function formatToolArgs(args?: Record<string, unknown>): string {
  if (!args) return "";
  const entries = Object.entries(args).slice(0, 3);
  if (entries.length === 0) return "";
  return entries
    .map(([k, v]) => {
      const val =
        typeof v === "string"
          ? v.length > 48
            ? `${v.slice(0, 48)}...`
            : v
          : JSON.stringify(v);
      return `${k}=${val}`;
    })
    .join(" · ");
}

export const AgentTimeline: React.FC<AgentTimelineProps> = ({
  planSteps,
  timeline,
  pendingHitl,
  transactionId,
  isStreaming = false,
  onHitlResolved,
}) => {
  const [submittingHitl, setSubmittingHitl] = useState<
    "approve" | "reject" | null
  >(null);
  const [hitlError, setHitlError] = useState<string | null>(null);

  const handleHitlDecision = async (decision: "approve" | "reject") => {
    if (!pendingHitl || submittingHitl) return;
    setSubmittingHitl(decision);
    setHitlError(null);
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch("/api/agent/lot-code/approve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders,
        },
        body: JSON.stringify({
          action: decision,
          decision,
          approved: decision === "approve",
          requestId: pendingHitl.requestId,
          toolName: pendingHitl.toolName,
          target: pendingHitl.target,
          transactionId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          (data && typeof data.error === "string" && data.error) ||
            `Approval request failed (HTTP ${res.status})`
        );
      }
      onHitlResolved?.(pendingHitl.requestId, decision, data);
    } catch (err: any) {
      setHitlError(err?.message || "Failed to submit approval decision");
    } finally {
      setSubmittingHitl(null);
    }
  };

  const visibleEvents = timeline.filter(
    (ev) =>
      ev.type === "thought" ||
      ev.type === "tool_call" ||
      ev.type === "tool_result" ||
      ev.type === "checkpoint" ||
      ev.type === "error"
  );

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-neutral-950 text-neutral-100 font-mono text-xs">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2 bg-neutral-900/90 border-b border-neutral-800 shrink-0">
        <div className="flex items-center gap-2">
          <Terminal className="w-3.5 h-3.5 text-neutral-300" />
          <span className="font-semibold text-neutral-200">
            Execution Timeline
          </span>
          <span className="text-[10px] px-2 py-0.5 rounded-full bg-neutral-800 text-neutral-400 border border-neutral-700">
            {visibleEvents.length} events
          </span>
        </div>
        {isStreaming && (
          <span className="flex items-center gap-1.5 text-[11px] text-amber-300">
            <RotateCw className="w-3 h-3 animate-spin" />
            <span>Active</span>
          </span>
        )}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3 custom-scrollbar">
        {/* Plan Steps */}
        {planSteps.length > 0 && (
          <div className="rounded-xl border border-neutral-800 bg-neutral-900/50 p-3 space-y-2">
            <div className="text-[10px] uppercase tracking-wider text-neutral-500">
              Execution Plan ({planSteps.length})
            </div>
            <div className="space-y-1.5">
              {planSteps.map((step) => (
                <div
                  key={step.id}
                  className="flex items-center gap-2 text-xs text-neutral-200"
                >
                  {step.status === "done" ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : step.status === "error" ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  ) : (
                    <RotateCw className="w-3.5 h-3.5 text-amber-400 animate-spin shrink-0" />
                  )}
                  <span className="leading-snug">{step.label}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Inline Stage-2 HITL Approval Card */}
        {pendingHitl && (
          <div
            data-testid="hitl-approval-card"
            className="rounded-xl border border-amber-800/80 bg-amber-950/30 p-3.5 space-y-2.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-amber-300 font-semibold">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>Stage-2 Approval Required: {pendingHitl.toolName}</span>
              </div>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-neutral-900 border border-amber-800/60 text-amber-300">
                {pendingHitl.policyRule}
              </span>
            </div>

            <div className="space-y-1 text-[11px] text-neutral-300">
              <div>
                <span className="text-neutral-500">Target: </span>
                <span className="text-neutral-100 break-all">
                  {pendingHitl.target}
                </span>
              </div>
              <div>
                <span className="text-neutral-500">Reason: </span>
                <span>{pendingHitl.reason}</span>
              </div>
            </div>

            {hitlError && (
              <div className="text-[11px] text-red-300 bg-red-950/60 border border-red-800 rounded-lg px-2.5 py-1.5">
                {hitlError}
              </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={Boolean(submittingHitl)}
                onClick={() => handleHitlDecision("approve")}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-50 transition"
              >
                <Check className="w-3.5 h-3.5" />
                <span>
                  {submittingHitl === "approve" ? "Approving..." : "Approve Action"}
                </span>
              </button>
              <button
                type="button"
                disabled={Boolean(submittingHitl)}
                onClick={() => handleHitlDecision("reject")}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 hover:bg-red-950/60 text-neutral-300 hover:text-red-200 border border-neutral-700 text-xs font-medium disabled:opacity-50 transition"
              >
                <X className="w-3.5 h-3.5" />
                <span>
                  {submittingHitl === "reject" ? "Rejecting..." : "Reject"}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Tool Calls, Tool Results, Thoughts & Checkpoints */}
        {visibleEvents.length === 0 && planSteps.length === 0 && !pendingHitl ? (
          <div className="text-neutral-500 text-center py-12">
            No tool calls or execution events recorded yet.
          </div>
        ) : (
          <div className="space-y-2">
            {visibleEvents.map((ev, idx) => {
              if (ev.type === "tool_call") {
                const argsText = formatToolArgs(ev.toolArgs);
                return (
                  <div
                    key={`tc-${ev.callId}-${idx}`}
                    className="rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {getToolIcon(ev.toolName)}
                        <span className="font-semibold text-neutral-100">
                          {ev.toolName}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-400 border border-neutral-700">
                          call
                        </span>
                      </div>
                      <span className="text-[10px] text-neutral-500 shrink-0">
                        {new Date(ev.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    {argsText && (
                      <div className="text-[11px] text-neutral-400 truncate">
                        {argsText}
                      </div>
                    )}
                    {ev.message && (
                      <div className="text-[11px] text-neutral-300">
                        {ev.message}
                      </div>
                    )}
                  </div>
                );
              }

              if (ev.type === "tool_result") {
                return (
                  <div
                    key={`tr-${ev.callId}-${idx}`}
                    className={`rounded-xl border px-3 py-2 space-y-1 ${
                      ev.ok
                        ? "border-emerald-800/60 bg-emerald-950/20"
                        : "border-red-800/70 bg-red-950/25"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {getToolIcon(ev.toolName)}
                        <span className="font-semibold text-neutral-100">
                          {ev.toolName}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${
                            ev.ok
                              ? "bg-emerald-950/60 text-emerald-300 border-emerald-800"
                              : "bg-red-950/60 text-red-300 border-red-800"
                          }`}
                        >
                          {ev.ok ? "ok" : "failed"}
                        </span>
                      </div>
                      <span className="text-[10px] text-neutral-500 shrink-0">
                        {new Date(ev.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    {ev.outputSummary && (
                      <pre className="whitespace-pre-wrap break-words text-[11px] text-neutral-300 bg-black/50 rounded-lg p-2 border border-neutral-800/70 max-h-36 overflow-y-auto">
                        {ev.outputSummary}
                      </pre>
                    )}
                  </div>
                );
              }

              if (ev.type === "checkpoint") {
                return (
                  <div
                    key={`cp-${ev.checkpoint.transactionId}-${idx}`}
                    className="rounded-xl border border-neutral-800 bg-neutral-900/40 px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <BookmarkCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="text-neutral-200 truncate">
                        Checkpoint: {ev.checkpoint.label}
                      </span>
                    </div>
                    <span className="text-[10px] text-neutral-500 shrink-0">
                      {ev.checkpoint.files.length} file(s)
                    </span>
                  </div>
                );
              }

              if (ev.type === "error") {
                return (
                  <div
                    key={`err-${idx}`}
                    className="rounded-xl border border-red-800/80 bg-red-950/40 px-3 py-2 text-red-200 flex items-start gap-2"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                    <span className="break-words">{ev.message}</span>
                  </div>
                );
              }

              // thought
              return (
                <div
                  key={`th-${idx}`}
                  className="rounded-lg border border-neutral-800/80 bg-black/50 px-3 py-1.5 text-[11px] text-neutral-400 leading-relaxed"
                >
                  {ev.message}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default AgentTimeline;
