/**
 * Bounded LLM-Backed Repair Callback Factory (`repairRunner.ts`)
 *
 * Feeds TypeScript / lint / unit-test error traces back to the coding LLM to produce
 * surgical `SEARCH/REPLACE` repairs for `executeSelfHealingLoop`, strictly bounded to
 * at most 2 LLM repair attempts per loop so repair cycles never spin endlessly.
 */

import { applySearchReplacePatch } from "../diff/diffEngine";
import type { ChatMessage } from "./modelClient";
import type { RepairCallbackContext } from "./selfHealingLoop";

export interface RepairRunnerOptions {
  /** Model completion function (typically `LotCodeEngine`'s `complete` or `completeWithModel`). */
  complete: (messages: ChatMessage[]) => Promise<string>;
  /** Hard-capped at 2 attempts so repair loops never spin endlessly. */
  maxRepairAttempts?: number;
  /** Optional telemetry callback when a repair attempt starts. */
  onRepairAttempt?: (ctx: RepairCallbackContext) => void;
  /** Optional telemetry callback when a repair candidate is accepted or rejected. */
  onRepairResult?: (result: {
    filePath: string;
    attempt: number;
    applied: boolean;
    reason?: string;
  }) => void;
}

const HARD_MAX_REPAIR_ATTEMPTS = 2;

function formatNumberedSource(code: string): string {
  const lines = code.split(/\r?\n/);
  const maxLines = 400;
  const sliced = lines.slice(0, maxLines);
  const numbered = sliced.map((line, idx) => `${idx + 1}: ${line}`).join("\n");
  if (lines.length > maxLines) {
    return `${numbered}\n... (${lines.length - maxLines} more lines omitted)`;
  }
  return numbered;
}

/**
 * Extracts surgical `<<<<<<< SEARCH ... ======= ... >>>>>>> REPLACE` blocks from an LLM reply.
 * Strips surrounding `<lotDiff>` or markdown code fences if present.
 */
export function extractRepairSearchReplace(rawReply: string): string | null {
  if (!rawReply || typeof rawReply !== "string") return null;

  // Reject unrelated action blocks (e.g., <action name="finish"> from mock completions)
  if (/<action\b[^>]*name\s*=\s*["']finish["']/i.test(rawReply) && !/<<<<<<<\s*SEARCH/i.test(rawReply)) {
    return null;
  }

  let cleaned = rawReply.trim();
  const lotDiffMatch = cleaned.match(/<lotDiff\b[^>]*>([\s\S]*?)<\/lotDiff>/i);
  if (lotDiffMatch) {
    cleaned = lotDiffMatch[1].trim();
  }

  // Strip optional markdown fence wrapping
  cleaned = cleaned.replace(/^```[a-z0-9_-]*\s*\r?\n/i, "").replace(/\r?\n```\s*$/i, "").trim();

  const blockRegex =
    /<<<<<<<\s*SEARCH[^\r\n]*\r?\n[\s\S]*?\r?\n=======[^\r\n]*\r?\n[\s\S]*?\r?\n>>>>>>>\s*REPLACE/g;
  const matches = cleaned.match(blockRegex);
  if (matches && matches.length > 0) {
    return matches.join("\n\n");
  }

  // Also support empty search/replace blocks matching diffEngine regex
  if (
    /<<<<<<<\s*SEARCH/i.test(cleaned) &&
    /=======/.test(cleaned) &&
    />>>>>>>\s*REPLACE/i.test(cleaned)
  ) {
    return cleaned;
  }

  return null;
}

/**
 * Builds a bounded LLM-backed `repairCallback` compatible with `executeSelfHealingLoop`.
 */
export function createBoundedRepairCallback(
  options: RepairRunnerOptions
): (ctx: RepairCallbackContext) => Promise<string | null> {
  const maxAttempts = Math.min(
    HARD_MAX_REPAIR_ATTEMPTS,
    Math.max(1, options.maxRepairAttempts ?? HARD_MAX_REPAIR_ATTEMPTS)
  );
  let invocations = 0;

  return async (ctx: RepairCallbackContext): Promise<string | null> => {
    if (invocations >= maxAttempts || ctx.attempt > maxAttempts) {
      return null;
    }
    invocations++;

    options.onRepairAttempt?.(ctx);

    const errorLines = ctx.errors.slice(0, 12).map((err, idx) => `${idx + 1}. ${err}`).join("\n");
    const messages: ChatMessage[] = [
      {
        role: "system",
        content:
          "You are LOT CODE's Surgical Verification Repair Specialist. Respond strictly in English. " +
          "Given a file and verification error traces (syntax, TypeScript/lint, or test failures), " +
          "output ONLY one or more minimal SEARCH/REPLACE blocks in this exact format:\n" +
          "<<<<<<< SEARCH\n" +
          "exact existing lines from the file\n" +
          "=======\n" +
          "fixed replacement lines\n" +
          ">>>>>>> REPLACE\n\n" +
          "Rules:\n" +
          "- Every SEARCH block must match the current file lines accurately.\n" +
          "- Make the smallest surgical change that fixes the reported errors.\n" +
          "- For TypeScript strict errors (TS2339, TS7006, TS2345), add explicit array/generic types (e.g., `readonly T[]` or `number[]`) and return types instead of implicit `{}` or untyped parameters.\n" +
          "- Do not include commentary, placeholders, or TODO comments.",
      },
      {
        role: "user",
        content:
          `FILE: ${ctx.filePath}\n` +
          `FAILED STAGE: ${ctx.failedStage}\n` +
          `REPAIR ATTEMPT: ${ctx.attempt} of ${maxAttempts}\n\n` +
          `ERRORS:\n${errorLines || "Verification check failed."}\n\n` +
          `CURRENT FILE CONTENT (with line numbers for reference only; do NOT include line numbers in SEARCH/REPLACE):\n` +
          `${formatNumberedSource(ctx.code)}`,
      },
    ];

    let reply: string;
    try {
      reply = await options.complete(messages);
    } catch (err: any) {
      options.onRepairResult?.({
        filePath: ctx.filePath,
        attempt: ctx.attempt,
        applied: false,
        reason: err?.message || "Repair model call failed",
      });
      return null;
    }

    const patchText = extractRepairSearchReplace(reply);
    if (!patchText) {
      options.onRepairResult?.({
        filePath: ctx.filePath,
        attempt: ctx.attempt,
        applied: false,
        reason: "Model reply did not contain a valid SEARCH/REPLACE block",
      });
      return null;
    }

    // Dry-run patch validation against ctx.code so broken patches never silently pass through
    const dryRun = applySearchReplacePatch(ctx.code, patchText, ctx.filePath);
    if (!dryRun.success || dryRun.patchedContent === ctx.code) {
      options.onRepairResult?.({
        filePath: ctx.filePath,
        attempt: ctx.attempt,
        applied: false,
        reason:
          dryRun.failedHunks?.[0]?.reason ||
          "SEARCH/REPLACE repair block did not match current file content",
      });
      return null;
    }

    options.onRepairResult?.({
      filePath: ctx.filePath,
      attempt: ctx.attempt,
      applied: true,
    });

    // Return the validated SEARCH/REPLACE block so executeSelfHealingLoop applies it via diffEngine
    return patchText;
  };
}
