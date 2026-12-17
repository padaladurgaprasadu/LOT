/**
 * High-Speed In-Memory Response Cache for LOT AI
 * Caches complete generated responses in RAM.
 */

import { createHash } from "crypto";

export interface ResponseCacheContext {
  userId?: string;
  mode?: string;
  history?: Array<{ role: string; content: string }>;
  systemPrompt?: string;
  customPrompt?: string;
  webSearch?: boolean;
}

interface CachedResponse {
  content: string;
  hero?: any;
  timestamp: number;
}

class ResponseCache {
  private cache: Map<string, CachedResponse> = new Map();
  private maxEntries: number = 500;
  private ttlMs: number = 24 * 60 * 60 * 1000; // 24 hours

  private hashContextPart(value: string): string {
    return createHash("sha256").update(value).digest("hex").slice(0, 16);
  }

  private normalizeKey(
    query: string,
    model: string,
    context?: ResponseCacheContext
  ): string {
    const userId = (context?.userId || "anon").trim();
    const mode = (context?.mode || "chat").trim().toLowerCase();
    const webFlag = context?.webSearch ? "web1" : "web0";
    const promptRaw = `${context?.systemPrompt || ""}::${context?.customPrompt || ""}`;
    const promptHash = promptRaw === "::" ? "default" : this.hashContextPart(promptRaw);
    const historyHash =
      Array.isArray(context?.history) && context.history.length > 0
        ? this.hashContextPart(
            context.history
              .map((m) => `${String(m.role || "")}:${String(m.content || "")}`)
              .join("\n")
          )
        : "nohist";
    const normalizedQuery = query.trim().toLowerCase().replace(/[?!.,]+$/, "");
    return `${model.trim().toLowerCase()}::${userId}::${mode}::${webFlag}::${promptHash}::${historyHash}::${normalizedQuery}`;
  }

  public get(
    query: string,
    model: string,
    context?: ResponseCacheContext
  ): CachedResponse | null {
    const key = this.normalizeKey(query, model, context);
    const item = this.cache.get(key);
    if (!item) return null;

    if (Date.now() - item.timestamp > this.ttlMs) {
      this.cache.delete(key);
      return null;
    }

    // Refresh LRU position
    this.cache.delete(key);
    this.cache.set(key, item);
    return item;
  }

  public set(
    query: string,
    model: string,
    content: string,
    hero?: any,
    context?: ResponseCacheContext
  ): void {
    const key = this.normalizeKey(query, model, context);
    // Only evict when this write actually adds an entry.
    if (!this.cache.has(key) && this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.delete(key);
    this.cache.set(key, {
      content,
      hero,
      timestamp: Date.now(),
    });
  }

  public clear(): void {
    this.cache.clear();
  }
}

export const globalResponseCache = new ResponseCache();
