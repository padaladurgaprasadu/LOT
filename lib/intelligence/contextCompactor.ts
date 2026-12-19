/**
 * 3-Tier Infinite-Horizon Memory & L2 Rolling Context Compaction Engine.
 *
 * Eliminates the "context window full" wall:
 * - L1 (Hot): keeps the most recent `L1_KEEP_TURNS` (8) turns verbatim for KV-cache prefix hits.
 * - L2 (Warm): when history crosses 65% of `DEFAULT_CONTEXT_BUDGET_TOKENS` (24,000),
 *   compacts older turns into a structured Thread State Snapshot.
 * - L3 (Cold): handled by semantic memory / Mem0 + Qdrant/Supabase RAG.
 */

export const L1_KEEP_TURNS = 8;
export const DEFAULT_CONTEXT_BUDGET_TOKENS = 24_000;
export const COMPACT_TRIGGER_RATIO = 0.65;

export interface HistoryTurn {
  role: string;
  content: string;
}

export interface CompactedWindow {
  l2Snapshot: string | null;
  l1Recent: HistoryTurn[];
  compactedThisTurn: boolean;
  estimatedTokens: number;
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.floor((text || "").length / 4));
}

export function estimateHistoryTokens(
  snapshot: string | null | undefined,
  history: HistoryTurn[]
): number {
  const snapTokens = snapshot ? estimateTokens(snapshot) : 0;
  const histTokens = history.reduce((sum, h) => sum + estimateTokens(h.content) + 6, 0);
  return snapTokens + histTokens;
}

export function fallbackExtractiveSnapshot(
  prevSnapshot: string | null | undefined,
  olderTurns: HistoryTurn[]
): string {
  const lines: string[] = [];
  if (prevSnapshot && prevSnapshot.trim()) {
    lines.push("### Prior Snapshot");
    lines.push(prevSnapshot.trim().slice(0, 700));
  }
  lines.push("### L2 Thread State Snapshot");
  for (const turn of olderTurns.slice(-8)) {
    const snippet = turn.content.replace(/\s+/g, " ").trim().slice(0, 180);
    if (snippet) {
      lines.push(`- **${turn.role.toUpperCase()}**: ${snippet}`);
    }
  }
  return lines.join("\n").slice(0, 1800);
}

/**
 * Checks if the thread crossed 65% of the active token budget and compacts older turns
 * into a dense L2 Thread State Snapshot while preserving the latest 8 L1 turns verbatim.
 */
export function prepareInfiniteWindowSync(
  existingSnapshot: string | null | undefined,
  history: HistoryTurn[],
  budgetTokens = DEFAULT_CONTEXT_BUDGET_TOKENS
): CompactedWindow {
  const totalTokens = estimateHistoryTokens(existingSnapshot, history);
  const triggerTokens = Math.floor(budgetTokens * COMPACT_TRIGGER_RATIO);

  if (totalTokens < triggerTokens || history.length <= L1_KEEP_TURNS) {
    const start = Math.max(0, history.length - L1_KEEP_TURNS);
    return {
      l2Snapshot: existingSnapshot || null,
      l1Recent: history.slice(start),
      compactedThisTurn: false,
      estimatedTokens: totalTokens,
    };
  }

  const splitIdx = Math.max(0, history.length - L1_KEEP_TURNS);
  const toCompact = history.slice(0, splitIdx);
  const l1Recent = history.slice(splitIdx);
  const l2Snapshot = fallbackExtractiveSnapshot(existingSnapshot, toCompact);

  return {
    l2Snapshot,
    l1Recent,
    compactedThisTurn: true,
    estimatedTokens: totalTokens,
  };
}
