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
      className={`flex items-center justify-between px-3 py-2 rounded-xl border text-xs ${
        isRunning
          ? "border-amber-800/80 bg-amber-950/40 text-amber-300"
          : isUnverified
          ? "border-neutral-800 bg-neutral-900/50 text-neutral-400"
          : ok
          ? "border-emerald-800/80 bg-emerald-950/40 text-emerald-300"
          : "border-red-800/80 bg-red-950/40 text-red-300"
      }`}
    >
      <span className="font-medium">{label}</span>
      {isRunning ? (
        <RotateCw className="w-3.5 h-3.5 animate-spin text-amber-400" />
      ) : isUnverified ? (
        <span className="text-[10px] text-neutral-500">Pending</span>
      ) : ok ? (
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
      ) : (
        <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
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
    <div className="flex-1 flex flex-col overflow-hidden bg-neutral-950 text-neutral-100 font-mono text-xs">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-neutral-900/90 border-b border-neutral-800 shrink-0">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-neutral-300" />
          <span className="font-semibold text-neutral-200">
            3-Stage Verification
          </span>
          {fallbackUsed && (
            <span
              data-testid="fallback-used-badge"
              className="text-[10px] px-2 py-0.5 rounded-full border border-amber-800/80 bg-amber-950/50 text-amber-300 font-medium"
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
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-neutral-700 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 disabled:opacity-40 transition"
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
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white text-black font-semibold hover:bg-neutral-200 disabled:opacity-40 transition"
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
          <div className="flex items-center justify-between px-3 py-2 rounded-xl border border-neutral-800 bg-neutral-900/40 text-[11px] text-neutral-400">
            <span>
              Status:{" "}
              <span
                className={
                  verification.status === "passed"
                    ? "text-emerald-300 font-semibold"
                    : verification.status === "failed"
                    ? "text-red-300 font-semibold"
                    : "text-amber-300 font-semibold"
                }
              >
                {verification.status.toUpperCase()}
              </span>
            </span>
            <span>Attempts: {verification.attempts}</span>
          </div>
        )}

        {/* Errors */}
        {errors.length > 0 && (
          <div className="rounded-xl border border-red-800/80 bg-red-950/30 p-3 space-y-1.5">
            <div className="flex items-center gap-1.5 text-red-300 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Verification Diagnostics ({errors.length})</span>
            </div>
            <ul className="space-y-1 text-[11px] text-red-200 list-disc pl-4">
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
              <div className="rounded-xl border border-neutral-800 bg-black p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] uppercase text-neutral-500">
                  <Terminal className="w-3 h-3 text-emerald-400" />
                  <span>Sandbox stdout</span>
                </div>
                <pre className="whitespace-pre-wrap break-words text-[11px] text-emerald-300 max-h-48 overflow-y-auto">
                  {stdout}
                </pre>
              </div>
            )}

            {stderr && (
              <div className="rounded-xl border border-red-800/70 bg-black p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] uppercase text-red-400">
                  <Terminal className="w-3 h-3 text-red-400" />
                  <span>Sandbox stderr</span>
                </div>
                <pre className="whitespace-pre-wrap break-words text-[11px] text-red-300 max-h-48 overflow-y-auto">
                  {stderr}
                </pre>
              </div>
            )}
          </div>
        )}

        {!verification && !stdout && !stderr && (
          <div className="text-neutral-500 text-center py-8">
            Run verification to execute syntax, typecheck, and sandbox checks across workspace files.
          </div>
        )}
      </div>
    </div>
  );
};

export default VerificationPanel;
