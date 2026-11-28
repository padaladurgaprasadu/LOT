export interface LocalSearchHit {
  path: string;
  line: number;
  text: string;
  matchType?: "exact" | "regex";
}

export interface LocalSearchOptions {
  path?: string;
  maxResults?: number;
  isRegex?: boolean;
  caseSensitive?: boolean;
}

export interface LocalExecOptions {
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: Record<string, string>;
  argv?: string[];
}

export interface LocalExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface GitWorktreeInfo {
  worktreePath: string;
  branch: string;
  repoRoot: string;
}

export interface GitWorktreeEntry {
  path: string;
  head: string;
  branch: string | null;
  bare: boolean;
  detached: boolean;
}

export interface GitWorktreeStatus {
  branch: string;
  clean: boolean;
  changes: string[];
  raw: string;
}

export interface GitWorktreeDiff {
  diff: string;
  stagedDiff: string;
  untracked: string[];
}

export function resolveSafePath(rootDir: string, targetPath: string): string;
export function readFile(rootDir: string, filePath: string): string | null;
export function writeFile(rootDir: string, filePath: string, content: string): void;
export function deleteFile(rootDir: string, filePath: string): void;
export function fileExists(rootDir: string, filePath: string): boolean;
export function listFiles(rootDir: string, dir?: string): string[];
export function getWorkspaceFiles(rootDir: string, opts?: { maxFileBytes?: number }): Record<string, string>;
export function searchFiles(rootDir: string, query: string, opts?: LocalSearchOptions): LocalSearchHit[];
export function execCommand(rootDir: string, command: string, opts?: LocalExecOptions): Promise<LocalExecResult>;

export function isGitRepo(dir: string): boolean;
export function getGitRoot(dir: string): string;
export function createWorktree(opts: {
  repoRoot: string;
  branch: string;
  worktreePath?: string;
  baseRef?: string;
}): GitWorktreeInfo;
export function listWorktrees(repoRoot: string): GitWorktreeEntry[];
export function worktreeStatus(worktreePath: string): GitWorktreeStatus;
export function worktreeDiff(worktreePath: string): GitWorktreeDiff;
export function cleanupWorktree(opts: {
  repoRoot: string;
  worktreePath: string;
  deleteBranch?: boolean;
  branch?: string;
  force?: boolean;
}): { removed: boolean; worktreePath: string };
