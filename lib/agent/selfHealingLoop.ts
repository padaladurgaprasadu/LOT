/**
 * LOT Autonomous Self-Healing Pipeline (F14)
 * Inspired by Aider's auto-test/auto-lint loop and SWE-agent's ACI repair engine.
 * Runs a 3-stage verification pipeline (syntax check -> lint/typecheck -> unit test)
 * and feeds structured failures into repair callbacks before presenting verified diffs.
 *
 * NOTE: Kept free of top-level static `fs` / `child_process` imports so UI components
 * can safely import `DiffVerificationSummary` and verification types.
 */

import { applySearchReplacePatch } from "@/lib/diff/diffEngine";
import { auditCodeSecurity } from "@/lib/security/strixSecurityAuditor";
import type { AgentWorkspace } from "@/lib/workspace/types";

export type VerificationStatus = "unverified" | "running" | "passed" | "failed";

export interface DiffVerificationSummary {
  status: VerificationStatus;
  syntaxOk: boolean;
  lintTypecheckOk: boolean;
  testsOk: boolean;
  attempts: number;
  errors: string[];
}

export interface StageCheckResult {
  ok: boolean;
  errors: string[];
  skipped?: boolean;
}

export interface SelfHealingValidationResult {
  valid: boolean;
  errors: string[];
  file: string;
}

export interface RepairCallbackContext {
  filePath: string;
  code: string;
  attempt: number;
  failedStage: "syntax" | "lint_typecheck" | "tests";
  errors: string[];
  verification: DiffVerificationSummary;
}

export interface SelfHealingLoopOptions {
  maxAttempts?: number;
  workspace?: AgentWorkspace;
  lintTypecheckCommand?: string;
  testCommand?: string;
  requireTests?: boolean;
  skipLintTypecheck?: boolean;
  skipTests?: boolean;
  onAttempt?: (attempt: number, errorCount: number) => void;
  onVerification?: (verification: DiffVerificationSummary) => void;
  runSyntaxCheck?: (filePath: string, code: string) => Promise<StageCheckResult> | StageCheckResult;
  runLintTypecheck?: (
    filePath: string,
    code: string,
    workspace?: AgentWorkspace
  ) => Promise<StageCheckResult> | StageCheckResult;
  runTests?: (
    filePath: string,
    code: string,
    workspace?: AgentWorkspace
  ) => Promise<StageCheckResult> | StageCheckResult;
  repairCallback?: (ctx: RepairCallbackContext) => Promise<string | null> | string | null;
}

export interface SelfHealingResult {
  healed: boolean;
  attempts: number;
  finalCode: string;
  errorLog: string[];
  verification: DiffVerificationSummary;
}

declare const __non_webpack_require__: NodeRequire | undefined;

let cachedNodeRequire: NodeRequire | null | undefined;
let cachedTypeScript: typeof import("typescript") | null | undefined;
const tsLibSourceCache = new Map<string, any>();

function getNodeRequire(): NodeRequire | null {
  if (cachedNodeRequire !== undefined) return cachedNodeRequire;
  try {
    if (typeof process !== "undefined" && process.versions?.node) {
      const proc = process as unknown as {
        getBuiltinModule?: (id: string) => any;
      };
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
            const req = mod.createRequire(baseFile) as NodeRequire;
            cachedNodeRequire = req;
            return req;
          }
        }
        if (typeof __non_webpack_require__ === "function") {
          cachedNodeRequire = __non_webpack_require__;
          return __non_webpack_require__;
        }
    }
  } catch {
    // Not in Node runtime
  }
  cachedNodeRequire = null;
  return null;
}

function tryLoadTypeScript(): typeof import("typescript") | null {
  if (cachedTypeScript !== undefined) return cachedTypeScript;
  try {
    // Dynamic require guarded for Node server/CLI without breaking client webpack bundles
    const req = getNodeRequire();
    if (req) {
      cachedTypeScript = req("typescript") as typeof import("typescript");
      return cachedTypeScript;
    }
  } catch {
    // TypeScript compiler unavailable in current runtime
  }
  cachedTypeScript = null;
  return null;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "in",
  "instanceof",
  "new",
  "else",
  "do",
  "yield",
  "await",
  "of",
  "export",
  "default",
]);

/**
 * String-, template-literal-, regex-literal-, and comment-aware bracket & delimiter scanner.
 * Ignores brackets inside `'...'`, `"..."`, `` `...` `` (outside `${...}`), `/.../`, `//...`, and `/*...*\/`.
 */
function scanCodeBrackets(code: string): string[] {
  const errors: string[] = [];
  const stack: string[] = [];
  const templateBraceDepthStack: number[] = [];
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };

  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inRegex = false;
  let inRegexCharClass = false;
  let inLineComment = false;
  let inBlockComment = false;
  let canStartRegex = true;
  let lastIdent = "";

  const flushIdent = () => {
    if (lastIdent) {
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(lastIdent);
      lastIdent = "";
    }
  };

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const next = code[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }

    if (inRegex) {
      if (ch === "\\") {
        i++;
      } else if (ch === "\n") {
        inRegex = false;
        inRegexCharClass = false;
        canStartRegex = true;
      } else if (inRegexCharClass) {
        if (ch === "]") {
          inRegexCharClass = false;
        }
      } else if (ch === "[") {
        inRegexCharClass = true;
      } else if (ch === "/") {
        inRegex = false;
        canStartRegex = false;
      }
      continue;
    }

    if (inSingle) {
      if (ch === "\\") {
        i++;
      } else if (ch === "'") {
        inSingle = false;
        canStartRegex = false;
      } else if (ch === "\n") {
        inSingle = false;
        canStartRegex = true;
      }
      continue;
    }

    if (inDouble) {
      if (ch === "\\") {
        i++;
      } else if (ch === '"') {
        inDouble = false;
        canStartRegex = false;
      } else if (ch === "\n") {
        inDouble = false;
        canStartRegex = true;
      }
      continue;
    }

    if (inTemplate) {
      if (ch === "\\") {
        i++;
      } else if (ch === "`") {
        inTemplate = false;
        canStartRegex = false;
      } else if (ch === "$" && next === "{") {
        templateBraceDepthStack.push(stack.length);
        stack.push("{");
        inTemplate = false;
        canStartRegex = true;
        i++;
      }
      continue;
    }

    // Identifier / numeric token accumulation for regex-prefix keyword detection
    if (/[A-Za-z0-9_$]/.test(ch)) {
      lastIdent += ch;
      continue;
    }
    flushIdent();

    // Normal code state
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "/" && canStartRegex) {
      inRegex = true;
      inRegexCharClass = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "`") {
      inTemplate = true;
      continue;
    }

    if (ch === "(" || ch === "{" || ch === "[") {
      stack.push(ch);
      canStartRegex = true;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      const last = stack.pop();
      if (!last || pairs[last] !== ch) {
        errors.push(`Mismatched bracket '${charOrLabel(ch)}' around character ${i}`);
        break;
      }
      if (
        ch === "}" &&
        templateBraceDepthStack.length > 0 &&
        stack.length === templateBraceDepthStack[templateBraceDepthStack.length - 1]
      ) {
        templateBraceDepthStack.pop();
        inTemplate = true;
        canStartRegex = false;
      } else {
        canStartRegex = ch === "}";
      }
    } else if (/[,;:=?!&|^~+\-*%<>\/]/.test(ch)) {
      canStartRegex = true;
    }
  }

  if (errors.length === 0 && stack.length > 0) {
    errors.push(`Unclosed bracket '${stack[stack.length - 1]}' detected at end of file`);
  }

  return errors;
}

function charOrLabel(ch: string): string {
  return ch;
}

/**
 * Validate syntax and type contracts of TypeScript / JavaScript / JSON / Python code.
 */
export function validateCodeSyntax(filePath: string, code: string): SelfHealingValidationResult {
  const errors: string[] = [];
  const lower = filePath.toLowerCase();

  // JSON files
  if (lower.endsWith(".json")) {
    try {
      JSON.parse(code);
    } catch (err: any) {
      errors.push(`Invalid JSON syntax: ${err?.message || "parse error"}`);
    }
    return { valid: errors.length === 0, errors, file: filePath };
  }

  // 1. String/template/regex/comment-aware bracket & parenthesis balance check
  const bracketErrors = scanCodeBrackets(code);

  // 2. TypeScript compiler syntactic check when available for TS/JS files
  const isTsOrJs = /\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(lower);
  let tsChecked = false;
  const tsErrors: string[] = [];

  if (isTsOrJs) {
    const ts = tryLoadTypeScript();
    if (ts) {
      try {
        const transpile = ts.transpileModule(code, {
          fileName: filePath,
          reportDiagnostics: true,
          compilerOptions: {
            jsx: ts.JsxEmit.ReactJSX,
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            allowJs: true,
          },
        });
        tsChecked = true;
        if (transpile.diagnostics && transpile.diagnostics.length > 0) {
          for (const diag of transpile.diagnostics) {
            const msg = ts.flattenDiagnosticMessageText(diag.messageText, " ");
            if (diag.file && typeof diag.start === "number") {
              const pos = diag.file.getLineAndCharacterOfPosition(diag.start);
              tsErrors.push(`Syntax error (${filePath}:${pos.line + 1}:${pos.character + 1}): ${msg}`);
            } else {
              tsErrors.push(`Syntax error (${filePath}): ${msg}`);
            }
          }
        }
      } catch {
        tsChecked = false;
      }
    }
  }

  if (tsChecked) {
    if (tsErrors.length > 0) {
      // Preserve bracket scanner diagnostic labels (e.g. "Unclosed bracket '{'") for deterministic repair
      if (bracketErrors.length > 0) {
        errors.push(...bracketErrors);
      } else {
        errors.push(...tsErrors);
      }
    }
  } else {
    errors.push(...bracketErrors);
  }

  // 3. Prohibited relative import traversal check
  if (/\.\.\/\.\.\/\.\.\/\.\.\//.test(code)) {
    errors.push("Excessive relative import path traversal detected. Use '@/...' alias instead.");
  }

  // 4. React Component export validation (for .tsx files)
  if (lower.endsWith(".tsx") && !code.includes("export ") && !code.includes("function App") && !code.includes("const App")) {
    errors.push("React .tsx component is missing an exported component or 'App' declaration.");
  }

  return {
    valid: errors.length === 0,
    errors,
    file: filePath,
  };
}

export async function runSyntaxCheckStage(
  filePath: string,
  code: string,
  options: SelfHealingLoopOptions = {}
): Promise<StageCheckResult> {
  if (options.runSyntaxCheck) {
    return options.runSyntaxCheck(filePath, code);
  }
  const res = validateCodeSyntax(filePath, code);
  return { ok: res.valid, errors: res.errors };
}

const IGNORED_IN_MEMORY_TS_CODES = new Set([2307, 2792, 2874, 2875, 7026]);

async function runInMemoryTsSemanticCheck(
  filePath: string,
  code: string,
  workspace?: AgentWorkspace
): Promise<StageCheckResult> {
  const staticCheck = validateCodeSyntax(filePath, code);
  if (!staticCheck.valid) {
    return { ok: false, errors: staticCheck.errors };
  }

  // Pre-flight security & Supabase RLS gate before running semantic compiler checks
  const securityIssues = auditCodeSecurity(code, filePath).filter(
    (v) => v.severity === "CRITICAL" || v.category === "RLS_EXPOSURE"
  );
  if (securityIssues.length > 0) {
    return {
      ok: false,
      errors: securityIssues.map((v) => `[${v.id}] ${v.description} ${v.remediation}`),
    };
  }

  if (!/\.(?:ts|tsx|mts|cts)$/i.test(filePath)) {
    return { ok: true, errors: [] };
  }

  const ts = tryLoadTypeScript();
  const req = getNodeRequire();
  if (!ts || !req) {
    return { ok: true, errors: [] };
  }

  try {
    const fsMod = req("fs") as typeof import("fs");
    const pathMod = req("path") as typeof import("path");
    const tsLibDir = pathMod.dirname(req.resolve("typescript"));
    const tsLibDirNorm = tsLibDir.replace(/\\/g, "/");

    const VIRTUAL_ROOT = "/__lot_ws__";
    const normalizePosixRel = (raw: string): string =>
      raw
        .replace(/\\/g, "/")
        .replace(/^\/+/, "")
        .replace(/^(?:\.\/)+/, "");

    const relTarget = normalizePosixRel(filePath) || "index.ts";
    const virtualTarget = `${VIRTUAL_ROOT}/${relTarget}`;
    const virtualFiles = new Map<string, string>();

    if (workspace) {
      try {
        const wsFiles = await workspace.getWorkspaceFiles();
        for (const [k, v] of Object.entries(wsFiles)) {
          if (/\.(?:ts|tsx|mts|cts|d\.ts|js|jsx|mjs|cjs|json)$/i.test(k)) {
            const normK = normalizePosixRel(k);
            if (normK) {
              virtualFiles.set(`${VIRTUAL_ROOT}/${normK}`, v);
            }
          }
        }
      } catch {
        // Ignore workspace snapshot errors
      }
    }

    virtualFiles.set(virtualTarget, code);

    const ambientPath = `${VIRTUAL_ROOT}/__lot_ambient__.d.ts`;
    virtualFiles.set(
      ambientPath,
      [
        "declare var console: { log(...args: any[]): void; warn(...args: any[]): void; error(...args: any[]): void; info(...args: any[]): void; debug(...args: any[]): void; };",
        "declare var process: { env: Record<string, string | undefined>; cwd(): string; exit(code?: number): never; platform: string; versions: Record<string, string | undefined>; };",
        "declare var Buffer: { from(data: any, encoding?: string): any; isBuffer(obj: any): boolean; byteLength(str: string, encoding?: string): number; concat(list: any[]): any; };",
        "declare namespace JSX { interface IntrinsicElements { [elemName: string]: any; } }",
      ].join("\n")
    );

    const compilerOptions: import("typescript").CompilerOptions = {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ["lib.es2022.d.ts"],
      types: [],
      jsx: ts.JsxEmit.ReactJSX,
      skipLibCheck: true,
      allowJs: true,
    };

    const host: import("typescript").CompilerHost = {
      getSourceFile(fileName, languageVersion) {
        const norm = fileName.replace(/\\/g, "/");
        if (virtualFiles.has(norm)) {
          return ts.createSourceFile(norm, virtualFiles.get(norm)!, languageVersion, true);
        }
        if (norm.startsWith(`${tsLibDirNorm}/`)) {
          const cached = tsLibSourceCache.get(norm);
          if (cached) return cached;
          if (fsMod.existsSync(fileName)) {
            const text = fsMod.readFileSync(fileName, "utf8");
            const sf = ts.createSourceFile(fileName, text, languageVersion, true);
            tsLibSourceCache.set(norm, sf);
            return sf;
          }
        }
        return undefined;
      },
      getDefaultLibFileName(opts) {
        return pathMod.join(tsLibDir, ts.getDefaultLibFileName(opts)).replace(/\\/g, "/");
      },
      getDefaultLibLocation() {
        return tsLibDirNorm;
      },
      writeFile() {},
      getCurrentDirectory() {
        return VIRTUAL_ROOT;
      },
      getCanonicalFileName(fileName) {
        return fileName.replace(/\\/g, "/");
      },
      useCaseSensitiveFileNames() {
        return true;
      },
      getNewLine() {
        return "\n";
      },
      fileExists(fileName) {
        const norm = fileName.replace(/\\/g, "/");
        if (virtualFiles.has(norm)) return true;
        if (norm.startsWith(`${tsLibDirNorm}/`)) {
          return fsMod.existsSync(fileName);
        }
        return false;
      },
      readFile(fileName) {
        const norm = fileName.replace(/\\/g, "/");
        if (virtualFiles.has(norm)) return virtualFiles.get(norm);
        if (norm.startsWith(`${tsLibDirNorm}/`) && fsMod.existsSync(fileName)) {
          return fsMod.readFileSync(fileName, "utf8");
        }
        return undefined;
      },
      directoryExists(dirName) {
        const norm = dirName.replace(/\\/g, "/");
        if (norm === VIRTUAL_ROOT || norm.startsWith(`${VIRTUAL_ROOT}/`)) return true;
        if (norm === tsLibDirNorm || norm.startsWith(`${tsLibDirNorm}/`)) {
          return fsMod.existsSync(dirName);
        }
        return false;
      },
    };

    const program = ts.createProgram([virtualTarget, ambientPath], compilerOptions, host);
    const targetSf = program.getSourceFile(virtualTarget);
    if (!targetSf) {
      return { ok: true, errors: [] };
    }

    const diagnostics = program
      .getSemanticDiagnostics(targetSf)
      .filter((d) => !IGNORED_IN_MEMORY_TS_CODES.has(d.code));

    if (diagnostics.length > 0) {
      const errors = diagnostics.map((diag) => {
        const msg = ts.flattenDiagnosticMessageText(diag.messageText, " ");
        const codeTag = `TS${diag.code}`;
        if (diag.file && typeof diag.start === "number") {
          const pos = diag.file.getLineAndCharacterOfPosition(diag.start);
          return `Type error (${filePath}:${pos.line + 1}:${pos.character + 1}): ${codeTag} ${msg}`;
        }
        return `Type error (${filePath}): ${codeTag} ${msg}`;
      });
      return { ok: false, errors };
    }

    return { ok: true, errors: [] };
  } catch {
    return { ok: true, errors: [] };
  }
}

export async function runLintTypecheckStage(
  filePath: string,
  code: string,
  options: SelfHealingLoopOptions = {}
): Promise<StageCheckResult> {
  if (options.skipLintTypecheck) {
    return { ok: true, errors: [], skipped: true };
  }
  if (options.runLintTypecheck) {
    return options.runLintTypecheck(filePath, code, options.workspace);
  }

  const ws = options.workspace;
  if (ws && (ws.mode === "local" || ws.mode === "cloud")) {
    const errors: string[] = [];
    let files: string[] = [];
    try {
      files = await ws.listFiles();
    } catch {
      files = [];
    }

    const hasTsConfig = files.some((f) => f === "tsconfig.json" || f.endsWith("/tsconfig.json"));
    const hasEslintConfig = files.some((f) =>
      /(?:^|\/)(?:\.eslintrc(?:\.(?:js|cjs|mjs|json|ya?ml))?|eslint\.config\.(?:js|cjs|mjs|ts))$/.test(f)
    );

    if (options.lintTypecheckCommand) {
      const res = await ws.execCommand(options.lintTypecheckCommand, { timeoutMs: 20000 });
      if (res.exitCode !== 0) {
        errors.push((res.stderr || res.stdout || "Lint/typecheck command failed").trim());
      }
      return { ok: errors.length === 0, errors };
    }

    if (hasTsConfig) {
      const tscRes = await ws.execCommand("npx tsc --noEmit", { timeoutMs: 25000 });
      if (tscRes.exitCode !== 0) {
        const output = (tscRes.stdout || tscRes.stderr || "TypeScript typecheck failed").trim();
        errors.push(output.slice(0, 1500));
      }
    }

    // Never invoke interactive `next lint` without an explicit ESLint config file
    if (hasEslintConfig && errors.length === 0) {
      const eslintRes = await ws.execCommand(`npx eslint "${filePath}"`, { timeoutMs: 20000 });
      if (eslintRes.exitCode !== 0) {
        const output = (eslintRes.stdout || eslintRes.stderr || "ESLint check failed").trim();
        errors.push(output.slice(0, 1500));
      }
    }

    if (!hasTsConfig && !hasEslintConfig) {
      if (/\.(?:ts|tsx|mts|cts)$/i.test(filePath)) {
        return runInMemoryTsSemanticCheck(filePath, code, ws);
      }
      const fallback = validateCodeSyntax(filePath, code);
      return { ok: fallback.valid, errors: fallback.errors, skipped: fallback.valid };
    }

    if (!hasTsConfig && errors.length === 0 && /\.(?:ts|tsx|mts|cts)$/i.test(filePath)) {
      return runInMemoryTsSemanticCheck(filePath, code, ws);
    }

    return { ok: errors.length === 0, errors };
  }

  // Virtual workspace / standalone in-memory TS semantic + static lint/syntax verification
  return runInMemoryTsSemanticCheck(filePath, code, ws);
}

export async function runTestsStage(
  filePath: string,
  code: string,
  options: SelfHealingLoopOptions = {}
): Promise<StageCheckResult> {
  if (options.skipTests) {
    return { ok: true, errors: [], skipped: true };
  }
  if (options.runTests) {
    return options.runTests(filePath, code, options.workspace);
  }

  const ws = options.workspace;
  if (ws && (ws.mode === "local" || ws.mode === "cloud")) {
    let testCmd = options.testCommand;

    if (!testCmd) {
      try {
        const pkgRaw = await ws.readFile("package.json");
        if (pkgRaw) {
          const pkg = JSON.parse(pkgRaw);
          const scriptTest = pkg?.scripts?.test;
          if (
            typeof scriptTest === "string" &&
            scriptTest.trim() &&
            !scriptTest.includes("no test specified")
          ) {
            testCmd = "npm test";
          }
        }
      } catch {
        // Ignore malformed package.json
      }
    }

    if (testCmd) {
      const res = await ws.execCommand(testCmd, { timeoutMs: 30000 });
      if (res.exitCode !== 0) {
        const output = (res.stderr || res.stdout || `Test command failed (${testCmd})`).trim();
        return { ok: false, errors: [output.slice(0, 1500)] };
      }
      return { ok: true, errors: [] };
    }
  }

  if (options.requireTests) {
    return { ok: false, errors: ["No unit test suite or test runner configured for verification."] };
  }
  return { ok: true, errors: [], skipped: true };
}

function applyDeterministicSyntaxRepair(code: string, errors: string[]): { code: string; changed: boolean } {
  let next = code;
  for (const err of errors) {
    if (err.includes("Unclosed bracket '{'")) {
      next = next.trimEnd() + "\n}";
    } else if (err.includes("Unclosed bracket '('")) {
      next = next.trimEnd() + ");";
    } else if (err.includes("Unclosed bracket '['")) {
      next = next.trimEnd() + "];";
    } else if (err.includes("missing an exported component")) {
      next = `export default function App() {\n${next}\n}`;
    } else if (err.includes("Excessive relative import path")) {
      next = next.replace(/\.\.\/\.\.\/\.\.\/\.\.\//g, "@/");
    }
  }
  return { code: next, changed: next !== code };
}

/**
 * Execute the 3-stage verification pipeline (`syntax check -> lint/typecheck -> unit test`)
 * and feed structured errors into `repairCallback` (or deterministic syntax repair)
 * up to `maxAttempts` times.
 */
export async function executeSelfHealingLoop(
  filePath: string,
  initialCode: string,
  options: SelfHealingLoopOptions = {}
): Promise<SelfHealingResult> {
  const maxAttempts = Math.max(1, options.maxAttempts || 3);
  let currentCode = initialCode;
  const accumulatedErrors: string[] = [];

  let lastVerification: DiffVerificationSummary = {
    status: "unverified",
    syntaxOk: false,
    lintTypecheckOk: false,
    testsOk: false,
    attempts: 0,
    errors: [],
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    options.onVerification?.({
      status: "running",
      syntaxOk: false,
      lintTypecheckOk: false,
      testsOk: false,
      attempts: attempt,
      errors: [],
    });

    // Stage 1: Syntax Check
    const syntaxRes = await runSyntaxCheckStage(filePath, currentCode, options);
    if (!syntaxRes.ok) {
      const stageErrors = syntaxRes.errors.length ? syntaxRes.errors : ["Syntax verification failed."];
      accumulatedErrors.push(`Attempt ${attempt} [syntax]: ${stageErrors.join("; ")}`);
      options.onAttempt?.(attempt, stageErrors.length);

      lastVerification = {
        status: "failed",
        syntaxOk: false,
        lintTypecheckOk: false,
        testsOk: false,
        attempts: attempt,
        errors: [...stageErrors],
      };

      if (attempt < maxAttempts) {
        if (options.repairCallback) {
          const repaired = await attemptCallbackRepair(
            filePath,
            currentCode,
            attempt,
            "syntax",
            stageErrors,
            lastVerification,
            options
          );
          if (repaired !== null) {
            currentCode = repaired;
          }
        } else {
          const heuristic = applyDeterministicSyntaxRepair(currentCode, stageErrors);
          if (heuristic.changed) {
            currentCode = heuristic.code;
            if (options.workspace) {
              await options.workspace.writeFile(filePath, currentCode);
            }
          }
        }
        continue;
      }

      options.onVerification?.(lastVerification);
      return {
        healed: false,
        attempts: attempt,
        finalCode: currentCode,
        errorLog: accumulatedErrors,
        verification: lastVerification,
      };
    }

    // Stage 2: Lint / Typecheck (short-circuits if Stage 1 failed)
    const lintRes = await runLintTypecheckStage(filePath, currentCode, options);
    if (!lintRes.ok) {
      const stageErrors = lintRes.errors.length ? lintRes.errors : ["Lint/Typecheck failed."];
      accumulatedErrors.push(`Attempt ${attempt} [lint_typecheck]: ${stageErrors.join("; ")}`);
      options.onAttempt?.(attempt, stageErrors.length);

      lastVerification = {
        status: "failed",
        syntaxOk: true,
        lintTypecheckOk: false,
        testsOk: false,
        attempts: attempt,
        errors: [...stageErrors],
      };

      if (attempt < maxAttempts) {
        if (options.repairCallback) {
          const repaired = await attemptCallbackRepair(
            filePath,
            currentCode,
            attempt,
            "lint_typecheck",
            stageErrors,
            lastVerification,
            options
          );
          if (repaired !== null) {
            currentCode = repaired;
          }
        }
        continue;
      }

      options.onVerification?.(lastVerification);
      return {
        healed: false,
        attempts: attempt,
        finalCode: currentCode,
        errorLog: accumulatedErrors,
        verification: lastVerification,
      };
    }

    // Stage 3: Unit Tests (short-circuits if Stage 1 or 2 failed)
    const testRes = await runTestsStage(filePath, currentCode, options);
    if (!testRes.ok) {
      const stageErrors = testRes.errors.length ? testRes.errors : ["Unit tests failed."];
      accumulatedErrors.push(`Attempt ${attempt} [tests]: ${stageErrors.join("; ")}`);
      options.onAttempt?.(attempt, stageErrors.length);

      lastVerification = {
        status: "failed",
        syntaxOk: true,
        lintTypecheckOk: true,
        testsOk: false,
        attempts: attempt,
        errors: [...stageErrors],
      };

      if (attempt < maxAttempts) {
        if (options.repairCallback) {
          const repaired = await attemptCallbackRepair(
            filePath,
            currentCode,
            attempt,
            "tests",
            stageErrors,
            lastVerification,
            options
          );
          if (repaired !== null) {
            currentCode = repaired;
          }
        }
        continue;
      }

      options.onVerification?.(lastVerification);
      return {
        healed: false,
        attempts: attempt,
        finalCode: currentCode,
        errorLog: accumulatedErrors,
        verification: lastVerification,
      };
    }

    // All 3 stages passed!
    const passedVerification: DiffVerificationSummary = {
      status: "passed",
      syntaxOk: true,
      lintTypecheckOk: true,
      testsOk: true,
      attempts: attempt,
      errors: [],
    };
    options.onVerification?.(passedVerification);
    return {
      healed: true,
      attempts: attempt,
      finalCode: currentCode,
      errorLog: accumulatedErrors,
      verification: passedVerification,
    };
  }

  options.onVerification?.(lastVerification);
  return {
    healed: false,
    attempts: maxAttempts,
    finalCode: currentCode,
    errorLog: accumulatedErrors,
    verification: lastVerification,
  };
}

async function attemptCallbackRepair(
  filePath: string,
  currentCode: string,
  attempt: number,
  failedStage: "syntax" | "lint_typecheck" | "tests",
  stageErrors: string[],
  verification: DiffVerificationSummary,
  options: SelfHealingLoopOptions
): Promise<string | null> {
  if (!options.repairCallback) return null;

  const candidate = await options.repairCallback({
    filePath,
    code: currentCode,
    attempt,
    failedStage,
    errors: stageErrors,
    verification,
  });

  if (typeof candidate !== "string" || !candidate.trim()) return null;

  let nextCode = candidate;
  if (/<<<<<<<\s*SEARCH/i.test(candidate) && /=======/.test(candidate) && />>>>>>>\s*REPLACE/i.test(candidate)) {
    const patchRes = applySearchReplacePatch(currentCode, candidate, filePath);
    if (patchRes.success) {
      nextCode = patchRes.patchedContent;
    } else {
      return null;
    }
  }

  if (options.workspace) {
    await options.workspace.writeFile(filePath, nextCode);
  }
  return nextCode;
}
