"use strict";

const fs = require("fs");
const path = require("path");
const { spawn, spawnSync, execFileSync } = require("child_process");

const IGNORED_DIRS = new Set([".git", "node_modules", ".next", "dist", ".turbo"]);
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_EXEC_TIMEOUT_MS = 30000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

function isInsideRoot(rootReal, candidate) {
  const rel = path.relative(rootReal, candidate);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

function getRealRoot(rootDir) {
  if (!rootDir || typeof rootDir !== "string") {
    throw new Error("Workspace rootDir must be a non-empty string.");
  }
  return fs.realpathSync(path.resolve(rootDir));
}

function resolveSafePath(rootDir, targetPath) {
  if (typeof targetPath !== "string" || targetPath.includes("\0")) {
    throw new Error("Invalid workspace path.");
  }

  const rootReal = getRealRoot(rootDir);
  const trimmed = targetPath.trim();
  if (!trimmed || trimmed === ".") {
    return rootReal;
  }

  // Normalize POSIX/Windows separators relative to workspace root
  const normalizedInput = path.isAbsolute(trimmed) ? trimmed : trimmed.replace(/\\/g, "/");
  const resolved = path.resolve(rootReal, normalizedInput);

  if (!isInsideRoot(rootReal, resolved)) {
    throw new Error(`Path escapes workspace root: ${targetPath}`);
  }

  // Check existing path or symlink
  try {
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink()) {
      try {
        const realTarget = fs.realpathSync(resolved);
        if (!isInsideRoot(rootReal, realTarget)) {
          throw new Error(`Symlink escapes workspace root: ${targetPath}`);
        }
      } catch (err) {
        if (err && String(err.message || "").includes("escapes workspace root")) {
          throw err;
        }
        // Broken symlink: check link target directly
        const linkDest = fs.readlinkSync(resolved);
        const linkResolved = path.resolve(path.dirname(resolved), linkDest);
        if (!isInsideRoot(rootReal, linkResolved)) {
          throw new Error(`Symlink escapes workspace root: ${targetPath}`);
        }
      }
    } else {
      const realTarget = fs.realpathSync(resolved);
      if (!isInsideRoot(rootReal, realTarget)) {
        throw new Error(`Path escapes workspace root: ${targetPath}`);
      }
    }
    return resolved;
  } catch (err) {
    if (err && err.code !== "ENOENT") {
      throw err;
    }
  }

  // Path does not exist yet: verify nearest existing ancestor directory stays inside rootReal
  let ancestor = path.dirname(resolved);
  while (ancestor && ancestor !== path.dirname(ancestor)) {
    if (fs.existsSync(ancestor)) {
      const realAncestor = fs.realpathSync(ancestor);
      if (!isInsideRoot(rootReal, realAncestor)) {
        throw new Error(`Path escapes workspace root via symlinked parent: ${targetPath}`);
      }
      break;
    }
    ancestor = path.dirname(ancestor);
  }

  return resolved;
}

function readFile(rootDir, filePath) {
  const safePath = resolveSafePath(rootDir, filePath);
  if (!fs.existsSync(safePath)) return null;
  const stat = fs.statSync(safePath);
  if (!stat.isFile()) return null;
  return fs.readFileSync(safePath, "utf8");
}

function writeFile(rootDir, filePath, content) {
  const safePath = resolveSafePath(rootDir, filePath);
  fs.mkdirSync(path.dirname(safePath), { recursive: true });
  fs.writeFileSync(safePath, String(content), "utf8");
}

function deleteFile(rootDir, filePath) {
  const safePath = resolveSafePath(rootDir, filePath);
  if (!fs.existsSync(safePath)) return;
  fs.rmSync(safePath, { force: true });
}

function fileExists(rootDir, filePath) {
  const safePath = resolveSafePath(rootDir, filePath);
  return fs.existsSync(safePath);
}

function listFiles(rootDir, dir) {
  const rootReal = getRealRoot(rootDir);
  const startDir = dir ? resolveSafePath(rootReal, dir) : rootReal;
  if (!fs.existsSync(startDir)) return [];
  const startStat = fs.statSync(startDir);
  if (!startStat.isDirectory()) return [];

  const startReal = fs.realpathSync(startDir);
  const visited = new Set([startReal]);
  const results = [];
  const stack = [startReal];

  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(current, entry.name);

      if (entry.isSymbolicLink()) {
        try {
          const realEntry = fs.realpathSync(fullPath);
          if (!isInsideRoot(rootReal, realEntry)) continue;
          const realStat = fs.statSync(realEntry);
          if (realStat.isDirectory()) {
            if (!visited.has(realEntry)) {
              visited.add(realEntry);
              stack.push(realEntry);
            }
          } else if (realStat.isFile()) {
            results.push(path.relative(rootReal, fullPath).replace(/\\/g, "/"));
          }
        } catch {
          // Ignore broken symlinks
        }
        continue;
      }

      if (entry.isDirectory()) {
        try {
          const realEntry = fs.realpathSync(fullPath);
          if (!isInsideRoot(rootReal, realEntry)) continue;
          if (!visited.has(realEntry)) {
            visited.add(realEntry);
            stack.push(realEntry);
          }
        } catch {
          // Ignore unreadable directories
        }
      } else if (entry.isFile()) {
        results.push(path.relative(rootReal, fullPath).replace(/\\/g, "/"));
      }
    }
  }

  results.sort();
  return results;
}

function isLikelyBinary(buf) {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function getWorkspaceFiles(rootDir, opts = {}) {
  const maxFileBytes = opts.maxFileBytes || DEFAULT_MAX_FILE_BYTES;
  const rootReal = getRealRoot(rootDir);
  const files = listFiles(rootReal);
  const map = {};

  for (const relPath of files) {
    try {
      const fullPath = resolveSafePath(rootReal, relPath);
      const stat = fs.statSync(fullPath);
      if (stat.size > maxFileBytes) continue;
      const buf = fs.readFileSync(fullPath);
      if (isLikelyBinary(buf)) continue;
      map[relPath] = buf.toString("utf8");
    } catch {
      // Skip unreadable files
    }
  }

  return map;
}

function searchFiles(rootDir, query, opts = {}) {
  if (!query || typeof query !== "string") return [];
  const rootReal = getRealRoot(rootDir);
  const maxResults = opts.maxResults ?? 200;
  const isRegex = Boolean(opts.isRegex);
  const caseSensitive = Boolean(opts.caseSensitive);
  const searchTarget = opts.path ? resolveSafePath(rootReal, opts.path) : rootReal;
  const relTarget = path.relative(rootReal, searchTarget) || ".";

  // Attempt ripgrep first if available
  const rgArgs = [
    "--json",
    "--no-heading",
    "--line-number",
    "--glob",
    "!.git",
    "--glob",
    "!node_modules",
    "--glob",
    "!.next",
  ];
  if (!isRegex) rgArgs.push("-F");
  if (!caseSensitive) rgArgs.push("-i");
  rgArgs.push("--", query, relTarget);

  const rg = spawnSync("rg", rgArgs, {
    cwd: rootReal,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
  });

  if (!rg.error && (rg.status === 0 || rg.status === 1)) {
    const hits = [];
    const lines = (rg.stdout || "").split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed.type === "match" && parsed.data) {
          const hitPath = String(parsed.data.path?.text || "").replace(/\\/g, "/");
          const lineNum = Number(parsed.data.line_number || 0);
          const text = String(parsed.data.lines?.text || "").trim();
          if (hitPath && lineNum > 0) {
            hits.push({
              path: hitPath,
              line: lineNum,
              text,
              matchType: isRegex ? "regex" : "exact",
            });
            if (hits.length >= maxResults) break;
          }
        }
      } catch {
        // Skip non-JSON lines
      }
    }
    return hits;
  }

  // Deterministic Node.js regex/substring fallback when ripgrep is absent
  let regex = null;
  if (isRegex) {
    regex = new RegExp(query, caseSensitive ? "" : "i");
  }
  const needle = caseSensitive ? query : query.toLowerCase();
  const hits = [];

  const fileList = fs.existsSync(searchTarget) && fs.statSync(searchTarget).isFile()
    ? [path.relative(rootReal, searchTarget).replace(/\\/g, "/")]
    : listFiles(rootReal, opts.path);

  for (const relPath of fileList) {
    try {
      const fullPath = resolveSafePath(rootReal, relPath);
      const stat = fs.statSync(fullPath);
      if (stat.size > DEFAULT_MAX_FILE_BYTES) continue;
      const buf = fs.readFileSync(fullPath);
      if (isLikelyBinary(buf)) continue;
      const lines = buf.toString("utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const matched = regex
          ? regex.test(line)
          : caseSensitive
            ? line.includes(needle)
            : line.toLowerCase().includes(needle);
        if (matched) {
          hits.push({
            path: relPath,
            line: i + 1,
            text: line.trim(),
            matchType: isRegex ? "regex" : "exact",
          });
          if (hits.length >= maxResults) return hits;
        }
      }
    } catch {
      // Skip unreadable file
    }
  }

  return hits;
}

function killProcessTree(child) {
  try {
    if (process.platform === "win32" && child.pid) {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    try {
      child.kill();
    } catch {}
  }
}

const BARE_SHELL_OPERATORS = new Set(["&&", "||", "|", ";", ">", ">>", "<", "&", "2>", "2>>", "2>&1", "1>"]);

function quoteShellToken(token, platform = process.platform) {
  const str = String(token);
  if (str === "") {
    return '""';
  }
  if (platform === "win32") {
    if (!/[\s"&|<>^()%!;,=]/.test(str)) {
      return str;
    }
    const escaped = str.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
    return `"${escaped}"`;
  }
  if (!/[\s"'\\$`!*?#~&|;<>{}()[\]]/.test(str)) {
    return str;
  }
  return "'" + str.replace(/'/g, "'\\''") + "'";
}

function buildShellCommandFromArgv(argv, platform = process.platform) {
  return argv
    .map((tok) => {
      const s = String(tok);
      if (BARE_SHELL_OPERATORS.has(s)) return s;
      return quoteShellToken(s, platform);
    })
    .join(" ");
}

function execCommand(rootDir, command, opts = {}) {
  return new Promise((resolve) => {
    let safeCwd;
    try {
      safeCwd = opts.cwd ? resolveSafePath(rootDir, opts.cwd) : getRealRoot(rootDir);
    } catch (err) {
      resolve({
        exitCode: 1,
        stdout: "",
        stderr: err ? String(err.message || err) : "Invalid working directory",
        truncated: false,
      });
      return;
    }

    const timeoutMs = opts.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
    const maxOutputBytes = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const env = { ...process.env, ...(opts.env || {}) };
    const hasArgv = Array.isArray(opts.argv) && opts.argv.length > 0;
    const argv = hasArgv ? opts.argv.map((a) => String(a)) : null;

    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let activeChild = null;

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(outChunks).toString("utf8");
      const stderrRaw = Buffer.concat(errChunks).toString("utf8");
      const stderr = timedOut
        ? `${stderrRaw}${stderrRaw ? "\n" : ""}Command timed out after ${timeoutMs}ms`
        : stderrRaw;
      resolve({
        exitCode: typeof exitCode === "number" ? exitCode : 1,
        stdout,
        stderr,
        truncated,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      truncated = true;
      if (activeChild) killProcessTree(activeChild);
      finish(124);
    }, timeoutMs);

    const runSpawn = (useShell, cmdOrFile, spawnArgs) => {
      if (settled) return;
      let child;
      let abandoned = false;
      try {
        child = useShell
          ? spawn(cmdOrFile, {
              cwd: safeCwd,
              shell: true,
              env,
              windowsHide: true,
            })
          : spawn(cmdOrFile, spawnArgs, {
              cwd: safeCwd,
              shell: false,
              env,
              windowsHide: true,
            });
      } catch (err) {
        if (!useShell && hasArgv && err && err.code === "ENOENT") {
          runSpawn(true, buildShellCommandFromArgv(argv));
          return;
        }
        errChunks.push(Buffer.from(String(err?.message || err)));
        finish(1);
        return;
      }

      activeChild = child;

      if (child.stdout) {
        child.stdout.on("data", (chunk) => {
          if (abandoned || settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (outBytes < maxOutputBytes) {
            const remaining = maxOutputBytes - outBytes;
            const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
            outChunks.push(slice);
            outBytes += slice.length;
            if (buf.length > remaining) truncated = true;
          } else {
            truncated = true;
          }
        });
      }

      if (child.stderr) {
        child.stderr.on("data", (chunk) => {
          if (abandoned || settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (errBytes < maxOutputBytes) {
            const remaining = maxOutputBytes - errBytes;
            const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
            errChunks.push(slice);
            errBytes += slice.length;
            if (buf.length > remaining) truncated = true;
          } else {
            truncated = true;
          }
        });
      }

      child.on("error", (err) => {
        if (abandoned || settled) return;
        if (!useShell && hasArgv && err && err.code === "ENOENT") {
          abandoned = true;
          runSpawn(true, buildShellCommandFromArgv(argv));
          return;
        }
        errChunks.push(Buffer.from(String(err?.message || err)));
        finish(1);
      });

      child.on("close", (code) => {
        if (abandoned || settled) return;
        finish(code === null ? 1 : code);
      });
    };

    if (hasArgv) {
      const hasShellOperator = argv.some((tok) => BARE_SHELL_OPERATORS.has(tok));
      if (hasShellOperator) {
        runSpawn(true, buildShellCommandFromArgv(argv));
      } else {
        runSpawn(false, argv[0], argv.slice(1));
      }
    } else {
      runSpawn(true, String(command || ""));
    }
  });
}

function runGit(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function isGitRepo(dir) {
  try {
    const out = runGit(dir, ["rev-parse", "--is-inside-work-tree"]).trim();
    return out === "true";
  } catch {
    return false;
  }
}

function getGitRoot(dir) {
  const top = runGit(dir, ["rev-parse", "--show-toplevel"]).trim();
  return fs.realpathSync(top);
}

function branchExists(repoRoot, branch) {
  try {
    runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

function createWorktree({ repoRoot, branch, worktreePath, baseRef }) {
  if (!branch || typeof branch !== "string") {
    throw new Error("Branch name is required to create a git worktree.");
  }
  const topLevel = getGitRoot(repoRoot);
  const safeBranchSlug = branch.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "work";
  const targetPath = worktreePath
    ? path.resolve(worktreePath)
    : path.join(path.dirname(topLevel), `${path.basename(topLevel)}-wt-${safeBranchSlug}`);

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  const args = ["worktree", "add"];
  if (branchExists(topLevel, branch)) {
    args.push(targetPath, branch);
  } else {
    args.push("-b", branch, targetPath);
    if (baseRef) args.push(baseRef);
  }

  runGit(topLevel, args);
  return {
    worktreePath: fs.realpathSync(targetPath),
    branch,
    repoRoot: topLevel,
  };
}

function listWorktrees(repoRoot) {
  const topLevel = getGitRoot(repoRoot);
  const raw = runGit(topLevel, ["worktree", "list", "--porcelain"]);
  const blocks = raw.trim().split(/\r?\n\r?\n/);
  const items = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    const entry = { path: "", head: "", branch: null, bare: false, detached: false };
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        entry.path = line.slice("worktree ".length).trim();
      } else if (line.startsWith("HEAD ")) {
        entry.head = line.slice("HEAD ".length).trim();
      } else if (line.startsWith("branch ")) {
        entry.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      } else if (line === "bare") {
        entry.bare = true;
      } else if (line === "detached") {
        entry.detached = true;
      }
    }
    if (entry.path) items.push(entry);
  }
  return items;
}

function worktreeStatus(worktreePath) {
  const realWt = fs.realpathSync(worktreePath);
  const porcelain = runGit(realWt, ["status", "--porcelain"]);
  let branch = "HEAD";
  try {
    branch = runGit(realWt, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  } catch {}
  const lines = porcelain
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean);
  return {
    branch,
    clean: lines.length === 0,
    changes: lines,
    raw: porcelain,
  };
}

function worktreeDiff(worktreePath) {
  const realWt = fs.realpathSync(worktreePath);
  const diff = runGit(realWt, ["diff"]);
  const stagedDiff = runGit(realWt, ["diff", "--cached"]);
  const untrackedRaw = runGit(realWt, ["ls-files", "--others", "--exclude-standard"]);
  const untracked = untrackedRaw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return {
    diff,
    stagedDiff,
    untracked,
  };
}

function cleanupWorktree({ repoRoot, worktreePath, deleteBranch = false, branch, force = true }) {
  const topLevel = getGitRoot(repoRoot);
  const resolvedWt = path.resolve(worktreePath);
  const args = ["worktree", "remove"];
  if (force) args.push("--force");
  args.push(resolvedWt);

  runGit(topLevel, args);
  try {
    runGit(topLevel, ["worktree", "prune"]);
  } catch {}

  if (deleteBranch && branch) {
    try {
      runGit(topLevel, ["branch", "-D", branch]);
    } catch {}
  }

  return { removed: true, worktreePath: resolvedWt };
}

module.exports = {
  resolveSafePath,
  readFile,
  writeFile,
  deleteFile,
  fileExists,
  listFiles,
  getWorkspaceFiles,
  searchFiles,
  execCommand,
  isGitRepo,
  getGitRoot,
  createWorktree,
  listWorktrees,
  worktreeStatus,
  worktreeDiff,
  cleanupWorktree,
};
