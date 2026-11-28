/**
 * Cloud E2B Sandbox AgentWorkspace Implementation
 * Wraps E2bSandboxClient (`lib/sandbox/e2bRunner.ts`) with POSIX path containment.
 */

import path from "path";
import {
  E2bSandboxClient,
  E2bSandboxConfig,
  E2bSandboxInfo,
} from "../sandbox/e2bRunner";
import { AgentWorkspace, ExecOptions, ExecResult, SearchHit, SearchOptions } from "./types";

export interface CloudWorkspaceConfig extends E2bSandboxConfig {
  rootDir?: string;
  initialFiles?: Record<string, string>;
}

function normalizeRoot(rootDir?: string): string {
  const raw = (rootDir || "/home/user/workspace").trim() || "/home/user/workspace";
  const normalized = path.posix.normalize(raw.startsWith("/") ? raw : `/${raw}`);
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

export class CloudE2bWorkspace implements AgentWorkspace {
  public readonly mode = "cloud" as const;
  public readonly rootDir: string;
  public readonly isGitWorktree = false;

  private readonly client: E2bSandboxClient;
  private readonly initialFiles?: Record<string, string>;
  private seededInitialFiles = false;

  constructor(config: CloudWorkspaceConfig = {}) {
    this.rootDir = normalizeRoot(config.rootDir);
    this.initialFiles = config.initialFiles;
    this.client = new E2bSandboxClient(config);
  }

  public get sandboxId(): string | null {
    return this.client.sandboxId;
  }

  public get isDestroyed(): boolean {
    return this.client.isDestroyed;
  }

  public resolveSandboxPath(targetPath: string): string {
    if (typeof targetPath !== "string" || targetPath.includes("\0")) {
      throw new Error("Invalid cloud workspace path.");
    }
    const cleanInput = targetPath.replace(/\\/g, "/").trim();
    if (!cleanInput || cleanInput === ".") {
      return this.rootDir;
    }

    const resolved = path.posix.isAbsolute(cleanInput)
      ? path.posix.normalize(cleanInput)
      : path.posix.resolve(this.rootDir, cleanInput);

    const rel = path.posix.relative(this.rootDir, resolved);
    if (rel === ".." || rel.startsWith("../") || path.posix.isAbsolute(rel)) {
      throw new Error(`Path escapes cloud workspace root: ${targetPath}`);
    }
    return resolved;
  }

  private toRelativePath(sandboxPath: string): string {
    const normalized = path.posix.normalize(sandboxPath.replace(/\\/g, "/"));
    if (normalized === this.rootDir) return "";
    if (normalized.startsWith(`${this.rootDir}/`)) {
      return normalized.slice(this.rootDir.length + 1);
    }
    return normalized.replace(/^\.\//, "").replace(/^\/+/, "");
  }

  public async init(): Promise<E2bSandboxInfo> {
    const info = await this.client.init();
    if (!this.seededInitialFiles && this.initialFiles) {
      this.seededInitialFiles = true;
      for (const [filePath, content] of Object.entries(this.initialFiles)) {
        await this.writeFile(filePath, content);
      }
    }
    return info;
  }

  private async ensureReady(): Promise<void> {
    if (!this.client.isInitialized && !this.client.isDestroyed) {
      await this.init();
    }
  }

  public async readFile(filePath: string): Promise<string | null> {
    await this.ensureReady();
    const safePath = this.resolveSandboxPath(filePath);
    return this.client.readFile(safePath);
  }

  public async writeFile(filePath: string, content: string): Promise<void> {
    await this.ensureReady();
    const safePath = this.resolveSandboxPath(filePath);
    await this.client.writeFile(safePath, content);
  }

  public async deleteFile(filePath: string): Promise<void> {
    await this.ensureReady();
    const safePath = this.resolveSandboxPath(filePath);
    await this.client.deleteFile(safePath);
  }

  public async fileExists(filePath: string): Promise<boolean> {
    await this.ensureReady();
    const safePath = this.resolveSandboxPath(filePath);
    return this.client.fileExists(safePath);
  }

  public async listFiles(dir?: string): Promise<string[]> {
    await this.ensureReady();
    const targetDir = dir ? this.resolveSandboxPath(dir) : this.rootDir;
    const rawFiles = await this.client.listFiles(targetDir);
    return rawFiles
      .map((p) => this.toRelativePath(p))
      .filter(Boolean)
      .sort();
  }

  public async searchFiles(query: string, opts: SearchOptions = {}): Promise<SearchHit[]> {
    await this.ensureReady();
    const searchPath = opts.path ? this.resolveSandboxPath(opts.path) : this.rootDir;
    const hits = await this.client.searchFiles(query, {
      ...opts,
      path: searchPath,
    });
    return hits.map((h) => ({
      ...h,
      path: this.toRelativePath(h.path),
    }));
  }

  public async execCommand(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    await this.ensureReady();
    const safeCwd = opts.cwd ? this.resolveSandboxPath(opts.cwd) : this.rootDir;
    return this.client.execCommand(command, {
      ...opts,
      cwd: safeCwd,
    });
  }

  public async getWorkspaceFiles(): Promise<Record<string, string>> {
    await this.ensureReady();
    const files = await this.listFiles();
    const result: Record<string, string> = {};
    for (const relPath of files) {
      const content = await this.readFile(relPath);
      if (content !== null) {
        result[relPath] = content;
      }
    }
    return result;
  }

  public async destroy(): Promise<void> {
    await this.client.destroy();
  }
}
