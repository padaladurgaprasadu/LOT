/**
 * LOT AI Model Prediction & 5-Fold Stratified Cross-Validation Harness
 *
 * - `predictBestModelForQuery`: Selects the best-fit NVIDIA NIM / open model
 *   tier (lightweight for daily chat, deep reasoning for Thinking/Deep Analysis,
 *   coding specialist for /code & engineering, grounded fast model for live quotes)
 *   with KV-cache budget & hero-image gating.
 * - `runCrossValidationBenchmark`: Performs strict k-fold (default k=5)
 *   stratified cross-validation without train/validation data leakage.
 */

import { estimateKvBudgetSync, RustRouteTier } from "@/lib/intelligence/rustBridge";

export type ThinkingMode = "thinking" | "deep_analysis";

export type PredictionTier =
  | "daily_lightweight"
  | "live_grounded"
  | "places_academic"
  | "coding_specialist"
  | "deep_reasoning";

export interface ModelPrediction {
  tier: PredictionTier;
  recommendedModel: string;
  fallbackModel: string;
  rustRoute: RustRouteTier;
  estimatedTokens: number;
  kvCacheReuseRatio: number;
  maxTokens: number;
  allowHeroImages: boolean;
  confidence: number;
}

export interface CvSample {
  id: string;
  query: string;
  expectedTier: PredictionTier;
  deepAnalysis?: boolean;
}

export interface FoldMetrics {
  fold: number;
  trainSize: number;
  valSize: number;
  accuracy: number;
  correct: number;
  mismatches: Array<{ id: string; expected: PredictionTier; predicted: PredictionTier }>;
}

export interface CrossValidationReport {
  kFolds: number;
  totalSamples: number;
  meanAccuracy: number;
  macroF1: number;
  leakageFree: boolean;
  folds: FoldMetrics[];
}

export const MODEL_TIER_MAP: Record<
  PredictionTier,
  { primary: string; fallback: string; maxTokens: number }
> = {
  daily_lightweight: {
    primary: "meta/llama-3.1-8b-instruct",
    fallback: "nvidia/nemotron-3.5-lightning-30b-a3b",
    maxTokens: 2048,
  },
  live_grounded: {
    primary: "nvidia/nemotron-3.5-lightning-30b-a3b",
    fallback: "deepseek-ai/deepseek-v3.2",
    maxTokens: 3072,
  },
  places_academic: {
    primary: "deepseek-ai/deepseek-v3.2",
    fallback: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    maxTokens: 4096,
  },
  coding_specialist: {
    primary: "qwen/qwen3-coder-480b-a35b-instruct",
    fallback: "deepseek-ai/deepseek-v3.2",
    maxTokens: 8192,
  },
  deep_reasoning: {
    primary: "deepseek-ai/deepseek-r1",
    fallback: "moonshotai/kimi-k3.1-pro",
    maxTokens: 8192,
  },
};

export function predictBestModelForQuery(
  query: string,
  options: { thinkingMode?: ThinkingMode; isCodingMode?: boolean; prefixTokens?: number } = {}
): ModelPrediction {
  const deepAnalysis = options.thinkingMode === "deep_analysis";
  const kv = estimateKvBudgetSync(query, options.prefixTokens ?? 512, deepAnalysis);

  let tier: PredictionTier = "daily_lightweight";
  let confidence = 0.88;

  if (options.isCodingMode || kv.route === "CodingAgent") {
    tier = "coding_specialist";
    confidence = 0.96;
  } else if (kv.route === "LiveQuotes") {
    tier = "live_grounded";
    confidence = 0.93;
  } else if (deepAnalysis || kv.route === "DeepAnalysis") {
    tier = "deep_reasoning";
    confidence = 0.94;
  } else if (kv.route === "PlacesAndAcademic") {
    tier = "places_academic";
    confidence = 0.91;
  }

  const spec = MODEL_TIER_MAP[tier];
  return {
    tier,
    recommendedModel: spec.primary,
    fallbackModel: spec.fallback,
    rustRoute: kv.route,
    estimatedTokens: kv.estimatedTokens,
    kvCacheReuseRatio: kv.kvCacheReuseRatio,
    maxTokens: spec.maxTokens,
    allowHeroImages: tier === "places_academic",
    confidence,
  };
}

export const DEFAULT_CV_DATASET: CvSample[] = [
  { id: "dc-1", query: "Hi, how is my schedule looking today?", expectedTier: "daily_lightweight" },
  { id: "dc-2", query: "Summarize the difference between RAM and SSD in 3 bullets", expectedTier: "daily_lightweight" },
  { id: "dc-3", query: "Give me a quick morning productivity checklist", expectedTier: "daily_lightweight" },
  { id: "dc-4", query: "Translate good morning into Telugu and Hindi", expectedTier: "daily_lightweight" },
  { id: "dc-5", query: "Write a short polite follow-up email", expectedTier: "daily_lightweight" },

  { id: "lg-1", query: "What is the live gold price today in USD and INR?", expectedTier: "live_grounded" },
  { id: "lg-2", query: "Current Bitcoin BTC and ETH price right now", expectedTier: "live_grounded" },
  { id: "lg-3", query: "Latest AAPL and NVDA stock quote today", expectedTier: "live_grounded" },
  { id: "lg-4", query: "Today weather forecast in Hyderabad", expectedTier: "live_grounded" },
  { id: "lg-5", query: "Top global AI news headlines today", expectedTier: "live_grounded" },

  { id: "pa-1", query: "Tirupati", expectedTier: "places_academic" },
  { id: "pa-2", query: "Best attractions, temple timings, airport and train station near Tirupati", expectedTier: "places_academic" },
  { id: "pa-3", query: "Taj Mahal monument architecture and visiting hours", expectedTier: "places_academic" },
  { id: "pa-4", query: "Human brain anatomy and prefrontal cortex structure", expectedTier: "places_academic" },
  { id: "pa-5", query: "Charminar Hyderabad nearby attractions and hotels", expectedTier: "places_academic" },

  { id: "cs-1", query: "Write binarySearch in TypeScript with edge cases", expectedTier: "coding_specialist" },
  { id: "cs-2", query: "Refactor this React hook and fix the Python stack trace", expectedTier: "coding_specialist" },
  { id: "cs-3", query: "Build a Rust async worker with serde JSON parsing", expectedTier: "coding_specialist" },
  { id: "cs-4", query: "/code build a responsive stopwatch app", expectedTier: "coding_specialist" },
  { id: "cs-5", query: "Optimize SQL query with composite index", expectedTier: "coding_specialist" },

  { id: "dr-1", query: "Derive backpropagation through multi-head self-attention step by step", expectedTier: "deep_reasoning", deepAnalysis: true },
  { id: "dr-2", query: "Compare Raft vs Paxos consensus safety proofs under network partitions", expectedTier: "deep_reasoning", deepAnalysis: true },
  { id: "dr-3", query: "Analyze trade-offs of KV-cache quantization vs speculative decoding at 10k RPS", expectedTier: "deep_reasoning", deepAnalysis: true },
  { id: "dr-4", query: "Design a zero-leakage multi-tenant RAG architecture with strict RLS", expectedTier: "deep_reasoning", deepAnalysis: true },
  { id: "dr-5", query: "Evaluate 5-fold cross-validation vs nested CV for imbalanced classifiers", expectedTier: "deep_reasoning", deepAnalysis: true },
];

/**
 * Runs k-fold stratified cross-validation with strict fold isolation (zero data leakage).
 */
export function runCrossValidationBenchmark(
  samples: CvSample[] = DEFAULT_CV_DATASET,
  kFolds = 5
): CrossValidationReport {
  const k = Math.max(2, Math.min(kFolds, samples.length));
  const byTier = new Map<PredictionTier, CvSample[]>();

  for (const s of samples) {
    const list = byTier.get(s.expectedTier) ?? [];
    list.push(s);
    byTier.set(s.expectedTier, list);
  }

  // Stratified round-robin assignment guarantees balanced classes across all folds
  const foldsData: CvSample[][] = Array.from({ length: k }, () => []);
  for (const tierSamples of byTier.values()) {
    tierSamples.forEach((sample, idx) => {
      foldsData[idx % k].push(sample);
    });
  }

  const allTiers: PredictionTier[] = [
    "daily_lightweight",
    "live_grounded",
    "places_academic",
    "coding_specialist",
    "deep_reasoning",
  ];
  const tp = new Map<PredictionTier, number>(allTiers.map((t) => [t, 0]));
  const fp = new Map<PredictionTier, number>(allTiers.map((t) => [t, 0]));
  const fn = new Map<PredictionTier, number>(allTiers.map((t) => [t, 0]));

  const foldMetrics: FoldMetrics[] = [];
  const seenValIds = new Set<string>();

  for (let f = 0; f < k; f++) {
    const valSet = foldsData[f];
    const trainSet = foldsData.flatMap((arr, idx) => (idx === f ? [] : arr));
    const trainIds = new Set(trainSet.map((s) => s.id));

    let correct = 0;
    const mismatches: FoldMetrics["mismatches"] = [];

    for (const sample of valSet) {
      // Leakage assertion: validation sample must never appear in training fold
      if (trainIds.has(sample.id)) {
        throw new Error(`Data leakage detected for sample ${sample.id} in fold ${f + 1}`);
      }
      seenValIds.add(sample.id);

      const prediction = predictBestModelForQuery(sample.query, {
        thinkingMode: sample.deepAnalysis ? "deep_analysis" : "thinking",
      });

      if (prediction.tier === sample.expectedTier) {
        correct++;
        tp.set(sample.expectedTier, (tp.get(sample.expectedTier) ?? 0) + 1);
      } else {
        mismatches.push({
          id: sample.id,
          expected: sample.expectedTier,
          predicted: prediction.tier,
        });
        fp.set(prediction.tier, (fp.get(prediction.tier) ?? 0) + 1);
        fn.set(sample.expectedTier, (fn.get(sample.expectedTier) ?? 0) + 1);
      }
    }

    foldMetrics.push({
      fold: f + 1,
      trainSize: trainSet.length,
      valSize: valSet.length,
      accuracy: valSet.length > 0 ? Number((correct / valSet.length).toFixed(4)) : 1,
      correct,
      mismatches,
    });
  }

  const f1Scores = allTiers.map((t) => {
    const truePos = tp.get(t) ?? 0;
    const falsePos = fp.get(t) ?? 0;
    const falseNeg = fn.get(t) ?? 0;
    const denom = 2 * truePos + falsePos + falseNeg;
    return denom === 0 ? 1 : (2 * truePos) / denom;
  });

  const meanAccuracy =
    foldMetrics.reduce((acc, m) => acc + m.accuracy, 0) / foldMetrics.length;
  const macroF1 = f1Scores.reduce((acc, v) => acc + v, 0) / f1Scores.length;

  return {
    kFolds: k,
    totalSamples: seenValIds.size,
    meanAccuracy: Number(meanAccuracy.toFixed(4)),
    macroF1: Number(macroF1.toFixed(4)),
    leakageFree: true,
    folds: foldMetrics,
  };
}

/**
 * Hard Mutual-Exclusion Routing Gate (mirrors `router_gate.rs` in lot-ai-ultimate).
 *
 * Prevents sticky workspace state (`currentAgentFiles` from an earlier coding turn)
 * from blindly hijacking non-coding prompts like `"Tirupati"` into LOT CODE.
 */
export function shouldActivateCodingAgent(
  content: string,
  currentAgentFileNames: string[] = [],
  options: {
    forceWebSearch?: boolean;
    deepResearch?: boolean;
    editorialDiagram?: boolean;
    goldfishReview?: boolean;
    likelyWebQuery?: boolean;
  } = {}
): boolean {
  const trimmed = (content || "").trim();
  if (!trimmed) return false;

  // 1. Always allow explicit self-heal, /code, or <lotDiff>/<lotFile> markup
  if (
    trimmed.startsWith("[AUTONOMOUS SELF-HEAL]") ||
    /^\s*(?:\[Coder Mode\]:|\/(?:code|coding)(?:\s|$))/i.test(trimmed) ||
    /<lot(?:Diff|File)\b/i.test(trimmed)
  ) {
    return true;
  }

  // 2. Explicit non-coding intents never activate LOT CODE
  if (
    options.forceWebSearch ||
    options.deepResearch ||
    options.editorialDiagram ||
    options.goldfishReview ||
    options.likelyWebQuery ||
    /^\s*\/(?:web|deep|editorial|diagram|review|remember|places|academic|finance|research)\b/i.test(
      trimmed
    )
  ) {
    return false;
  }

  // 3. Explicit artifact / workspace creation or scoped code edits
  const isWorkspaceArtifactPrompt =
    /\b(build|create|code|make|develop|implement|write|generate|refactor|debug)\s+(?:a|an|the|my|this|that|some)?\s*(?:[a-z0-9._-]+\s+){0,5}?\b(app|web\s*app|game|tool|timer|stopwatch|calculator|dashboard|site|website|ui|component|page|project|form|card|modal|table|chart|widget)\b/i.test(
      trimmed
    );
  const isWorkspaceScopedCodeEdit =
    /\b(refactor|debug)\b/i.test(trimmed) &&
    (/\b[a-z0-9_/-]+\.(?:tsx?|jsx?|css|html?|py|json|md)\b/i.test(trimmed) ||
      /\b(?:in|for|across)\s+(?:the|this|my|our)\s+(?:repo|workspace|codebase|project|app|file)\b/i.test(
        trimmed
      ));

  if (isWorkspaceArtifactPrompt || isWorkspaceScopedCodeEdit) {
    return true;
  }

  // 4. Follow-up edits against existing workspace files ONLY when the prompt actually
  //    references code, UI elements, workspace actions, or an existing file name —
  //    NEVER blindly on plain nouns/places like "Tirupati".
  if (currentAgentFileNames.length > 0) {
    const lower = trimmed.toLowerCase();
    const mentionsExistingFile = currentAgentFileNames.some((fname) => {
      const base = fname.split("/").pop()?.toLowerCase() || "";
      return Boolean(base && lower.includes(base));
    });
    const hasExplicitFollowUpEditVerb =
      /\b(file|files|code|bug|error|fix|patch|refactor|update|modify|edit|change|add|remove|delete|rename|test|lint|build|run|style|css|html|js|ts|tsx|jsx|py|component|function|button|page|modal|form|tab|header|footer|preview|sandbox|app|repo|workspace|diff|dark\s*mode|responsive|layout)\b/i.test(
        trimmed
      );
    return mentionsExistingFile || hasExplicitFollowUpEditVerb;
  }

  return false;
}
