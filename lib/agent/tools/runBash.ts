import { LOT_MODES, LotAgentMode } from "../modes";
import { toAgentWorkspace, ToolContext, ToolSchema } from "./types";

export interface RunBashInput {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface RunBashOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export const RUN_BASH_TOOL_SCHEMA: ToolSchema = {
  name: "run_bash",
  description:
    "Execute a bounded stateless command inside the active workspace backend with optional cwd, timeoutMs, and maxOutputBytes limits.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute." },
      cwd: { type: "string", description: "Optional relative working directory inside the workspace." },
      timeoutMs: { type: "number", description: "Optional execution timeout in milliseconds." },
      maxOutputBytes: { type: "number", description: "Optional stdout/stderr byte cap." },
    },
    required: ["command"],
  },
};

function assertContainedCwd(ws: any, cwd: string): void {
  if (typeof cwd !== "string" || cwd.includes("\0")) {
    throw new Error(`Invalid cwd: ${cwd}`);
  }
  if (typeof ws.resolveSafePath === "function") {
    ws.resolveSafePath(cwd);
    return;
  }
  if (typeof ws.resolveSandboxPath === "function") {
    ws.resolveSandboxPath(cwd);
    return;
  }
  const normalized = cwd.replace(/\\/g, "/").trim();
  if (
    /(^|\/)\.\.(\/|$)/.test(normalized) ||
    normalized.startsWith("/") ||
    /^[a-zA-Z]:\//.test(normalized)
  ) {
    throw new Error(`Path escapes workspace root: ${cwd}`);
  }
}

export async function runBash(input: RunBashInput, ctx: ToolContext): Promise<RunBashOutput> {
  const ws = toAgentWorkspace(ctx.workspace);

  if (ctx.mode) {
    const modeCfg = LOT_MODES[ctx.mode as LotAgentMode];
    if (modeCfg && !modeCfg.allowCommandExecution) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `Command execution denied in "${ctx.mode}" mode.`,
        truncated: false,
      };
    }
  }

  if (!input || typeof input.command !== "string" || !input.command.trim()) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: "Command string cannot be empty.",
      truncated: false,
    };
  }

  if (input.cwd !== undefined && input.cwd !== "") {
    assertContainedCwd(ws, input.cwd);
  }

  return ws.execCommand(input.command, {
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
    maxOutputBytes: input.maxOutputBytes,
  });
}

export const run_bash = runBash;
