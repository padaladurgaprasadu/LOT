/**
 * LOT Remote MCP Gateway API Route (app/api/mcp/route.ts)
 *
 * Exposes authenticated GET / POST endpoints for:
 * - Listing pre-configured MCP presets (Hugging Face Official MCP + custom presets)
 * - SSRF-validated remote MCP tool discovery (`list_tools` / `discover`)
 * - Bounded remote MCP tool execution (`call_tool` / `call`)
 * - URL SSRF guardrail validation (`validate_url`)
 */

import { NextResponse } from "next/server";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import { McpClient, convertMcpToolsToOpenAI, validateMcpServerUrl } from "@/lib/mcp/mcpClient";
import {
  HUGGING_FACE_MCP_URL,
  MCP_PRESET_SERVERS,
  McpRuntimeConfig,
  discoverMcpToolsForConfig,
  getEnvHfToken,
} from "@/lib/mcp/mcpRegistry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const security = await enforceStrictApiSecurity(req, {
    routeTag: "mcp",
    requireAuth: true,
    authRpm: 30,
  });
  if (!security.ok) {
    return security.response;
  }

  const url = new URL(req.url);
  const shouldDiscover = url.searchParams.get("discover") === "true";
  const hfMcpEnabled = url.searchParams.get("hfMcpEnabled") !== "false";

  const basePayload = {
    presets: MCP_PRESET_SERVERS,
    hfTokenConfigured: Boolean(getEnvHfToken()),
    capabilities: ["list_tools", "call_tool", "validate_url"],
  };

  if (!shouldDiscover) {
    return NextResponse.json(basePayload, {
      status: 200,
      headers: security.rateHeaders,
    });
  }

  const discovery = await discoverMcpToolsForConfig({ hfMcpEnabled });
  return NextResponse.json(
    {
      ...basePayload,
      tools: discovery.tools,
      openAiTools: discovery.openAiTools,
      servers: discovery.servers,
    },
    {
      status: 200,
      headers: security.rateHeaders,
    }
  );
}

export async function POST(req: Request): Promise<Response> {
  const security = await enforceStrictApiSecurity(req, {
    routeTag: "mcp",
    requireAuth: true,
    authRpm: 30,
  });
  if (!security.ok) {
    return security.response;
  }

  let body: any;
  try {
    const raw = await req.text();
    if (!raw || !raw.trim()) {
      return NextResponse.json(
        { error: "Invalid JSON payload" },
        { status: 400, headers: security.rateHeaders }
      );
    }
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload" },
      { status: 400, headers: security.rateHeaders }
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Request body must be a JSON object" },
      { status: 400, headers: security.rateHeaders }
    );
  }

  const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
  if (!action) {
    return NextResponse.json(
      { error: 'Missing required "action" field (list_tools, call_tool, or validate_url)' },
      { status: 400, headers: security.rateHeaders }
    );
  }

  if (action === "validate_url") {
    const serverUrl = typeof body.serverUrl === "string" ? body.serverUrl : typeof body.url === "string" ? body.url : "";
    const validation = validateMcpServerUrl(serverUrl);
    if (!validation.valid) {
      return NextResponse.json(
        { valid: false, error: validation.reason },
        { status: 400, headers: security.rateHeaders }
      );
    }
    return NextResponse.json(
      { valid: true, normalizedUrl: validation.normalizedUrl },
      { status: 200, headers: security.rateHeaders }
    );
  }

  if (action === "list_tools" || action === "discover") {
    const explicitUrl = typeof body.serverUrl === "string" ? body.serverUrl.trim() : "";

    if (explicitUrl) {
      const check = validateMcpServerUrl(explicitUrl);
      if (!check.valid) {
        return NextResponse.json(
          { error: check.reason },
          { status: 400, headers: security.rateHeaders }
        );
      }

      const authToken =
        typeof body.authToken === "string" && body.authToken.trim()
          ? body.authToken.trim()
          : check.normalizedUrl.startsWith(HUGGING_FACE_MCP_URL)
            ? getEnvHfToken()
            : undefined;

      try {
        const client = new McpClient({
          name: typeof body.serverName === "string" && body.serverName.trim() ? body.serverName.trim() : "Remote MCP",
          url: check.normalizedUrl,
          authToken,
          timeoutMs: 12_000,
        });
        const tools = await client.listTools();
        const openAiTools = convertMcpToolsToOpenAI(tools);
        return NextResponse.json(
          {
            ok: true,
            serverUrl: check.normalizedUrl,
            tools,
            openAiTools,
          },
          { status: 200, headers: security.rateHeaders }
        );
      } catch (err: any) {
        return NextResponse.json(
          {
            ok: false,
            error: err?.message || "Failed to list tools from remote MCP server",
          },
          { status: 502, headers: security.rateHeaders }
        );
      }
    }

    const customServers = Array.isArray(body.customServers) ? body.customServers : [];
    for (const srv of customServers) {
      if (srv && typeof srv.url === "string" && srv.enabled !== false) {
        const check = validateMcpServerUrl(srv.url);
        if (!check.valid) {
          return NextResponse.json(
            { error: check.reason },
            { status: 400, headers: security.rateHeaders }
          );
        }
      }
    }

    const config: McpRuntimeConfig = {
      hfMcpEnabled: body.hfMcpEnabled !== false,
      hfToken: typeof body.hfToken === "string" ? body.hfToken : undefined,
      customServers,
    };

    const discovery = await discoverMcpToolsForConfig(config);
    return NextResponse.json(
      {
        ok: discovery.servers.some((s) => s.ok),
        tools: discovery.tools,
        openAiTools: discovery.openAiTools,
        servers: discovery.servers,
      },
      { status: 200, headers: security.rateHeaders }
    );
  }

  if (action === "call_tool" || action === "call") {
    const serverUrl = typeof body.serverUrl === "string" ? body.serverUrl.trim() : HUGGING_FACE_MCP_URL;
    const check = validateMcpServerUrl(serverUrl);
    if (!check.valid) {
      return NextResponse.json(
        { error: check.reason },
        { status: 400, headers: security.rateHeaders }
      );
    }

    const toolName = typeof body.toolName === "string" ? body.toolName.trim() : "";
    if (!toolName) {
      return NextResponse.json(
        { error: 'Missing required "toolName" field' },
        { status: 400, headers: security.rateHeaders }
      );
    }

    const args =
      body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
        ? (body.arguments as Record<string, unknown>)
        : {};

    const authToken =
      typeof body.authToken === "string" && body.authToken.trim()
        ? body.authToken.trim()
        : check.normalizedUrl.startsWith(HUGGING_FACE_MCP_URL)
          ? getEnvHfToken()
          : undefined;

    try {
      const client = new McpClient({
        name: typeof body.serverName === "string" && body.serverName.trim() ? body.serverName.trim() : "Remote MCP",
        url: check.normalizedUrl,
        authToken,
        timeoutMs: 15_000,
      });
      const result = await client.callTool(toolName, args);
      return NextResponse.json(
        { ok: result.ok, result },
        { status: 200, headers: security.rateHeaders }
      );
    } catch (err: any) {
      return NextResponse.json(
        {
          ok: false,
          error: err?.message || "MCP tool execution failed",
        },
        { status: 502, headers: security.rateHeaders }
      );
    }
  }

  return NextResponse.json(
    { error: `Unsupported action "${action}". Expected list_tools, call_tool, or validate_url.` },
    { status: 400, headers: security.rateHeaders }
  );
}
