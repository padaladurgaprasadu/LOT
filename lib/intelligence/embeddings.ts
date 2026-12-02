/**
 * LOT Semantic Embeddings Helper
 * Uses NVIDIA NIM `nvidia/nemotron-3.5-embed-8b` (1024-dim Matryoshka) when API keys are present,
 * and falls back cleanly to deterministic 1024-dim unit vectors offline.
 */

import { getNimApiKeyPool, NIM_BASE_URL, VERIFIED_NIM_MODELS } from "./nimCatalog";
import { generateDeterministicEmbedding } from "../vectorMemory";

export const MEMORY_EMBEDDING_DIMS = 1024;

export async function generateSemanticEmbedding(
  text: string,
  inputType: "passage" | "query" = "passage",
  dims = MEMORY_EMBEDDING_DIMS
): Promise<{ embedding: number[]; model: string }> {
  const clean = (text || "").trim().slice(0, 4000);
  if (!clean) {
    return {
      embedding: generateDeterministicEmbedding("", dims),
      model: "deterministic-empty",
    };
  }

  const keys = getNimApiKeyPool();
  if (keys.length > 0) {
    try {
      const res = await fetch(`${NIM_BASE_URL}/embeddings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${keys[0]}`,
        },
        body: JSON.stringify({
          model: VERIFIED_NIM_MODELS.EMBED_8B,
          input: [clean],
          encoding_format: "float",
          input_type: inputType,
          dimensions: dims,
        }),
        signal: AbortSignal.timeout(4500),
      });

      if (res.ok) {
        const data = await res.json();
        const vec = data?.data?.[0]?.embedding;
        if (Array.isArray(vec) && vec.length === dims) {
          return {
            embedding: vec.map(Number),
            model: VERIFIED_NIM_MODELS.EMBED_8B,
          };
        }
      }
    } catch {
      // Fall through cleanly to local deterministic embedding
    }
  }

  return {
    embedding: generateDeterministicEmbedding(clean, dims),
    model: "deterministic-local",
  };
}
