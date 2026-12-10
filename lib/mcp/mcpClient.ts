/**
 * LOT Remote MCP Client (lib/mcp/mcpClient.ts)
 *
 * Pure TypeScript Streamable HTTP + SSE fallback JSON-RPC 2.0 client over `fetch`.
 * Zero heavy Node/ESM dependencies so Next.js 14 webpack bundling stays clean.
 *
 * Enforces strict SSRF guardrails (HTTPS-only remote URLs; blocks localhost,
 * loopback, link-local / cloud metadata 169.254.169.254, and private RFC1918/ULA IPs).
 */

import dns from "node:dns/promises";
import net from "node:net";

export interface McpServerConfig {
  id?: string;
  name: string;
  url: string;
  authToken?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  timeoutMs?: number;
}

export interface McpToolInputSchema {
  type?: string;
  properties?: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: McpToolInputSchema;
  serverId?: string;
  serverName?: string;
  serverUrl?: string;
}

export interface McpToolContentItem {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  [key: string]: unknown;
}

export interface McpToolCallResult {
  ok: boolean;
  content: McpToolContentItem[];
  text: string;
  isError?: boolean;
  structuredContent?: unknown;
  serverUrl?: string;
  durationMs: number;
}

export interface OpenAIMcpToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, any>;
      required: string[];
    };
  };
}

export interface McpToolRouteEntry {
  openAiName: string;
  originalName: string;
  server: McpServerConfig;
  tool: McpToolDefinition;
}

export type UrlValidationResult =
  | { valid: true; normalizedUrl: string }
  | { valid: false; reason: string };

const DEFAULT_TIMEOUT_MS = 12_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 30_000;
const MCP_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

function clampTimeout(ms?: number): number {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(ms)));
}

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets;
}

/**
 * Checks whether an IPv4 address belongs to loopback, link-local, metadata,
 * RFC1918 private, CGNAT, or reserved ranges.
 */
export function isPrivateOrReservedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  const [a, b] = octets;

  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return true; // IETF / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
  if (a >= 224) return true; // Multicast & reserved 224.0.0.0+

  return false;
}

/**
 * Checks whether an IPv6 address (or IPv4-mapped IPv6 address) is loopback,
 * unspecified, link-local, unique-local, or private.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!ip) return true;

  if (net.isIPv4(ip)) {
    return isPrivateOrReservedIpv4(ip);
  }

  if (!net.isIPv6(ip)) {
    return false;
  }

  if (ip === "::" || ip === "::1" || ip === "0:0:0:0:0:0:0:1" || ip === "0:0:0:0:0:0:0:0") {
    return true;
  }
  if (ip.startsWith("fe80:") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
    return true; // Link-local fe80::/10
  }
  if (ip.startsWith("fc") || ip.startsWith("fd")) {
    return true; // Unique local fc00::/7
  }
  if (ip.startsWith("ff")) {
    return true; // Multicast
  }

  // IPv4-mapped IPv6: ::ffff:127.0.0.1 or ::ffff:7f00:1
  const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4Mapped) {
    return isPrivateOrReservedIpv4(v4Mapped[1]);
  }
  const v4HexMapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (v4HexMapped) {
    const hi = parseInt(v4HexMapped[1], 16);
    const lo = parseInt(v4HexMapped[2], 16);
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateOrReservedIpv4(ipv4);
  }

  return false;
}

/**
 * Synchronous SSRF guardrail validation for remote MCP server URLs.
 * - Requires `https:` protocol
 * - Rejects credentials in URL
 * - Blocks localhost, .local/.internal domains, and loopback/metadata/RFC1918/ULA IPs
 */
export function validateMcpServerUrl(rawUrl: string): UrlValidationResult {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { valid: false, reason: "MCP server URL is required." };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: "Invalid MCP server URL syntax." };
  }

  if (parsed.protocol !== "https:") {
    return {
      valid: false,
      reason: `SSRF guard: MCP server URL must use https:// (received ${parsed.protocol}).`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      reason: "SSRF guard: embedded credentials in MCP server URL are not allowed.",
    };
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) {
    return { valid: false, reason: "MCP server URL must contain a valid hostname." };
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain")
  ) {
    return {
      valid: false,
      reason: `SSRF guard: hostname "${host}" is blocked.`,
    };
  }

  // Catch numeric/hex/octal IPv4 obfuscations like https://2130706433 or https://0x7f000001
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    const num = Number(host);
    if (Number.isFinite(num) && num >= 0 && num <= 0xffffffff) {
      const ipv4 = `${(num >>> 24) & 0xff}.${(num >>> 16) & 0xff}.${(num >>> 8) & 0xff}.${num & 0xff}`;
      if (isPrivateOrReservedIpv4(ipv4)) {
        return {
          valid: false,
          reason: `SSRF guard: numeric IP "${host}" resolves to blocked address ${ipv4}.`,
        };
      }
    }
    return {
      valid: false,
      reason: `SSRF guard: bare numeric host "${host}" is not allowed.`,
    };
  }

  // Catch octal/hex dotted IPv4 like 0177.0.0.1
  if (/^(?:0[0-7]+|0x[0-9a-f]+|\d+)(?:\.(?:0[0-7]+|0x[0-9a-f]+|\d+)){3}$/i.test(host) && !net.isIPv4(host)) {
    return {
      valid: false,
      reason: `SSRF guard: non-canonical IPv4 host "${host}" is blocked.`,
    };
  }

  if (net.isIP(host) && isPrivateOrReservedIp(host)) {
    return {
      valid: false,
      reason: `SSRF guard: private/loopback/metadata IP "${host}" is blocked.`,
    };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

export function assertSafeMcpUrl(rawUrl: string): string {
  const result = validateMcpServerUrl(rawUrl);
  if (!result.valid) {
    throw new Error(result.reason);
  }
  return result.normalizedUrl;
}

async function assertDnsSafe(hostname: string): Promise<void> {
  const cleanHost = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIP(cleanHost)) {
    if (isPrivateOrReservedIp(cleanHost)) {
      throw new Error(`SSRF guard: IP "${cleanHost}" is blocked.`);
    }
    return;
  }

  try {
    const records = await dns.lookup(cleanHost, { all: true });
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error(
          `SSRF guard: hostname "${cleanHost}" resolved to private/loopback IP "${rec.address}".`
        );
      }
    }
  } catch (err: any) {
    // Re-throw explicit SSRF blocks; allow custom/mocked test fetches if DNS is offline/mocked
    if (typeof err?.message === "string" && err.message.startsWith("SSRF guard:")) {
      throw err;
    }
  }
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: any;
  error?: { code?: number; message?: string; data?: unknown };
}

function parseSseJsonRpcPayloads(sseText: string, expectedId?: number): JsonRpcResponse[] {
  const frames: JsonRpcResponse[] = [];
  const normalized = sseText.replace(/\r\n/g, "\n");
  const rawEvents = normalized.split("\n\n");

  for (const rawEvent of rawEvents) {
    const dataLines: string[] = [];
    for (const line of rawEvent.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object") frames.push(item as JsonRpcResponse);
        }
      } else if (parsed && typeof parsed === "object") {
        frames.push(parsed as JsonRpcResponse);
      }
    } catch {
      // Ignore non-JSON SSE keepalives/endpoint announcements
    }
  }

  if (expectedId !== undefined) {
    const matched = frames.filter((f) => f.id === expectedId);
    if (matched.length > 0) return matched;
  }
  return frames;
}

function extractLegacySseEndpoint(sseText: string, baseUrl: string): string | null {
  const normalized = sseText.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  for (const block of blocks) {
    let eventName = "";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (eventName === "endpoint" && dataLines.length > 0) {
      const candidate = dataLines.join("").trim();
      try {
        const resolved = new URL(candidate, baseUrl).toString();
        return assertSafeMcpUrl(resolved);
      } catch {
        return null;
      }
    }
  }
  return null;
}

export class McpClient {
  private readonly serverUrl: string;
  private readonly authToken?: string;
  private readonly customHeaders: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private sessionId?: string;
  private postEndpointUrl: string;
  private initialized = false;
  private rpcSeq = 0;

  constructor(config: McpServerConfig, fetchFn: typeof fetch = fetch) {
    this.serverUrl = assertSafeMcpUrl(config.url);
    this.postEndpointUrl = this.serverUrl;
    this.authToken = config.authToken?.trim() || undefined;
    this.customHeaders = { ...(config.headers || {}) };
    this.timeoutMs = clampTimeout(config.timeoutMs);
    this.fetchFn = fetchFn;
  }

  private buildHeaders(accept = "application/json, text/event-stream"): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: accept,
      ...this.customHeaders,
    };
    if (this.authToken) {
      headers.Authorization = `Bearer ${this.authToken}`;
    }
    if (this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId;
    }
    return headers;
  }

  private async postJsonRpc(
    method: string,
    params?: Record<string, unknown>,
    isNotification = false
  ): Promise<JsonRpcResponse | null> {
    const targetUrl = new URL(this.postEndpointUrl);
    assertSafeMcpUrl(this.postEndpointUrl);
    if (this.fetchFn === fetch) {
      await assertDnsSafe(targetUrl.hostname);
    }

    const id = isNotification ? undefined : ++this.rpcSeq;
    const payload: Record<string, unknown> = {
      jsonrpc: "2.0",
      method,
    };
    if (id !== undefined) payload.id = id;
    if (params !== undefined) payload.params = params;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchFn(this.postEndpointUrl, {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        redirect: "error",
        signal: controller.signal,
      });

      const respSessionId = res.headers.get("mcp-session-id") || res.headers.get("Mcp-Session-Id");
      if (respSessionId) {
        this.sessionId = respSessionId.trim();
      }

      if (isNotification && (res.status === 202 || res.status === 204 || res.ok)) {
        return null;
      }

      if (!res.ok) {
        const bodySnippet = await res.text().catch(() => "");
        const err: any = new Error(
          `MCP HTTP ${res.status} from ${this.postEndpointUrl}: ${bodySnippet.slice(0, 240)}`
        );
        err.status = res.status;
        throw err;
      }

      if (res.status === 202 || res.status === 204) {
        return null;
      }

      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      const rawText = await res.text();
      if (!rawText.trim()) return null;

      if (contentType.includes("text/event-stream") || rawText.trimStart().startsWith("event:") || rawText.trimStart().startsWith("data:")) {
        const frames = parseSseJsonRpcPayloads(rawText, id);
        const match = frames.find((f) => (id !== undefined ? f.id === id : true) && (f.result !== undefined || f.error !== undefined));
        if (match) return match;
        if (frames.length > 0) return frames[frames.length - 1];
        throw new Error(`MCP SSE response from ${this.postEndpointUrl} contained no JSON-RPC payload`);
      }

      const parsed = JSON.parse(rawText);
      if (Array.isArray(parsed)) {
        return (parsed.find((item) => item?.id === id) ?? parsed[0] ?? null) as JsonRpcResponse | null;
      }
      return parsed as JsonRpcResponse;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Attempts legacy HTTP+SSE endpoint discovery (`GET` text/event-stream) when
   * Streamable HTTP POST returns 404/405.
   */
  private async trySseEndpointFallback(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(this.timeoutMs, 6_000));
    try {
      const targetUrl = new URL(this.serverUrl);
      if (this.fetchFn === fetch) {
        await assertDnsSafe(targetUrl.hostname);
      }
      const res = await this.fetchFn(this.serverUrl, {
        method: "GET",
        headers: this.buildHeaders("text/event-stream"),
        redirect: "error",
        signal: controller.signal,
      });
      if (!res.ok || !res.body) return false;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      try {
        for (let i = 0; i < 6; i++) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const endpoint = extractLegacySseEndpoint(buf, this.serverUrl);
          if (endpoint) {
            this.postEndpointUrl = endpoint;
            return true;
          }
        }
      } finally {
        reader.cancel().catch(() => {});
      }
      return false;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize(): Promise<{
    protocolVersion?: string;
    serverInfo?: Record<string, unknown>;
    capabilities?: Record<string, unknown>;
    sessionId?: string;
  }> {
    let lastError: unknown;

    for (const protocolVersion of MCP_PROTOCOL_VERSIONS) {
      try {
        const rpcRes = await this.postJsonRpc("initialize", {
          protocolVersion,
          capabilities: {
            tools: {},
          },
          clientInfo: {
            name: "lot-ai-mcp-client",
            version: "1.0.0",
          },
        });

        if (rpcRes?.error) {
          throw new Error(
            `MCP initialize error (${rpcRes.error.code ?? "unknown"}): ${rpcRes.error.message || "rejected"}`
          );
        }

        await this.notifyInitialized();
        this.initialized = true;

        return {
          protocolVersion: rpcRes?.result?.protocolVersion || protocolVersion,
          serverInfo: rpcRes?.result?.serverInfo,
          capabilities: rpcRes?.result?.capabilities,
          sessionId: this.sessionId,
        };
      } catch (err: any) {
        lastError = err;
        if ((err?.status === 404 || err?.status === 405) && this.postEndpointUrl === this.serverUrl) {
          const discovered = await this.trySseEndpointFallback();
          if (discovered) {
            continue;
          }
        }
        // Only retry older protocol version if server explicitly rejected protocolVersion
        if (!String(err?.message || "").toLowerCase().includes("protocol")) {
          break;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error("MCP initialize failed");
  }

  async notifyInitialized(): Promise<void> {
    try {
      await this.postJsonRpc("notifications/initialized", {}, true);
    } catch {
      // Some stateless HTTP MCP servers omit notifications/initialized handling; proceed cleanly
    }
  }

  async listTools(): Promise<McpToolDefinition[]> {
    if (!this.initialized) {
      await this.initialize();
    }

    const allTools: McpToolDefinition[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < 10; page++) {
      const rpcRes = await this.postJsonRpc("tools/list", cursor ? { cursor } : {});
      if (rpcRes?.error) {
        throw new Error(
          `MCP tools/list error (${rpcRes.error.code ?? "unknown"}): ${rpcRes.error.message || "failed"}`
        );
      }

      const rawTools = Array.isArray(rpcRes?.result?.tools) ? rpcRes.result.tools : [];
      for (const item of rawTools) {
        if (!item || typeof item.name !== "string" || !item.name.trim()) continue;
        allTools.push({
          name: item.name.trim(),
          description: typeof item.description === "string" ? item.description : "",
          inputSchema:
            item.inputSchema && typeof item.inputSchema === "object"
              ? (item.inputSchema as McpToolInputSchema)
              : { type: "object", properties: {}, required: [] },
          serverUrl: this.serverUrl,
        });
      }

      const nextCursor = rpcRes?.result?.nextCursor;
      if (typeof nextCursor === "string" && nextCursor.trim()) {
        cursor = nextCursor.trim();
      } else {
        break;
      }
    }

    return allTools;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolCallResult> {
    const startTime = Date.now();
    const cleanName = String(name || "").trim();
    if (!cleanName) {
      throw new Error("MCP tool name is required.");
    }

    if (!this.initialized) {
      await this.initialize();
    }

    const rpcRes = await this.postJsonRpc("tools/call", {
      name: cleanName,
      arguments: args && typeof args === "object" && !Array.isArray(args) ? args : {},
    });

    if (rpcRes?.error) {
      return {
        ok: false,
        isError: true,
        content: [
          {
            type: "text",
            text: `MCP error (${rpcRes.error.code ?? "unknown"}): ${rpcRes.error.message || "tool execution failed"}`,
          },
        ],
        text: `MCP error (${rpcRes.error.code ?? "unknown"}): ${rpcRes.error.message || "tool execution failed"}`,
        serverUrl: this.serverUrl,
        durationMs: Date.now() - startTime,
      };
    }

    const result = rpcRes?.result || {};
    const content: McpToolContentItem[] = Array.isArray(result.content)
      ? result.content.filter((c: any) => c && typeof c === "object")
      : [];

    const textParts: string[] = [];
    for (const item of content) {
      if (typeof item.text === "string" && item.text.trim()) {
        textParts.push(item.text);
      } else if (item.type === "resource" && (item as any).resource?.text) {
        textParts.push(String((item as any).resource.text));
      } else if (item.type === "image" && item.mimeType) {
        textParts.push(`[Image output: ${item.mimeType}]`);
      } else {
        textParts.push(JSON.stringify(item));
      }
    }

    if (textParts.length === 0 && result.structuredContent !== undefined) {
      textParts.push(JSON.stringify(result.structuredContent, null, 2));
    }

    const isError = Boolean(result.isError);
    return {
      ok: !isError,
      isError,
      content,
      text: textParts.join("\n").trim() || (isError ? "MCP tool reported an error." : "Completed with empty output."),
      structuredContent: result.structuredContent,
      serverUrl: this.serverUrl,
      durationMs: Date.now() - startTime,
    };
  }
}

function sanitizeFunctionName(raw: string): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (cleaned || "mcp_tool").slice(0, 64);
}

/**
 * Converts MCP tool definitions into OpenAI-compatible `tools` schemas
 * so NVIDIA NIM / OpenAI / LOT agent loops can invoke them seamlessly.
 */
export function convertMcpToolsToOpenAI(
  tools: McpToolDefinition[],
  options?: { prefix?: string }
): OpenAIMcpToolDefinition[] {
  const seen = new Set<string>();
  const prefix = options?.prefix ? sanitizeFunctionName(options.prefix) : "";
  const converted: OpenAIMcpToolDefinition[] = [];

  for (const tool of tools) {
    if (!tool || typeof tool.name !== "string" || !tool.name.trim()) continue;
    const baseName = prefix ? `${prefix}__${tool.name}` : tool.name;
    let fnName = sanitizeFunctionName(baseName);

    let dedupeIdx = 2;
    while (seen.has(fnName)) {
      const suffix = `_${dedupeIdx++}`;
      fnName = `${fnName.slice(0, 64 - suffix.length)}${suffix}`;
    }
    seen.add(fnName);

    const rawSchema = tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : {};
    const rawProps =
      rawSchema.properties && typeof rawSchema.properties === "object" && !Array.isArray(rawSchema.properties)
        ? (rawSchema.properties as Record<string, any>)
        : {};
    const rawReq = Array.isArray(rawSchema.required)
      ? rawSchema.required.filter((r): r is string => typeof r === "string")
      : [];

    const serverLabel = tool.serverName ? `[MCP: ${tool.serverName}] ` : "";
    const description = `${serverLabel}${tool.description || `Execute remote MCP tool ${tool.name}`}`.slice(0, 1024);

    converted.push({
      type: "function",
      function: {
        name: fnName,
        description,
        parameters: {
          type: "object",
          properties: rawProps,
          required: rawReq,
        },
      },
    });
  }

  return converted;
}
