/**
 * System-2 Dual-Process Verify-Refine Reasoning Directives for LOT AI.
 *
 * Mirrors human expert problem solving on complex multi-constraint tasks:
 * 1. Decompose & Draft (explicit constraints, assumptions, candidate solution)
 * 2. Adversarial Critique (check edge cases, security/concurrency bugs, math/code errors)
 * 3. Verified Synthesis (clean authoritative final response)
 */

export interface System2Plan {
  enabled: boolean;
  steps: ["Decomposing problem", "Critiquing edge cases", "Synthesizing verified answer"];
  directive: string;
}

export function buildSystem2VerifyRefineDirective(
  thinkingMode: "thinking" | "deep_analysis" = "thinking"
): System2Plan {
  const isDeep = thinkingMode === "deep_analysis";
  const directive = isDeep
    ? `[SYSTEM-2 VERIFY-REFINE PIPELINE — DEEP ANALYSIS]:
1. Decompose the problem into explicit constraints, edge cases, and assumptions.
2. Mentally run an Adversarial Critique checking for logical flaws, off-by-one/concurrency bugs, unit mismatches, or ungrounded claims.
3. Synthesize ONE verified, well-structured answer without exposing internal draft-critic chatter.`
    : `[SYSTEM-2 VERIFY-REFINE — THINKING]:
Verify key assumptions and edge cases before answering; never guess figures, APIs, or URLs.`;

  return {
    enabled: isDeep,
    steps: ["Decomposing problem", "Critiquing edge cases", "Synthesizing verified answer"],
    directive,
  };
}
