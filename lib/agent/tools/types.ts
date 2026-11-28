import type { LotAgentMode } from "../modes";
import type { LotCodeWorkspace } from "../lotCodeWorkspace";
import type { ChatMessage } from "../modelClient";
import type { RollbackManager } from "../../diff/rollbackManager";
import { AgentWorkspace, isAgentWorkspace } from "../../workspace/types";
import { VirtualWorkspace } from "../../workspace/virtualWorkspace";

export interface ToolContext {
  workspace: AgentWorkspace | LotCodeWorkspace;
  readFiles?: Set<string>;
  rollbackManager?: RollbackManager;
  mode?: LotAgentMode | string;
  stage2Confirmed?: boolean;
  approvalToken?: string;
  complete?: (messages: ChatMessage[]) => Promise<string>;
  messages?: ChatMessage[];
  depth?: number;
  maxSubagentDepth?: number;
  onEvent?: (event: any) => void;
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<
      string,
      {
        type: string;
        description: string;
        enum?: string[];
        items?: { type: string };
      }
    >;
    required: string[];
  };
}

/**
 * Normalizes relative workspace paths consistently across tool calls and read-before-edit tracking.
 * Deliberately preserves `..` segments so workspace path-traversal guards still fire.
 */
export function normalizeToolPath(rawPath: string, workspaceMode?: string): string {
  if (typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  if (!trimmed) return "";
  if (trimmed === ".") return ".";
  const hasLeadingSlash = trimmed.startsWith("/");
  const parts = trimmed.split("/").filter((seg) => seg !== "" && seg !== ".");
  let normalized = parts.join("/");
  if (hasLeadingSlash && workspaceMode !== "virtual") {
    normalized = "/" + normalized;
  }
  if (!normalized && (trimmed === "./" || trimmed.startsWith("./"))) {
    return ".";
  }
  return normalized;
}

export function toAgentWorkspace(ws: AgentWorkspace | LotCodeWorkspace): AgentWorkspace {
  return isAgentWorkspace(ws) ? ws : new VirtualWorkspace(ws);
}
