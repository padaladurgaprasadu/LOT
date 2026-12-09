/**
 * Canonical Coding Agent SSE Stream Protocol (Track 1 <-> Track 2 Shared Contract)
 *
 * IMPORTANT: Must remain 100% browser-safe — zero Node built-in imports
 * (`fs`, `path`, `child_process`, `crypto`, etc.) so frontend IDE components
 * and `lib/ide/diffState.ts` can import these types and helpers directly.
 */

import type { DiffVerificationSummary } from "./selfHealingLoop";
import type { LotAgentMode } from "./modes";

export type CodingHunkStatus = "streaming" | "pending" | "accepted" | "rejected";

export interface CodingDiffHunk {
  id: string;
  filePath: string;
  hunkIndex: number;
  searchBlock: string;
  replaceBlock: string;
  oldLines: string[];
  newLines: string[];
  matchedRange?: { startLine: number; endLine: number };
  matchType?: "exact" | "whitespace_invariant" | "levenshtein_fuzzy";
  confidence: number;
  status: CodingHunkStatus;
}

export interface CodingFilePatch {
  filePath: string;
  operation: "create" | "modify" | "delete";
  hunks: CodingDiffHunk[];
  baseContent: string; // pre-patch content for surgical per-hunk re-application
  proposedContent: string; // full content if all hunks accepted
  unifiedDiff: string;
  requiresApproval: boolean;
  applied: boolean;
  snapshotId?: string;
  verification?: DiffVerificationSummary;
}

export interface CodingCheckpointRef {
  transactionId: string;
  snapshotIds: string[];
  label: string;
  createdAt: number;
  files: string[];
}

export interface CodingPlanStep {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "error";
}

// Canonical SSE Event Union (backward-compatible with AgentStepEvent + optional { delta } text mirror)
export type CodingStreamEvent =
  | {
      type: "metadata";
      mode: LotAgentMode;
      provider: string;
      model: string;
      fallbackUsed: boolean;
      timestamp: number;
    }
  | { type: "plan_step"; step: CodingPlanStep; timestamp: number }
  | { type: "thought"; message: string; timestamp: number }
  | {
      type: "tool_call";
      callId: string;
      toolName: string;
      toolArgs?: Record<string, unknown>;
      message: string;
      timestamp: number;
    }
  | {
      type: "tool_result";
      callId: string;
      toolName: string;
      ok: boolean;
      outputSummary: string;
      message: string;
      timestamp: number;
    }
  | {
      type: "diff_hunk";
      patch: CodingFilePatch;
      hunk: CodingDiffHunk;
      message: string;
      timestamp: number;
    }
  | {
      type: "diff_generated";
      message: string;
      diffBlock: {
        filePath: string;
        diff: string;
        newContent?: string;
        requiresApproval: boolean;
        applied: boolean;
        hunks?: CodingDiffHunk[];
        snapshotId?: string;
        verification?: DiffVerificationSummary;
      };
      verification?: DiffVerificationSummary;
      timestamp: number;
    }
  | {
      type: "verification";
      message: string;
      filePath?: string;
      verification: DiffVerificationSummary;
      stdout?: string;
      stderr?: string;
      timestamp: number;
    }
  | { type: "checkpoint"; checkpoint: CodingCheckpointRef; timestamp: number }
  | {
      type: "hitl_request";
      requestId: string;
      toolName: string;
      target: string;
      reason: string;
      policyRule: string;
      timestamp: number;
    }
  | { type: "delta"; delta: string; timestamp: number }
  | { type: "error"; message: string; recoverable?: boolean; timestamp: number }
  | {
      type: "done";
      message: string;
      summary?: string;
      checkpoint?: CodingCheckpointRef;
      timestamp: number;
    };

export const CODING_STREAM_EVENT_TYPES = [
  "metadata",
  "plan_step",
  "thought",
  "tool_call",
  "tool_result",
  "diff_hunk",
  "diff_generated",
  "verification",
  "checkpoint",
  "hitl_request",
  "delta",
  "error",
  "done",
] as const;

export function isCodingStreamEvent(value: unknown): value is CodingStreamEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const t = (value as { type?: unknown }).type;
  return typeof t === "string" && (CODING_STREAM_EVENT_TYPES as readonly string[]).includes(t);
}

/**
 * Browser-safe helper to convert line-based or SEARCH/REPLACE diff text into CodingDiffHunk[]
 * when structured hunks aren't already attached.
 */
export function buildCodingDiffHunks(
  filePath: string,
  baseContent: string,
  proposedContent: string,
  status: CodingHunkStatus = "pending"
): CodingDiffHunk[] {
  const oldLines = baseContent ? baseContent.split(/\r?\n/) : [];
  const newLines = proposedContent ? proposedContent.split(/\r?\n/) : [];
  if (baseContent === proposedContent) {
    return [];
  }
  return [
    {
      id: `hunk-${filePath}-0-${Date.now().toString(36)}`,
      filePath,
      hunkIndex: 0,
      searchBlock: baseContent,
      replaceBlock: proposedContent,
      oldLines,
      newLines,
      matchedRange: {
        startLine: 1,
        endLine: Math.max(1, oldLines.length),
      },
      matchType: "exact",
      confidence: 1.0,
      status,
    },
  ];
}
