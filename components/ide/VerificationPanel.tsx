"use client";

import React from "react";
import {
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  RotateCw,
  Terminal,
  Zap,
} from "lucide-react";
import type { DiffVerificationSummary } from "@/lib/agent/selfHealingLoop";

export interface VerificationPanelProps {
  verification: DiffVerificationSummary | null;
  stdout?: string;
  stderr?: string;
  fallbackUsed?: boolean;
  isRunning?: boolean;
  autoHealAttempts?: number;
  maxAutoHealAttempts?: number;
  onRunVerification?: () => Promise<void> | void;
  onTriggerAutoHeal?: (errorPrompt: string) => void;
}

interface StageItemProps {
  label: string;
  ok: boolean;
  status: DiffVerificationSummary["status"] | "unverified";
}

const StageBadge: React.FC<StageItemProps> = ({ label, ok, status }) => {
  const isRunning = status === "running";
  const isUnverified = status === "unverified";

  return (
    <div
      className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs ${
        isRunning
          ? "border-zinc-700 bg-zinc-900/90 text-zinc-200"
          : isUnverified
          ? "border-zinc-800/80 bg-[#111114] text-zinc-400"
          : ok
          ? "border-zinc-700 bg-[#141418] text-zinc-100"
          : "border-zinc-700 bg-[#181214] text-zinc-200"
      }`}
    >
      <span className="font-medium">{label}</span>
      {isRunning ? (
        <RotateCw className="w-3.5 h-3.5 animate-spin text-zinc-300" />
      ) : isUnverified ? (
        <span className="text-[10px] text-zinc-500">Pending</span>
      ) : ok ? (
        <CheckCircle2 className="w-3.5 h-3.5 text-zinc-100" />
      ) : (
        <AlertTriangle className="w-3.5 h-3.5 text-zinc-300" />
      )}
    </div>
  );
};

export const VerificationPanel: React.FC<VerificationPanelProps> = ({
  verification,
  stdout = "",
  stderr = "",
  fallbackUsed = false,
  isRunning = false,
  autoHealAttempts = 0,
  maxAutoHealAttempts = 2,
  onRunVerification,
  onTriggerAutoHeal,
}) => {
  const status = isRunning
    ? "running"
    : verification?.status || "unverified";

  const errors = verification?.errors || [];
  const hasFailures =
    status === "failed" || errors.length > 0 || Boolean(stderr.trim());
  const canAutoHeal =
    Boolean(onTriggerAutoHeal) &&
    hasFailures &&
    !isRunning &&
    autoHealAttempts < maxAutoHealAttempts;

  const handleAutoHealClick = () => {
    if (!onTriggerAutoHeal || !canAutoHeal) return;
    const errorLines = [
      ...errors,
      ...(stderr.trim() ? [`Sandbox stderr:\n${stderr.trim()}`] : []),
    ];
    const prompt =
      `[AUTONOMOUS SELF-HEAL]: 3-stage verification reported errors:\n` +
      errorLines.map((e) => `- ${e}`).join("\n") +
      `\nApply a surgical <lotDiff> patch to resolve these issues.`;
    onTriggerAutoHeal(prompt);
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-[#09090b] text-zinc-100 font-mono text-xs">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-[#0c0c0f] border-b border-zinc-800/80 shrink-0">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-zinc-300" />
          <span className="font-semibold text-zinc-200">
            3-Stage Verification
          </span>
          {fallbackUsed && (
            <span
              data-testid="fallback-used-badge"
              className="text-[10px] px-2 py-0.5 rounded-md border border-zinc-700 bg-zinc-900 text-zinc-300 font-medium"
              title="Model pool fell back to degraded sovereign/fallback execution"
            >
              Fallback Degraded
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {onRunVerification && (
            <button
              type="button"
              onClick={() => onRunVerification()}
              disabled={isRunning}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 disabled:opacity-40 transition"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{isRunning ? "Verifying..." : "Run Checks"}</span>
            </button>
          )}

          {onTriggerAutoHeal && hasFailures && (
            <button
              type="button"
              onClick={handleAutoHealClick}
              disabled={!canAutoHeal}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 text-zinc-950 font-semibold hover:bg-white disabled:opacity-40 transition"
              title={
                autoHealAttempts >= maxAutoHealAttempts
                  ? `Auto-heal limit reached (${autoHealAttempts}/${maxAutoHealAttempts})`
                  : "Trigger bounded 1-click Auto-Heal repair"
              }
            >
              <Zap className="w-3.5 h-3.5" />
              <span>
                {autoHealAttempts >= maxAutoHealAttempts
                  ? `Auto-Heal Limit (${autoHealAttempts}/${maxAutoHealAttempts})`
                  : `Auto-Heal (${autoHealAttempts}/${maxAutoHealAttempts})`}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 custom-scrollbar">
        {/* 6-Stage Autonomous Coding Architecture Strip */}
        <div className="rounded-lg border border-zinc-800/80 bg-[#111114] p-3 space-y-2">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500">
            <span>LOT Closed-Loop Coding Architecture</span>
            <span>6 Stages</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5 text-[10px]">
            {[
              "01 Skills + AST",
              "02 Context Compress",
              "03 Plan & Diff",
              "04 Trace Re-Gather",
              "05 Staged Verify",
              "06 Skill Distill",
            ].map((stage, idx) => (
              <div
                key={stage}
                className={`px-2 py-1.5 rounded border text-center truncate ${
                  idx === 4 && status === "passed"
                    ? "border-zinc-600 bg-zinc-800/80 text-zinc-100 font-medium"
                    : "border-zinc-800 bg-[#09090b] text-zinc-400"
                }`}
              >
                {stage}
              </div>
            ))}
          </div>
        </div>

        {/* 3 Stage Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <StageBadge
            label="1. Syntax"
            ok={Boolean(verification?.syntaxOk)}
            status={status}
          />
          <StageBadge
            label="2. Lint & Typecheck"
            ok={Boolean(verification?.lintTypecheckOk)}
            status={status}
          />
          <StageBadge
            label="3. Tests"
            ok={Boolean(verification?.testsOk)}
            status={status}
          />
        </div>

        {/* Summary Metrics */}
        {verification && (
          <div className="flex items-center justify-between px-3 py-2 rounded-lg border border-zinc-800/80 bg-[#111114] text-[11px] text-zinc-400">
            <span>
              Status:{" "}
              <span className="text-zinc-100 font-semibold">
                {verification.status.toUpperCase()}
              </span>
            </span>
            <span>Attempts: {verification.attempts}</span>
          </div>
        )}

        {/* Errors */}
        {errors.length > 0 && (
          <div className="rounded-lg border border-zinc-700 bg-[#161113] p-3 space-y-1.5">
            <div className="flex items-center gap-1.5 text-zinc-200 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5 text-zinc-300" />
              <span>Verification Diagnostics ({errors.length})</span>
            </div>
            <ul className="space-y-1 text-[11px] text-zinc-300 list-disc pl-4">
              {errors.map((err, i) => (
                <li key={i} className="break-words">
                  {err}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Sandbox stdout / stderr */}
        {(stdout || stderr) && (
          <div className="space-y-2.5">
            {stdout && (
              <div className="rounded-lg border border-zinc-800 bg-black p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] uppercase text-zinc-500">
                  <Terminal className="w-3 h-3 text-zinc-400" />
                  <span>Sandbox stdout</span>
                </div>
                <pre className="whitespace-pre-wrap break-words text-[11px] text-zinc-200 max-h-48 overflow-y-auto">
                  {stdout}
                </pre>
              </div>
            )}

            {stderr && (
              <div className="rounded-lg border border-zinc-700 bg-black p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] uppercase text-zinc-400">
                  <Terminal className="w-3 h-3 text-zinc-300" />
                  <span>Sandbox stderr</span>
                </div>
                <pre className="whitespace-pre-wrap break-words text-[11px] text-zinc-300 max-h-48 overflow-y-auto">
                  {stderr}
                </pre>
              </div>
            )}
          </div>
        )}

        {!verification && !stdout && !stderr && (
          <div className="text-zinc-500 text-center py-8">
            Run verification to execute syntax, typecheck, and sandbox checks across workspace files.
          </div>
        )}
      </div>
    </div>
  );
};

export default VerificationPanel;
