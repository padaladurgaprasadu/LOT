/**
 * LOT Server-Side Cross-Device pgvector Memory Store
 * Uses the caller's Supabase Bearer JWT against Supabase PostgREST (`vector_documents` + `match_vector_documents`),
 * so Postgres Row Level Security (`auth.uid() = user_id`) enforces strict user isolation.
 */

import { generateSemanticEmbedding } from "./embeddings";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CloudMemoryRecord {
  id: string;
  title: string;
  content: string;
  metadata?: Record<string, any>;
  similarity?: number;
  createdAt?: string;
}

function getSupabaseRestConfig(): { url: string; anonKey: string } | null {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
  if (!url || !anonKey || url.includes("hvthwecmcifvjewwlpqk")) {
    return null;
  }
  return { url, anonKey };
}

function makeRestHeaders(anonKey: string, bearerToken: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    apikey: anonKey,
    Authorization: `Bearer ${bearerToken}`,
  };
}

export async function saveCloudMemoryWithToken(
  bearerToken: string,
  userId: string,
  content: string,
  metadata: Record<string, any> = {}
): Promise<CloudMemoryRecord | null> {
  const cfg = getSupabaseRestConfig();
  const clean = (content || "").trim().slice(0, 4000);
  if (!cfg || !bearerToken || !UUID_REGEX.test(userId) || !clean) return null;

  const { embedding, model } = await generateSemanticEmbedding(clean, "passage");
  const title = String(metadata?.title || clean.slice(0, 72));

  try {
    const res = await fetch(`${cfg.url}/rest/v1/vector_documents`, {
      method: "POST",
      headers: {
        ...makeRestHeaders(cfg.anonKey, bearerToken),
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        user_id: userId,
        title,
        content: clean,
        metadata: { ...metadata, embeddingModel: model },
        embedding,
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) return null;
    const rows = await res.json();
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row) return null;
    return {
      id: String(row.id),
      title: String(row.title || title),
      content: String(row.content || clean),
      metadata: row.metadata || {},
      createdAt: row.created_at,
    };
  } catch {
    return null;
  }
}

export async function searchCloudMemoriesWithToken(
  bearerToken: string,
  userId: string,
  query: string,
  matchCount = 4,
  threshold = 0.25
): Promise<CloudMemoryRecord[]> {
  const cfg = getSupabaseRestConfig();
  const clean = (query || "").trim();
  if (!cfg || !bearerToken || !UUID_REGEX.test(userId) || !clean) return [];

  try {
    const { embedding, model } = await generateSemanticEmbedding(clean, "query");
    if (!Array.isArray(embedding) || embedding.length === 0 || model.startsWith("deterministic")) {
      return [];
    }
    const res = await fetch(`${cfg.url}/rest/v1/rpc/match_vector_documents`, {
      method: "POST",
      headers: makeRestHeaders(cfg.anonKey, bearerToken),
      body: JSON.stringify({
        query_embedding: embedding,
        match_threshold: threshold,
        match_count: matchCount,
        p_user_id: userId,
      }),
      signal: AbortSignal.timeout(2200),
    });

    if (!res.ok) return [];
    const rows = await res.json();
    if (!Array.isArray(rows)) return [];
    return rows.map((row: any) => ({
      id: String(row.id),
      title: String(row.title || ""),
      content: String(row.content || ""),
      metadata: row.metadata || {},
      similarity: typeof row.similarity === "number" ? Number(row.similarity.toFixed(4)) : undefined,
      createdAt: row.created_at,
    }));
  } catch {
    return [];
  }
}

export async function listCloudMemoriesWithToken(
  bearerToken: string,
  userId: string,
  limit = 30
): Promise<CloudMemoryRecord[]> {
  const cfg = getSupabaseRestConfig();
  if (!cfg || !bearerToken || !UUID_REGEX.test(userId)) return [];

  try {
    const res = await fetch(
      `${cfg.url}/rest/v1/vector_documents?select=id,title,content,metadata,created_at&user_id=eq.${encodeURIComponent(
        userId
      )}&order=created_at.desc&limit=${Math.min(Math.max(limit, 1), 100)}`,
      {
        method: "GET",
        headers: makeRestHeaders(cfg.anonKey, bearerToken),
        signal: AbortSignal.timeout(4000),
      }
    );

    if (!res.ok) return [];
    const rows = await res.json();
    if (!Array.isArray(rows)) return [];
    return rows.map((row: any) => ({
      id: String(row.id),
      title: String(row.title || ""),
      content: String(row.content || ""),
      metadata: row.metadata || {},
      createdAt: row.created_at,
    }));
  } catch {
    return [];
  }
}

export async function deleteCloudMemoryWithToken(
  bearerToken: string,
  userId: string,
  memoryId: string
): Promise<boolean> {
  const cfg = getSupabaseRestConfig();
  if (!cfg || !bearerToken || !UUID_REGEX.test(userId) || !memoryId) return false;

  try {
    const res = await fetch(
      `${cfg.url}/rest/v1/vector_documents?id=eq.${encodeURIComponent(
        memoryId
      )}&user_id=eq.${encodeURIComponent(userId)}`,
      {
        method: "DELETE",
        headers: makeRestHeaders(cfg.anonKey, bearerToken),
        signal: AbortSignal.timeout(4000),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}
