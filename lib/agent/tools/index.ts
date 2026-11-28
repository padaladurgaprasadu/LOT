import { EDIT_FILE_TOOL_SCHEMA, editFile, edit_file } from "./editFile";
import { READ_FILE_TOOL_SCHEMA, readFile, read_file } from "./readFile";
import { RUN_BASH_TOOL_SCHEMA, runBash, run_bash } from "./runBash";
import { SEARCH_CODE_TOOL_SCHEMA, searchCode, search_code } from "./searchCode";
import { SPAWN_SUBAGENT_TOOL_SCHEMA, spawnSubagent, spawn_subagent } from "./spawnSubagent";
import { ToolContext, ToolSchema } from "./types";

export * from "./types";
export { readFile, read_file, READ_FILE_TOOL_SCHEMA, type ReadFileInput, type ReadFileOutput } from "./readFile";
export { searchCode, search_code, SEARCH_CODE_TOOL_SCHEMA, type SearchCodeInput, type SearchCodeOutput } from "./searchCode";
export {
  editFile,
  edit_file,
  validateSyntaxPreWrite,
  generateUnifiedDiff,
  computeProposedEditContent,
  EDIT_FILE_TOOL_SCHEMA,
  type EditFileInput,
  type EditFileOutput,
  type SyntaxCheckResult,
} from "./editFile";
export { runBash, run_bash, RUN_BASH_TOOL_SCHEMA, type RunBashInput, type RunBashOutput } from "./runBash";
export {
  spawnSubagent,
  spawn_subagent,
  spawnSubagentTool,
  SPAWN_SUBAGENT_TOOL_SCHEMA,
  type SpawnSubagentInput,
  type SpawnSubagentOutput,
} from "./spawnSubagent";

export const STANDARD_TOOL_SCHEMAS: ToolSchema[] = [
  READ_FILE_TOOL_SCHEMA,
  SEARCH_CODE_TOOL_SCHEMA,
  EDIT_FILE_TOOL_SCHEMA,
  RUN_BASH_TOOL_SCHEMA,
  SPAWN_SUBAGENT_TOOL_SCHEMA,
];

export function getToolDefinitions(): Array<{ type: "function"; function: ToolSchema }> {
  return STANDARD_TOOL_SCHEMAS.map((schema) => ({
    type: "function" as const,
    function: schema,
  }));
}

export async function executeStandardTool(
  toolName: string,
  args: Record<string, any>,
  ctx: ToolContext
): Promise<unknown> {
  const normalized = String(toolName || "").trim().toLowerCase();
  switch (normalized) {
    case "read_file":
      return readFile(args as any, ctx);
    case "search_code":
    case "search":
      return searchCode(args as any, ctx);
    case "edit_file":
      return editFile(args as any, ctx);
    case "run_bash":
    case "bash":
    case "exec":
      return runBash(args as any, ctx);
    case "spawn_subagent":
    case "subagent":
      return spawnSubagent(args as any, ctx);
    default:
      throw new Error(`Unknown standard tool: ${toolName}`);
  }
}
