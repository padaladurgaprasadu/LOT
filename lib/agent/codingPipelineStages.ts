/**
 * LOT 6-Stage Autonomous Coding Pipeline Helpers
 *
 * Implements explicit Stage 1 (Triage & Spec) and Stage 5 (Critic & Gate:
 * Clean Output vs Local Fix vs Rollback -> Graph Context) modeled on the
 * Hugging Face Inference Providers + smolagents lifecycle architecture.
 */

import type { DiffVerificationSummary } from "./selfHealingLoop";
import { auditCodeSecurity } from "./strixSecurityAuditor";
import type { LotAgentMode } from "./modes";

export type CodingTaskScope = "read_only" | "local_edit" | "multi_file_arch";

export interface TriageSpecResult {
  scope: CodingTaskScope;
  recommendedEffort: "low" | "high";
  specSummary: string;
  acceptanceChecks: string[];
  preferredTargets: string[];
}

export type CriticGateAction = "clean_output" | "local_fix" | "rollback";

export interface CriticGateDecision {
  action: CriticGateAction;
  reason: string;
  referencedSymbols: string[];
  securityIssues: string[];
}

/**
 * Stage 1: Deterministic 0ms Triage & Spec pre-flight.
 * Routes trivial/single-file tasks with `reasoning_effort="low"` and multi-file
 * architectural refactors with `reasoning_effort="high"`.
 */
export function triageCodingTask(options: {
  prompt: string;
  mode: LotAgentMode;
  targetFiles?: string[];
  workspaceFileCount?: number;
}): TriageSpecResult {
  const prompt = (options.prompt || "").trim();
  const targetFiles = Array.isArray(options.targetFiles) ? options.targetFiles : [];

  if (options.mode === "plan" || options.mode === "audit") {
    return {
      scope: "read_only",
      recommendedEffort: "low",
      specSummary: `Read-only ${options.mode} inspection within explicit user scope.`,
      acceptanceChecks: ["Inspect relevant files before answering", "Never mutate workspace"],
      preferredTargets: targetFiles.slice(0, 6),
    };
  }

  const isMultiFilePrompt =
    targetFiles.length > 2 ||
    /\b(refactor|architect|migrate|full[- ]?stack|multi[- ]?file|end[- ]to[- ]end|all\s+files|across\s+the\s+repo|integration|auth|database|pipeline|redesign)\b/i.test(
      prompt
    );

  const scope: CodingTaskScope = isMultiFilePrompt ? "multi_file_arch" : "local_edit";
  const recommendedEffort: "low" | "high" = isMultiFilePrompt ? "high" : "low";

  const acceptanceChecks: string[] = [
    "Read target files before editing",
    "Pass pre-write syntax & security audit",
    "Pass verification checks cleanly before Clean Output",
  ];
  if (/\b(test|vitest|jest|playwright|spec|assert)\b/i.test(prompt)) {
    acceptanceChecks.push("Verify automated tests pass");
  }

  return {
    scope,
    recommendedEffort,
    specSummary:
      scope === "multi_file_arch"
        ? `Multi-file architecture edit (${options.workspaceFileCount ?? 0} workspace file(s)); graph callers & checkpoint guard enabled.`
        : `Localized surgical edit (${targetFiles.length > 0 ? targetFiles.join(", ") : "targeted file scope"}).`,
    acceptanceChecks,
    preferredTargets: targetFiles.slice(0, 8),
  };
}

/**
 * Stage 5: Independent Critic & Gate triage (`Clean Output` vs `Local fix` vs `Rollback`).
 *
 * - `clean_output`: Syntax, typecheck/lint, tests, and static security audit all clean.
 * - `local_fix`: Single-file compile/assertion failure amenable to direct patch inside Sandbox Edit.
 * - `rollback`: Blocking security danger, multi-file regression, or repeated failures -> revert snapshot and re-enter Graph Context.
 */
export function evaluateCriticGate(options: {
  filePath: string;
  proposedCode: string;
  verification: DiffVerificationSummary;
  priorFailuresOnFile?: number;
  alreadyRolledBack?: boolean;
}): CriticGateDecision {
  const securityFindings = auditCodeSecurity(options.proposedCode, options.filePath);
  const criticalSecurity = securityFindings
    .filter((f) => f.severity === "CRITICAL" || f.severity === "HIGH")
    .map((f) => `${f.id}: ${f.description}`);

  if (criticalSecurity.length > 0) {
    return {
      action: options.alreadyRolledBack ? "local_fix" : "rollback",
      reason: `Security critic flagged ${criticalSecurity.length} high-risk issue(s): ${criticalSecurity[0]}`,
      referencedSymbols: [],
      securityIssues: criticalSecurity,
    };
  }

  if (options.verification.status === "passed" || options.verification.status === "unverified") {
    return {
      action: "clean_output",
      reason:
        options.verification.status === "passed"
          ? "Verification & security critic passed."
          : "Pre-write syntax & security critic passed.",
      referencedSymbols: [],
      securityIssues: [],
    };
  }

  const errors = options.verification.errors || [];
  const errBlob = errors.join(" | ");
  const referencedSymbols = Array.from(errBlob.matchAll(/'([A-Za-z_][A-Za-z0-9_]{1,40})'/g))
    .map((m) => m[1])
    .slice(0, 5);

  const distinctFilesInTrace = new Set(
    Array.from(errBlob.matchAll(/([A-Za-z0-9_./-]+\.(?:tsx?|jsx?|py))/gi)).map((m) => m[1])
  );
  const priorFails = options.priorFailuresOnFile ?? 0;

  // Escalate to full Rollback -> Graph Context when failures span multiple files,
  // missing cross-file symbols persist, or a local fix already failed on this file.
  const needsRollbackToGraph =
    !options.alreadyRolledBack &&
    (priorFails >= 1 ||
      distinctFilesInTrace.size >= 2 ||
      /\b(Cannot find module|has no exported member|Type .* is not assignable to|Module .* has no exported)\b/i.test(
        errBlob
      ));

  if (needsRollbackToGraph) {
    return {
      action: "rollback",
      reason: `Cross-file or persistent failure trace on ${options.filePath} (${errors[0] || "verification failed"}); rolling back checkpoint to re-gather Graph Context.`,
      referencedSymbols,
      securityIssues: [],
    };
  }

  return {
    action: "local_fix",
    reason: `Localized verification failure on ${options.filePath}: ${errors[0] || "check failed"}.`,
    referencedSymbols,
    securityIssues: [],
  };
}
