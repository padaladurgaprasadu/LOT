import { parsePythonFile } from "../../ast/pythonAstParser";
import { applySearchReplacePatch } from "../../diff/diffEngine";
import { rollbackManager as defaultRollbackManager } from "../../diff/rollbackManager";
import { LOT_MODES, LotAgentMode } from "../modes";
import { normalizeToolPath, toAgentWorkspace, ToolContext, ToolSchema } from "./types";

declare const __non_webpack_require__: NodeRequire | undefined;
let cachedEditTs: typeof import("typescript") | null | undefined;

function tryLoadTypeScriptForEdit(): typeof import("typescript") | null {
  if (cachedEditTs !== undefined) return cachedEditTs;
  try {
    if (typeof process !== "undefined" && process.versions?.node) {
      const proc = process as unknown as {
        getBuiltinModule?: (id: string) => any;
      };
      let req: NodeRequire | null = null;
      if (typeof proc.getBuiltinModule === "function") {
        const mod = proc.getBuiltinModule("module");
        if (mod && typeof mod.createRequire === "function") {
          const pathMod = proc.getBuiltinModule("path") as typeof import("path") | undefined;
          const baseFile =
            pathMod && typeof __filename === "string" && __filename && pathMod.isAbsolute(__filename)
              ? __filename
              : pathMod
                ? pathMod.join(process.cwd(), "package.json")
                : `${process.cwd()}/package.json`;
          req = mod.createRequire(baseFile) as NodeRequire;
        }
      }
      if (!req && typeof __non_webpack_require__ === "function") {
        req = __non_webpack_require__;
      }
      if (req) {
        cachedEditTs = req("typescript") as typeof import("typescript");
        return cachedEditTs;
      }
    }
  } catch {
    // TypeScript unavailable in browser/edge runtime
  }
  cachedEditTs = null;
  return null;
}

export interface EditFileInput {
  path: string;
  search?: string;
  replace?: string;
  patch?: string;
  content?: string;
}

export interface SyntaxCheckResult {
  ok: boolean;
  errors: string[];
}

export interface EditFileOutput {
  applied: boolean;
  filePath: string;
  diff: string;
  newContent: string;
  snapshotId: string;
  syntaxCheck: SyntaxCheckResult;
  error?: string;
}

export const EDIT_FILE_TOOL_SCHEMA: ToolSchema = {
  name: "edit_file",
  description:
    "Create or edit a workspace file via exact search/replace, SEARCH/REPLACE or unified diff patch, or full content. Enforces read-before-edit on existing files, captures a rollback snapshot, and runs pre-write syntax validation.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Relative file path inside the workspace." },
      search: { type: "string", description: "Exact existing snippet to replace (must match uniquely)." },
      replace: { type: "string", description: "Replacement snippet paired with search." },
      patch: { type: "string", description: "SEARCH/REPLACE blocks or unified diff patch." },
      content: { type: "string", description: "Full file content for creating or replacing a file." },
    },
    required: ["path"],
  },
};

function validatePythonSyntax(filePath: string, code: string): SyntaxCheckResult {
  const errors: string[] = [];
  const stack: Array<{ ch: string; line: number }> = [];
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };

  let line = 1;
  let inSingle = false;
  let inDouble = false;
  let inTripleSingle = false;
  let inTripleDouble = false;
  let inComment = false;

  const sanitizedChars: string[] = [];

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === "\n") {
      sanitizedChars.push("\n");
      line++;
      inComment = false;
      if (inSingle) {
        errors.push(`Syntax error (${filePath}:${line - 1}): Unterminated single-quoted string.`);
        inSingle = false;
      }
      if (inDouble) {
        errors.push(`Syntax error (${filePath}:${line - 1}): Unterminated double-quoted string.`);
        inDouble = false;
      }
      continue;
    }

    if (inComment) continue;

    if (inTripleSingle) {
      if (ch === "\\") {
        if (code[i + 1] !== "\n" && !(code[i + 1] === "\r" && code[i + 2] === "\n")) {
          sanitizedChars.push("  ");
          i++;
        } else {
          sanitizedChars.push(" ");
        }
      } else if (code.startsWith("'''", i)) {
        sanitizedChars.push("   ");
        inTripleSingle = false;
        i += 2;
      } else {
        sanitizedChars.push(" ");
      }
      continue;
    }
    if (inTripleDouble) {
      if (ch === "\\") {
        if (code[i + 1] !== "\n" && !(code[i + 1] === "\r" && code[i + 2] === "\n")) {
          sanitizedChars.push("  ");
          i++;
        } else {
          sanitizedChars.push(" ");
        }
      } else if (code.startsWith('"""', i)) {
        sanitizedChars.push("   ");
        inTripleDouble = false;
        i += 2;
      } else {
        sanitizedChars.push(" ");
      }
      continue;
    }
    if (inSingle) {
      if (ch === "\\") {
        sanitizedChars.push("  ");
        i++;
      } else if (ch === "'") {
        sanitizedChars.push("'");
        inSingle = false;
      } else {
        sanitizedChars.push(" ");
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        sanitizedChars.push("  ");
        i++;
      } else if (ch === '"') {
        sanitizedChars.push('"');
        inDouble = false;
      } else {
        sanitizedChars.push(" ");
      }
      continue;
    }

    if (ch === "#") {
      inComment = true;
      continue;
    }
    if (code.startsWith("'''", i)) {
      sanitizedChars.push("   ");
      inTripleSingle = true;
      i += 2;
      continue;
    }
    if (code.startsWith('"""', i)) {
      sanitizedChars.push("   ");
      inTripleDouble = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      sanitizedChars.push("'");
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      sanitizedChars.push('"');
      inDouble = true;
      continue;
    }

    sanitizedChars.push(ch === "\r" ? "" : ch);

    if (ch === "(" || ch === "{" || ch === "[") {
      stack.push({ ch, line });
    } else if (ch === ")" || ch === "}" || ch === "]") {
      const top = stack.pop();
      if (!top || pairs[top.ch] !== ch) {
        errors.push(`Syntax error (${filePath}:${line}): Mismatched delimiter '${ch}'.`);
        break;
      }
    }
  }

  if (inTripleSingle || inTripleDouble || inSingle || inDouble) {
    errors.push(`Syntax error (${filePath}:${line}): Unclosed string literal.`);
  }
  if (errors.length === 0 && stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    errors.push(`Syntax error (${filePath}:${unclosed.line}): Unclosed delimiter '${unclosed.ch}'.`);
  }

  // Validate Python def/class headers terminate with ':' at paren/bracket depth 0
  // using string-, triple-quoted-docstring-, and comment-neutralized lines.
  const sanitizedLines = sanitizedChars.join("").split("\n");
  for (let idx = 0; idx < sanitizedLines.length; idx++) {
    const stripped = sanitizedLines[idx].trim();
    if (/^(?:async\s+def|def|class)\s+[A-Za-z_][A-Za-z0-9_]*/.test(stripped)) {
      const headerStartLine = idx + 1;
      let parenDepth = 0;
      let hasColonAtZeroDepth = false;
      let headerTerminatedWithoutColon = false;

      for (let j = idx; j < sanitizedLines.length; j++) {
        const lineText = sanitizedLines[j].trim();
        for (const c of lineText) {
          if (c === "(" || c === "[" || c === "{") {
            parenDepth++;
          } else if (c === ")" || c === "]" || c === "}") {
            parenDepth = Math.max(0, parenDepth - 1);
          } else if (c === ":" && parenDepth === 0) {
            hasColonAtZeroDepth = true;
            break;
          }
        }
        if (hasColonAtZeroDepth) {
          idx = j;
          break;
        }
        if (parenDepth === 0 && !lineText.endsWith("\\")) {
          headerTerminatedWithoutColon = true;
          idx = j;
          break;
        }
      }

      if (!hasColonAtZeroDepth && (headerTerminatedWithoutColon || parenDepth === 0)) {
        errors.push(`Syntax error (${filePath}:${headerStartLine}): Expected ':' at end of def/class header.`);
      }
    }
  }

  // Run lightweight Python AST parser to verify structural integrity
  try {
    parsePythonFile(filePath, code);
  } catch (err: any) {
    errors.push(`Python AST parse error: ${err?.message || "invalid syntax"}`);
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Pre-write syntax validator across TS/TSX/JS/JSX, JSON, and Python files.
 */
export function validateSyntaxPreWrite(filePath: string, code: string): SyntaxCheckResult {
  const lower = filePath.toLowerCase();

  if (lower.endsWith(".json")) {
    try {
      JSON.parse(code);
      return { ok: true, errors: [] };
    } catch (err: any) {
      return {
        ok: false,
        errors: [`Invalid JSON in ${filePath}: ${err?.message || "SyntaxError"}`],
      };
    }
  }

  if (/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(lower)) {
    const ts = tryLoadTypeScriptForEdit();
    if (!ts) {
      return { ok: true, errors: [] };
    }
    const transpile = ts.transpileModule(code, {
      fileName: filePath,
      reportDiagnostics: true,
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        allowJs: true,
      },
    });
    const diagnostics = transpile.diagnostics || [];
    if (diagnostics.length > 0) {
      const errors = diagnostics.map((diag) => {
        const msg = ts.flattenDiagnosticMessageText(diag.messageText, " ");
        if (diag.file && typeof diag.start === "number") {
          const pos = diag.file.getLineAndCharacterOfPosition(diag.start);
          return `Syntax error (${filePath}:${pos.line + 1}:${pos.character + 1}): ${msg}`;
        }
        return `Syntax error (${filePath}): ${msg}`;
      });
      return { ok: false, errors };
    }
    return { ok: true, errors: [] };
  }

  if (lower.endsWith(".py")) {
    return validatePythonSyntax(filePath, code);
  }

  return { ok: true, errors: [] };
}

/**
 * Applies unified diff `@@` hunks cleanly against original content.
 */
function applyUnifiedDiffHunks(
  originalContent: string,
  diffText: string
): { success: boolean; content: string; error?: string } {
  const diffLines = diffText.split(/\r?\n/);
  if (/\r?\n$/.test(diffText) && diffLines[diffLines.length - 1] === "") {
    diffLines.pop();
  }
  const originalLines = originalContent === "" ? [] : originalContent.split(/\r?\n/);
  const output: string[] = [];
  let cursor = 0;
  let sawHunk = false;

  let i = 0;
  while (i < diffLines.length) {
    const line = diffLines[i];
    const header = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
    if (!header) {
      i++;
      continue;
    }

    sawHunk = true;
    const oldStart = Math.max(0, parseInt(header[1], 10) - 1);
    const oldCount = header[2] === undefined ? 1 : parseInt(header[2], 10);

    const body: string[] = [];
    i++;
    while (i < diffLines.length && !/^@@\s+-\d+/.test(diffLines[i])) {
      const bodyLine = diffLines[i];
      if (
        bodyLine.startsWith("--- ") ||
        bodyLine.startsWith("+++ ") ||
        bodyLine.startsWith("diff --git") ||
        bodyLine.startsWith("index ") ||
        bodyLine.startsWith("\\ No newline")
      ) {
        i++;
        continue;
      }
      body.push(bodyLine);
      i++;
    }

    if (oldStart < cursor || oldStart > originalLines.length) {
      return {
        success: false,
        content: originalContent,
        error: `Unified diff hunk at line ${oldStart + 1} is out of range or out of order.`,
      };
    }

    output.push(...originalLines.slice(cursor, oldStart));
    cursor = oldStart;

    let consumed = 0;
    for (const bodyLine of body) {
      if (bodyLine.startsWith("+")) {
        output.push(bodyLine.slice(1));
      } else if (bodyLine.startsWith("-")) {
        consumed++;
      } else {
        output.push(bodyLine.startsWith(" ") ? bodyLine.slice(1) : bodyLine);
        consumed++;
      }
    }

    cursor = Math.min(originalLines.length, cursor + Math.max(consumed, 0));
    if (oldCount > 0 && cursor < oldStart + oldCount) {
      output.push(...originalLines.slice(cursor, Math.min(originalLines.length, oldStart + oldCount)));
      cursor = Math.min(originalLines.length, oldStart + oldCount);
    }
  }

  if (!sawHunk) {
    return {
      success: false,
      content: originalContent,
      error: "Unified diff contained no @@ hunks.",
    };
  }

  output.push(...originalLines.slice(cursor));
  return { success: true, content: output.join("\n") };
}

/**
 * Generates a clean unified diff (`--- a/...`, `+++ b/...`, `@@ ... @@`) between two strings.
 */
export function generateUnifiedDiff(filePath: string, oldContent: string, newContent: string): string {
  const cleanPath = filePath.replace(/\\/g, "/");
  const oldLines = oldContent === "" ? [] : oldContent.split(/\r?\n/);
  const newLines = newContent === "" ? [] : newContent.split(/\r?\n/);

  if (oldLines.length === 0 && newLines.length === 0) {
    return "";
  }

  // Trim shared prefix and suffix for compact single-hunk diff on typical edits
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }

  if (prefix === oldLines.length && prefix === newLines.length) {
    return "";
  }

  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--;
    newEnd--;
  }

  const contextBefore = Math.max(0, prefix - 3);
  const oldContextAfter = Math.min(oldLines.length - 1, oldEnd + 3);
  const newContextAfter = Math.min(newLines.length - 1, newEnd + 3);

  const hunkOldCount = Math.max(0, oldContextAfter - contextBefore + 1);
  const hunkNewCount = Math.max(0, newContextAfter - contextBefore + 1);
  const oldStartLine = hunkOldCount === 0 ? contextBefore : contextBefore + 1;
  const newStartLine = hunkNewCount === 0 ? contextBefore : contextBefore + 1;

  const lines: string[] = [
    `--- a/${cleanPath}`,
    `+++ b/${cleanPath}`,
    `@@ -${oldStartLine},${hunkOldCount} +${newStartLine},${hunkNewCount} @@`,
  ];

  for (let i = contextBefore; i < prefix; i++) {
    lines.push(` ${oldLines[i]}`);
  }
  for (let i = prefix; i <= oldEnd; i++) {
    lines.push(`-${oldLines[i]}`);
  }
  for (let i = prefix; i <= newEnd; i++) {
    lines.push(`+${newLines[i]}`);
  }
  for (let i = oldEnd + 1; i <= oldContextAfter; i++) {
    lines.push(` ${oldLines[i]}`);
  }

  return lines.join("\n");
}

export function computeProposedEditContent(
  originalContent: string,
  existedBefore: boolean,
  canonicalPath: string,
  input: EditFileInput
): { ok: true; newContent: string } | { ok: false; error: string } {
  if (typeof input.content === "string") {
    return { ok: true, newContent: input.content };
  }

  if (typeof input.search === "string") {
    if (typeof input.replace !== "string") {
      return { ok: false, error: "edit_file with 'search' requires a 'replace' string." };
    }
    if (input.search === "" && !existedBefore) {
      return { ok: true, newContent: input.replace };
    }
    if (input.search === "" && existedBefore) {
      return { ok: false, error: "Search string cannot be empty when editing an existing file." };
    }

    const firstIdx = originalContent.indexOf(input.search);
    if (firstIdx !== -1) {
      const secondIdx = originalContent.indexOf(input.search, firstIdx + Math.max(1, input.search.length));
      if (secondIdx !== -1) {
        return {
          ok: false,
          error: `Ambiguous search block: matched multiple locations in "${canonicalPath}". Provide a more specific snippet.`,
        };
      }
      const spliced =
        originalContent.slice(0, firstIdx) +
        input.replace +
        originalContent.slice(firstIdx + input.search.length);
      return { ok: true, newContent: spliced };
    }

    // Fallback to diffEngine SEARCH/REPLACE for whitespace-tolerant / fuzzy line matching
    const wrapped = `<<<<<<< SEARCH\n${input.search}\n=======\n${input.replace}\n>>>>>>> REPLACE`;
    const patchRes = applySearchReplacePatch(originalContent, wrapped, canonicalPath);
    if (patchRes.success) {
      return { ok: true, newContent: patchRes.patchedContent };
    }
    return {
      ok: false,
      error: patchRes.failedHunks[0]?.reason || `Search block not found in "${canonicalPath}".`,
    };
  }

  if (typeof input.patch === "string") {
    if (
      /<<<<<<<\s*SEARCH/i.test(input.patch) &&
      /=======/.test(input.patch) &&
      />>>>>>>\s*REPLACE/i.test(input.patch)
    ) {
      const patchRes = applySearchReplacePatch(originalContent, input.patch, canonicalPath);
      if (patchRes.success) {
        return { ok: true, newContent: patchRes.patchedContent };
      }
      return {
        ok: false,
        error: patchRes.failedHunks[0]?.reason || `SEARCH/REPLACE patch failed for "${canonicalPath}".`,
      };
    }

    if (/^@@\s+-\d+/m.test(input.patch)) {
      const unifiedRes = applyUnifiedDiffHunks(originalContent, input.patch);
      if (unifiedRes.success) {
        return { ok: true, newContent: unifiedRes.content };
      }
      return { ok: false, error: unifiedRes.error || "Unified diff failed." };
    }

    if (!existedBefore) {
      return { ok: true, newContent: input.patch };
    }

    return {
      ok: false,
      error: `Patch for existing file "${canonicalPath}" must contain SEARCH/REPLACE blocks or unified diff @@ hunks.`,
    };
  }

  return { ok: false, error: "edit_file requires 'content', 'search'+'replace', or 'patch'." };
}

export async function editFile(input: EditFileInput, ctx: ToolContext): Promise<EditFileOutput> {
  const ws = toAgentWorkspace(ctx.workspace);
  const canonicalPath = normalizeToolPath(input?.path || "", ws.mode);

  if (!canonicalPath) {
    return {
      applied: false,
      filePath: "",
      diff: "",
      newContent: "",
      snapshotId: "",
      syntaxCheck: { ok: true, errors: [] },
      error: "File path is required.",
    };
  }

  if (ctx.mode) {
    const modeCfg = LOT_MODES[ctx.mode as LotAgentMode];
    if (modeCfg && !modeCfg.allowFileWrite) {
      return {
        applied: false,
        filePath: canonicalPath,
        diff: "",
        newContent: "",
        snapshotId: "",
        syntaxCheck: { ok: true, errors: [] },
        error: `File write denied in "${ctx.mode}" mode.`,
      };
    }
  }

  const existedBefore = await ws.fileExists(canonicalPath);

  if (existedBefore && ctx.readFiles && !ctx.readFiles.has(canonicalPath)) {
    return {
      applied: false,
      filePath: canonicalPath,
      diff: "",
      newContent: "",
      snapshotId: "",
      syntaxCheck: { ok: true, errors: [] },
      error: `Read-before-edit required: call read_file on "${canonicalPath}" before editing an existing file.`,
    };
  }

  const originalContent = existedBefore ? ((await ws.readFile(canonicalPath)) ?? "") : "";
  const computed = computeProposedEditContent(originalContent, existedBefore, canonicalPath, input);

  if (!computed.ok) {
    return {
      applied: false,
      filePath: canonicalPath,
      diff: "",
      newContent: originalContent,
      snapshotId: "",
      syntaxCheck: { ok: true, errors: [] },
      error: computed.error,
    };
  }

  const newContent = computed.newContent;
  const rb = ctx.rollbackManager ?? defaultRollbackManager;
  const snap = rb.captureSnapshot(canonicalPath, existedBefore, originalContent, {
    workspace: ws,
    patchedContent: newContent,
  });

  // Pre-write syntax check BEFORE committing mutation
  const syntaxCheck = validateSyntaxPreWrite(canonicalPath, newContent);
  if (!syntaxCheck.ok) {
    await rb.rollbackAsync(snap.id);
    return {
      applied: false,
      filePath: canonicalPath,
      diff: "",
      newContent: originalContent,
      snapshotId: snap.id,
      syntaxCheck,
      error: `Pre-write syntax check failed: ${syntaxCheck.errors.join("; ")}`,
    };
  }

  await ws.writeFile(canonicalPath, newContent);
  ctx.readFiles?.add(canonicalPath);

  const diff = generateUnifiedDiff(canonicalPath, originalContent, newContent);

  return {
    applied: true,
    filePath: canonicalPath,
    diff,
    newContent,
    snapshotId: snap.id,
    syntaxCheck,
  };
}

export const edit_file = editFile;
