/**
 * Native OpenAI Function-Calling (`tools` / `tool_choice`) Client & Telemetry Adapter
 *
 * Replaces raw XML-only prompting with genuine OpenAI-compatible `tools` & `tool_choice`
 * streaming and non-streaming calls across NVIDIA NIM, DeepSeek, Groq, and OpenRouter.
 *
 * Telemetry guarantee: Never silently masks provider failures with fake code comments.
 * Every result carries explicit `fallbackUsed` and `fallbackReason` metadata.
 */

import {
  getHfTokenPool,
  getNimApiKeyPool,
  HF_CODING_CANDIDATES,
  HF_ROUTER_BASE_URL,
  NIM_BASE_URL,
  NIM_CODING_CANDIDATES,
  VERIFIED_NIM_MODELS,
} from "../intelligence/nimCatalog";
import type { ChatMessage } from "./modelClient";
import { getToolDefinitions } from "./tools";
import type { ToolSchema } from "./tools/types";
import type { McpToolRouteEntry, OpenAIMcpToolDefinition } from "../mcp/mcpClient";
import {
  callMcpToolByRoute,
  discoverMcpToolsForConfig,
  type McpRuntimeConfig,
  type McpServerStatus,
} from "../mcp/mcpRegistry";

export type OpenAIToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; function: { name: string } };

export interface OpenAIToolDefinition {
  type: "function";
  function: ToolSchema | OpenAIMcpToolDefinition["function"];
}

export interface NativeToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments: string;
}

export interface NativeToolMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

export interface NativeProviderCandidate {
  provider: "nvidia" | "huggingface" | "deepseek" | "groq" | "openrouter" | "custom";
  model: string;
  endpointUrl: string;
  apiKey: string;
}

export const DEFAULT_NATIVE_ATTEMPT_TIMEOUT_MS = 12_000;
export const DEFAULT_NATIVE_STREAM_TIMEOUT_MS = 14_000;
export const DEFAULT_NATIVE_CASCADE_BUDGET_MS = 32_000;

export const LOW_LATENCY_NATIVE_CODING_MODELS = [
  VERIFIED_NIM_MODELS.CODING_TERMINAL,
  VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL,
  VERIFIED_NIM_MODELS.EVERYDAY_FAST,
  VERIFIED_NIM_MODELS.DEEP_ULTRA,
] as const;

export interface NativeToolRequestOptions {
  messages: Array<ChatMessage | NativeToolMessage>;
  tools?: OpenAIToolDefinition[];
  mcpConfig?: McpRuntimeConfig;
  toolChoice?: OpenAIToolChoice;
  parallelToolCalls?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  totalTimeoutMs?: number;
  model?: string;
  provider?: NativeProviderCandidate["provider"];
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  /** Stable per-conversation UUID forwarded as `X-HF-Session-Id` for sticky HF prompt caching. */
  sessionId?: string;
  /** Optional reasoning intensity forwarded to providers supporting `reasoning_effort`. */
  reasoningEffort?: "minimal" | "none" | "low" | "medium" | "high" | "xhigh" | "max";
  /** Optional user BYOK Hugging Face Inference token. */
  hfToken?: string;
  /** Optional custom OpenAI-compatible inference base URL (vLLM / llama-server / Ollama). */
  customBaseUrl?: string;
  /** Optional API key for the custom OpenAI-compatible endpoint. */
  customApiKey?: string;
  /** If true and provider rejects `tools` parameter with HTTP 400, retry once without `tools` and flag `fallbackUsed: true`. */
  allowSchemaFallback?: boolean;
  onTextDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  onToolCallDelta?: (partial: { index: number; id?: string; name?: string; argumentsChunk?: string }) => void;
}

export interface NativeToolCompletionResult {
  content: string;
  reasoning?: string;
  toolCalls: NativeToolCall[];
  finishReason: string;
  provider: string;
  model: string;
  durationMs: number;
  nativeToolsUsed: boolean;
  fallbackUsed: boolean;
  fallbackReason?: string;
}

function escapeUnescapedControlCharsInJsonStrings(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && inString) {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === "\"") {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") {
        out += "\\r";
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function safeParseToolArgs(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    try {
      const repaired = escapeUnescapedControlCharsInJsonStrings(raw.trim());
      const parsed = JSON.parse(repaired);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
}

/**
 * Unwraps nested JSON-stringified tool calls occasionally emitted inside OpenAI
 * `function.name` (e.g. `{"id":"call-...","toolName":"edit_file","args":{...}}`).
 */
function buildNormalizedNativeToolCall(
  id: string,
  rawName: string,
  rawArgs: string
): NativeToolCall {
  let name = rawName.trim();
  let args = safeParseToolArgs(rawArgs);
  let resolvedId = id;

  for (let depth = 0; depth < 3 && name.startsWith("{"); depth++) {
    const inner = safeParseToolArgs(name);
    const innerName = String(
      inner.toolName || inner.toolname || inner.tool_name || inner.name || ""
    ).trim();
    if (!innerName) {
      // Regex recovery when inner JSON string was truncated or had unescaped quotes
      const nameMatch = name.match(/"(?:toolName|toolname|tool_name|name)"\s*:\s*"([A-Za-z0-9_-]+)"/i);
      if (nameMatch?.[1]) {
        const pathMatch = name.match(/"path"\s*:\s*"([^"\r\n]+)"/i);
        if (pathMatch?.[1] && !args.path) args.path = pathMatch[1];
        name = nameMatch[1].trim();
      }
      break;
    }
    if (typeof inner.id === "string" && inner.id.trim()) {
      resolvedId = inner.id.trim();
    }
    const innerArgsRaw = inner.args || inner.arguments || inner.input;
    if (innerArgsRaw && typeof innerArgsRaw === "object" && !Array.isArray(innerArgsRaw)) {
      args = { ...(innerArgsRaw as Record<string, unknown>), ...args };
    } else if (typeof innerArgsRaw === "string") {
      args = { ...safeParseToolArgs(innerArgsRaw), ...args };
    }
    name = innerName;
  }

  return {
    id: resolvedId,
    name,
    arguments: args,
    rawArguments: rawArgs,
  };
}

function normalizeCustomCompletionsUrl(rawBase: string): string {
  const clean = rawBase.trim().replace(/\/+$/, "");
  if (!clean) return "";
  if (clean.endsWith("/chat/completions")) return clean;
  if (clean.endsWith("/v1")) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

export function resolveNativeToolCandidates(options?: {
  preferredProvider?: NativeProviderCandidate["provider"];
  preferredModel?: string;
  hfToken?: string;
  customBaseUrl?: string;
  customApiKey?: string;
}): NativeProviderCandidate[] {
  const candidates: NativeProviderCandidate[] = [];
  const nimKeys = getNimApiKeyPool();
  const hfTokens = getHfTokenPool(options?.hfToken);
  const deepseekKey = (process.env.DEEPSEEK_API_KEY || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const openrouterKey = (process.env.OPENROUTER_API_KEY || "").trim();
  const customBase = (
    options?.customBaseUrl ||
    process.env.LOT_CUSTOM_BASE_URL ||
    process.env.VLLM_BASE_URL ||
    ""
  ).trim();
  const customModel = (
    (options?.preferredProvider === "custom" ? options.preferredModel : "") ||
    process.env.LOT_CUSTOM_MODEL ||
    ""
  ).trim();
  const customApiKey = (
    options?.customApiKey ||
    process.env.LOT_CUSTOM_API_KEY ||
    ""
  ).trim();

  if (customBase && customModel) {
    const endpointUrl = normalizeCustomCompletionsUrl(customBase);
    if (endpointUrl) {
      candidates.push({
        provider: "custom",
        model: customModel,
        endpointUrl,
        apiKey: customApiKey,
      });
    }
  }

  if (nimKeys.length > 0) {
    const preferCustomNimModel =
      options?.preferredModel && (!options?.preferredProvider || options.preferredProvider === "nvidia")
        ? options.preferredModel
        : undefined;
    const envOverrideModel = (process.env.LOT_CODE_MODEL || "").trim();
    const models = preferCustomNimModel
      ? [preferCustomNimModel, ...LOW_LATENCY_NATIVE_CODING_MODELS, ...NIM_CODING_CANDIDATES]
      : envOverrideModel
        ? [envOverrideModel, ...LOW_LATENCY_NATIVE_CODING_MODELS, ...NIM_CODING_CANDIDATES]
        : [...LOW_LATENCY_NATIVE_CODING_MODELS, ...NIM_CODING_CANDIDATES];
    const seen = new Set<string>();
    for (const model of models) {
      if (!model || seen.has(model)) continue;
      seen.add(model);
      candidates.push({
        provider: "nvidia",
        model,
        endpointUrl: `${NIM_BASE_URL}/chat/completions`,
        apiKey: nimKeys[0],
      });
    }
  }

  if (hfTokens.length > 0) {
    const preferCustomHfModel =
      options?.preferredModel && options?.preferredProvider === "huggingface"
        ? options.preferredModel
        : undefined;
    const hfModels = preferCustomHfModel
      ? [preferCustomHfModel, ...HF_CODING_CANDIDATES]
      : [...HF_CODING_CANDIDATES];
    const seenHf = new Set<string>();
    for (const model of hfModels) {
      if (!model || seenHf.has(model)) continue;
      seenHf.add(model);
      candidates.push({
        provider: "huggingface",
        model,
        endpointUrl: `${HF_ROUTER_BASE_URL}/chat/completions`,
        apiKey: hfTokens[0],
      });
    }
  }

  if (deepseekKey) {
    candidates.push({
      provider: "deepseek",
      model: options?.preferredProvider === "deepseek" && options.preferredModel ? options.preferredModel : "deepseek-chat",
      endpointUrl: "https://api.deepseek.com/v1/chat/completions",
      apiKey: deepseekKey,
    });
  }

  if (groqKey) {
    candidates.push({
      provider: "groq",
      model:
        options?.preferredProvider === "groq" && options.preferredModel
          ? options.preferredModel
          : "llama-3.3-70b-versatile",
      endpointUrl: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: groqKey,
    });
  }

  if (openrouterKey) {
    const orModels =
      options?.preferredProvider === "openrouter" && options.preferredModel
        ? [options.preferredModel, "qwen/qwen4-35b-a3b", "meta-llama/llama-3.3-70b-instruct"]
        : ["qwen/qwen4-35b-a3b", "meta-llama/llama-3.3-70b-instruct"];
    const seenOr = new Set<string>();
    for (const model of orModels) {
      if (!model || seenOr.has(model)) continue;
      seenOr.add(model);
      candidates.push({
        provider: "openrouter",
        model,
        endpointUrl: "https://openrouter.ai/api/v1/chat/completions",
        apiKey: openrouterKey,
      });
    }
  }

  if (options?.preferredProvider) {
    candidates.sort((a, b) =>
      a.provider === options.preferredProvider ? -1 : b.provider === options.preferredProvider ? 1 : 0
    );
  }

  return candidates;
}

function buildRequestBody(
  candidate: NativeProviderCandidate,
  options: NativeToolRequestOptions,
  includeTools: boolean,
  stream: boolean
): Record<string, unknown> {
  const tools = options.tools ?? getToolDefinitions();
  const body: Record<string, unknown> = {
    model: candidate.model,
    messages: options.messages,
    temperature: options.temperature ?? 0.2,
    max_tokens: options.maxTokens ?? 3072,
    stream,
  };

  if (includeTools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = options.toolChoice ?? "auto";
    if (typeof options.parallelToolCalls === "boolean" && candidate.provider !== "nvidia") {
      body.parallel_tool_calls = options.parallelToolCalls;
    }
  }
  if (candidate.provider === "huggingface" && options.reasoningEffort) {
    body.reasoning_effort = options.reasoningEffort;
  }

  return body;
}

async function executeSingleCandidateNonStreaming(
  candidate: NativeProviderCandidate,
  options: NativeToolRequestOptions,
  includeTools: boolean,
  fetchFn: typeof fetch
): Promise<Omit<NativeToolCompletionResult, "durationMs" | "fallbackUsed" | "fallbackReason">> {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_NATIVE_ATTEMPT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (candidate.apiKey) {
      headers.Authorization = `Bearer ${candidate.apiKey}`;
    }
    if (candidate.provider === "openrouter") {
      headers["HTTP-Referer"] = "https://lot-ai.org";
      headers["X-Title"] = "LOT AI Coding Engine";
    } else if (candidate.provider === "huggingface" && options.sessionId) {
      headers["X-HF-Session-Id"] = options.sessionId;
    }

    const res = await fetchFn(candidate.endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(buildRequestBody(candidate, options, includeTools, false)),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const err: any = new Error(`${candidate.provider} (${candidate.model}) HTTP ${res.status}: ${errText.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }

    const parsed: any = await res.json();
    const choice = parsed?.choices?.[0];
    const msg = choice?.message || {};
    const content = typeof msg.content === "string" ? msg.content : "";
    const reasoning = typeof msg.reasoning_content === "string" ? msg.reasoning_content : undefined;
    const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const toolCalls: NativeToolCall[] = rawCalls
      .filter((tc: any) => tc && tc.function && typeof tc.function.name === "string")
      .map((tc: any, idx: number) => {
        const rawArgs = typeof tc.function.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function.arguments ?? {});
        return buildNormalizedNativeToolCall(
          String(tc.id || `call_${Date.now()}_${idx}`),
          String(tc.function.name),
          rawArgs
        );
      });

    if (!content && toolCalls.length === 0) {
      throw new Error(`${candidate.provider} (${candidate.model}): empty completion content and no tool_calls`);
    }

    return {
      content,
      reasoning,
      toolCalls,
      finishReason: String(choice?.finish_reason || (toolCalls.length > 0 ? "tool_calls" : "stop")),
      provider: candidate.provider,
      model: candidate.model,
      nativeToolsUsed: includeTools,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

async function executeSingleCandidateStreaming(
  candidate: NativeProviderCandidate,
  options: NativeToolRequestOptions,
  includeTools: boolean,
  fetchFn: typeof fetch
): Promise<Omit<NativeToolCompletionResult, "durationMs" | "fallbackUsed" | "fallbackReason">> {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_NATIVE_STREAM_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (candidate.apiKey) {
      headers.Authorization = `Bearer ${candidate.apiKey}`;
    }
    if (candidate.provider === "openrouter") {
      headers["HTTP-Referer"] = "https://lot-ai.org";
      headers["X-Title"] = "LOT AI Coding Engine";
    } else if (candidate.provider === "huggingface" && options.sessionId) {
      headers["X-HF-Session-Id"] = options.sessionId;
    }

    const res = await fetchFn(candidate.endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(buildRequestBody(candidate, options, includeTools, true)),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const err: any = new Error(`${candidate.provider} (${candidate.model}) HTTP ${res.status}: ${errText.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }

    if (!res.body) {
      throw new Error(`${candidate.provider} (${candidate.model}): empty SSE stream body`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let reasoning = "";
    let finishReason = "stop";
    const toolAcc = new Map<number, { id: string; name: string; rawArguments: string }>();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payloadStr = trimmed.slice(5).trim();
          if (!payloadStr || payloadStr === "[DONE]") continue;

          try {
            const parsed: any = JSON.parse(payloadStr);
            const choice = parsed?.choices?.[0];
            if (!choice) continue;
            if (choice.finish_reason) {
              finishReason = String(choice.finish_reason);
            }
            const delta = choice.delta || {};

            if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
              reasoning += delta.reasoning_content;
              options.onReasoningDelta?.(delta.reasoning_content);
            }
            if (typeof delta.content === "string" && delta.content) {
              content += delta.content;
              options.onTextDelta?.(delta.content);
            }

            if (Array.isArray(delta.tool_calls)) {
              for (const tcDelta of delta.tool_calls) {
                const idx = typeof tcDelta.index === "number" ? tcDelta.index : 0;
                const existing = toolAcc.get(idx) || {
                  id: `call_${Date.now()}_${idx}`,
                  name: "",
                  rawArguments: "",
                };
                if (typeof tcDelta.id === "string" && tcDelta.id) {
                  existing.id = tcDelta.id;
                }
                if (typeof tcDelta.function?.name === "string" && tcDelta.function.name) {
                  existing.name += tcDelta.function.name;
                }
                if (typeof tcDelta.function?.arguments === "string" && tcDelta.function.arguments) {
                  existing.rawArguments += tcDelta.function.arguments;
                }
                toolAcc.set(idx, existing);
                options.onToolCallDelta?.({
                  index: idx,
                  id: tcDelta.id,
                  name: tcDelta.function?.name,
                  argumentsChunk: tcDelta.function?.arguments,
                });
              }
            }
          } catch {
            // Ignore partial SSE JSON frames
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    const toolCalls: NativeToolCall[] = Array.from(toolAcc.entries())
      .sort(([a], [b]) => a - b)
      .map(([, acc]) => buildNormalizedNativeToolCall(acc.id, acc.name, acc.rawArguments))
      .filter((tc) => tc.name.length > 0);

    if (!content && toolCalls.length === 0) {
      throw new Error(`${candidate.provider} (${candidate.model}): stream ended with no content or tool_calls`);
    }

    return {
      content,
      reasoning: reasoning || undefined,
      toolCalls,
      finishReason,
      provider: candidate.provider,
      model: candidate.model,
      nativeToolsUsed: includeTools,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

type SingleCandidateExecutor = (
  candidate: NativeProviderCandidate,
  options: NativeToolRequestOptions,
  includeTools: boolean,
  fetchFn: typeof fetch
) => Promise<Omit<NativeToolCompletionResult, "durationMs" | "fallbackUsed" | "fallbackReason">>;

/**
 * Rotates across resolved model candidates within a bounded serverless deadline,
 * returning explicit `fallbackUsed` and English-only `fallbackReason` telemetry.
 */
async function executeCandidateCascade(
  options: NativeToolRequestOptions,
  defaultAttemptTimeoutMs: number,
  executor: SingleCandidateExecutor,
  modeLabel: "completion" | "stream"
): Promise<NativeToolCompletionResult> {
  const startTime = Date.now();
  const fetchFn = options.fetchFn ?? fetch;
  const candidates = resolveNativeToolCandidates({
    preferredProvider: options.provider,
    preferredModel: options.model,
    hfToken: options.hfToken,
    customBaseUrl: options.customBaseUrl,
    customApiKey: options.customApiKey,
  });

  if (candidates.length === 0) {
    throw new Error("No model provider configured. Set NVIDIA_API_KEY, DEEPSEEK_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY.");
  }

  const baseAttemptTimeoutMs = Math.max(1000, options.timeoutMs ?? defaultAttemptTimeoutMs);
  const cascadeBudgetMs = Math.max(
    baseAttemptTimeoutMs,
    options.totalTimeoutMs ?? Math.min(DEFAULT_NATIVE_CASCADE_BUDGET_MS, baseAttemptTimeoutMs * 3)
  );
  const cascadeDeadline = startTime + cascadeBudgetMs;

  let lastError: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (options.signal?.aborted) {
      throw new Error(modeLabel === "stream" ? "Native tool stream aborted" : "Native tool completion aborted");
    }

    const remainingMs = cascadeDeadline - Date.now();
    if (remainingMs < 750) {
      lastError = lastError ?? new Error(`Native tool ${modeLabel} exceeded ${cascadeBudgetMs}ms budget`);
      break;
    }
    const attemptOptions: NativeToolRequestOptions = {
      ...options,
      timeoutMs: Math.min(baseAttemptTimeoutMs, remainingMs),
    };

    try {
      const res = await executor(candidate, attemptOptions, true, fetchFn);
      return {
        ...res,
        durationMs: Date.now() - startTime,
        fallbackUsed: i > 0,
        fallbackReason: i > 0 ? `primary_provider_failed_rotated_to_${candidate.provider}` : undefined,
      };
    } catch (err: any) {
      lastError = err;
      if (options.signal?.aborted) throw err;
      if (options.allowSchemaFallback && (err?.status === 400 || err?.status === 422)) {
        const schemaRemainingMs = cascadeDeadline - Date.now();
        if (schemaRemainingMs >= 750) {
          try {
            const res = await executor(
              candidate,
              { ...attemptOptions, timeoutMs: Math.min(baseAttemptTimeoutMs, schemaRemainingMs) },
              false,
              fetchFn
            );
            return {
              ...res,
              durationMs: Date.now() - startTime,
              fallbackUsed: true,
              fallbackReason: "provider_rejected_tools_schema",
            };
          } catch (fallbackErr) {
            lastError = fallbackErr;
          }
        }
      }
    }
  }

  const prefix =
    modeLabel === "stream"
      ? "All native tool streaming providers failed"
      : "All native tool model providers failed";
  throw new Error(`${prefix}: ${(lastError as Error)?.message || "unknown error"}`);
}

/**
 * Execute a non-streaming chat completion with native OpenAI `tools` / `tool_choice`.
 * Rotates across configured providers and surfaces explicit errors if all fail.
 */
export async function completeWithNativeTools(
  options: NativeToolRequestOptions
): Promise<NativeToolCompletionResult> {
  return executeCandidateCascade(
    options,
    DEFAULT_NATIVE_ATTEMPT_TIMEOUT_MS,
    executeSingleCandidateNonStreaming,
    "completion"
  );
}

/**
 * Execute a streaming chat completion with native OpenAI `tools` / `tool_choice`.
 */
export async function streamWithNativeTools(
  options: NativeToolRequestOptions
): Promise<NativeToolCompletionResult> {
  return executeCandidateCascade(
    options,
    DEFAULT_NATIVE_STREAM_TIMEOUT_MS,
    executeSingleCandidateStreaming,
    "stream"
  );
}

/**
 * Adapts `completeWithNativeTools` into the `(messages: ChatMessage[]) => Promise<string>`
 * interface expected by `LotCodeEngine.runTask`, translating OpenAI `tool_calls` into
 * `<thought>` + `<tool_call>{...}</tool_call>` blocks (including parallel multi-tool calls).
 */
export function createLotCodeCompleteAdapter(options?: {
  tools?: OpenAIToolDefinition[];
  extraTools?: OpenAIToolDefinition[];
  toolChoice?: OpenAIToolChoice;
  parallelToolCalls?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  totalTimeoutMs?: number;
  sessionId?: string;
  reasoningEffort?: NativeToolRequestOptions["reasoningEffort"];
  hfToken?: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  onTelemetry?: (meta: Pick<NativeToolCompletionResult, "provider" | "model" | "nativeToolsUsed" | "fallbackUsed" | "fallbackReason">) => void;
}): (messages: ChatMessage[]) => Promise<string> {
  return async (messages: ChatMessage[]): Promise<string> => {
    const baseTools = options?.tools ?? getToolDefinitions();
    const mergedTools =
      options?.extraTools && options.extraTools.length > 0
        ? [...baseTools, ...options.extraTools]
        : baseTools;
    const res = await completeWithNativeTools({
      messages,
      tools: mergedTools,
      toolChoice: options?.toolChoice ?? "auto",
      parallelToolCalls: options?.parallelToolCalls,
      temperature: options?.temperature ?? 0.2,
      maxTokens: options?.maxTokens ?? 3072,
      timeoutMs: options?.timeoutMs ?? DEFAULT_NATIVE_ATTEMPT_TIMEOUT_MS,
      totalTimeoutMs: options?.totalTimeoutMs,
      sessionId: options?.sessionId,
      reasoningEffort: options?.reasoningEffort,
      hfToken: options?.hfToken,
      fetchFn: options?.fetchFn,
      signal: options?.signal,
      allowSchemaFallback: true,
    });

    options?.onTelemetry?.({
      provider: res.provider,
      model: res.model,
      nativeToolsUsed: res.nativeToolsUsed,
      fallbackUsed: res.fallbackUsed,
      fallbackReason: res.fallbackReason,
    });

    if (res.toolCalls.length > 0) {
      const cleanedThought = res.content
        .replace(/<\/?(?:thought|thinking|think)>/gi, "")
        .trim();
      const thoughtPrefix = cleanedThought
        ? `<thought>${cleanedThought}</thought>\n`
        : "";
      const serializedCalls = res.toolCalls
        .map((tc) =>
          `<tool_call>${JSON.stringify({
            id: tc.id,
            toolName: tc.name,
            args: tc.arguments,
          })}</tool_call>`
        )
        .join("\n");
      return `${thoughtPrefix}${serializedCalls}`;
    }

    return res.content;
  };
}

export interface McpExecutedToolObservation {
  toolName: string;
  originalName: string;
  serverName: string;
  serverUrl: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  output: string;
  durationMs: number;
}

export interface McpToolLoopResult {
  discoveredCount: number;
  servers: McpServerStatus[];
  executedTools: McpExecutedToolObservation[];
  routeMap: Map<string, McpToolRouteEntry>;
  openAiTools: OpenAIToolDefinition[];
}

export function hasEnabledMcpConfig(mcpConfig?: McpRuntimeConfig | null): boolean {
  if (!mcpConfig || typeof mcpConfig !== "object") return false;
  if (mcpConfig.hfMcpEnabled) return true;
  if (Array.isArray(mcpConfig.customServers)) {
    return mcpConfig.customServers.some(
      (s) => s && s.enabled !== false && typeof s.url === "string" && s.url.trim().length > 0
    );
  }
  return false;
}

/**
 * Discovers enabled remote MCP tools and optionally runs a bounded native-tool calling
 * loop (max 3 rounds) to gather grounded remote MCP observations for chat/agent responses.
 */
export async function runBoundedMcpToolResolution(options: {
  messages: Array<ChatMessage | NativeToolMessage>;
  mcpConfig?: McpRuntimeConfig;
  model?: string;
  maxRounds?: number;
  toolTimeoutMs?: number;
  fetchFn?: typeof fetch;
}): Promise<McpToolLoopResult> {
  if (!hasEnabledMcpConfig(options.mcpConfig)) {
    return {
      discoveredCount: 0,
      servers: [],
      executedTools: [],
      routeMap: new Map(),
      openAiTools: [],
    };
  }

  const discovery = await discoverMcpToolsForConfig(options.mcpConfig, {
    timeoutMs: 10_000,
    fetchFn: options.fetchFn,
  });

  const openAiTools: OpenAIToolDefinition[] = discovery.openAiTools;
  if (openAiTools.length === 0) {
    return {
      discoveredCount: 0,
      servers: discovery.servers,
      executedTools: [],
      routeMap: discovery.routeMap,
      openAiTools,
    };
  }

  const executedTools: McpExecutedToolObservation[] = [];
  const maxRounds = Math.max(1, Math.min(options.maxRounds ?? 3, 4));
  const toolTimeoutMs = options.toolTimeoutMs ?? 12_000;
  const loopMessages: Array<ChatMessage | NativeToolMessage> = [
    ...options.messages,
    {
      role: "system",
      content:
        "You have access to remote MCP tools. Only call an MCP tool if it helps answer the user's request with grounded external data (e.g., Hugging Face models, datasets, Spaces, papers, or custom MCP tools). Otherwise reply briefly without calling tools.",
    },
  ];

  const candidates = resolveNativeToolCandidates({ preferredModel: options.model });
  if (candidates.length === 0) {
    return {
      discoveredCount: openAiTools.length,
      servers: discovery.servers,
      executedTools,
      routeMap: discovery.routeMap,
      openAiTools,
    };
  }

  for (let round = 0; round < maxRounds; round++) {
    let completion: NativeToolCompletionResult;
    try {
      completion = await completeWithNativeTools({
        messages: loopMessages,
        tools: openAiTools,
        toolChoice: "auto",
        temperature: 0.1,
        maxTokens: 1024,
        timeoutMs: 15_000,
        model: options.model,
        fetchFn: options.fetchFn,
        allowSchemaFallback: false,
      });
    } catch {
      break;
    }

    if (!completion.toolCalls || completion.toolCalls.length === 0) {
      break;
    }

    loopMessages.push({
      role: "assistant",
      content: completion.content || null,
      tool_calls: completion.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: {
          name: tc.name,
          arguments: tc.rawArguments || JSON.stringify(tc.arguments),
        },
      })),
    });

    for (const tc of completion.toolCalls.slice(0, 4)) {
      const route = discovery.routeMap.get(tc.name);
      let outputText = "";
      let ok = false;
      let durationMs = 0;

      try {
        const callRes = await callMcpToolByRoute(discovery.routeMap, tc.name, tc.arguments, {
          timeoutMs: toolTimeoutMs,
          fetchFn: options.fetchFn,
        });
        ok = callRes.ok;
        durationMs = callRes.durationMs;
        outputText = callRes.text.slice(0, 4000);
      } catch (err: any) {
        outputText = `MCP tool call error: ${err?.message || "failed"}`;
      }

      executedTools.push({
        toolName: tc.name,
        originalName: route?.originalName || tc.name,
        serverName: route?.server.name || "Remote MCP",
        serverUrl: route?.server.url || "",
        arguments: tc.arguments,
        ok,
        output: outputText,
        durationMs,
      });

      loopMessages.push({
        role: "tool",
        tool_call_id: tc.id,
        name: tc.name,
        content: outputText,
      });
    }
  }

  return {
    discoveredCount: openAiTools.length,
    servers: discovery.servers,
    executedTools,
    routeMap: discovery.routeMap,
    openAiTools,
  };
}
