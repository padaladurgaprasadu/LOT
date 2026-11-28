/**
 * Hierarchical AGENTS.md / LOT.md Instruction Auto-Discovery (F11)
 * Walks upward from targetDir/workspaceRoot to Git root (supporting both .git directories
 * and .git worktree files) or workspaceRoot boundary, ordering instructions root-to-leaf
 * with AGENTS.md before LOT.md per level and canonical realpath deduplication.
 */

import fs from "fs";
import path from "path";
import type { AgentWorkspace } from "../workspace/types";

export type InstructionFilename = "AGENTS.md" | "LOT.md";

export interface DiscoveredInstruction {
  path: string;
  absolutePath: string;
  filename: InstructionFilename;
  scope: "root" | "ancestor" | "local" | "virtual";
  depth: number;
  content: string;
}

export interface InstructionDiscoveryOptions {
  targetDir?: string;
  workspaceRoot?: string;
  workspace?: AgentWorkspace;
  targetFiles?: string[];
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export interface InstructionDiscoveryResult {
  instructions: DiscoveredInstruction[];
  mergedPrompt: string;
  gitRoot: string | null;
  searchRoot: string;
}

const INSTRUCTION_FILENAMES: readonly InstructionFilename[] = ["AGENTS.md", "LOT.md"];
const DEFAULT_MAX_FILE_BYTES = 32 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024;

function normalizeComparePath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function dedupKeyForPath(realFilePath: string): string {
  return process.platform === "win32" ? realFilePath.toLowerCase() : realFilePath;
}

function resolveRealOrExisting(p: string): string {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch {
    let cur = resolved;
    const tail: string[] = [];
    while (!fs.existsSync(cur)) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
    }
    try {
      const baseReal = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
      return tail.length ? path.join(baseReal, ...tail) : baseReal;
    } catch {
      return resolved;
    }
  }
}

function isWithinRoot(rootReal: string, candidateReal: string): boolean {
  const normRoot = normalizeComparePath(rootReal);
  const normCandidate = normalizeComparePath(candidateReal);
  const rel = path.relative(normRoot, normCandidate);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), "utf8") > maxBytes) {
    end = Math.floor(end * 0.9);
  }
  return `${text.slice(0, end)}\n...[truncated due to instruction byte limit]`;
}

function formatMergedPrompt(instructions: DiscoveredInstruction[]): string {
  if (instructions.length === 0) return "";
  return instructions
    .map((item) => `### [${item.filename}] (${item.path})\n${item.content}`)
    .join("\n\n");
}

function hasGitMarker(dirPath: string): boolean {
  try {
    const marker = path.join(dirPath, ".git");
    if (!fs.existsSync(marker)) return false;
    const stat = fs.lstatSync(marker);
    // Standard repository (.git directory) OR Git worktree / submodule (.git file)
    return stat.isDirectory() || stat.isFile();
  } catch {
    return false;
  }
}

/**
 * Synchronous hierarchical instruction discovery on the local filesystem.
 */
export function discoverLocalInstructions(
  options: Omit<InstructionDiscoveryOptions, "workspace"> = {}
): InstructionDiscoveryResult {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  const workspaceRootReal = options.workspaceRoot
    ? resolveRealOrExisting(options.workspaceRoot)
    : null;

  const startDirs: string[] = [];
  const seenStartKeys = new Set<string>();

  const addCandidateStart = (rawTarget: string) => {
    const trimmed = String(rawTarget || "").trim();
    if (!trimmed) return;
    const resolved = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(workspaceRootReal || process.cwd(), trimmed);
    const realCandidate = resolveRealOrExisting(resolved);

    if (workspaceRootReal && !isWithinRoot(workspaceRootReal, realCandidate)) {
      return;
    }

    let dir = realCandidate;
    try {
      if (fs.existsSync(realCandidate) && fs.statSync(realCandidate).isDirectory()) {
        dir = realCandidate;
      } else {
        dir = path.dirname(realCandidate);
      }
    } catch {
      dir = path.dirname(realCandidate);
    }

    if (workspaceRootReal && !isWithinRoot(workspaceRootReal, dir)) {
      dir = workspaceRootReal;
    }

    const key = dedupKeyForPath(dir);
    if (!seenStartKeys.has(key)) {
      seenStartKeys.add(key);
      startDirs.push(dir);
    }
  };

  if (options.targetDir) {
    addCandidateStart(options.targetDir);
  }
  if (Array.isArray(options.targetFiles)) {
    for (const tf of options.targetFiles) {
      if (typeof tf === "string" && tf.trim()) {
        addCandidateStart(tf);
      }
    }
  }
  if (startDirs.length === 0) {
    const fallbackDir = workspaceRootReal || resolveRealOrExisting(process.cwd());
    seenStartKeys.add(dedupKeyForPath(fallbackDir));
    startDirs.push(fallbackDir);
  }

  let gitRoot: string | null = null;
  const collectedDirs = new Map<string, string>();

  for (const startReal of startDirs) {
    let cur = startReal;
    const visitedInChain = new Set<string>();

    while (true) {
      const dirKey = dedupKeyForPath(cur);
      if (visitedInChain.has(dirKey)) break;
      visitedInChain.add(dirKey);

      if (workspaceRootReal && !isWithinRoot(workspaceRootReal, cur)) {
        break;
      }

      if (!collectedDirs.has(dirKey)) {
        collectedDirs.set(dirKey, cur);
      }

      if (hasGitMarker(cur)) {
        if (!gitRoot) {
          gitRoot = cur;
        }
        break;
      }

      if (workspaceRootReal && normalizeComparePath(cur) === normalizeComparePath(workspaceRootReal)) {
        break;
      }

      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  // Determine canonical boundaryRoot
  let boundaryRoot = gitRoot || workspaceRootReal || startDirs[0];
  if (!gitRoot && !workspaceRootReal && collectedDirs.size > 0) {
    // Highest ancestor collected
    const all = Array.from(collectedDirs.values());
    all.sort((a, b) => a.length - b.length);
    boundaryRoot = all[0];
  } else if (gitRoot && workspaceRootReal && !isWithinRoot(workspaceRootReal, gitRoot)) {
    boundaryRoot = workspaceRootReal;
  }

  // Filter all collected dirs to stay strictly within boundaryRoot and sort deterministically root-to-leaf
  const validDirs = Array.from(collectedDirs.values())
    .filter((d) => isWithinRoot(boundaryRoot, d))
    .map((dir) => {
      const rel = path.relative(boundaryRoot, dir);
      const relPosix = rel.replace(/\\/g, "/");
      const depth = rel === "" ? 0 : relPosix.split("/").filter(Boolean).length;
      return { dir, relPosix, depth };
    });

  validDirs.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.relPosix.localeCompare(b.relPosix);
  });

  const seenFiles = new Set<string>();
  const instructions: DiscoveredInstruction[] = [];
  let remainingBytes = maxTotalBytes;

  for (const { dir, depth } of validDirs) {
    for (const filename of INSTRUCTION_FILENAMES) {
      if (remainingBytes <= 0) break;

      const candidate = path.join(dir, filename);
      let stat: fs.Stats;
      try {
        if (!fs.existsSync(candidate)) continue;
        stat = fs.statSync(candidate);
        if (!stat.isFile()) continue;
      } catch {
        continue;
      }

      let realFile = candidate;
      try {
        realFile = fs.realpathSync(candidate);
      } catch {
        realFile = path.resolve(candidate);
      }

      // Symlink escape containment check
      if (!isWithinRoot(boundaryRoot, realFile)) continue;

      const key = dedupKeyForPath(realFile);
      if (seenFiles.has(key)) continue;
      seenFiles.add(key);

      let rawContent = "";
      try {
        rawContent = fs.readFileSync(realFile, "utf8");
      } catch {
        continue;
      }

      const trimmed = rawContent.trim();
      if (!trimmed) continue;

      const boundedContent = truncateUtf8(trimmed, Math.min(maxFileBytes, remainingBytes));
      const byteLen = Buffer.byteLength(boundedContent, "utf8");
      remainingBytes -= byteLen;

      const relRaw = path.relative(boundaryRoot, realFile).replace(/\\/g, "/");
      const displayPath = relRaw && !relRaw.startsWith("..") ? relRaw : filename;

      const scope: DiscoveredInstruction["scope"] =
        normalizeComparePath(dir) === normalizeComparePath(boundaryRoot) || depth === 0
          ? "root"
          : seenStartKeys.has(dedupKeyForPath(dir))
            ? "local"
            : "ancestor";

      instructions.push({
        path: displayPath,
        absolutePath: realFile,
        filename,
        scope,
        depth,
        content: boundedContent,
      });
    }
  }

  return {
    instructions,
    mergedPrompt: formatMergedPrompt(instructions),
    gitRoot,
    searchRoot: boundaryRoot,
  };
}

/**
 * Asynchronous hierarchical instruction discovery supporting both Local FS and
 * Virtual / Cloud AgentWorkspace backends.
 */
export async function discoverInstructions(
  options?: InstructionDiscoveryOptions
): Promise<InstructionDiscoveryResult>;
export async function discoverInstructions(
  targetDir: string,
  legacyOptions?: { rootBoundary?: string; maxBytes?: number } & InstructionDiscoveryOptions
): Promise<InstructionDiscoveryResult>;
export async function discoverInstructions(
  optionsOrTargetDir: InstructionDiscoveryOptions | string = {},
  legacyOptions?: { rootBoundary?: string; maxBytes?: number } & InstructionDiscoveryOptions
): Promise<InstructionDiscoveryResult> {
  const options: InstructionDiscoveryOptions =
    typeof optionsOrTargetDir === "string"
      ? {
          ...(legacyOptions || {}),
          targetDir: optionsOrTargetDir,
          workspaceRoot: legacyOptions?.workspaceRoot ?? legacyOptions?.rootBoundary,
          maxTotalBytes: legacyOptions?.maxTotalBytes ?? legacyOptions?.maxBytes,
        }
      : optionsOrTargetDir || {};

  const ws = options.workspace;

  if (!ws || ws.mode === "local") {
    const localRoot = ws?.mode === "local" ? ws.rootDir : options.workspaceRoot;
    return discoverLocalInstructions({
      ...options,
      workspaceRoot: localRoot,
    });
  }

  // Virtual or Cloud workspace discovery
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const allFiles = await ws.listFiles();

  // Build ancestor directory filter if targetFiles are supplied
  let allowedDirs: Set<string> | null = null;
  if (options.targetFiles && options.targetFiles.length > 0) {
    allowedDirs = new Set<string>([""]);
    for (const tf of options.targetFiles) {
      const normalized = path.posix.normalize(
        String(tf || "")
          .replace(/\\/g, "/")
          .replace(/^\/+/, "")
      );
      if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) {
        continue;
      }
      let dir = path.posix.dirname(normalized);
      if (dir === ".") dir = "";
      while (true) {
        allowedDirs.add(dir);
        if (!dir) break;
        const parent = path.posix.dirname(dir);
        dir = parent === "." ? "" : parent;
      }
    }
  }

  interface CandidateEntry {
    filePath: string;
    dir: string;
    depth: number;
    filename: InstructionFilename;
    orderWeight: number;
  }

  const candidates: CandidateEntry[] = [];
  for (const rawFilePath of allFiles) {
    const cleanPath = rawFilePath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    const base = path.posix.basename(cleanPath);
    if (base !== "AGENTS.md" && base !== "LOT.md") continue;

    let dir = path.posix.dirname(cleanPath);
    if (dir === ".") dir = "";
    if (allowedDirs && !allowedDirs.has(dir)) continue;

    const depth = dir === "" ? 0 : dir.split("/").filter(Boolean).length;
    candidates.push({
      filePath: cleanPath,
      dir,
      depth,
      filename: base,
      orderWeight: base === "AGENTS.md" ? 0 : 1,
    });
  }

  candidates.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    if (a.dir !== b.dir) return a.dir.localeCompare(b.dir);
    return a.orderWeight - b.orderWeight;
  });

  const seen = new Set<string>();
  const instructions: DiscoveredInstruction[] = [];
  let remainingBytes = maxTotalBytes;

  for (const cand of candidates) {
    if (remainingBytes <= 0) break;
    if (seen.has(cand.filePath)) continue;
    seen.add(cand.filePath);

    const content = await ws.readFile(cand.filePath);
    if (!content || !content.trim()) continue;

    const boundedContent = truncateUtf8(content.trim(), Math.min(maxFileBytes, remainingBytes));
    remainingBytes -= Buffer.byteLength(boundedContent, "utf8");

    instructions.push({
      path: cand.filePath,
      absolutePath: ws.rootDir === "/" ? `/${cand.filePath}` : path.posix.join(ws.rootDir, cand.filePath),
      filename: cand.filename,
      scope: cand.depth === 0 ? "root" : "virtual",
      depth: cand.depth,
      content: boundedContent,
    });
  }

  return {
    instructions,
    mergedPrompt: formatMergedPrompt(instructions),
    gitRoot: null,
    searchRoot: ws.rootDir,
  };
}
