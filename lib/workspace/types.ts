/**
 * Unified AgentWorkspace Interface & Execution Backend Types
 * Supports Cloud (E2B), Local Filesystem (+ Git Worktree), and Virtual in-memory workspaces.
 */

import type { LotCodeWorkspace } from "../agent/lotCodeWorkspace";
import type { E2bTransport } from "../sandbox/e2bRunner";

export type WorkspaceMode = "cloud" | "local" | "virtual";

export interface SearchHit {
  path: string;
  line: number;
  text: string;
  matchType?: "exact" | "regex";
}

export interface SearchOptions {
  path?: string;
  maxResults?: number;
  isRegex?: boolean;
  caseSensitive?: boolean;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: Record<string, string>;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface AgentWorkspace {
  readonly mode: WorkspaceMode;
  readonly rootDir: string;
  readonly isGitWorktree?: boolean;

  readFile(filePath: string): Promise<string | null>;
  writeFile(filePath: string, content: string): Promise<void>;
  deleteFile(filePath: string): Promise<void>;
  fileExists(filePath: string): Promise<boolean>;
  listFiles(dir?: string): Promise<string[]>;
  searchFiles(query: string, opts?: SearchOptions): Promise<SearchHit[]>;
  execCommand(command: string, opts?: ExecOptions): Promise<ExecResult>;
  getWorkspaceFiles(): Promise<Record<string, string>>;
  destroy?(): Promise<void>;
}

export type WorkspaceFactoryConfig =
  | {
      mode: "virtual";
      initialFiles?: Record<string, string>;
      workspace?: LotCodeWorkspace;
    }
  | {
      mode: "local";
      rootDir: string;
      useWorktree?: boolean;
      branch?: string;
      worktreeDir?: string;
      baseRef?: string;
      cleanupWorktreeOnDestroy?: boolean;
    }
  | {
      mode: "cloud";
      rootDir?: string;
      sandboxId?: string;
      template?: string;
      timeoutSeconds?: number;
      apiKey?: string;
      baseUrl?: string;
      transport?: E2bTransport;
      initialFiles?: Record<string, string>;
    };

export function isAgentWorkspace(value: unknown): value is AgentWorkspace {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AgentWorkspace>;
  return (
    (candidate.mode === "virtual" || candidate.mode === "local" || candidate.mode === "cloud") &&
    typeof candidate.rootDir === "string" &&
    typeof candidate.readFile === "function" &&
    typeof candidate.writeFile === "function" &&
    typeof candidate.deleteFile === "function" &&
    typeof candidate.fileExists === "function" &&
    typeof candidate.listFiles === "function" &&
    typeof candidate.searchFiles === "function" &&
    typeof candidate.execCommand === "function" &&
    typeof candidate.getWorkspaceFiles === "function"
  );
}
