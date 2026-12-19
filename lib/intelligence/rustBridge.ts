/**
 * TypeScript Bridge for `lot_rust_core` (`rust-core/src/lib.rs`).
 *
 * When `LOT_RUST_CORE_URL` is configured, requests can be offloaded to the
 * compiled Rust service; otherwise runs the exact deterministic TypeScript
 * mirror with zero network latency.
 */

export type RustRouteTier =
  | "DailyChat"
  | "LiveQuotes"
  | "PlacesAndAcademic"
  | "CodingAgent"
  | "DeepAnalysis";

export interface KvBudgetEstimate {
  estimatedTokens: number;
  kvCacheReuseRatio: number;
  recommendedMaxTokens: number;
  route: RustRouteTier;
  allowHeroImages: boolean;
  engine: "rust-remote" | "ts-mirror";
}

const CODING_MARKERS = [
  "typescript",
  "javascript",
  "python",
  "rust",
  "refactor",
  "stack trace",
  "binary search",
  "algorithm",
  "react",
  "next.js",
  "dockerfile",
  "sql",
  "/code",
  "function ",
  "const ",
];

const LIVE_MARKERS = [
  "price",
  "stock",
  "gold",
  "xau",
  "silver",
  "bitcoin",
  "btc",
  "eth",
  "solana",
  "news",
  "weather",
  "score",
  "nifty",
  "sensex",
  "nasdaq",
  "/web",
];

const PLACE_OR_ACADEMIC_MARKERS = [
  "tirupati",
  "temple",
  "attraction",
  "hotel",
  "airport",
  "train",
  "monument",
  "history",
  "anatomy",
  "biology",
  "architecture",
  "tourism",
  "travel",
];

export function classifyRouteMirror(prompt: string, deepAnalysis = false): RustRouteTier {
  const lower = (prompt || "").toLowerCase();
  if (CODING_MARKERS.some((m) => lower.includes(m))) {
    return "CodingAgent";
  }
  if (LIVE_MARKERS.some((m) => lower.includes(m))) {
    return "LiveQuotes";
  }
  if (deepAnalysis || lower.length > 260) {
    return "DeepAnalysis";
  }
  if (PLACE_OR_ACADEMIC_MARKERS.some((m) => lower.includes(m))) {
    return "PlacesAndAcademic";
  }
  return "DailyChat";
}

export function estimateKvBudgetSync(
  prompt: string,
  prefixTokens = 512,
  deepAnalysis = false
): KvBudgetEstimate {
  const estimatedTokens = Math.max(1, Math.floor((prompt || "").length / 4));
  const totalTokens = estimatedTokens + Math.max(0, prefixTokens);
  const kvCacheReuseRatio =
    totalTokens === 0 ? 0 : Math.min(0.95, Math.max(0, prefixTokens / totalTokens));

  const route = classifyRouteMirror(prompt, deepAnalysis);
  const allowHeroImages = route === "PlacesAndAcademic";
  const recommendedMaxTokens =
    route === "CodingAgent" || route === "DeepAnalysis"
      ? 8192
      : route === "PlacesAndAcademic"
      ? 4096
      : 2048;

  return {
    estimatedTokens,
    kvCacheReuseRatio: Number(kvCacheReuseRatio.toFixed(3)),
    recommendedMaxTokens,
    route,
    allowHeroImages,
    engine: "ts-mirror",
  };
}

export async function estimateKvBudget(
  prompt: string,
  prefixTokens = 512,
  deepAnalysis = false
): Promise<KvBudgetEstimate> {
  const rustUrl = process.env.LOT_RUST_CORE_URL?.trim();
  if (rustUrl) {
    try {
      const res = await fetch(`${rustUrl.replace(/\/+$/, "")}/v1/kv-budget`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, prefixTokens, deepAnalysis }),
        signal: AbortSignal.timeout(800),
      });
      if (res.ok) {
        const data = await res.json();
        return { ...data, engine: "rust-remote" };
      }
    } catch {
      // Fall back to deterministic TS mirror cleanly
    }
  }
  return estimateKvBudgetSync(prompt, prefixTokens, deepAnalysis);
}

/**
 * Redacts NVIDIA NIM (`nvapi-...`), OpenAI (`sk-...`), and JWT (`eyJ...`)
 * secrets before telemetry or distributed cache persistence (zero data leakage).
 */
export function redactSensitiveTokens(input: string): string {
  if (!input) return "";
  return input
    .replace(/\bnvapi-[A-Za-z0-9_-]{8,}/g, "[REDACTED_SECRET]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[REDACTED_SECRET]")
    .replace(/\beyJhbGciOi[A-Za-z0-9_.-]{10,}/g, "[REDACTED_SECRET]");
}
