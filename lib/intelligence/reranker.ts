/**
 * LOT Neural & Lexical Hybrid Reranker
 *
 * Activates `nvidia/nemotron-3.5-rerank-8b` from `nimCatalog.ts` for fast cross-attention
 * passage ranking when NVIDIA API keys are configured and latency fits inside `timeoutMs`.
 * Always preserves a deterministic lexical fallback so offline/unit tests stay 0ms and reliable.
 */

import { getNimApiKeyPool, VERIFIED_NIM_MODELS } from "./nimCatalog";

const NIM_RERANK_ENDPOINT =
  "https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3_5-rerank-8b/reranking";

export interface RerankOptions {
  topK?: number;
  timeoutMs?: number;
  enableNeural?: boolean;
}

export interface RerankResult<T> {
  items: T[];
  mode: "neural" | "lexical";
}

function tokenize(text: string): string[] {
  return (text || "")
    .toLowerCase()
    .split(/[^a-z0-9_\u0900-\u0d7f]+/i)
    .filter((t) => t.length >= 2);
}

function scoreLexically(queryTerms: string[], passage: string): number {
  if (queryTerms.length === 0) return 0;
  const lower = (passage || "").toLowerCase();
  let hits = 0;
  for (const term of queryTerms) {
    if (lower.includes(term)) hits += 1;
  }
  return hits / queryTerms.length;
}

/**
 * Reranks arbitrary items against `query` using optional NVIDIA NIM Rerank 8B
 * with fast lexical hybrid scoring fallback.
 */
export async function rerankPassages<T>(
  query: string,
  items: T[],
  getPassageText: (item: T) => string,
  options: RerankOptions = {}
): Promise<RerankResult<T>> {
  const topK = Math.max(1, options.topK ?? items.length);
  if (!Array.isArray(items) || items.length <= 1) {
    return { items: (items || []).slice(0, topK), mode: "lexical" };
  }

  const queryTerms = Array.from(new Set(tokenize(query)));
  const passages = items.map((item) => (getPassageText(item) || "").slice(0, 1200));

  const keys = options.enableNeural !== false ? getNimApiKeyPool() : [];
  if (keys.length > 0 && passages.some((p) => p.trim().length > 0)) {
    try {
      const res = await fetch(NIM_RERANK_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${keys[0]}`,
        },
        body: JSON.stringify({
          model: VERIFIED_NIM_MODELS.RERANK_8B,
          query: { text: query.slice(0, 500) },
          passages: passages.map((text) => ({ text })),
          truncate: "END",
        }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 1800),
      });

      if (res.ok) {
        const data = await res.json();
        const rankings = Array.isArray(data?.rankings) ? data.rankings : [];
        if (rankings.length > 0) {
          const ordered: T[] = [];
          const seen = new Set<number>();
          for (const r of rankings) {
            const idx = Number(r?.index);
            if (Number.isInteger(idx) && idx >= 0 && idx < items.length && !seen.has(idx)) {
              seen.add(idx);
              ordered.push(items[idx]);
              if (ordered.length >= topK) break;
            }
          }
          if (ordered.length > 0) {
            for (let i = 0; i < items.length && ordered.length < topK; i++) {
              if (!seen.has(i)) ordered.push(items[i]);
            }
            return { items: ordered, mode: "neural" };
          }
        }
      }
    } catch {
      // Fail open cleanly to deterministic lexical rerank below
    }
  }

  const ranked = items
    .map((item, idx) => ({
      item,
      idx,
      score: scoreLexically(queryTerms, passages[idx]),
    }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .slice(0, topK)
    .map((entry) => entry.item);

  return { items: ranked, mode: "lexical" };
}
