/**
 * Shared Opaque-Box Test Helpers for Tiers 1-4
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync, spawn } from "child_process";
import { TestAssertionError, assert } from "./framework";
import { loadContractModule, loadFirstAvailableContract, resolveRepoPath } from "./contractLoader";
import { createSyntheticAuthCookie, signupSyntheticUser, AuthSessionBundle } from "./authHelper";
import { getRuntimeServerState } from "./serverManager";
import { removeTempDir } from "./tempWorkspace";
import type { ParsedSseResult } from "./sseClient";

export const FORBIDDEN_UI_WATERMARKS = [
  "DeepSeek-R1",
  "NVIDIA NIM",
  "Llama-3.3-70B",
  "Groq",
  "Qwen-2.5-Coder",
  "Cursor Diff",
  "Nemotron",
  "MiniMax",
  "browser-use",
  "Whisper",
  "Durga prasadu padala",
  "meta/llama-3.1",
  "Pollinations",
] as const;

export const FORBIDDEN_OUTPUT_WATERMARKS = [
  "DeepSeek-R1",
  "NVIDIA NIM",
  "Llama-3.3-70B",
  "Qwen-2.5-Coder",
  "Cursor Diff",
  "NIM:",
  "GROQ_SPECULATIVE",
  "NVIDIA_NIM_PRIMARY",
  "Durga prasadu padala",
  "Pollinations.AI",
  "As an AI language model trained by",
  "Powered by Groq",
  "Powered by OpenAI",
  "Powered by Gemini",
  "Powered by Anthropic",
  "Powered by Claude",
] as const;

export const GLOW_CLASS_PATTERNS = [
  "shadow-[0_0_",
  "shadow-emerald-900/30",
  "shadow-rose-900/30",
  "shadow-red-600/30",
  "shadow-2xl",
] as const;

export const PULSE_CLASS_PATTERNS = ["animate-pulse", "animate-ping"] as const;

export const INDIC_SCRIPT_REGEX = /[\u0900-\u0D7F]/;
export const HINGLISH_PROSE_REGEX =
  /\b(bhai|yaar|bilkul|mast|karo|dekho|kya hota|likho|samjhao|achha|theek hai|mera|apna|kaise|kyun)\b/i;

export function npmBin(): string {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

export function npxBin(): string {
  return process.platform === "win32" ? "npx.cmd" : "npx";
}

export function eslintBin(): string {
  return resolveRepoPath(
    path.join("node_modules", ".bin", process.platform === "win32" ? "eslint.cmd" : "eslint")
  );
}

export interface MatchedButtonElement {
  attrs: string;
  innerHtml: string;
  disabled: boolean;
}

export function findButtonElementByLabel(
  html: string,
  labelRegex: RegExp
): MatchedButtonElement | null {
  const btnRegex = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
  let match: RegExpExecArray | null;
  while ((match = btnRegex.exec(html || "")) !== null) {
    const attrs = match[1] || "";
    const innerHtml = match[2] || "";
    const textContent = innerHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (labelRegex.test(textContent) || labelRegex.test(innerHtml)) {
      return {
        attrs,
        innerHtml,
        disabled: /\bdisabled\b/i.test(attrs),
      };
    }
  }
  return null;
}

export function assertLotCodeSseCompleted(
  sse: ParsedSseResult,
  contextLabel = "/api/agent/lot-code"
): void {
  const objEvents = sse.events.filter(
    (e): e is Record<string, any> => typeof e === "object" && e !== null
  );
  assert(objEvents.length > 0, `${contextLabel}: expected at least one structured SSE event`);

  const errEvent = objEvents.find((e) => e.type === "error");
  if (errEvent) {
    throw new TestAssertionError(
      `${contextLabel}: SSE stream emitted unexpected error event: ${errEvent.message || JSON.stringify(errEvent)}`
    );
  }

  const progressTypes = new Set([
    "tool_call",
    "tool_result",
    "verification",
    "diff_generated",
    "done",
  ]);
  const hasProgress = objEvents.some((e) => progressTypes.has(String(e.type || "")));
  assert(
    hasProgress,
    `${contextLabel}: SSE stream did not progress beyond initial thought banner (events=${JSON.stringify(objEvents.map((e) => e.type))})`
  );
}

export function assertNoWatermarks(
  text: string,
  watermarks: readonly string[] = FORBIDDEN_UI_WATERMARKS,
  contextLabel = "output"
): void {
  const lower = (text || "").toLowerCase();
  for (const wm of watermarks) {
    if (lower.includes(wm.toLowerCase())) {
      throw new TestAssertionError(
        `Forbidden watermark "${wm}" detected in ${contextLabel}`
      );
    }
  }
}

export function assertNoGlowOrPulse(htmlOrClassText: string, contextLabel = "component"): void {
  for (const pat of GLOW_CLASS_PATTERNS) {
    if (htmlOrClassText.includes(pat)) {
      throw new TestAssertionError(
        `Forbidden glow/heavy shadow pattern "${pat}" detected in ${contextLabel}`
      );
    }
  }
  for (const pat of PULSE_CLASS_PATTERNS) {
    if (htmlOrClassText.includes(pat)) {
      throw new TestAssertionError(
        `Forbidden pulsing animation class "${pat}" detected in ${contextLabel}`
      );
    }
  }
}

export function stripFencedCodeBlocks(markdown: string): string {
  return (markdown || "").replace(/```[\s\S]*?```/g, " ");
}

export function assertEnglishOnlyProse(text: string, contextLabel = "output"): void {
  const proseOnly = stripFencedCodeBlocks(text);
  if (INDIC_SCRIPT_REGEX.test(proseOnly)) {
    throw new TestAssertionError(
      `Non-English Indic script detected in ${contextLabel}: ${proseOnly.slice(0, 160)}`
    );
  }
  const hinglishMatch = HINGLISH_PROSE_REGEX.exec(proseOnly);
  if (hinglishMatch) {
    throw new TestAssertionError(
      `Hinglish/regional transliterated token "${hinglishMatch[0]}" detected in ${contextLabel}`
    );
  }
}

export function generateSyntheticTsFiles(
  count: number,
  paddingBytesPerFile = 0
): Record<string, string> {
  const files: Record<string, string> = {};
  const pad = paddingBytesPerFile > 0 ? "// " + "x".repeat(paddingBytesPerFile) + "\n" : "";
  for (let i = 0; i < count; i++) {
    const idx = String(i).padStart(3, "0");
    const nextIdx = String((i + 1) % count).padStart(3, "0");
    files[`src/mod_${idx}.ts`] =
      `${pad}import { fn_${nextIdx} } from "./mod_${nextIdx}";\n` +
      `export function fn_${idx}(x: number): number {\n` +
      `  return x + ${i};\n` +
      `}\n` +
      `export const ref_${idx} = () => fn_${nextIdx}(${i});\n`;
  }
  return files;
}

export async function getAuthBundleForApi(): Promise<AuthSessionBundle> {
  const state = getRuntimeServerState();
  if (state.serverReachable) {
    return signupSyntheticUser(state.baseUrl);
  }
  return createSyntheticAuthCookie();
}

export interface CliRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export async function runLotCli(
  args: string[],
  options: {
    stdinText?: string;
    cwd?: string;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
  } = {}
): Promise<CliRunResult> {
  const cliPath = resolveRepoPath("bin/lot.js");
  const cwd = options.cwd || resolveRepoPath(".");
  const timeoutMs = options.timeoutMs ?? 8000;

  return new Promise((resolve) => {
    const mergedEnv: NodeJS.ProcessEnv = { ...process.env };
    if (options.env) {
      for (const [k, v] of Object.entries(options.env)) {
        if (v === undefined) {
          delete mergedEnv[k];
        } else {
          mergedEnv[k] = v;
        }
      }
    }

    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd,
      env: mergedEnv,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform === "win32" && child.pid) {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
            shell: false,
          });
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        // Ignore
      }
    }, timeoutMs);

    child.stdout?.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr?.on("data", (d) => {
      stderr += d.toString();
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: 1, stdout, stderr: stderr + err.message, timedOut });
    });

    if (options.stdinText !== undefined) {
      child.stdin?.write(options.stdinText);
    }
    child.stdin?.end();
  });
}

export async function runShellScriptCommand(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    timeoutMs?: number;
    closeStdin?: boolean;
  } = {}
): Promise<CliRunResult> {
  const cwd = options.cwd || resolveRepoPath(".");
  const timeoutMs = options.timeoutMs ?? 60000;

  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const child = isWin
      ? spawn("cmd.exe", ["/c", command, ...args], {
          cwd,
          stdio: [options.closeStdin === false ? "pipe" : "ignore", "pipe", "pipe"],
          shell: false,
          env: { ...process.env, LOT_E2E_SKIP_RECURSION: "1" },
        })
      : spawn(command, args, {
          cwd,
          stdio: [options.closeStdin === false ? "pipe" : "ignore", "pipe", "pipe"],
          shell: false,
          env: { ...process.env, LOT_E2E_SKIP_RECURSION: "1" },
        });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform === "win32" && child.pid) {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
            shell: false,
          });
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        // Ignore
      }
    }, timeoutMs);

    child.stdout?.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr?.on("data", (d) => {
      stderr += d.toString();
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: 1, stdout, stderr: stderr + err.message, timedOut });
    });
  });
}

export async function loadWorkspaceClass(
  kind: "local" | "cloud" | "virtual"
): Promise<new (...args: any[]) => any> {
  if (kind === "local") {
    const { module } = await loadFirstAvailableContract<Record<string, any>>([
      { path: "lib/workspace/localWorkspace.ts", requiredExports: ["LocalFilesystemWorkspace"] },
      { path: "lib/workspace/index.ts", requiredExports: ["LocalFilesystemWorkspace"] },
    ]);
    return module.LocalFilesystemWorkspace;
  }
  if (kind === "cloud") {
    const { module } = await loadFirstAvailableContract<Record<string, any>>([
      { path: "lib/workspace/cloudWorkspace.ts", requiredExports: ["CloudE2bWorkspace"] },
      { path: "lib/workspace/index.ts", requiredExports: ["CloudE2bWorkspace"] },
    ]);
    return module.CloudE2bWorkspace;
  }
  const { module } = await loadFirstAvailableContract<Record<string, any>>([
    { path: "lib/workspace/virtualWorkspace.ts", requiredExports: ["VirtualWorkspace"] },
    { path: "lib/workspace/index.ts", requiredExports: ["VirtualWorkspace"] },
  ]);
  return module.VirtualWorkspace;
}

export async function loadStandardTool(
  toolName: "read_file" | "search_code" | "edit_file" | "run_bash" | "spawn_subagent"
): Promise<(args: Record<string, any>, ctx?: any) => Promise<any>> {
  const camelMap: Record<string, string> = {
    read_file: "readFile",
    search_code: "searchCode",
    edit_file: "editFile",
    run_bash: "runBash",
    spawn_subagent: "spawnSubagent",
  };
  const camel = camelMap[toolName];

  const candidates: Array<{ path: string; requiredExports?: string[] }> = [
    { path: "lib/agent/tools/index.ts", requiredExports: [toolName] },
    { path: "lib/agent/tools/index.ts", requiredExports: [camel] },
    { path: `lib/agent/tools/${camel}.ts`, requiredExports: [toolName] },
    { path: `lib/agent/tools/${camel}.ts`, requiredExports: [camel] },
    { path: `lib/agent/tools/${toolName}.ts`, requiredExports: [toolName] },
    { path: `lib/agent/tools/${toolName}.ts`, requiredExports: [camel] },
  ];

  const { module } = await loadFirstAvailableContract<Record<string, any>>(candidates);
  const fn = module[toolName] ?? module[camel] ?? module.default?.[toolName] ?? module.default?.[camel];
  assert(typeof fn === "function", `Tool ${toolName} is not a callable function`);
  return fn;
}

export async function createToolContext(workspace: any): Promise<{
  workspace: any;
  readFiles: Set<string>;
  rollbackManager: any;
  mode?: string;
}> {
  const rbMod = await loadContractModule<Record<string, any>>("lib/diff/rollbackManager.ts", [
    "RollbackManager",
  ]);
  const rollbackManager = new rbMod.RollbackManager();
  return {
    workspace,
    readFiles: new Set<string>(),
    rollbackManager,
    mode: "act",
  };
}

// ---------------------------------------------------------------------------
// M1 Compatibility Helpers (Rollback, Git Worktree, Cloud E2B Transport)
// ---------------------------------------------------------------------------

export async function rollbackSnapshot(rb: any, snapshotId: string): Promise<any> {
  if (typeof rb.rollbackAsync === "function") {
    return rb.rollbackAsync(snapshotId);
  }
  return rb.rollback(snapshotId);
}

export async function rollbackTx(rb: any, txId: string): Promise<any[]> {
  if (typeof rb.rollbackTransactionAsync === "function") {
    return rb.rollbackTransactionAsync(txId);
  }
  return rb.rollbackTransaction(txId);
}

export function extractWorktreePath(wt: any): string | undefined {
  if (typeof wt === "string") return wt;
  return wt?.rootDir || wt?.worktreePath || wt?.path;
}

export async function cleanupWorktreeCompat(rootWs: any, wt: any, wtPath?: string): Promise<void> {
  if (wt && typeof wt.cleanupWorktree === "function") {
    await wt.cleanupWorktree();
    return;
  }
  if (typeof rootWs?.cleanupWorktree === "function") {
    await rootWs.cleanupWorktree(wtPath ?? extractWorktreePath(wt));
  }
}

function normalizePosix(p: string): string {
  const clean = (p || "/").replace(/\\/g, "/");
  return path.posix.normalize(clean.startsWith("/") ? clean : `/${clean}`);
}

function mapSandboxPosixToDisk(tempDir: string, posixPath: string): string {
  const norm = normalizePosix(posixPath);
  const rel = norm.replace(/^\/+/, "");
  const resolved = path.resolve(tempDir, rel);
  const rootWithSep = tempDir.endsWith(path.sep) ? tempDir : `${tempDir}${path.sep}`;
  if (resolved !== tempDir && !resolved.startsWith(rootWithSep)) {
    throw new Error(`Sandbox path escapes temp root: ${posixPath}`);
  }
  return resolved;
}

function syncDiskToFilesMap(tempDir: string, filesMap: Map<string, string>): void {
  const seen = new Set<string>();
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(tempDir, full).replace(/\\/g, "/");
        const posixKey = normalizePosix(`/${rel}`);
        seen.add(posixKey);
        try {
          filesMap.set(posixKey, fs.readFileSync(full, "utf-8"));
        } catch {
          // Ignore unreadable binary/transient file
        }
      }
    }
  };
  walk(tempDir);
  for (const key of Array.from(filesMap.keys())) {
    if (!seen.has(key)) {
      filesMap.delete(key);
    }
  }
}

export function createDeterministicE2bTransport(expectedApiKey = "e2b_e2e_test_key"): {
  request: (
    url: string,
    init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }
  ) => Promise<{ ok: boolean; status: number; text: () => Promise<string>; json: () => Promise<any> }>;
} {
  const sandboxes = new Map<
    string,
    { files: Map<string, string>; token: string; destroyed: boolean; tempDir: string }
  >();
  let seq = 0;

  const makeRes = (status: number, body: unknown) => {
    const textVal = typeof body === "string" ? body : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => textVal,
      json: async () => (typeof body === "string" ? JSON.parse(body || "{}") : body),
    };
  };

  return {
    async request(url, init) {
      const parsed = new URL(url);
      const headers = init.headers || {};

      // Control plane: POST /sandboxes
      if (parsed.hostname === "api.e2b.dev" && parsed.pathname === "/sandboxes" && init.method === "POST") {
        if (headers["X-API-Key"] !== expectedApiKey) {
          return makeRes(401, { error: "Invalid X-API-Key" });
        }
        seq++;
        const sandboxId = `sbx_e2e_${seq}`;
        const token = `envd_e2e_tok_${seq}`;
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `lot-e2b-${sandboxId}-`));
        fs.mkdirSync(path.join(tempDir, "home", "user", "workspace"), { recursive: true });
        sandboxes.set(sandboxId, { files: new Map(), token, destroyed: false, tempDir });
        return makeRes(201, {
          sandboxId,
          templateID: "base",
          domain: "e2b.app",
          envdAccessToken: token,
        });
      }

      // Control plane: DELETE /sandboxes/:id
      const delMatch = /^\/sandboxes\/([^/]+)$/.exec(parsed.pathname);
      if (parsed.hostname === "api.e2b.dev" && delMatch && init.method === "DELETE") {
        if (headers["X-API-Key"] !== expectedApiKey) {
          return makeRes(401, { error: "Invalid X-API-Key" });
        }
        const sbx = sandboxes.get(delMatch[1]);
        if (!sbx) return makeRes(404, { error: "Sandbox not found" });
        sbx.destroyed = true;
        sbx.files.clear();
        removeTempDir(sbx.tempDir);
        return makeRes(204, "");
      }

      // Control plane: POST /sandboxes/:id/commands
      const cmdMatch = /^\/sandboxes\/([^/]+)\/commands$/.exec(parsed.pathname);
      if (parsed.hostname === "api.e2b.dev" && cmdMatch && init.method === "POST") {
        if (headers["X-API-Key"] !== expectedApiKey) {
          return makeRes(401, { error: "Invalid X-API-Key" });
        }
        const sbx = sandboxes.get(cmdMatch[1]);
        if (!sbx || sbx.destroyed) {
          return makeRes(404, { error: "Sandbox missing or destroyed" });
        }
        const payload = JSON.parse(init.body || "{}") as {
          cmd?: string;
          cwd?: string;
          envVars?: Record<string, string>;
        };
        const cmd = payload.cmd || "";

        // Handle grep queries issued by E2bSandboxClient.searchFiles
        if (cmd.startsWith("grep ")) {
          syncDiskToFilesMap(sbx.tempDir, sbx.files);
          const isRegex = /\s-E(\s|$)/.test(cmd);
          const caseSensitive = !/\s-i(\s|$)/.test(cmd);
          const argsMatch = /--\s+'((?:[^'\\]|\\'|'\\'')*)'\s+'((?:[^'\\]|\\'|'\\'')*)'/.exec(cmd);
          const needle = (argsMatch?.[1] || "").replace(/'\\''/g, "'");
          const searchRoot = normalizePosix(argsMatch?.[2] || "/");
          const headMatch = /\|\s*head\s+-n\s+(\d+)/.exec(cmd);
          const maxLines = headMatch ? parseInt(headMatch[1], 10) : 200;

          const linesOut: string[] = [];
          const regex = isRegex ? new RegExp(needle, caseSensitive ? "" : "i") : null;
          for (const [fPath, content] of sbx.files.entries()) {
            if (searchRoot !== "/" && !fPath.startsWith(searchRoot)) continue;
            const fileLines = content.split(/\r?\n/);
            for (let idx = 0; idx < fileLines.length; idx++) {
              const lineText = fileLines[idx];
              const matched = regex
                ? regex.test(lineText)
                : caseSensitive
                  ? lineText.includes(needle)
                  : lineText.toLowerCase().includes(needle.toLowerCase());
              if (matched) {
                linesOut.push(`${fPath}:${idx + 1}:${lineText}`);
                if (linesOut.length >= maxLines) break;
              }
            }
            if (linesOut.length >= maxLines) break;
          }
          return makeRes(200, {
            exitCode: linesOut.length > 0 ? 0 : 1,
            stdout: linesOut.join("\n"),
            stderr: "",
          });
        }

        // Resolve sandbox working directory on disk so written files & commands share filesystem state
        const execCwd = payload.cwd
          ? mapSandboxPosixToDisk(sbx.tempDir, payload.cwd)
          : path.join(sbx.tempDir, "home", "user", "workspace");
        fs.mkdirSync(execCwd, { recursive: true });

        // Execute real command subprocess inside sandbox temp directory honoring AbortSignal
        return await new Promise((resolve) => {
          const isWin = process.platform === "win32";
          const child = spawn(cmd, {
            cwd: execCwd,
            stdio: ["ignore", "pipe", "pipe"],
            shell: true,
            env: { ...process.env, ...(payload.envVars || {}) },
          });

          let stdout = "";
          let stderr = "";
          let settled = false;

          const killTree = () => {
            if (child.pid && isWin) {
              try {
                execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
                  stdio: "ignore",
                  shell: false,
                });
              } catch {
                // Ignore
              }
            } else {
              try {
                child.kill("SIGKILL");
              } catch {
                // Ignore
              }
            }
          };

          const onAbort = () => {
            if (settled) return;
            settled = true;
            killTree();
            syncDiskToFilesMap(sbx.tempDir, sbx.files);
            resolve(
              makeRes(200, {
                exitCode: 124,
                stdout,
                stderr: stderr || "Command timed out",
                truncated: false,
              })
            );
          };

          if (init.signal) {
            if (init.signal.aborted) {
              onAbort();
              return;
            }
            init.signal.addEventListener("abort", onAbort, { once: true });
          }

          child.stdout?.on("data", (d) => {
            stdout += d.toString();
          });
          child.stderr?.on("data", (d) => {
            stderr += d.toString();
          });
          child.on("close", (code) => {
            if (settled) return;
            settled = true;
            init.signal?.removeEventListener("abort", onAbort);
            syncDiskToFilesMap(sbx.tempDir, sbx.files);
            resolve(makeRes(200, { exitCode: code ?? 0, stdout, stderr, truncated: false }));
          });
          child.on("error", (err) => {
            if (settled) return;
            settled = true;
            init.signal?.removeEventListener("abort", onAbort);
            syncDiskToFilesMap(sbx.tempDir, sbx.files);
            resolve(makeRes(200, { exitCode: 1, stdout, stderr: stderr + err.message, truncated: false }));
          });
        });
      }

      // Data plane: envd /files & /files/list
      const hostMatch = /^49983-([^.]+)\./.exec(parsed.hostname);
      const sandboxId = hostMatch?.[1];
      const sbx = sandboxId ? sandboxes.get(sandboxId) : undefined;
      if (!sbx || sbx.destroyed) {
        return makeRes(404, { error: "Sandbox envd unreachable or destroyed" });
      }
      if (headers["X-Access-Token"] !== sbx.token) {
        return makeRes(401, { error: "Invalid X-Access-Token" });
      }

      if (parsed.pathname === "/files/list" && init.method === "GET") {
        syncDiskToFilesMap(sbx.tempDir, sbx.files);
        const dirPrefix = normalizePosix(parsed.searchParams.get("path") || "/");
        const prefixWithSlash = dirPrefix === "/" ? "/" : `${dirPrefix}/`;
        const files = Array.from(sbx.files.keys())
          .filter((f) => dirPrefix === "/" || f === dirPrefix || f.startsWith(prefixWithSlash))
          .sort();
        return makeRes(200, { files });
      }

      if (parsed.pathname === "/files") {
        const filePath = normalizePosix(parsed.searchParams.get("path") || "");
        const diskPath = mapSandboxPosixToDisk(sbx.tempDir, filePath);
        if (init.method === "GET") {
          let content = sbx.files.get(filePath);
          if (content === undefined && fs.existsSync(diskPath) && fs.statSync(diskPath).isFile()) {
            content = fs.readFileSync(diskPath, "utf-8");
            sbx.files.set(filePath, content);
          }
          if (content === undefined) return makeRes(404, { error: "File not found" });
          return makeRes(200, content);
        }
        if (init.method === "POST") {
          const content = init.body ?? "";
          sbx.files.set(filePath, content);
          fs.mkdirSync(path.dirname(diskPath), { recursive: true });
          fs.writeFileSync(diskPath, content, "utf-8");
          return makeRes(200, "");
        }
        if (init.method === "DELETE") {
          const hadInMap = sbx.files.delete(filePath);
          const hadOnDisk = fs.existsSync(diskPath);
          if (hadOnDisk) {
            fs.rmSync(diskPath, { force: true });
          }
          if (!hadInMap && !hadOnDisk) return makeRes(404, { error: "File not found" });
          return makeRes(200, "");
        }
      }

      return makeRes(404, { error: `Unhandled E2B route: ${init.method} ${url}` });
    },
  };
}

export function createCloudWorkspaceOptions(forceDeterministic = false): Record<string, any> {
  if (!forceDeterministic && process.env.E2B_API_KEY) {
    return {};
  }
  const apiKey = "e2b_e2e_test_key";
  return {
    apiKey,
    transport: createDeterministicE2bTransport(apiKey),
  };
}
