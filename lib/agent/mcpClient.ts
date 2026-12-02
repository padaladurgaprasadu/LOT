/**
 * LOT Code Model Context Protocol (MCP) Client
 * Standardized connector for external tools, databases, and services via JSON-RPC 2.0
 * (Streamable HTTP / SSE endpoints + built-in local security audit dispatch).
 */

import { isSafePublicUrl } from "@/lib/intelligence/policyGuard";
import { auditCodeSecurity } from "@/lib/security/strixSecurityAuditor";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, any>;
  serverId?: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: "stdio" | "sse" | "http" | "websocket";
  endpoint?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
}

export interface McpToolCallResult {
  ok: boolean;
  content: any;
  error?: string;
}

export class McpClientManager {
  private servers: Map<string, McpServerConfig> = new Map();
  private tools: Map<string, McpTool> = new Map();
  private rpcId = 1;

  constructor() {
    this.registerDefaultTools();
  }

  private registerDefaultTools() {
    this.tools.set("github_mcp", {
      name: "github_mcp",
      description: "Manage repository issues, pull requests, commits, and branch workflows.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create_pr", "review_pr", "read_issue"] },
          repo: { type: "string" },
        },
      },
    });

    this.tools.set("strix_security_mcp", {
      name: "strix_security_mcp",
      description: "Run automated static security, secret-leak, and Supabase RLS vulnerability scans.",
      inputSchema: {
        type: "object",
        properties: {
          targetPath: { type: "string" },
          code: { type: "string" },
        },
      },
    });
  }

  public listTools(): McpTool[] {
    return Array.from(this.tools.values());
  }

  public registerServer(config: McpServerConfig) {
    this.servers.set(config.id, config);
  }

  private async sendJsonRpc(
    server: McpServerConfig,
    method: string,
    params: Record<string, any> = {}
  ): Promise<any> {
    if (!server.endpoint || !isSafePublicUrl(server.endpoint)) {
      throw new Error(`MCP server "${server.id}" has missing or disallowed endpoint URL.`);
    }

    const id = this.rpcId++;
    const res = await fetch(server.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(server.headers || {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      throw new Error(`MCP HTTP ${res.status} calling ${method} on ${server.name}`);
    }

    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("text/event-stream")) {
      const raw = await res.text();
      const lines = raw.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (line.startsWith("data:")) {
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          const parsed = JSON.parse(payload);
          if (parsed.error) throw new Error(parsed.error.message || "MCP RPC error");
          if (parsed.result !== undefined) return parsed.result;
        }
      }
      throw new Error("MCP SSE stream returned no JSON-RPC result.");
    }

    const json = await res.json();
    if (json?.error) {
      throw new Error(json.error.message || "MCP RPC error");
    }
    return json?.result;
  }

  /**
   * Lazily discovers remote tools from a registered HTTP/SSE MCP server via JSON-RPC `tools/list`.
   */
  public async discoverTools(serverId: string): Promise<McpTool[]> {
    const server = this.servers.get(serverId);
    if (!server) {
      throw new Error(`Unknown MCP server "${serverId}".`);
    }

    const result = await this.sendJsonRpc(server, "tools/list", {});
    const remoteTools: McpTool[] = Array.isArray(result?.tools)
      ? result.tools.map((t: any) => ({
          name: String(t.name),
          description: String(t.description || ""),
          inputSchema: t.inputSchema || { type: "object", properties: {} },
          serverId,
        }))
      : [];

    for (const tool of remoteTools) {
      this.tools.set(tool.name, tool);
    }
    return remoteTools;
  }

  /**
   * Executes a registered local built-in tool or dispatches `tools/call` over JSON-RPC to its MCP server.
   */
  public async callTool(
    name: string,
    args: Record<string, any> = {}
  ): Promise<McpToolCallResult> {
    if (name === "strix_security_mcp") {
      const code = typeof args.code === "string" ? args.code : "";
      const targetPath = typeof args.targetPath === "string" ? args.targetPath : "input.ts";
      if (!code.trim()) {
        return { ok: false, content: null, error: "Provide `code` string to scan." };
      }
      const findings = auditCodeSecurity(code, targetPath);
      return { ok: true, content: { file: targetPath, findings } };
    }

    const tool = this.tools.get(name);
    const server = tool?.serverId ? this.servers.get(tool.serverId) : undefined;
    if (!server) {
      return {
        ok: false,
        content: null,
        error: `MCP tool "${name}" is not bound to an active remote server.`,
      };
    }

    try {
      const result = await this.sendJsonRpc(server, "tools/call", {
        name,
        arguments: args,
      });
      return { ok: true, content: result };
    } catch (err: any) {
      return {
        ok: false,
        content: null,
        error: err?.message || "MCP tool execution failed",
      };
    }
  }
}

export const globalMcpManager = new McpClientManager();
