import OpenAI from "openai";
import { redactSecrets } from "./intelligence/policyGuard";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ContextBuildOptions {
  volatileContext?: string;
  discoveredInstructions?: string;
  maxRecentMessages?: number;
  maxTokenBudget?: number;
}

export interface ContextBuildResult {
  optimizedMessages: ChatMessage[];
  messages: ChatMessage[];
  updatedSummary: string;
  cacheBreakpointIndex: 0;
  tokenEstimate?: number;
  compactionRatio?: number;
  backgroundSummaryReady?: boolean;
}

const MAX_RECENT_MESSAGES = 8; // Keep last 8 turns verbatim when not compacting
const MAX_TOKEN_BUDGET = 12000;
const COMPACTION_THRESHOLD_RATIO = 0.8; // Proactive 80% compaction (Codex / OpenCode pattern)

export function estimateTokens(text: string): number {
  return Math.ceil((text || "").length / 4);
}

/**
 * Output-First Pruning (Codex compact_retained_tool_outputs pattern):
 * Shrinks verbose older tool logs/code dumps before touching conversational intent.
 */
function pruneVerboseOlderMessage(content: string, maxChars = 420): string {
  const clean = redactSecrets(content || "");
  if (clean.length <= maxChars) return clean;
  const head = clean.slice(0, Math.floor(maxChars * 0.65)).replace(/\n+/g, " ");
  const tail = clean.slice(-Math.floor(maxChars * 0.25)).replace(/\n+/g, " ");
  return `${head} ...[pruned tool output]... ${tail}`;
}

function buildPostBreakpointMessage(parts: string[]): ChatMessage | null {
  const nonEmpty = parts.map((p) => p.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return null;
  return {
    role: "user",
    content: nonEmpty.join("\n\n"),
  };
}

/**
 * 0ms Instant Context Manager with 80% Proactive Compaction & Strict Prefix-Cache Stability.
 *
 * Keeps `systemPrompt` strictly byte-identical and immutable at `optimizedMessages[0]`
 * (`cacheBreakpointIndex: 0`). Any compacted memory summaries, discovered `AGENTS.md`/`LOT.md`
 * instructions, and volatile runtime metadata are placed at `index >= 1` (`role: "user"`)
 * so LLM KV/prefix caches remain warm across turns without breaking single-system-message
 * chat templates.
 */
export function buildFastInfiniteContext(
  systemPrompt: string,
  allMessages: ChatMessage[],
  existingSummary: string = "",
  options: ContextBuildOptions = {}
): ContextBuildResult {
  const safeMessages = Array.isArray(allMessages)
    ? allMessages
        .filter((m) => m && typeof m.content === "string")
        .map((m) => ({ ...m, content: redactSecrets(m.content) }))
    : [];

  const cleanExistingSummary = existingSummary ? redactSecrets(existingSummary) : "";
  const cleanInstructions = options.discoveredInstructions
    ? redactSecrets(options.discoveredInstructions).trim()
    : "";
  const cleanVolatile = options.volatileContext
    ? redactSecrets(options.volatileContext).trim()
    : "";

  const budget = options.maxTokenBudget ?? MAX_TOKEN_BUDGET;
  const compactionTriggerTokens = Math.floor(budget * COMPACTION_THRESHOLD_RATIO);

  const totalTokens =
    estimateTokens(systemPrompt) +
    estimateTokens(cleanInstructions) +
    estimateTokens(cleanVolatile) +
    safeMessages.reduce((acc, m) => acc + estimateTokens(m.content), 0);

  const maxRecent = options.maxRecentMessages ?? MAX_RECENT_MESSAGES;
  const compactionRatio = budget > 0 ? totalTokens / budget : 0;
  const needsCompaction =
    safeMessages.length > maxRecent || totalTokens >= compactionTriggerTokens;
  const backgroundPreCompact = !needsCompaction && compactionRatio >= 0.65 && safeMessages.length > 4;

  // Immutable index-0 system prompt (never mutated with summaries or volatile metadata)
  const immutableSystemMessage: ChatMessage = {
    role: "system",
    content: systemPrompt,
  };

  if (!needsCompaction) {
    const postParts: string[] = [];
    if (cleanInstructions) {
      postParts.push(`[PROJECT INSTRUCTIONS (AGENTS.md / LOT.md)]:\n${cleanInstructions}`);
    }
    if (cleanExistingSummary) {
      postParts.push(`[EARLIER CONVERSATION MEMORY]:\n${cleanExistingSummary}`);
    }
    if (cleanVolatile) {
      postParts.push(`[RUNTIME CONTEXT]:\n${cleanVolatile}`);
    }

    const postMsg = buildPostBreakpointMessage(postParts);
    const optimizedMessages: ChatMessage[] = postMsg
      ? [immutableSystemMessage, postMsg, ...safeMessages]
      : [immutableSystemMessage, ...safeMessages];

    const precomputed = backgroundPreCompact
      ? precomputeBackgroundCompaction(safeMessages, cleanExistingSummary, 4)
      : cleanExistingSummary;

    return {
      optimizedMessages,
      messages: optimizedMessages,
      updatedSummary: precomputed,
      cacheBreakpointIndex: 0,
      tokenEstimate: totalTokens,
      compactionRatio,
      backgroundSummaryReady: backgroundPreCompact,
    };
  }

  // Keep at most 5 recent messages when a post-breakpoint summary/context message is inserted
  // at index 1 so total length stays <= 7 (preserving downstream compaction invariants).
  const keepCount =
    totalTokens >= compactionTriggerTokens && safeMessages.length > 4
      ? Math.min(5, options.maxRecentMessages ?? 5)
      : Math.min(5, maxRecent, safeMessages.length);

  const older = safeMessages.slice(0, Math.max(0, safeMessages.length - keepCount));
  const recent = safeMessages.slice(-keepCount);

  const compactMemory = older
    .slice(-12)
    .map((m) => `${m.role === "user" ? "User" : "LOT"}: ${pruneVerboseOlderMessage(m.content, 240)}`)
    .join("\n");

  const newSummary = cleanExistingSummary
    ? compactMemory
      ? `${cleanExistingSummary}\n${compactMemory}`.slice(-2400)
      : cleanExistingSummary.slice(-2400)
    : compactMemory;

  // Bound massive recent turns while keeping head & tail intact
  const safeRecent = recent.map((msg) => ({
    ...msg,
    content:
      msg.content.length > 14000
        ? msg.content.slice(0, 7500) + "\n...[middle pruned for context budget]...\n" + msg.content.slice(-5500)
        : msg.content,
  }));

  const postParts: string[] = [];
  if (cleanInstructions) {
    postParts.push(`[PROJECT INSTRUCTIONS (AGENTS.md / LOT.md)]:\n${cleanInstructions}`);
  }
  if (newSummary) {
    postParts.push(`[EARLIER CONVERSATION SUMMARY]:\n${newSummary}`);
  }
  if (cleanVolatile) {
    postParts.push(`[RUNTIME CONTEXT]:\n${cleanVolatile}`);
  }

  const postMsg = buildPostBreakpointMessage(postParts);
  const optimizedMessages: ChatMessage[] = postMsg
    ? [immutableSystemMessage, postMsg, ...safeRecent]
    : [immutableSystemMessage, ...safeRecent];

  return {
    optimizedMessages,
    messages: optimizedMessages,
    updatedSummary: newSummary,
    cacheBreakpointIndex: 0,
    tokenEstimate: totalTokens,
    compactionRatio,
    backgroundSummaryReady: true,
  };
}

/**
 * OpenCode V2 Background Compaction helper: summarizes older turns ahead of the
 * hard threshold without discarding current in-context messages yet.
 */
export function precomputeBackgroundCompaction(
  messages: ChatMessage[],
  existingSummary: string = "",
  keepRecent: number = 4
): string {
  const safe = Array.isArray(messages) ? messages : [];
  if (safe.length <= keepRecent) return existingSummary ? redactSecrets(existingSummary) : "";
  const older = safe.slice(0, safe.length - keepRecent).slice(-10);
  const deltaSummary = older
    .map((m) => `${m.role === "user" ? "User" : "LOT"}: ${pruneVerboseOlderMessage(m.content, 200)}`)
    .join("\n");
  const cleanExisting = existingSummary ? redactSecrets(existingSummary) : "";
  if (!cleanExisting) return deltaSummary.slice(-2400);
  return deltaSummary ? `${cleanExisting}\n${deltaSummary}`.slice(-2400) : cleanExisting.slice(-2400);
}

/**
 * Session Fork Context helper: snapshots an isolated message history + summary
 * so speculative sub-branches never mutate the parent thread.
 */
export function prepareForkedContext(
  messages: ChatMessage[],
  summary: string = ""
): { messages: ChatMessage[]; summary: string } {
  return {
    messages: (Array.isArray(messages) ? messages : []).map((m) => ({
      role: m.role,
      content: redactSecrets(m.content || ""),
    })),
    summary: redactSecrets(summary || ""),
  };
}

export async function buildInfiniteContext(
  _client: OpenAI | null,
  systemPrompt: string,
  allMessages: ChatMessage[],
  existingSummary: string = "",
  options: ContextBuildOptions = {}
): Promise<ContextBuildResult> {
  return buildFastInfiniteContext(systemPrompt, allMessages, existingSummary, options);
}

export default buildInfiniteContext;
