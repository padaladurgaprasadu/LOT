/**
 * Virtual In-Memory AgentWorkspace Adapter
 * Wraps LotCodeWorkspace without hard 200-file / 5 MB caps while preserving
 * full state synchronization with legacy LotCodeWorkspace instances.
 */

import { LotCodeWorkspace, PatchResult } from "../agent/lotCodeWorkspace";
import { AgentWorkspace, ExecOptions, ExecResult, SearchHit, SearchOptions } from "./types";

function normalizeVirtualPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

export class VirtualWorkspace implements AgentWorkspace {
  public readonly mode = "virtual" as const;
  public readonly rootDir = "/";
  public readonly isGitWorktree = false;

  private readonly inner: LotCodeWorkspace;

  constructor(source?: LotCodeWorkspace | Record<string, string>) {
    if (source instanceof LotCodeWorkspace) {
      this.inner = source;
    } else {
      this.inner = new LotCodeWorkspace(source);
    }
  }

  public getUnderlyingWorkspace(): LotCodeWorkspace {
    return this.inner;
  }

  public async readFile(filePath: string): Promise<string | null> {
    const file = this.inner.getFile(normalizeVirtualPath(filePath));
    return file ? file.content : null;
  }

  public async writeFile(filePath: string, content: string): Promise<void> {
    this.inner.setFile(normalizeVirtualPath(filePath), content);
  }

  public async deleteFile(filePath: string): Promise<void> {
    this.inner.deleteFile(normalizeVirtualPath(filePath));
  }

  public async fileExists(filePath: string): Promise<boolean> {
    return this.inner.hasFile(normalizeVirtualPath(filePath));
  }

  public async listFiles(dir?: string): Promise<string[]> {
    const all = this.inner.listFiles();
    if (!dir) return all;
    const prefix = normalizeVirtualPath(dir).replace(/\/+$/, "");
    if (!prefix) return all;
    return all.filter((f) => f === prefix || f.startsWith(`${prefix}/`));
  }

  public async searchFiles(query: string, opts: SearchOptions = {}): Promise<SearchHit[]> {
    const maxResults = opts.maxResults ?? 200;
    const isRegex = Boolean(opts.isRegex);
    const caseSensitive = Boolean(opts.caseSensitive);
    const pathPrefix = opts.path ? normalizeVirtualPath(opts.path).replace(/\/+$/, "") : "";

    let regex: RegExp | null = null;
    if (isRegex) {
      regex = new RegExp(query, caseSensitive ? "" : "i");
    }

    const q = caseSensitive ? query : query.toLowerCase();
    const hits: SearchHit[] = [];

    for (const filePath of this.inner.listFiles()) {
      if (pathPrefix && filePath !== pathPrefix && !filePath.startsWith(`${pathPrefix}/`)) {
        continue;
      }
      const file = this.inner.getFile(filePath);
      if (!file) continue;
      const lines = file.content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const matched = regex
          ? regex.test(line)
          : caseSensitive
            ? line.includes(q)
            : line.toLowerCase().includes(q);
        if (matched) {
          hits.push({
            path: filePath,
            line: i + 1,
            text: line.trim(),
            matchType: isRegex ? "regex" : "exact",
          });
          if (hits.length >= maxResults) {
            return hits;
          }
        }
      }
    }

    return hits;
  }

  public async execCommand(_command: string, _opts?: ExecOptions): Promise<ExecResult> {
    return {
      exitCode: 1,
      stdout: "",
      stderr: "Command execution is not supported in virtual workspace mode; use local or cloud mode.",
      truncated: false,
    };
  }

  public async getWorkspaceFiles(): Promise<Record<string, string>> {
    return this.inner.getAllFiles();
  }

  public applyPatch(filePath: string, diffText: string): PatchResult {
    return this.inner.applyPatch(normalizeVirtualPath(filePath), diffText);
  }

  public generateRepoMap(maxTokens = 1500): string {
    return this.inner.generateRepoMap(maxTokens);
  }
}
