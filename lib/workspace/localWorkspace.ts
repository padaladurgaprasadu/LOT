/**
 * Local Filesystem & Git Worktree AgentWorkspace Implementation
 * Enforces strict path-traversal and symlink-escape containment inside rootDir.
 */

import fs from "fs";
import path from "path";
import {
  cleanupWorktree as runtimeCleanupWorktree,
  createWorktree as runtimeCreateWorktree,
  deleteFile as runtimeDeleteFile,
  execCommand as runtimeExecCommand,
  fileExists as runtimeFileExists,
  getGitRoot as runtimeGetGitRoot,
  getWorkspaceFiles as runtimeGetWorkspaceFiles,
  GitWorktreeDiff,
  GitWorktreeEntry,
  GitWorktreeStatus,
  isGitRepo as runtimeIsGitRepo,
  listFiles as runtimeListFiles,
  listWorktrees as runtimeListWorktrees,
  readFile as runtimeReadFile,
  resolveSafePath as runtimeResolveSafePath,
  searchFiles as runtimeSearchFiles,
  worktreeDiff as runtimeWorktreeDiff,
  worktreeStatus as runtimeWorktreeStatus,
  writeFile as runtimeWriteFile,
} from "./localRuntime";
import { AgentWorkspace, ExecOptions, ExecResult, SearchHit, SearchOptions } from "./types";

export interface LocalWorkspaceOptions {
  isGitWorktree?: boolean;
  worktreeBranch?: string;
  repoRoot?: string;
  cleanupWorktreeOnDestroy?: boolean;
}

export class LocalFilesystemWorkspace implements AgentWorkspace {
  public readonly mode = "local" as const;
  public readonly rootDir: string;
  public readonly isGitWorktree: boolean;
  public readonly worktreeBranch?: string;
  public readonly repoRoot?: string;

  private readonly cleanupWorktreeOnDestroy: boolean;
  private worktreeCleaned = false;

  constructor(rootDir: string, options: LocalWorkspaceOptions = {}) {
    if (!rootDir || typeof rootDir !== "string") {
      throw new Error("LocalFilesystemWorkspace requires a valid rootDir.");
    }
    const resolved = path.resolve(rootDir);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Local workspace rootDir does not exist: ${resolved}`);
    }
    this.rootDir = fs.realpathSync(resolved);
    this.isGitWorktree = Boolean(options.isGitWorktree);
    this.worktreeBranch = options.worktreeBranch;
    this.repoRoot = options.repoRoot ? fs.realpathSync(path.resolve(options.repoRoot)) : undefined;
    this.cleanupWorktreeOnDestroy = Boolean(options.cleanupWorktreeOnDestroy);
  }

  public static async fromWorktree(opts: {
    repoRoot: string;
    branch: string;
    worktreeDir?: string;
    baseRef?: string;
    cleanupWorktreeOnDestroy?: boolean;
  }): Promise<LocalFilesystemWorkspace> {
    const info = runtimeCreateWorktree({
      repoRoot: opts.repoRoot,
      branch: opts.branch,
      worktreePath: opts.worktreeDir,
      baseRef: opts.baseRef,
    });
    return new LocalFilesystemWorkspace(info.worktreePath, {
      isGitWorktree: true,
      worktreeBranch: info.branch,
      repoRoot: info.repoRoot,
      cleanupWorktreeOnDestroy: opts.cleanupWorktreeOnDestroy,
    });
  }

  public resolveSafePath(targetPath: string): string {
    return runtimeResolveSafePath(this.rootDir, targetPath);
  }

  public async readFile(filePath: string): Promise<string | null> {
    return runtimeReadFile(this.rootDir, filePath);
  }

  public async writeFile(filePath: string, content: string): Promise<void> {
    runtimeWriteFile(this.rootDir, filePath, content);
  }

  public async deleteFile(filePath: string): Promise<void> {
    runtimeDeleteFile(this.rootDir, filePath);
  }

  public async fileExists(filePath: string): Promise<boolean> {
    return runtimeFileExists(this.rootDir, filePath);
  }

  public async listFiles(dir?: string): Promise<string[]> {
    return runtimeListFiles(this.rootDir, dir);
  }

  public async searchFiles(query: string, opts?: SearchOptions): Promise<SearchHit[]> {
    return runtimeSearchFiles(this.rootDir, query, opts);
  }

  public async execCommand(command: string, opts?: ExecOptions): Promise<ExecResult> {
    return runtimeExecCommand(this.rootDir, command, opts);
  }

  public async getWorkspaceFiles(): Promise<Record<string, string>> {
    return runtimeGetWorkspaceFiles(this.rootDir);
  }

  public isGitRepo(): boolean {
    return runtimeIsGitRepo(this.rootDir);
  }

  public async createWorktree(
    branch: string,
    opts?: { worktreeDir?: string; baseRef?: string; cleanupWorktreeOnDestroy?: boolean }
  ): Promise<LocalFilesystemWorkspace> {
    return LocalFilesystemWorkspace.fromWorktree({
      repoRoot: this.repoRoot || this.rootDir,
      branch,
      worktreeDir: opts?.worktreeDir,
      baseRef: opts?.baseRef,
      cleanupWorktreeOnDestroy: opts?.cleanupWorktreeOnDestroy,
    });
  }

  public listWorktrees(): GitWorktreeEntry[] {
    const repo = this.repoRoot || runtimeGetGitRoot(this.rootDir);
    return runtimeListWorktrees(repo);
  }

  public getWorktreeStatus(): GitWorktreeStatus {
    return runtimeWorktreeStatus(this.rootDir);
  }

  public getWorktreeDiff(): GitWorktreeDiff {
    return runtimeWorktreeDiff(this.rootDir);
  }

  public async cleanupWorktree(opts?: { deleteBranch?: boolean; force?: boolean }): Promise<void> {
    if (!this.isGitWorktree || this.worktreeCleaned) return;
    const repo = this.repoRoot || runtimeGetGitRoot(this.rootDir);
    runtimeCleanupWorktree({
      repoRoot: repo,
      worktreePath: this.rootDir,
      branch: this.worktreeBranch,
      deleteBranch: opts?.deleteBranch,
      force: opts?.force ?? true,
    });
    this.worktreeCleaned = true;
  }

  public async destroy(): Promise<void> {
    if (this.cleanupWorktreeOnDestroy && this.isGitWorktree && !this.worktreeCleaned) {
      await this.cleanupWorktree({ force: true });
    }
  }
}
