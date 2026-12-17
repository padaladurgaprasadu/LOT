/**
 * LOT MCP Server Registry & Multi-Server Discovery (lib/mcp/mcpRegistry.ts)
 *
 * Pre-configures Hugging Face Official MCP (`https://huggingface.co/mcp`)
 * with optional Bearer token (`process.env.HF_TOKEN` or user BYOK token)
 * alongside user-supplied custom remote MCP servers.
 */

import {
  McpClient,
  McpServerConfig,
  McpToolCallResult,
  McpToolDefinition,
  McpToolRouteEntry,
  OpenAIMcpToolDefinition,
  convertMcpToolsToOpenAI,
  validateMcpServerUrl,
} from "./mcpClient";

export const HUGGING_FACE_MCP_URL = "https://huggingface.co/mcp";

export interface McpPresetMetadata {
  id: string;
  name: string;
  url: string;
  description: string;
  isBuiltIn: boolean;
  optionalAuthEnvVar?: string;
  category: "ai_hub" | "media" | "custom";
}

export const HUGGING_FACE_MCP_PRESET: McpPresetMetadata = {
  id: "huggingface",
  name: "Hugging Face Official MCP",
  url: HUGGING_FACE_MCP_URL,
  description:
    "Search Hugging Face Hub models, datasets, Spaces, research papers, and invoke Gradio/Inference MCP tools.",
  isBuiltIn: true,
  optionalAuthEnvVar: "HF_TOKEN",
  category: "ai_hub",
};

export const MCP_PRESET_SERVERS: McpPresetMetadata[] = [
  HUGGING_FACE_MCP_PRESET,
];

export interface McpCustomServerInput {
  id?: string;
  name: string;
  url: string;
  authToken?: string;
  enabled?: boolean;
}

export interface McpRuntimeConfig {
  hfMcpEnabled?: boolean;
  hfToken?: string;
  customServers?: McpCustomServerInput[];
  /** Consolidate >5 MCP tool schemas behind a single compact `mcp_code_exec` runner (OpenCode Code Mode). */
  codeMode?: boolean;
}

export interface McpServerStatus {
  id: string;
  name: string;
  url: string;
  ok: boolean;
  toolCount: number;
  error?: string;
}

export interface McpDiscoveryResult {
  tools: McpToolDefinition[];
  openAiTools: OpenAIMcpToolDefinition[];
  routeMap: Map<string, McpToolRouteEntry>;
  servers: McpServerStatus[];
}

export function getEnvHfToken(): string | undefined {
  const token =
    process.env.HF_TOKEN ||
    process.env.HUGGINGFACE_API_KEY ||
    process.env.HF_API_KEY ||
    "";
  return token.trim() || undefined;
}

function slugifyServerName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (slug || "mcp").slice(0, 18);
}

/**
 * Resolves enabled, SSRF-validated MCP servers from runtime config.
 * Invalid/blocked custom server URLs are returned in `rejected` so callers can report them cleanly.
 */
export function resolveEnabledMcpServers(config?: McpRuntimeConfig): {
  servers: McpServerConfig[];
  rejected: Array<{ name: string; url: string; reason: string }>;
} {
  const servers: McpServerConfig[] = [];
  const rejected: Array<{ name: string; url: string; reason: string }> = [];
  const seenUrls = new Set<string>();

  if (config?.hfMcpEnabled) {
    const token = config.hfToken?.trim() || getEnvHfToken();
    servers.push({
      id: HUGGING_FACE_MCP_PRESET.id,
      name: HUGGING_FACE_MCP_PRESET.name,
      url: HUGGING_FACE_MCP_URL,
      authToken: token,
      enabled: true,
      timeoutMs: 12_000,
    });
    seenUrls.add(HUGGING_FACE_MCP_URL);
  }

  if (Array.isArray(config?.customServers)) {
    for (let i = 0; i < config.customServers.length; i++) {
      const custom = config.customServers[i];
      if (!custom || custom.enabled === false) continue;
      const rawUrl = typeof custom.url === "string" ? custom.url.trim() : "";
      const name = (typeof custom.name === "string" && custom.name.trim()) || `Custom MCP ${i + 1}`;
      if (!rawUrl) {
        rejected.push({ name, url: rawUrl, reason: "MCP server URL is required." });
        continue;
      }

      const check = validateMcpServerUrl(rawUrl);
      if (!check.valid) {
        rejected.push({ name, url: rawUrl, reason: check.reason });
        continue;
      }

      if (seenUrls.has(check.normalizedUrl)) continue;
      seenUrls.add(check.normalizedUrl);

      servers.push({
        id: custom.id || `custom_${i + 1}`,
        name,
        url: check.normalizedUrl,
        authToken: typeof custom.authToken === "string" ? custom.authToken.trim() || undefined : undefined,
        enabled: true,
        timeoutMs: 12_000,
      });
    }
  }

  return { servers, rejected };
}

/**
 * Discovers tools across all enabled MCP servers in parallel with bounded timeouts.
 */
export async function discoverMcpToolsForConfig(
  config?: McpRuntimeConfig,
  options?: { timeoutMs?: number; fetchFn?: typeof fetch }
): Promise<McpDiscoveryResult> {
  const { servers, rejected } = resolveEnabledMcpServers(config);
  const allTools: McpToolDefinition[] = [];
  const allOpenAiTools: OpenAIMcpToolDefinition[] = [];
  const routeMap = new Map<string, McpToolRouteEntry>();
  const statuses: McpServerStatus[] = rejected.map((r, idx) => ({
    id: `rejected_${idx + 1}`,
    name: r.name,
    url: r.url,
    ok: false,
    toolCount: 0,
    error: r.reason,
  }));

  if (servers.length === 0) {
    return {
      tools: allTools,
      openAiTools: allOpenAiTools,
      routeMap,
      servers: statuses,
    };
  }

  const results = await Promise.all(
    servers.map(async (server) => {
      try {
        const client = new McpClient(
          {
            ...server,
            timeoutMs: options?.timeoutMs ?? server.timeoutMs ?? 12_000,
          },
          options?.fetchFn
        );
        const tools = await client.listTools();
        const taggedTools = tools.map((t) => ({
          ...t,
          serverId: server.id,
          serverName: server.name,
          serverUrl: server.url,
        }));
        return { server, ok: true as const, tools: taggedTools };
      } catch (err: any) {
        return {
          server,
          ok: false as const,
          tools: [] as McpToolDefinition[],
          error: err?.message || "Failed to connect to MCP server",
        };
      }
    })
  );

  for (const res of results) {
    statuses.push({
      id: res.server.id || slugifyServerName(res.server.name),
      name: res.server.name,
      url: res.server.url,
      ok: res.ok,
      toolCount: res.tools.length,
      ...(res.ok ? {} : { error: res.error }),
    });

    if (!res.ok || res.tools.length === 0) continue;

    const prefix = `mcp__${slugifyServerName(res.server.id || res.server.name)}`;
    const openAiForServer = convertMcpToolsToOpenAI(res.tools, { prefix });

    for (let i = 0; i < res.tools.length; i++) {
      const rawTool = res.tools[i];
      const openAiTool = openAiForServer[i];
      if (!openAiTool) continue;

      let finalOpenAiName = openAiTool.function.name;
      let suffix = 2;
      while (routeMap.has(finalOpenAiName)) {
        const tag = `_${suffix++}`;
        finalOpenAiName = `${openAiTool.function.name.slice(0, 64 - tag.length)}${tag}`;
      }
      openAiTool.function.name = finalOpenAiName;

      allTools.push(rawTool);
      allOpenAiTools.push(openAiTool);
      routeMap.set(finalOpenAiName, {
        openAiName: finalOpenAiName,
        originalName: rawTool.name,
        server: res.server,
        tool: rawTool,
      });
    }
  }

  return {
    tools: allTools,
    openAiTools: allOpenAiTools,
    routeMap,
    servers: statuses,
  };
}

/**
 * Executes a discovered MCP tool by its OpenAI-aliased name or original name.
 */
export async function callMcpToolByRoute(
  routeMap: Map<string, McpToolRouteEntry>,
  requestedToolName: string,
  args: Record<string, unknown> = {},
  options?: { timeoutMs?: number; fetchFn?: typeof fetch }
): Promise<McpToolCallResult> {
  const cleanName = String(requestedToolName || "").trim();
  let entry = routeMap.get(cleanName);

  if (!entry) {
    const lower = cleanName.toLowerCase();
    for (const candidate of routeMap.values()) {
      if (
        candidate.openAiName.toLowerCase() === lower ||
        candidate.originalName.toLowerCase() === lower
      ) {
        entry = candidate;
        break;
      }
    }
  }

  if (!entry) {
    throw new Error(`Unknown MCP tool: ${requestedToolName}`);
  }

  const client = new McpClient(
    {
      ...entry.server,
      timeoutMs: options?.timeoutMs ?? entry.server.timeoutMs ?? 15_000,
    },
    options?.fetchFn
  );
  return client.callTool(entry.originalName, args);
}

export const MCP_CODE_EXEC_TOOL_NAME = "mcp_code_exec";

export interface McpCodeModeCallItem {
  tool: string;
  args?: Record<string, unknown>;
}

/**
 * OpenCode-style Code Mode wrapper: collapses large multi-server MCP tool lists into
 * a single compact OpenAI tool schema to preserve KV-cache/prompt token budget.
 */
export function buildMcpCodeModeTool(openAiTools: OpenAIMcpToolDefinition[]): OpenAIMcpToolDefinition {
  const sampleNames = openAiTools
    .slice(0, 12)
    .map((t) => t.function.name)
    .join(", ");
  return {
    type: "function",
    function: {
      name: MCP_CODE_EXEC_TOOL_NAME,
      description:
        `[MCP Code Mode] Execute up to 6 connected remote MCP tools sequentially in one turn (${openAiTools.length} available, e.g. ${sampleNames}).`,
      parameters: {
        type: "object",
        properties: {
          calls: {
            type: "array",
            description: "Ordered list of MCP tool calls to invoke (max 6).",
            items: {
              type: "object",
              properties: {
                tool: { type: "string", description: "Registered MCP tool name." },
                args: { type: "object", description: "Arguments for the MCP tool." },
              },
              required: ["tool"],
            },
          },
        },
        required: ["calls"],
      },
    },
  };
}

export function formatMcpCodeModeDirectory(routeMap: Map<string, McpToolRouteEntry>, limit = 25): string {
  const lines: string[] = [];
  let count = 0;
  for (const entry of routeMap.values()) {
    if (count >= limit) {
      lines.push(`- ... (+${routeMap.size - limit} more MCP tools)`);
      break;
    }
    const desc = (entry.tool.description || entry.originalName).replace(/\s+/g, " ").slice(0, 120);
    lines.push(`- ${entry.openAiName} (${entry.server.name}): ${desc}`);
    count++;
  }
  return lines.join("\n");
}

export async function executeMcpCodeModeBatch(
  routeMap: Map<string, McpToolRouteEntry>,
  calls: McpCodeModeCallItem[],
  options?: {
    timeoutMs?: number;
    maxCalls?: number;
    fetchFn?: typeof fetch;
    authorizeCall?: (toolName: string, args: Record<string, unknown>) => { allowed: boolean; reason?: string };
  }
): Promise<{
  ok: boolean;
  results: Array<{ tool: string; ok: boolean; text: string; durationMs: number }>;
}> {
  const maxCalls = Math.max(1, Math.min(options?.maxCalls ?? 6, 10));
  const bounded = Array.isArray(calls) ? calls.slice(0, maxCalls) : [];
  const results: Array<{ tool: string; ok: boolean; text: string; durationMs: number }> = [];
  let allOk = bounded.length > 0;

  for (const item of bounded) {
    const toolName = String(item?.tool || "").trim();
    const args = item?.args && typeof item.args === "object" && !Array.isArray(item.args) ? item.args : {};
    if (!toolName) {
      allOk = false;
      results.push({ tool: "(empty)", ok: false, text: "Missing MCP tool name.", durationMs: 0 });
      continue;
    }

    if (options?.authorizeCall) {
      const auth = options.authorizeCall(toolName, args);
      if (!auth.allowed) {
        allOk = false;
        results.push({
          tool: toolName,
          ok: false,
          text: auth.reason || `Blocked by HITL Guard: ${toolName}`,
          durationMs: 0,
        });
        continue;
      }
    }

    try {
      const res = await callMcpToolByRoute(routeMap, toolName, args, {
        timeoutMs: options?.timeoutMs ?? 15_000,
        fetchFn: options?.fetchFn,
      });
      if (!res.ok) allOk = false;
      results.push({ tool: toolName, ok: res.ok, text: res.text, durationMs: res.durationMs });
    } catch (err: any) {
      allOk = false;
      results.push({
        tool: toolName,
        ok: false,
        text: err?.message || "MCP call failed",
        durationMs: 0,
      });
    }
  }

  return { ok: allOk, results };
}
