/**
 * Colibri Local / Hybrid Inference Client (`JustVugg/colibri`)
 *
 * Supports `INFERENCE_BACKEND`:
 * - `"nim"` (default): Cloud NVIDIA NIM / Groq / OpenRouter failover
 * - `"colibri"`: 100% local `coli serve` OpenAI-compatible endpoint
 * - `"hybrid"`: Tries local Colibri first, transparently falls back to NIM
 */

export type InferenceBackendMode = "nim" | "colibri" | "hybrid";

export interface ColibriConfig {
  mode: InferenceBackendMode;
  baseUrl: string;
  timeoutMs: number;
}

export function getColibriConfig(): ColibriConfig {
  const rawMode = (process.env.INFERENCE_BACKEND || "nim").trim().toLowerCase();
  const mode: InferenceBackendMode =
    rawMode === "colibri" || rawMode === "hybrid" ? rawMode : "nim";
  const baseUrl = (process.env.COLIBRI_BASE_URL || "http://localhost:8000/v1")
    .trim()
    .replace(/\/+$/, "");
  const timeoutSecs = Number(process.env.COLIBRI_TIMEOUT_SECS || 60);
  const timeoutMs =
    Number.isFinite(timeoutSecs) && timeoutSecs > 0 ? timeoutSecs * 1000 : 60_000;

  return { mode, baseUrl, timeoutMs };
}

export async function queryColibriCompletion(
  messages: Array<{ role: string; content: string }>,
  options: { model?: string; temperature?: number; maxTokens?: number } = {}
): Promise<{ content: string; model: string } | null> {
  const cfg = getColibriConfig();
  if (cfg.mode === "nim") return null;

  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: options.model || "colibri-local",
        messages,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 4096,
      }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) return null;
    return {
      content,
      model: String(json?.model || "colibri-local"),
    };
  } catch {
    return null;
  }
}
