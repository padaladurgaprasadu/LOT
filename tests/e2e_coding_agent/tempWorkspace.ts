/**
 * Windows-Safe Temporary Workspace & Git Repository Helper
 * Uses os.tmpdir() + execFileSync("git", ..., { shell: false }) + retry-safe rmSync.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync } from "child_process";

export function createTempDir(prefix = "lot-e2e-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeTempDir(dirPath: string): void {
  if (!dirPath || !fs.existsSync(dirPath)) return;
  fs.rmSync(dirPath, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}

export function writeFilesToDir(baseDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const normalized = relPath.replace(/^[/\\]+/, "");
    const absPath = path.join(baseDir, normalized);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf-8");
  }
}

export function initGitRepo(dirPath: string, initialFiles: Record<string, string> = {}): void {
  if (Object.keys(initialFiles).length > 0) {
    writeFilesToDir(dirPath, initialFiles);
  }

  execFileSync("git", ["init"], { cwd: dirPath, stdio: "pipe", shell: false });
  execFileSync("git", ["config", "core.autocrlf", "false"], {
    cwd: dirPath,
    stdio: "pipe",
    shell: false,
  });
  execFileSync("git", ["config", "user.email", "test@lot.local"], {
    cwd: dirPath,
    stdio: "pipe",
    shell: false,
  });
  execFileSync("git", ["config", "user.name", "LOT E2E"], {
    cwd: dirPath,
    stdio: "pipe",
    shell: false,
  });

  if (Object.keys(initialFiles).length === 0) {
    fs.writeFileSync(path.join(dirPath, ".gitkeep"), "", "utf-8");
  }

  execFileSync("git", ["add", "-A"], { cwd: dirPath, stdio: "pipe", shell: false });
  execFileSync("git", ["commit", "-m", "Initial E2E commit"], {
    cwd: dirPath,
    stdio: "pipe",
    shell: false,
  });
}

export async function withTempDir<T>(
  fn: (dir: string) => Promise<T> | T,
  initialFiles: Record<string, string> = {}
): Promise<T> {
  const dir = createTempDir();
  try {
    if (Object.keys(initialFiles).length > 0) {
      writeFilesToDir(dir, initialFiles);
    }
    return await fn(dir);
  } finally {
    removeTempDir(dir);
  }
}

export async function withTempGitRepo<T>(
  initialFiles: Record<string, string>,
  fn: (dir: string) => Promise<T> | T
): Promise<T> {
  const dir = createTempDir("lot-e2e-git-");
  try {
    initGitRepo(dir, initialFiles);
    return await fn(dir);
  } finally {
    // Clean up any leftover git worktrees before deleting directory on Windows
    try {
      execFileSync("git", ["worktree", "prune"], { cwd: dir, stdio: "pipe", shell: false });
    } catch {
      // Ignore prune failures on cleanup
    }
    removeTempDir(dir);
  }
}
