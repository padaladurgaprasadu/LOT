/**
 * Staged Overlay AgentWorkspace Wrapper
 *
 * Wraps an underlying `AgentWorkspace` (local, cloud, or virtual) in a non-mutating
 * in-memory overlay so `act` mode (`REQUIRE_CONFIRMATION`) can run the full 3-stage
 * verification & self-healing pipeline on proposed edits without mutating disk or
 * remote sandbox files prior to human approval.
 *
 * NOTE: Kept free of top-level static `fs`, `path`, `os`, or `child_process` imports
 * so Next.js client/edge bundling remains clean.
 */

import type {
  AgentWorkspace,
  ExecOptions,
  ExecResult,
  SearchHit,
  SearchOptions,
  WorkspaceMode,
} from "../workspace/types";

declare const __non_webpack_require__: NodeRequire | undefined;

function getNodeRequire(): NodeRequire | null {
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
          return mod.createRequire(baseFile);
        }
      }
      if (typeof __non_webpack_require__ === "function") {
        return __non_webpack_require__;
      }
    }
  } catch {
    // Not in Node runtime
  }
  return null;
}

function normalizeOverlayKey(rawPath: string): string {
  if (typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  if (!trimmed || trimmed === ".") return "";
  const parts = trimmed.split("/").filter((seg) => seg !== "" && seg !== ".");
  return parts.join("/");
}

function hasParentTraversal(rawPath: string): boolean {
  return /(^|[\\/])\.\.([\\/]|$)/.test(rawPath);
}

function quotePosixShellArg(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

export class StagedOverlayWorkspace implements AgentWorkspace {
  public readonly mode: WorkspaceMode;
  public readonly rootDir: string;
  public readonly isGitWorktree?: boolean;

  private readonly inner: AgentWorkspace;
  private readonly overlay: Map<string, string> = new Map();
  private readonly deleted: Set<string> = new Set();
  private shadowDir: string | null = null;
  private shadowBaseInitialized = false;

  constructor(inner: AgentWorkspace, initialOverlay: Record<string, string> = {}) {
    this.inner = inner;
    this.mode = inner.mode;
    this.rootDir = inner.rootDir;
    this.isGitWorktree = inner.isGitWorktree;

    for (const [rawPath, content] of Object.entries(initialOverlay)) {
      const key = normalizeOverlayKey(rawPath);
      if (key) {
        this.overlay.set(key, content);
      }
    }
  }

  public getStagedFile(filePath: string): string | undefined {
    const key = normalizeOverlayKey(filePath);
    if (this.deleted.has(key)) return undefined;
    return this.overlay.get(key);
  }

  public async readFile(filePath: string): Promise<string | null> {
    if (hasParentTraversal(filePath)) {
      return this.inner.readFile(filePath);
    }
    const key = normalizeOverlayKey(filePath);
    if (this.deleted.has(key)) return null;
    if (this.overlay.has(key)) return this.overlay.get(key)!;
    return this.inner.readFile(filePath);
  }

  public async writeFile(filePath: string, content: string): Promise<void> {
    if (hasParentTraversal(filePath)) {
      throw new Error(`Path escapes workspace root: ${filePath}`);
    }
    const key = normalizeOverlayKey(filePath);
    if (!key) {
      throw new Error(`Invalid workspace file path: ${filePath}`);
    }
    this.deleted.delete(key);
    this.overlay.set(key, String(content));
  }

  public async deleteFile(filePath: string): Promise<void> {
    if (hasParentTraversal(filePath)) {
      throw new Error(`Path escapes workspace root: ${filePath}`);
    }
    const key = normalizeOverlayKey(filePath);
    if (!key) return;
    this.overlay.delete(key);
    this.deleted.add(key);
  }

  public async fileExists(filePath: string): Promise<boolean> {
    if (hasParentTraversal(filePath)) {
      return this.inner.fileExists(filePath);
    }
    const key = normalizeOverlayKey(filePath);
    if (this.deleted.has(key)) return false;
    if (this.overlay.has(key)) return true;
    return this.inner.fileExists(filePath);
  }

  public async listFiles(dir?: string): Promise<string[]> {
    const innerFiles = await this.inner.listFiles(dir);
    const prefix = dir ? normalizeOverlayKey(dir) : "";
    const merged = new Set<string>();

    for (const f of innerFiles) {
      const key = normalizeOverlayKey(f);
      if (key && !this.deleted.has(key)) {
        merged.add(key);
      }
    }

    for (const key of this.overlay.keys()) {
      if (this.deleted.has(key)) continue;
      if (!prefix || key === prefix || key.startsWith(`${prefix}/`)) {
        merged.add(key);
      }
    }

    return Array.from(merged).sort();
  }

  public async getWorkspaceFiles(): Promise<Record<string, string>> {
    const baseFiles = await this.inner.getWorkspaceFiles();
    const merged: Record<string, string> = {};

    for (const [rawPath, content] of Object.entries(baseFiles)) {
      const key = normalizeOverlayKey(rawPath);
      if (key && !this.deleted.has(key)) {
        merged[key] = content;
      }
    }

    for (const [key, content] of this.overlay.entries()) {
      if (!this.deleted.has(key)) {
        merged[key] = content;
      }
    }

    return merged;
  }

  public async searchFiles(query: string, opts: SearchOptions = {}): Promise<SearchHit[]> {
    if (!query || typeof query !== "string") return [];
    const maxResults = opts.maxResults ?? 200;
    const isRegex = Boolean(opts.isRegex);
    const caseSensitive = Boolean(opts.caseSensitive);
    const pathPrefix = opts.path ? normalizeOverlayKey(opts.path).replace(/\/+$/, "") : "";

    const overscan = maxResults + this.overlay.size + this.deleted.size + 50;
    const innerHits = await this.inner.searchFiles(query, {
      ...opts,
      maxResults: overscan,
    });

    const filteredHits = innerHits.filter((hit) => {
      const key = normalizeOverlayKey(hit.path);
      return !this.overlay.has(key) && !this.deleted.has(key);
    });

    let regex: RegExp | null = null;
    if (isRegex) {
      regex = new RegExp(query, caseSensitive ? "" : "i");
    }
    const needle = caseSensitive ? query : query.toLowerCase();

    const overlayHits: SearchHit[] = [];
    for (const [key, content] of this.overlay.entries()) {
      if (this.deleted.has(key)) continue;
      if (pathPrefix && key !== pathPrefix && !key.startsWith(`${pathPrefix}/`)) continue;

      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const matched = regex
          ? regex.test(line)
          : caseSensitive
            ? line.includes(needle)
            : line.toLowerCase().includes(needle);
        if (matched) {
          overlayHits.push({
            path: key,
            line: i + 1,
            text: line.trim(),
            matchType: isRegex ? "regex" : "exact",
          });
          if (filteredHits.length + overlayHits.length >= maxResults) {
            return [...filteredHits, ...overlayHits].slice(0, maxResults);
          }
        }
      }
    }

    return [...filteredHits, ...overlayHits].slice(0, maxResults);
  }

  private async ensureLocalShadowDir(): Promise<string> {
    const req = getNodeRequire();
    if (!req) {
      throw new Error("Node.js runtime required for local staged command execution.");
    }
    const fs = req("fs") as typeof import("fs");
    const os = req("os") as typeof import("os");
    const path = req("path") as typeof import("path");

    if (!this.shadowDir) {
      this.shadowDir = fs.mkdtempSync(path.join(os.tmpdir(), "lot-staged-"));
      this.shadowBaseInitialized = false;
    }

    if (!this.shadowBaseInitialized) {
      const baseFiles = await this.inner.getWorkspaceFiles();
      for (const [rawPath, content] of Object.entries(baseFiles)) {
        const key = normalizeOverlayKey(rawPath);
        if (!key || this.deleted.has(key)) continue;
        const dest = path.resolve(this.shadowDir, key);
        if (!dest.startsWith(this.shadowDir + path.sep) && dest !== this.shadowDir) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content, "utf8");
      }

      let srcNodeModules: string | null = null;
      let cursor = path.resolve(this.inner.rootDir || process.cwd());
      while (true) {
        const candidate = path.join(cursor, "node_modules");
        if (fs.existsSync(candidate)) {
          srcNodeModules = candidate;
          break;
        }
        const parent = path.dirname(cursor);
        if (!parent || parent === cursor) break;
        cursor = parent;
      }
      if (!srcNodeModules) {
        const cwdNm = path.join(process.cwd(), "node_modules");
        if (fs.existsSync(cwdNm)) {
          srcNodeModules = cwdNm;
        }
      }
      const dstNodeModules = path.join(this.shadowDir, "node_modules");
      if (srcNodeModules && !fs.existsSync(dstNodeModules)) {
        try {
          fs.symlinkSync(
            srcNodeModules,
            dstNodeModules,
            process.platform === "win32" ? "junction" : "dir"
          );
        } catch {
          // Ignore symlink failure if host forbids junctions/symlinks
        }
      }
      this.shadowBaseInitialized = true;
    }

    // Sync latest overlay/deleted state so multi-attempt self-healing sees updated code
    for (const key of this.deleted) {
      const dest = path.resolve(this.shadowDir, key);
      if (dest.startsWith(this.shadowDir + path.sep) && fs.existsSync(dest)) {
        fs.rmSync(dest, { force: true });
      }
    }
    for (const [key, content] of this.overlay.entries()) {
      if (this.deleted.has(key)) continue;
      const dest = path.resolve(this.shadowDir, key);
      if (!dest.startsWith(this.shadowDir + path.sep)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, "utf8");
    }

    return this.shadowDir;
  }

  public async execCommand(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    if (this.inner.mode === "virtual") {
      return this.inner.execCommand(command, opts);
    }

    if (this.inner.mode === "local") {
      const req = getNodeRequire();
      if (!req) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Node.js runtime unavailable for local staged execution.",
          truncated: false,
        };
      }
      const path = req("path") as typeof import("path");
      const shadowRoot = await this.ensureLocalShadowDir();

      let localRuntime: { execCommand: (root: string, cmd: string, o?: ExecOptions) => Promise<ExecResult> } | null =
        null;
      try {
        localRuntime = req("../workspace/localRuntime");
      } catch {
        try {
          localRuntime = req(path.join(process.cwd(), "lib", "workspace", "localRuntime.js"));
        } catch {
          localRuntime = null;
        }
      }

      if (localRuntime && typeof localRuntime.execCommand === "function") {
        return localRuntime.execCommand(shadowRoot, command, opts);
      }

      // Fallback using child_process if localRuntime path is unreachable in bundled runtime
      const { spawn } = req("child_process") as typeof import("child_process");
      if (
        opts.cwd &&
        (opts.cwd.includes("\0") ||
          hasParentTraversal(opts.cwd) ||
          path.isAbsolute(opts.cwd))
      ) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Path escapes workspace root: ${opts.cwd}`,
          truncated: false,
        };
      }
      const safeCwd = opts.cwd ? path.resolve(shadowRoot, opts.cwd) : shadowRoot;
      if (safeCwd !== shadowRoot && !safeCwd.startsWith(shadowRoot + path.sep)) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Path escapes workspace root: ${opts.cwd}`,
          truncated: false,
        };
      }
      const timeoutMs = opts.timeoutMs ?? 30000;
      const maxOutputBytes = opts.maxOutputBytes ?? 64 * 1024;

      return new Promise((resolve) => {
        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        let outBytes = 0;
        let errBytes = 0;
        let truncated = false;
        let settled = false;

        const child = spawn(command, {
          cwd: safeCwd,
          shell: true,
          env: { ...process.env, ...(opts.env || {}) },
          windowsHide: true,
        });

        const timer = setTimeout(() => {
          truncated = true;
          try {
            child.kill("SIGKILL");
          } catch {}
          if (!settled) {
            settled = true;
            resolve({
              exitCode: 124,
              stdout: Buffer.concat(outChunks).toString("utf8"),
              stderr: `${Buffer.concat(errChunks).toString("utf8")}\nCommand timed out after ${timeoutMs}ms`.trim(),
              truncated,
            });
          }
        }, timeoutMs);

        child.stdout?.on("data", (chunk: Buffer) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (outBytes < maxOutputBytes) {
            const slice = buf.subarray(0, maxOutputBytes - outBytes);
            outChunks.push(slice);
            outBytes += slice.length;
            if (slice.length < buf.length) truncated = true;
          } else {
            truncated = true;
          }
        });

        child.stderr?.on("data", (chunk: Buffer) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (errBytes < maxOutputBytes) {
            const slice = buf.subarray(0, maxOutputBytes - errBytes);
            errChunks.push(slice);
            errBytes += slice.length;
            if (slice.length < buf.length) truncated = true;
          } else {
            truncated = true;
          }
        });

        child.on("close", (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            exitCode: typeof code === "number" ? code : 1,
            stdout: Buffer.concat(outChunks).toString("utf8"),
            stderr: Buffer.concat(errChunks).toString("utf8"),
            truncated,
          });
        });

        child.on("error", (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            exitCode: 1,
            stdout: "",
            stderr: err?.message || "Failed to execute staged command",
            truncated,
          });
        });
      });
    }

    // Cloud mode: run inside an ephemeral /tmp/.lot_staged_<id> sandbox directory
    if (opts.cwd) {
      const normCwd = opts.cwd.replace(/\\/g, "/").trim();
      if (
        opts.cwd.includes("\0") ||
        hasParentTraversal(opts.cwd) ||
        normCwd.startsWith("/") ||
        /^[a-zA-Z]:/.test(normCwd)
      ) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Path escapes workspace root: ${opts.cwd}`,
          truncated: false,
        };
      }
    }

    if (this.overlay.size === 0 && this.deleted.size === 0) {
      return this.inner.execCommand(command, opts);
    }

    const stageId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const stagedDir = `/tmp/.lot_staged_${stageId}`;
    const setupLines: string[] = [
      `STAGED=${quotePosixShellArg(stagedDir)}`,
      `rm -rf "$STAGED" && mkdir -p "$STAGED"`,
      `if command -v tar >/dev/null 2>&1; then tar --exclude='.git' --exclude='node_modules' -cf - . | (cd "$STAGED" && tar -xf -); else cp -a . "$STAGED" 2>/dev/null || cp -r . "$STAGED"; rm -rf "$STAGED/.git" "$STAGED/node_modules"; fi`,
      `if [ -d "./node_modules" ] && [ ! -e "$STAGED/node_modules" ]; then ln -s "$(pwd)/node_modules" "$STAGED/node_modules"; fi`,
    ];

    for (const delKey of this.deleted) {
      setupLines.push(`rm -f "$STAGED"/${quotePosixShellArg(delKey)}`);
    }
    for (const [key, content] of this.overlay.entries()) {
      if (this.deleted.has(key)) continue;
      const b64 = Buffer.from(content, "utf8").toString("base64");
      const qKey = quotePosixShellArg(key);
      setupLines.push(
        `mkdir -p "$(dirname "$STAGED"/${qKey})" && printf '%s' ${quotePosixShellArg(b64)} | base64 -d > "$STAGED"/${qKey}`
      );
    }

    const normalizedCwd = opts.cwd ? normalizeOverlayKey(opts.cwd) : "";
    const cwdSuffix = normalizedCwd ? `/${normalizedCwd}` : "";
    const wrappedCmd =
      `${setupLines.join(" && ")} && ` +
      `(cd "$STAGED"${cwdSuffix ? `/${quotePosixShellArg(cwdSuffix.slice(1))}` : ""} && ${command}); ` +
      `EC=$?; rm -rf "$STAGED"; exit $EC`;

    return this.inner.execCommand(wrappedCmd, { ...opts, cwd: undefined });
  }

  public async destroy(): Promise<void> {
    if (!this.shadowDir) return;
    const req = getNodeRequire();
    if (!req) return;
    const fs = req("fs") as typeof import("fs");
    const path = req("path") as typeof import("path");
    const dir = this.shadowDir;
    this.shadowDir = null;
    this.shadowBaseInitialized = false;

    try {
      const nm = path.join(dir, "node_modules");
      try {
        const st = fs.lstatSync(nm);
        if (st.isSymbolicLink()) {
          fs.unlinkSync(nm);
        }
      } catch {
        // node_modules link absent
      }
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}
