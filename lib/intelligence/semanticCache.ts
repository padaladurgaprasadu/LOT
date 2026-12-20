/**
 * Semantic Cache for Evergreen Queries (`cosine >= 0.96`, 24h TTL).
 *
 * Mirrors `backend-rust/src/semantic_cache.rs`:
 * - Queries Qdrant (`QDRANT_URL` / `LOT_QDRANT_URL`) when configured, plus an
 *   in-process cosine-similarity fallback for zero-token evergreen hits.
 * - Strictly bypasses time-sensitive, live-ticker, or personal-memory queries.
 */

export const SEMANTIC_CACHE_COLLECTION = "lot_semantic_cache";
export const SEMANTIC_SIMILARITY_THRESHOLD = 0.96;
export const SEMANTIC_CACHE_TTL_MS = 86_400_000; // 24 hours

interface SemanticEntry {
  vector: number[];
  mode: string;
  answer: string;
  createdAt: number;
}

const localSemanticEntries: SemanticEntry[] = [];

export function isEligibleForSemanticCache(
  query: string,
  hasPersonalMemory = false
): boolean {
  if (!query || query.trim().length < 8 || hasPersonalMemory) return false;
  if (
    /\b(today|now|live|latest|current|price|stock|gold|btc|bitcoin|weather|news|score|my\s+|remember)\b/i.test(
      query
    )
  ) {
    return false;
  }
  return true;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export async function lookupSemanticCache(
  queryVec: number[],
  mode: string
): Promise<string | null> {
  if (!queryVec.length) return null;
  const now = Date.now();

  const qdrantUrl = (process.env.LOT_QDRANT_URL || process.env.QDRANT_URL || "").trim();
  if (qdrantUrl) {
    try {
      const res = await fetch(
        `${qdrantUrl.replace(/\/+$/, "")}/collections/${SEMANTIC_CACHE_COLLECTION}/points/search`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            vector: queryVec,
            limit: 1,
            score_threshold: SEMANTIC_SIMILARITY_THRESHOLD,
            with_payload: true,
            filter: { must: [{ key: "mode", match: { value: mode } }] },
          }),
          signal: AbortSignal.timeout(1500),
        }
      );
      if (res.ok) {
        const json = await res.json();
        const hit = json?.result?.[0];
        const createdAt = Number(hit?.payload?.created_at || 0) * 1000;
        if (hit?.payload?.answer && now - createdAt <= SEMANTIC_CACHE_TTL_MS) {
          return String(hit.payload.answer);
        }
      }
    } catch {
      // Fall through to local cosine cache
    }
  }

  let bestScore = 0;
  let bestAnswer: string | null = null;
  for (const entry of localSemanticEntries) {
    if (entry.mode !== mode) continue;
    if (now - entry.createdAt > SEMANTIC_CACHE_TTL_MS) continue;
    const score = cosineSimilarity(queryVec, entry.vector);
    if (score >= SEMANTIC_SIMILARITY_THRESHOLD && score > bestScore) {
      bestScore = score;
      bestAnswer = entry.answer;
    }
  }
  return bestAnswer;
}

export async function storeSemanticCache(
  queryVec: number[],
  mode: string,
  answer: string
): Promise<void> {
  if (!queryVec.length || !answer.trim()) return;
  const now = Date.now();

  localSemanticEntries.push({
    vector: queryVec,
    mode,
    answer,
    createdAt: now,
  });
  if (localSemanticEntries.length > 200) {
    localSemanticEntries.shift();
  }

  const qdrantUrl = (process.env.LOT_QDRANT_URL || process.env.QDRANT_URL || "").trim();
  if (qdrantUrl) {
    const base = qdrantUrl.replace(/\/+$/, "");
    try {
      await fetch(`${base}/collections/${SEMANTIC_CACHE_COLLECTION}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vectors: { size: queryVec.length, distance: "Cosine" },
        }),
        signal: AbortSignal.timeout(1500),
      });
      await fetch(`${base}/collections/${SEMANTIC_CACHE_COLLECTION}/points`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          points: [
            {
              id: Math.floor(now / 1000) ^ answer.length,
              vector: queryVec,
              payload: { mode, answer, created_at: Math.floor(now / 1000) },
            },
          ],
        }),
        signal: AbortSignal.timeout(1500),
      });
    } catch {
      // Non-blocking cache write
    }
  }
}
