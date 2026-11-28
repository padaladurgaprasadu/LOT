import { normalizeToolPath, toAgentWorkspace, ToolContext, ToolSchema } from "./types";

export interface ReadFileInput {
  path: string;
  startLine?: number;
  endLine?: number;
}

export interface ReadFileOutput {
  found: boolean;
  filePath: string;
  content: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  error?: string;
}

export const READ_FILE_TOOL_SCHEMA: ToolSchema = {
  name: "read_file",
  description:
    "Read a file from the workspace with 1-based line numbers (e.g. '1 | ...') and optional line windowing. Records the file as read for read-before-edit safety.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Relative file path inside the workspace." },
      startLine: { type: "number", description: "Optional 1-based starting line number." },
      endLine: { type: "number", description: "Optional 1-based ending line number (inclusive)." },
    },
    required: ["path"],
  },
};

export async function readFile(input: ReadFileInput, ctx: ToolContext): Promise<ReadFileOutput> {
  if (!input || typeof input.path !== "string" || !input.path.trim()) {
    return {
      found: false,
      filePath: "",
      content: null as unknown as string,
      totalLines: 0,
      startLine: 0,
      endLine: 0,
      error: "File path is required.",
    };
  }

  const ws = toAgentWorkspace(ctx.workspace);
  const canonicalPath = normalizeToolPath(input.path, ws.mode);

  // Let workspace path-traversal / sandbox errors propagate directly
  const raw = await ws.readFile(canonicalPath);

  if (raw === null) {
    return {
      found: false,
      filePath: canonicalPath,
      content: null as unknown as string,
      totalLines: 0,
      startLine: 0,
      endLine: 0,
      error: `File not found: ${canonicalPath}`,
    };
  }

  // Track successful read only (never track missing/null files)
  ctx.readFiles?.add(canonicalPath);

  if (raw === "") {
    return {
      found: true,
      filePath: canonicalPath,
      content: "",
      totalLines: 0,
      startLine: 1,
      endLine: 0,
    };
  }

  const lines = raw.split(/\r?\n/);
  const totalLines = lines.length;
  const start = Math.max(1, Math.floor(Number(input.startLine) || 1));

  if (start > totalLines) {
    return {
      found: true,
      filePath: canonicalPath,
      content: "",
      totalLines,
      startLine: start,
      endLine: totalLines,
    };
  }

  const parsedEnd = input.endLine !== undefined ? Number(input.endLine) : undefined;
  const end =
    parsedEnd !== undefined && Number.isFinite(parsedEnd)
      ? Math.min(totalLines, Math.max(start, Math.floor(parsedEnd)))
      : totalLines;

  const numbered = lines
    .slice(start - 1, end)
    .map((line, idx) => `${start + idx} | ${line}`)
    .join("\n");

  return {
    found: true,
    filePath: canonicalPath,
    content: numbered,
    totalLines,
    startLine: start,
    endLine: end,
  };
}

export const read_file = readFile;
