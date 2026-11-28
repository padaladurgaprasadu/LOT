/**
 * Unified Dual Workspace Module & Factory
 */

export * from "./types";
export { VirtualWorkspace } from "./virtualWorkspace";
export { LocalFilesystemWorkspace, type LocalWorkspaceOptions } from "./localWorkspace";
export { CloudE2bWorkspace, type CloudWorkspaceConfig } from "./cloudWorkspace";

import { CloudE2bWorkspace } from "./cloudWorkspace";
import { LocalFilesystemWorkspace } from "./localWorkspace";
import { AgentWorkspace, WorkspaceFactoryConfig } from "./types";
import { VirtualWorkspace } from "./virtualWorkspace";

export async function createAgentWorkspace(config: WorkspaceFactoryConfig): Promise<AgentWorkspace> {
  switch (config.mode) {
    case "virtual": {
      return new VirtualWorkspace(config.workspace ?? config.initialFiles);
    }
    case "local": {
      if (config.useWorktree) {
        return LocalFilesystemWorkspace.fromWorktree({
          repoRoot: config.rootDir,
          branch: config.branch || `lot-work-${Date.now()}`,
          worktreeDir: config.worktreeDir,
          baseRef: config.baseRef,
          cleanupWorktreeOnDestroy: config.cleanupWorktreeOnDestroy ?? true,
        });
      }
      return new LocalFilesystemWorkspace(config.rootDir);
    }
    case "cloud": {
      const ws = new CloudE2bWorkspace({
        rootDir: config.rootDir,
        sandboxId: config.sandboxId,
        template: config.template,
        timeoutSeconds: config.timeoutSeconds,
        apiKey: config.apiKey,
        baseUrl: config.baseUrl,
        transport: config.transport,
        initialFiles: config.initialFiles,
      });
      await ws.init();
      return ws;
    }
    default: {
      const exhaustive: never = config;
      throw new Error(`Unsupported workspace mode: ${String((exhaustive as any)?.mode)}`);
    }
  }
}
