/**
 * LOT High-Speed In-Memory & Redis-Ready Cache
 * Eliminates redundant network hops and DB reads.
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class FastLRUCache<T> {
  private cache = new Map<string, CacheEntry<T>>();
  private maxItems: number;
  private defaultTtlMs: number;

  constructor(maxItems = 1000, defaultTtlMs = 60 * 60 * 1000) {
    this.maxItems = maxItems;
    this.defaultTtlMs = defaultTtlMs;
  }

  get(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }

    // Refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs?: number): void {
    // Overwriting an existing key does not grow the map, so evicting on it needlessly
    // discarded a live entry and let the cache sit permanently one item below capacity.
    if (!this.cache.has(key) && this.cache.size >= this.maxItems) {
      // Evict oldest entry (first key in map)
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    // Re-insert at the end so the LRU order reflects this write.
    this.cache.delete(key);

    const expiresAt = Date.now() + (ttlMs || this.defaultTtlMs);
    this.cache.set(key, { value, expiresAt });
  }

  has(key: string): boolean {
    return this.get(key) !== null;
  }

  delete(key: string): void {
    this.cache.delete(key);
  }

  clear(): void {
    this.cache.clear();
  }
}

// Global cache instances for entity hero images and common query responses
export const entityHeroCache = new FastLRUCache<{
  title: string;
  imageUrl: string;
  thumbnailUrl: string;
  description: string;
  source: string;
}>(500, 24 * 60 * 60 * 1000); // 24hr TTL for places and people

export const generalQueryCache = new FastLRUCache<string>(200, 10 * 60 * 1000); // 10 min TTL

const distributedFallbackCache = new FastLRUCache<unknown>(400, 5 * 60 * 1000);

function getRedisRestCreds(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "").trim();
  return url && token ? { url, token } : null;
}

/**
 * Tiered cache lookup: checks fast in-memory LRU first, then Upstash Redis REST (when configured).
 * Always fails open in <= 900ms so offline/serverless calls never block on cache reads.
 */
export async function getDistributedJsonCache<T>(key: string): Promise<T | null> {
  const local = distributedFallbackCache.get(key) as T | null;
  if (local !== null) return local;

  const creds = getRedisRestCreds();
  if (!creds) return null;

  try {
    const res = await fetch(`${creds.url}/get/${encodeURIComponent(key)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${creds.token}` },
      signal: AbortSignal.timeout(900),
    });
    if (!res.ok) return null;
    const payload = await res.json();
    if (typeof payload?.result !== "string" || !payload.result) return null;
    let parsed = JSON.parse(payload.result) as unknown;
    if (typeof parsed === "string") {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        // Keep string value as-is when T is a plain string
      }
    }
    const typed = parsed as T;
    distributedFallbackCache.set(key, typed, 3 * 60 * 1000);
    return typed;
  } catch {
    return null;
  }
}

export async function setDistributedJsonCache<T>(
  key: string,
  value: T,
  ttlSec = 180
): Promise<void> {
  distributedFallbackCache.set(key, value, ttlSec * 1000);
  const creds = getRedisRestCreds();
  if (!creds) return;

  try {
    await fetch(`${creds.url}/set/${encodeURIComponent(key)}?EX=${Math.max(10, Math.floor(ttlSec))}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(value),
      signal: AbortSignal.timeout(900),
    });
  } catch {
    // Non-fatal cache write error
  }
}
