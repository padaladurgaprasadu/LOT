// components/LotAgentIDE.tsx
"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { AgentFile, AgentStep } from "@/lib/lotSuperAgent";
import type { DiffVerificationSummary } from "@/lib/agent/selfHealingLoop";
import type { CodingStreamEvent } from "@/lib/agent/codingStreamProtocol";
import { assemblePreviewBundle } from "@/lib/ide/previewBundler";
import { AgentTimeline } from "./ide/AgentTimeline";
import { VerificationPanel } from "./ide/VerificationPanel";
import {
  Play,
  Code2,
  GitCompare,
  X,
  AlertTriangle,
  Terminal,
  Trash2,
  Check,
  CheckCheck,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  CheckCircle2,
  Activity,
  ShieldAlert,
  Sparkles,
} from "lucide-react";

function GitBranchGlyph() {
  return (
    <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  );
}
import { GitHubWorkspaceBar } from "./GitHubWorkspaceBar";

export interface VerificationReport {
  status: "idle" | "running" | "passed" | "failed";
  totalChecks: number;
  passedChecks: number;
  syntaxErrors: Array<{ file: string; line?: number; message: string }>;
  runtimeErrors: string[];
  timestamp: number;
}

export interface LotAgentIDEProps {
  files: Record<string, AgentFile>;
  diffs?: any[]; // IdeFileDiffRecord[] or FileDiffRecord[]
  planSteps: AgentStep[];
  isStreaming: boolean;
  canRollback?: boolean;
  verificationReport?: VerificationReport | null;
  timeline?: CodingStreamEvent[];
  pendingHitl?: Extract<CodingStreamEvent, { type: "hitl_request" }> | null;
  transactionId?: string;
  verificationSummary?: DiffVerificationSummary | null;
  verificationStdout?: string;
  verificationStderr?: string;
  fallbackUsed?: boolean;
  autoHealAttempts?: number;
  maxAutoHealAttempts?: number;
  onHitlResolved?: (
    requestId: string,
    decision: "approve" | "reject",
    payload?: Record<string, unknown>
  ) => void;
  onUpdateFile?: (path: string, content: string) => void;
  onAcceptHunk?: (filePath: string, hunkId: string) => void;
  onRejectHunk?: (filePath: string, hunkId: string) => void;
  onAcceptAllDiffs?: () => void;
  onRejectAllDiffs?: () => void;
  onRollback?: (path?: string) => void;
  onRunVerification?: () => Promise<void> | void;
  onTriggerAutoHeal?: (errorPrompt: string) => void;
  onClose?: () => void;
}

export interface NormalizedDiffHunk {
  id: string;
  filePath: string;
  hunkIndex: number;
  removedLines: string[];
  addedLines: string[];
  status: "pending" | "accepted" | "rejected";
}

export function LotAgentIDE({
  files,
  diffs = [],
  planSteps,
  isStreaming,
  canRollback = false,
  verificationReport = null,
  timeline = [],
  pendingHitl = null,
  transactionId,
  verificationSummary = null,
  verificationStdout = "",
  verificationStderr = "",
  fallbackUsed = false,
  autoHealAttempts = 0,
  maxAutoHealAttempts = 2,
  onHitlResolved,
  onUpdateFile,
  onAcceptHunk,
  onRejectHunk,
  onAcceptAllDiffs,
  onRejectAllDiffs,
  onRollback,
  onRunVerification,
  onTriggerAutoHeal,
  onClose,
}: LotAgentIDEProps) {
  const filePaths = Object.keys(files || {});
  const [activeFile, setActiveFile] = useState<string>(
    filePaths[0] || "index.html"
  );
  const [viewMode, setViewMode] = useState<
    "preview" | "code" | "diff" | "timeline" | "verify"
  >("preview");
  const [previewTarget, setPreviewTarget] = useState<"web" | "android">("web");
  const [consoleLogs, setConsoleLogs] = useState<string[]>([]);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [autoHealEnabled, setAutoHealEnabled] = useState<boolean>(true);
  const [showGitHubDrawer, setShowGitHubDrawer] = useState<boolean>(false);
  const autoHealCountRef = useRef<number>(0);

  // Local fallback hunk tracker used only when parent doesn't supply hunk status
  const [localHunkStates, setLocalHunkStates] = useState<
    Record<string, "pending" | "accepted" | "rejected">
  >({});

  useEffect(() => {
    if (filePaths.length > 0 && (!activeFile || !files[activeFile])) {
      setActiveFile(filePaths[0]);
    }
  }, [filePaths, activeFile, files]);

  // Reset runtime error when files change
  useEffect(() => {
    setRuntimeError(null);
  }, [files]);

  // Auto-surface timeline when an inline HITL approval card arrives
  useEffect(() => {
    if (pendingHitl) {
      setViewMode("timeline");
    }
  }, [pendingHitl]);

  // Listen to sandbox console.log and runtime exceptions
  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      if (e.data?.type === "LOT_RUNTIME_ERROR") {
        const errText = String(e.data.message || "Unknown runtime error");
        setRuntimeError(errText);

        // Bounded autonomous self-healing loop (max 2 attempts)
        if (
          autoHealEnabled &&
          !isStreaming &&
          autoHealCountRef.current < maxAutoHealAttempts &&
          autoHealAttempts < maxAutoHealAttempts
        ) {
          autoHealCountRef.current += 1;
          onTriggerAutoHeal?.(
            `[AUTONOMOUS SELF-HEAL]: The sandbox threw this runtime error:\n"${errText}"\nApply a surgical <lotDiff> patch to fix it immediately.`
          );
        }
      } else if (e.data?.type === "LOT_CONSOLE_LOG") {
        setConsoleLogs((prev) => [...prev.slice(-30), String(e.data.message)]);
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [
    autoHealEnabled,
    isStreaming,
    autoHealAttempts,
    maxAutoHealAttempts,
    onTriggerAutoHeal,
  ]);

  // Assemble multi-file HTML / CSS / JS / TSX sandbox preview document
  const previewBundle = useMemo(() => {
    return assemblePreviewBundle(files, { target: previewTarget });
  }, [files, previewTarget]);

  const sandboxHtml = previewBundle.srcDoc;

  // Normalize diffs into structured hunks for interactive review
  const normalizedHunks = useMemo<NormalizedDiffHunk[]>(() => {
    if (!diffs || !Array.isArray(diffs)) return [];
    const list: NormalizedDiffHunk[] = [];

    diffs.forEach((d: any, fileIdx: number) => {
      if (!d) return;
      const path = d.path || d.filePath || `file-${fileIdx}`;

      if (d.hunks && Array.isArray(d.hunks) && d.hunks.length > 0) {
        d.hunks.forEach((h: any, hIdx: number) => {
          const hunkId = h.id || `hunk-${path}-${hIdx}`;
          const removed =
            h.oldLines || (h.searchBlock ? h.searchBlock.split(/\r?\n/) : []);
          const added =
            h.newLines || (h.replaceBlock ? h.replaceBlock.split(/\r?\n/) : []);
          list.push({
            id: hunkId,
            filePath: h.filePath || path,
            hunkIndex: h.hunkIndex ?? hIdx,
            removedLines: Array.isArray(removed) ? removed : [],
            addedLines: Array.isArray(added) ? added : [],
            status: h.status === "streaming" ? "pending" : h.status || "pending",
          });
        });
      } else if (d.searchBlock !== undefined || d.replaceBlock !== undefined) {
        const hunkId = d.id || `hunk-${path}-${fileIdx}`;
        const removed =
          d.oldLines || (d.searchBlock ? d.searchBlock.split(/\r?\n/) : []);
        const added =
          d.newLines || (d.replaceBlock ? d.replaceBlock.split(/\r?\n/) : []);
        list.push({
          id: hunkId,
          filePath: path,
          hunkIndex: d.hunkIndex ?? fileIdx,
          removedLines: Array.isArray(removed) ? removed : [],
          addedLines: Array.isArray(added) ? added : [],
          status: d.status === "streaming" ? "pending" : d.status || "pending",
        });
      } else {
        const removed = Array.isArray(d.removedLines) ? d.removedLines : [];
        const added = Array.isArray(d.addedLines) ? d.addedLines : [];
        if (removed.length > 0 || added.length > 0) {
          list.push({
            id: `hunk-${path}-${fileIdx}`,
            filePath: path,
            hunkIndex: fileIdx,
            removedLines: removed,
            addedLines: added,
            status: "pending",
          });
        }
      }
    });

    return list;
  }, [diffs]);

  // Derive effective 3-stage verification summary from either new prop or legacy report
  const effectiveVerification = useMemo<DiffVerificationSummary | null>(() => {
    if (verificationSummary) return verificationSummary;
    if (!verificationReport || verificationReport.status === "idle") return null;
    const hasErr = verificationReport.syntaxErrors.length > 0;
    return {
      status:
        verificationReport.status === "running"
          ? "running"
          : verificationReport.status === "passed"
          ? "passed"
          : "failed",
      syntaxOk: verificationReport.status === "passed" || !hasErr,
      lintTypecheckOk: verificationReport.status === "passed",
      testsOk:
        verificationReport.status === "passed" &&
        verificationReport.runtimeErrors.length === 0,
      attempts: 1,
      errors: [
        ...verificationReport.syntaxErrors.map(
          (e) => `${e.file}${e.line ? `:${e.line}` : ""}: ${e.message}`
        ),
        ...verificationReport.runtimeErrors,
      ],
    };
  }, [verificationSummary, verificationReport]);

  const handleAcceptHunk = (hunk: NormalizedDiffHunk) => {
    if (!onAcceptHunk) {
      setLocalHunkStates((prev) => ({ ...prev, [hunk.id]: "accepted" }));
    }
    onAcceptHunk?.(hunk.filePath, hunk.id);
  };

  const handleRejectHunk = (hunk: NormalizedDiffHunk) => {
    if (!onRejectHunk) {
      setLocalHunkStates((prev) => ({ ...prev, [hunk.id]: "rejected" }));
    }
    onRejectHunk?.(hunk.filePath, hunk.id);
  };

  const handleAcceptAll = () => {
    if (!onAcceptAllDiffs) {
      const next: Record<string, "accepted"> = {};
      normalizedHunks.forEach((h) => {
        next[h.id] = "accepted";
      });
      setLocalHunkStates(next);
    }
    onAcceptAllDiffs?.();
  };

  const handleRejectAll = () => {
    if (!onRejectAllDiffs) {
      const next: Record<string, "rejected"> = {};
      normalizedHunks.forEach((h) => {
        next[h.id] = "rejected";
      });
      setLocalHunkStates(next);
    }
    onRejectAllDiffs?.();
  };

  const currentFileObj = files[activeFile];
  const timelineCount = timeline.filter(
    (e) =>
      e.type === "thought" ||
      e.type === "tool_call" ||
      e.type === "tool_result" ||
      e.type === "checkpoint" ||
      e.type === "error"
  ).length;

  return (
    <div className="fixed inset-0 z-40 lg:static lg:inset-auto w-full lg:w-[50%] xl:w-[52%] h-full pt-[56px] lg:pt-[60px] border-l border-zinc-800/80 bg-[#09090b] flex flex-col text-zinc-100 select-none overflow-hidden shrink-0">
      {/* Top Bar: Clean Single-Strip Command Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-zinc-800/80 bg-[#09090b]">
        <div className="flex flex-wrap items-center gap-0.5 bg-[#111114] p-0.5 rounded-lg border border-zinc-800/80">
          <button
            type="button"
            onClick={() => setViewMode("code")}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition ${
              viewMode === "code"
                ? "bg-zinc-800 text-zinc-50"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Code</span>
            <span className="text-[10px] font-mono text-zinc-500 tabular-nums">{filePaths.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode("preview")}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition ${
              viewMode === "preview"
                ? "bg-zinc-100 text-zinc-950 font-semibold"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            <Play className="w-3 h-3 fill-current" />
            <span>Preview</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode("diff")}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition ${
              viewMode === "diff"
                ? "bg-zinc-800 text-zinc-50"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            <GitCompare className="w-3.5 h-3.5" />
            <span>Diffs</span>
            {normalizedHunks.length > 0 && (
              <span className="text-[10px] font-mono text-zinc-400 tabular-nums">{normalizedHunks.length}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setViewMode("timeline")}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition ${
              viewMode === "timeline"
                ? "bg-zinc-800 text-zinc-50"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Trace{timelineCount > 0 ? ` (${timelineCount})` : ""}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode("verify")}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition ${
              viewMode === "verify"
                ? "bg-zinc-800 text-zinc-50"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Verify</span>
          </button>
        </div>

        {/* Monochrome Status & Compact Action Cluster */}
        <div className="flex flex-wrap items-center gap-1.5">
          {fallbackUsed && (
            <span
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-mono border border-zinc-800 bg-[#111114] text-zinc-400"
              title="Fallback execution path used during model degradation"
            >
              Fallback
            </span>
          )}

          {pendingHitl && viewMode !== "timeline" && (
            <button
              type="button"
              onClick={() => setViewMode("timeline")}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800 transition"
            >
              <ShieldAlert className="w-3 h-3" />
              <span>Approve</span>
            </button>
          )}

          {verificationReport?.status === "running" ? (
            <span
              className="flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-mono border border-zinc-800 bg-[#111114] text-zinc-300"
              title="Automated verification is checking syntax and runtime health"
            >
              <RotateCw className="w-3 h-3 animate-spin text-zinc-300" />
              <span>Verifying</span>
            </span>
          ) : !pendingHitl && verificationReport?.status === "passed" ? (
            <span
              className="flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-mono border border-zinc-800 bg-[#111114] text-zinc-200"
              title={`Verification passed (${verificationReport.passedChecks}/${verificationReport.totalChecks} checks, 0 errors)`}
            >
              <CheckCircle2 className="w-3 h-3 text-zinc-100" />
              <span>Verified</span>
            </span>
          ) : verificationReport?.status === "failed" ? (
            <span
              className="flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-mono border border-zinc-700 bg-[#181214] text-zinc-200"
              title={`Verification found ${verificationReport.syntaxErrors.length} issues`}
            >
              <AlertTriangle className="w-3 h-3 text-zinc-300" />
              <span>Failed ({verificationReport.syntaxErrors.length})</span>
            </span>
          ) : runtimeError ? (
            <span
              className="flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-mono border border-zinc-700 bg-[#181214] text-zinc-200"
              title="Sandbox threw runtime error"
            >
              <AlertTriangle className="w-3 h-3 text-zinc-300" />
              <span>Runtime Error</span>
            </span>
          ) : null}

          {onRunVerification && (
            <button
              type="button"
              onClick={() => {
                setViewMode("verify");
                onRunVerification();
              }}
              disabled={verificationReport?.status === "running"}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium border border-zinc-800 bg-[#111114] text-zinc-200 hover:bg-zinc-800 hover:text-white disabled:opacity-40 transition"
              title="Run automated syntax, typecheck, and sandbox verification"
            >
              <ShieldCheck className="w-3 h-3" />
              <span>Verify</span>
            </button>
          )}

          {onRollback && (
            <button
              type="button"
              onClick={() => onRollback()}
              disabled={!canRollback}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border border-zinc-800 bg-[#111114] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-35 transition"
              title="1-Click Rollback: revert all workspace changes made in the last turn"
            >
              <RotateCcw className="w-3 h-3" />
              <span className="hidden xl:inline">Revert</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setAutoHealEnabled(!autoHealEnabled)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition ${
              autoHealEnabled
                ? "border-zinc-700 bg-zinc-900 text-zinc-200"
                : "border-zinc-800/80 bg-[#09090b] text-zinc-500"
            }`}
            title="Auto-detect runtime exceptions and synthesize surgical fix patches"
          >
            <Sparkles className="w-3 h-3" />
            <span className="hidden xl:inline">Heal {autoHealEnabled ? "ON" : "OFF"}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowGitHubDrawer((prev) => !prev)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition ${
              showGitHubDrawer
                ? "border-zinc-600 bg-zinc-800 text-zinc-100"
                : "border-zinc-800 bg-[#111114] text-zinc-400 hover:text-zinc-100"
            }`}
            title="Import GitHub Repo, Configure Token, or Export ZIP"
          >
            <GitBranchGlyph />
            <span className="hidden xl:inline">GitHub</span>
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition"
              title="Close Workspace"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Collapsible GitHub Repo Importer, Push & ZIP Exporter Drawer */}
      {showGitHubDrawer && (
        <GitHubWorkspaceBar
          files={files}
          activeFilePath={activeFile}
          onRepoImported={(importedFiles, autoPrompt) => {
            Object.entries(importedFiles).forEach(([path, fileObj]) => {
              onUpdateFile?.(path, fileObj.content);
            });
            onTriggerAutoHeal?.(autoPrompt);
          }}
        />
      )}

      {/* Live Execution Plan Bar */}
      {planSteps.length > 0 && (
        <div className="px-3 py-1.5 bg-[#0c0c0f] border-b border-zinc-800/80 flex flex-wrap gap-2.5 shrink-0">
          {planSteps.map((step) => (
            <div
              key={step.id}
              className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-300"
            >
              <span
                className={
                  step.status === "done"
                    ? "text-zinc-100"
                    : step.status === "error"
                    ? "text-zinc-400"
                    : "text-zinc-400 animate-spin"
                }
              >
                {step.status === "done"
                  ? "✓"
                  : step.status === "error"
                  ? "✗"
                  : "⟳"}
              </span>
              <span>{step.label}</span>
            </div>
          ))}
        </div>
      )}

      {/* Verification Syntax Error Banner */}
      {verificationReport?.status === "failed" &&
        verificationReport.syntaxErrors.length > 0 && (
          <div className="flex items-center justify-between px-3 py-2 bg-[#161113] border-b border-zinc-800 text-xs text-zinc-200 shrink-0">
            <div className="flex items-center gap-2 truncate">
              <AlertTriangle className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
              <span className="truncate font-mono text-[11px]">
                Verification errors ({verificationReport.syntaxErrors.length}):{" "}
                {verificationReport.syntaxErrors
                  .slice(0, 2)
                  .map((e) => `${e.file}${e.line ? `:${e.line}` : ""}${e.message ? ` — ${e.message.slice(0, 60)}` : ""}`)
                  .join("; ")}
                {verificationReport.syntaxErrors.length > 2
                  ? ` (+${verificationReport.syntaxErrors.length - 2} more)`
                  : ""}
              </span>
            </div>
            <button
              type="button"
              disabled={autoHealAttempts >= maxAutoHealAttempts}
              onClick={() => {
                const prompt =
                  `[AUTONOMOUS SELF-HEAL]: Automated verification detected errors:\n` +
                  verificationReport.syntaxErrors
                    .map(
                      (e) =>
                        `- ${e.file}${e.line ? `:${e.line}` : ""}: ${e.message}`
                    )
                    .join("\n") +
                  `\nApply a surgical <lotDiff> patch to fix these errors immediately.`;
                onTriggerAutoHeal?.(prompt);
              }}
              className="ml-3 px-2.5 py-1 rounded-md bg-zinc-100 text-zinc-950 font-medium shrink-0 hover:bg-white disabled:opacity-40 transition"
            >
              Auto-Heal
            </button>
          </div>
        )}

      {/* Runtime Error Alert Banner */}
      {runtimeError && (
        <div className="flex items-center justify-between px-3 py-2 bg-[#161113] border-b border-zinc-800 text-xs text-zinc-200 shrink-0">
          <div className="flex items-center gap-2 truncate">
            <AlertTriangle className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
            <span className="truncate font-mono text-[11px]">{runtimeError}</span>
          </div>
          <button
            type="button"
            disabled={autoHealAttempts >= maxAutoHealAttempts}
            onClick={() =>
              onTriggerAutoHeal?.(
                `Fix this error in ${activeFile} using <lotDiff>:\n${runtimeError}`
              )
            }
            className="ml-3 px-2.5 py-1 rounded-md bg-zinc-100 text-zinc-950 font-medium shrink-0 hover:bg-white disabled:opacity-40 transition"
          >
            Patch Now
          </button>
        </div>
      )}

      {/* Main Workspace Area */}
      <div className="flex-1 flex overflow-hidden min-h-0">
        {/* File Tree Sidebar (Shown in Code mode) */}
        {viewMode === "code" && (
          <div className="w-44 border-r border-neutral-800 bg-black/50 p-2 overflow-y-auto shrink-0">
            <div className="text-[10px] uppercase font-mono text-neutral-500 px-2 py-1 mb-1">
              Files ({filePaths.length})
            </div>
            {filePaths.map((path) => (
              <button
                key={path}
                type="button"
                onClick={() => setActiveFile(path)}
                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs truncate mb-1 transition ${
                  activeFile === path
                    ? "bg-neutral-800 text-white font-medium"
                    : "text-neutral-400 hover:bg-neutral-900"
                }`}
              >
                {path}
              </button>
            ))}
          </div>
        )}

        {/* Active Viewport */}
        <div className="flex-1 flex flex-col overflow-hidden min-h-0">
          {viewMode === "timeline" ? (
            <AgentTimeline
              planSteps={planSteps}
              timeline={timeline}
              pendingHitl={pendingHitl}
              transactionId={transactionId}
              isStreaming={isStreaming}
              onHitlResolved={onHitlResolved}
            />
          ) : viewMode === "verify" ? (
            <VerificationPanel
              verification={effectiveVerification}
              stdout={verificationStdout}
              stderr={verificationStderr}
              fallbackUsed={fallbackUsed}
              isRunning={verificationReport?.status === "running"}
              autoHealAttempts={autoHealAttempts}
              maxAutoHealAttempts={maxAutoHealAttempts}
              onRunVerification={onRunVerification}
              onTriggerAutoHeal={onTriggerAutoHeal}
            />
          ) : viewMode === "preview" && sandboxHtml ? (
            <div className="flex-1 flex flex-col min-h-0 bg-[#09090b]">
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-zinc-800/80 bg-[#0c0c0f] text-[11px] font-mono text-zinc-400 shrink-0">
                <div className="flex items-center gap-2 truncate">
                  <span className="h-1.5 w-1.5 rounded-full bg-zinc-300 shrink-0" />
                  <span className="text-zinc-300">Runtime Viewport</span>
                  {previewBundle.mode !== "empty" && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800">
                      {previewBundle.mode === "react-tsx" ? "TSX" : "HTML"} · {previewBundle.includedFiles.length} file(s)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0 bg-[#09090b] p-0.5 rounded-md border border-zinc-800/80">
                  <button
                    type="button"
                    onClick={() => setPreviewTarget("web")}
                    className={`px-2 py-0.5 rounded text-[11px] transition ${
                      previewTarget === "web"
                        ? "bg-zinc-800 text-zinc-100 font-medium"
                        : "text-zinc-500 hover:text-zinc-200"
                    }`}
                  >
                    Web
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTarget("android")}
                    className={`px-2 py-0.5 rounded text-[11px] transition ${
                      previewTarget === "android"
                        ? "bg-zinc-800 text-zinc-100 font-medium"
                        : "text-zinc-500 hover:text-zinc-200"
                    }`}
                  >
                    Mobile
                  </button>
                </div>
              </div>
              <div
                className={`flex-1 min-h-0 flex ${
                  previewTarget === "android"
                    ? "items-center justify-center p-4 bg-[#050507]"
                    : ""
                }`}
              >
                <iframe
                  title="LOT 0ms Sandbox"
                  srcDoc={sandboxHtml}
                  sandbox="allow-scripts allow-forms allow-modals"
                  className={
                    previewTarget === "android"
                      ? `w-[360px] max-w-full h-[640px] max-h-full rounded-[24px] border border-zinc-800 ${
                          previewBundle.mode === "html" ? "bg-white" : "bg-[#09090b]"
                        }`
                      : `flex-1 w-full h-full border-0 ${
                          previewBundle.mode === "html" ? "bg-white" : "bg-[#09090b]"
                        }`
                  }
                />
              </div>
            </div>
          ) : filePaths.length === 0 && viewMode === "code" ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-zinc-400 bg-[#09090b]">
              <Code2 className="w-8 h-8 text-zinc-500 mb-3" />
              <p className="text-sm font-medium text-zinc-100 mb-1">
                LOT Workspace Ready
              </p>
              <p className="text-xs text-zinc-500 max-w-sm mb-5">
                Start with a runnable template, run a /code prompt in chat, or import a repository from the GitHub drawer.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onUpdateFile && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateFile(
                          "App.tsx",
                          `import React, { useState } from "react";\n\nexport default function App() {\n  const [count, setCount] = useState(0);\n  return (\n    <div style={{ fontFamily: "system-ui, sans-serif", padding: 28, background: "#09090b", color: "#fafafa", minHeight: "100vh" }}>\n      <h1 style={{ fontSize: 18, marginBottom: 8 }}>Interactive React Starter</h1>\n      <p style={{ fontSize: 13, color: "#a1a1aa", marginBottom: 16 }}>Count: {count}</p>\n      <button onClick={() => setCount(c => c + 1)} style={{ padding: "8px 14px", borderRadius: 6, border: "none", background: "#fafafa", color: "#09090b", fontWeight: 600, cursor: "pointer" }}>Increment</button>\n    </div>\n  );\n}\n`
                        );
                        setActiveFile("App.tsx");
                      }}
                      className="px-3 py-1.5 rounded-md border border-zinc-800 bg-[#111114] text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition"
                    >
                      New React Starter
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateFile(
                          "index.html",
                          `<!DOCTYPE html>\n<html><body style="font-family:system-ui,sans-serif;background:#09090b;color:#fafafa;padding:28px;"><h2>HTML Starter</h2><p style="color:#a1a1aa;">Ready for instant live preview.</p></body></html>`
                        );
                        setActiveFile("index.html");
                      }}
                      className="px-3 py-1.5 rounded-md border border-zinc-800 bg-[#111114] text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition"
                    >
                      New HTML File
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : viewMode === "diff" ? (
            <div className="flex-1 flex flex-col overflow-hidden bg-[#09090b] font-mono text-xs">
              {/* Diff Header with Monochrome Accept All and Reject All Controls */}
              <div className="flex items-center justify-between px-4 py-2 bg-[#0c0c0f] border-b border-zinc-800/80 shrink-0">
                <div className="flex items-center gap-2">
                  <GitCompare className="w-4 h-4 text-zinc-300" />
                  <span className="font-semibold text-zinc-200">
                    Surgical Diffs ({normalizedHunks.length} hunk
                    {normalizedHunks.length !== 1 ? "s" : ""})
                  </span>
                </div>

                {normalizedHunks.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAcceptAll}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 font-medium transition active:scale-95"
                      title="Accept all diff hunks across workspace"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      <span>Accept All</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleRejectAll}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-zinc-100 border border-zinc-700 transition active:scale-95"
                      title="Reject all diff hunks across workspace"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reject All</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Hunk Review List */}
              <div className="flex-1 p-4 overflow-y-auto space-y-4 custom-scrollbar">
                {normalizedHunks.length === 0 ? (
                  <div className="text-zinc-500 text-center py-12">
                    No surgical diff hunks applied yet in this turn.
                  </div>
                ) : (
                  normalizedHunks.map((hunk) => {
                    const status = onAcceptHunk
                      ? hunk.status || "pending"
                      : localHunkStates[hunk.id] || hunk.status || "pending";
                    const isAccepted = status === "accepted";
                    const isRejected = status === "rejected";

                    return (
                      <div
                        key={hunk.id}
                        className={`rounded-lg border overflow-hidden transition-all ${
                          isAccepted
                            ? "border-zinc-600 bg-[#111114]"
                            : isRejected
                            ? "border-zinc-800 bg-[#0c0c0f] opacity-60"
                            : "border-zinc-800 bg-[#111114]"
                        }`}
                      >
                        {/* Hunk Header */}
                        <div className="flex items-center justify-between px-3 py-2 bg-[#111114] border-b border-zinc-800 text-zinc-300">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-semibold text-zinc-100 truncate">
                              {hunk.filePath}
                            </span>
                            <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800">
                              Hunk #{hunk.hunkIndex + 1}
                            </span>
                            {isAccepted ? (
                              <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-800 text-zinc-100 border border-zinc-700 font-medium">
                                Accepted
                              </span>
                            ) : isRejected ? (
                              <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-900 text-zinc-500 border border-zinc-800 font-medium">
                                Rejected
                              </span>
                            ) : (
                              <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-900 text-zinc-300 border border-zinc-800 font-medium">
                                Pending Review
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleAcceptHunk(hunk)}
                              disabled={isAccepted}
                              className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                                isAccepted
                                  ? "bg-zinc-800 text-zinc-300 border border-zinc-700"
                                  : "bg-zinc-100 hover:bg-white text-zinc-950"
                              }`}
                              title="Accept this hunk"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{isAccepted ? "Accepted" : "Accept"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRejectHunk(hunk)}
                              disabled={isRejected}
                              className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                                isRejected
                                  ? "bg-zinc-900 text-zinc-500 border border-zinc-800"
                                  : "bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-zinc-100 border border-zinc-700"
                              }`}
                              title="Reject this hunk"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>{isRejected ? "Rejected" : "Reject"}</span>
                            </button>
                          </div>
                        </div>

                        {/* Surgical Hunk Body (Restrained Monochrome Diff Contrast) */}
                        <div className="p-2 bg-black font-mono text-[11px] space-y-0.5 overflow-x-auto divide-y divide-zinc-900/40">
                          {hunk.removedLines.map((line, rIdx) => (
                            <div
                              key={`r-${rIdx}`}
                              className="flex items-stretch px-2 py-0.5 leading-relaxed bg-zinc-950 text-zinc-500 border-l-2 border-zinc-600 line-through"
                            >
                              <div className="w-8 text-right pr-2 text-zinc-600 select-none text-[10px] shrink-0 font-sans">
                                {rIdx + 1}
                              </div>
                              <div className="w-4 text-center select-none shrink-0 font-bold text-zinc-500">
                                -
                              </div>
                              <pre className="whitespace-pre overflow-x-auto flex-1 font-mono text-[11px] text-zinc-500">
                                {line || " "}
                              </pre>
                            </div>
                          ))}

                          {hunk.addedLines.map((line, aIdx) => (
                            <div
                              key={`a-${aIdx}`}
                              className="flex items-stretch px-2 py-0.5 leading-relaxed bg-zinc-900/70 text-zinc-100 border-l-2 border-zinc-200"
                            >
                              <div className="w-8 text-right pr-2 text-zinc-600 select-none text-[10px] shrink-0 font-sans">
                                {aIdx + 1}
                              </div>
                              <div className="w-4 text-center select-none shrink-0 font-bold text-zinc-200">
                                +
                              </div>
                              <pre className="whitespace-pre overflow-x-auto flex-1 font-mono text-[11px] text-zinc-100">
                                {line || " "}
                              </pre>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col overflow-hidden min-h-0">
              {/* Code View Header with 1-Click Rollback File Button */}
              <div className="flex items-center justify-between px-3 py-1.5 bg-[#0c0c0f] border-b border-zinc-800/80 text-xs text-zinc-400 shrink-0">
                <span className="truncate">
                  Editing:{" "}
                  <span className="font-mono text-zinc-100 font-medium">
                    {activeFile}
                  </span>
                </span>
                {onRollback && (
                  <button
                    type="button"
                    onClick={() => onRollback(activeFile)}
                    disabled={!canRollback}
                    className="flex items-center gap-1 px-2 py-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-35 transition"
                    title={`1-Click Rollback: restore previous version of ${activeFile}`}
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Rollback File</span>
                  </button>
                )}
              </div>

              <textarea
                value={currentFileObj?.content || ""}
                onChange={(e) => onUpdateFile?.(activeFile, e.target.value)}
                spellCheck={false}
                className="flex-1 w-full bg-[#09090b] p-4 font-mono text-xs leading-relaxed text-zinc-100 outline-none resize-none custom-scrollbar"
              />
            </div>
          )}

          {/* Integrated Console Output Bar */}
          {consoleLogs.length > 0 && (
            <div className="h-28 border-t border-zinc-800/80 bg-black p-2.5 font-mono text-[11px] text-zinc-300 overflow-y-auto shrink-0">
              <div className="flex justify-between text-[10px] uppercase text-zinc-500 mb-1">
                <span className="flex items-center gap-1.5">
                  <Terminal className="w-3 h-3 text-zinc-300" />
                  <span>Sandbox Console</span>
                </span>
                <button
                  type="button"
                  onClick={() => setConsoleLogs([])}
                  className="hover:text-zinc-100 flex items-center gap-1 text-[10px]"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              </div>
              {consoleLogs.map((log, i) => (
                <div key={i} className="text-zinc-200 leading-tight">
                  &gt; {log}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default LotAgentIDE;
