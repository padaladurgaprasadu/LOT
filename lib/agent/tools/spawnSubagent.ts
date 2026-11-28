import { spawnSubagent as executeSubagent, SubagentResult, SubagentRole, SUBAGENT_PROMPTS } from "../subagents";
import { ToolContext, ToolSchema } from "./types";

export interface SpawnSubagentInput {
  role: SubagentRole;
  prompt: string;
  targetFiles?: string[];
  maxIterations?: number;
}

export type SpawnSubagentOutput = SubagentResult;

const VALID_ROLES = Object.keys(SUBAGENT_PROMPTS) as SubagentRole[];

export const SPAWN_SUBAGENT_TOOL_SCHEMA: ToolSchema = {
  name: "spawn_subagent",
  description:
    "Delegate a focused subtask to an isolated subagent context window (fresh ChatMessage[] and readFiles tracking). Read-only roles (researcher, security_auditor) cannot mutate files or execute commands.",
  parameters: {
    type: "object",
    properties: {
      role: {
        type: "string",
        description: "Subagent specialization role.",
        enum: VALID_ROLES,
      },
      prompt: { type: "string", description: "Self-contained English task description for the subagent." },
      targetFiles: {
        type: "array",
        items: { type: "string" },
        description: "Optional list of workspace file paths to inspect first.",
      },
      maxIterations: { type: "number", description: "Optional maximum iteration count for the subagent loop." },
    },
    required: ["role", "prompt"],
  },
};

export async function spawnSubagentTool(
  input: SpawnSubagentInput,
  ctx: ToolContext
): Promise<SpawnSubagentOutput> {
  const depth = ctx.depth ?? 0;
  const maxDepth = ctx.maxSubagentDepth ?? 1;

  if (depth >= maxDepth) {
    return {
      taskId: `sub_blocked_${Date.now()}`,
      role: input?.role || "researcher",
      summary: `Subagent recursion depth limit reached (${depth} >= ${maxDepth}). Delegation blocked.`,
      findings: [],
      filesRead: [],
      filesModified: [],
      vulnerabilitiesFound: 0,
      durationMs: 0,
    };
  }

  const normalizedRole: SubagentRole = VALID_ROLES.includes(input?.role)
    ? input.role
    : "researcher";

  return executeSubagent({
    role: normalizedRole,
    prompt: input?.prompt || "",
    targetFiles: input?.targetFiles,
    maxIterations: input?.maxIterations,
    workspace: ctx.workspace,
    complete: ctx.complete,
    depth,
    maxDepth,
  });
}

export const spawnSubagent = spawnSubagentTool;
export const spawn_subagent = spawnSubagentTool;
