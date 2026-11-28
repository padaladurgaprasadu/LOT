// lib/diff/rollbackManager.ts
/**
 * Atomic snapshot history and 1-click rollback manager.
 * Supports per-file revision restoration and multi-file transaction rollback
 * across virtual, local filesystem, cloud sandbox, and Git worktree backends.
 *
 * NOTE: Must remain free of Node built-in static imports (`fs`, `path`, `child_process`)
 * because `app/page.tsx` transitively bundles this file for the browser client.
 */

export type RollbackBackend = 'virtual' | 'local' | 'cloud' | 'git_worktree';

export interface RollbackWorkspaceTarget {
  mode?: string;
  rootDir?: string;
  isGitWorktree?: boolean;
  readFile(filePath: string): Promise<string | null>;
  writeFile(filePath: string, content: string): Promise<void>;
  deleteFile(filePath: string): Promise<void>;
  fileExists(filePath: string): Promise<boolean>;
  execCommand?(
    command: string,
    opts?: { cwd?: string; timeoutMs?: number; maxOutputBytes?: number }
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export interface CaptureSnapshotOptions {
  workspace?: RollbackWorkspaceTarget;
  backend?: RollbackBackend;
  patchedContent?: string;
  appliedHunks?: DiffHunkRef[];
  transactionId?: string;
  description?: string;
  gitHeadSha?: string;
}

export interface DiffHunkRef {
  id: string;
  filePath: string;
  hunkIndex: number;
  searchBlock: string;
  replaceBlock: string;
  matchedRange?: { startLine: number; endLine: number };
  matchType?: 'exact' | 'whitespace_invariant' | 'levenshtein_fuzzy';
  confidence: number;
  status: 'streaming' | 'pending' | 'accepted' | 'rejected';
}

export interface PatchSnapshot {
  id: string;
  snapshotId?: string;
  timestamp: number;
  filePath: string;
  originalContent: string;
  patchedContent: string;
  appliedHunks: DiffHunkRef[];
  transactionId?: string;
  description?: string;
  rolledBack?: boolean;
  existedBefore?: boolean;
  backend?: RollbackBackend;
  gitHeadSha?: string;
}

export interface RollbackResult {
  success: boolean;
  content: string;
  filePath: string;
  reason?: string;
  snapshotId?: string;
  existedBefore?: boolean;
  action?: 'restored' | 'deleted';
  backend?: RollbackBackend;
}

function isWorkspaceTarget(value: unknown): value is RollbackWorkspaceTarget {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as RollbackWorkspaceTarget).writeFile === 'function' &&
    typeof (value as RollbackWorkspaceTarget).deleteFile === 'function'
  );
}

function inferBackend(
  explicitBackend?: RollbackBackend,
  workspace?: RollbackWorkspaceTarget
): RollbackBackend {
  if (explicitBackend) return explicitBackend;
  if (workspace?.isGitWorktree) return 'git_worktree';
  if (workspace?.mode === 'local') return 'local';
  if (workspace?.mode === 'cloud') return 'cloud';
  return 'virtual';
}

export class RollbackManager {
  private snapshots: Map<string, PatchSnapshot> = new Map();
  private fileSnapshots: Map<string, string[]> = new Map(); // filePath -> snapshotIds
  private transactions: Map<string, string[]> = new Map(); // transactionId -> snapshotIds
  private snapshotTargets: Map<string, RollbackWorkspaceTarget> = new Map();
  private idCounter: number = 0;

  /**
   * Generates a unique snapshot identifier.
   */
  private generateSnapshotId(): string {
    this.idCounter++;
    return `snap-${Date.now()}-${this.idCounter}-${Math.random().toString(36).substring(2, 7)}`;
  }

  /**
   * Generates a unique transaction identifier.
   */
  public beginTransaction(): string {
    const txId = `tx-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    this.transactions.set(txId, []);
    return txId;
  }

  /**
   * Records a snapshot into an active transaction.
   */
  public recordTransactionSnapshot(transactionId: string, snapshotId: string): void {
    const list = this.transactions.get(transactionId) || [];
    list.push(snapshotId);
    this.transactions.set(transactionId, list);
    const snap = this.snapshots.get(snapshotId);
    if (snap) {
      snap.transactionId = transactionId;
    }
  }

  /**
   * Creates and stores an atomic snapshot for a file patch operation (sync virtual path).
   */
  public createSnapshot(
    filePath: string,
    originalContent: string,
    patchedContent: string,
    appliedHunks: DiffHunkRef[],
    transactionId?: string,
    description?: string
  ): PatchSnapshot {
    const id = this.generateSnapshotId();
    const snapshot: PatchSnapshot = {
      id,
      snapshotId: id,
      timestamp: Date.now(),
      filePath,
      originalContent,
      patchedContent,
      appliedHunks: [...appliedHunks],
      transactionId,
      description,
      rolledBack: false,
      existedBefore: true,
      backend: 'virtual',
    };

    this.registerSnapshot(snapshot);
    return snapshot;
  }

  /**
   * Captures a per-edit checkpoint with explicit existence & backend metadata.
   */
  public captureSnapshot(
    filePath: string,
    existedBefore: boolean,
    originalContent: string | null,
    workspaceOrOptions?: RollbackWorkspaceTarget | CaptureSnapshotOptions
  ): PatchSnapshot {
    const opts: CaptureSnapshotOptions = isWorkspaceTarget(workspaceOrOptions)
      ? { workspace: workspaceOrOptions }
      : workspaceOrOptions || {};

    const id = this.generateSnapshotId();
    const backend = inferBackend(opts.backend, opts.workspace);
    const normalizedOriginal = existedBefore ? (originalContent ?? '') : '';

    const snapshot: PatchSnapshot = {
      id,
      snapshotId: id,
      timestamp: Date.now(),
      filePath,
      originalContent: normalizedOriginal,
      patchedContent: opts.patchedContent ?? '',
      appliedHunks: opts.appliedHunks ? [...opts.appliedHunks] : [],
      transactionId: opts.transactionId,
      description: opts.description,
      rolledBack: false,
      existedBefore,
      backend,
      gitHeadSha: opts.gitHeadSha,
    };

    this.registerSnapshot(snapshot, opts.workspace);
    return snapshot;
  }

  /**
   * Reads current state from an AgentWorkspace / RollbackWorkspaceTarget and captures a checkpoint.
   */
  public async captureFromWorkspace(
    filePath: string,
    workspace: RollbackWorkspaceTarget,
    options?: Omit<CaptureSnapshotOptions, 'workspace'>
  ): Promise<PatchSnapshot> {
    const existedBefore = await workspace.fileExists(filePath);
    const originalContent = existedBefore ? ((await workspace.readFile(filePath)) ?? '') : '';
    const backend = inferBackend(options?.backend, workspace);

    let gitHeadSha = options?.gitHeadSha;
    if (!gitHeadSha && backend === 'git_worktree' && workspace.execCommand) {
      try {
        const res = await workspace.execCommand('git rev-parse HEAD');
        if (res.exitCode === 0 && res.stdout.trim()) {
          gitHeadSha = res.stdout.trim();
        }
      } catch {
        // Repo may have no commits yet or git unavailable; proceed without SHA
      }
    }

    return this.captureSnapshot(filePath, existedBefore, originalContent, {
      ...options,
      workspace,
      backend,
      gitHeadSha,
    });
  }

  private registerSnapshot(snapshot: PatchSnapshot, workspace?: RollbackWorkspaceTarget): void {
    this.snapshots.set(snapshot.id, snapshot);

    const fileList = this.fileSnapshots.get(snapshot.filePath) || [];
    fileList.push(snapshot.id);
    this.fileSnapshots.set(snapshot.filePath, fileList);

    if (snapshot.transactionId) {
      const txList = this.transactions.get(snapshot.transactionId) || [];
      txList.push(snapshot.id);
      this.transactions.set(snapshot.transactionId, txList);
    }

    if (workspace) {
      this.snapshotTargets.set(snapshot.id, workspace);
    }
  }

  /**
   * Retrieves a snapshot by ID.
   */
  public getSnapshot(snapshotId: string): PatchSnapshot | undefined {
    return this.snapshots.get(snapshotId);
  }

  /**
   * Retrieves the snapshot history for a specific file or all files, sorted newest first.
   */
  public getHistory(filePath?: string): PatchSnapshot[] {
    if (filePath) {
      const ids = this.fileSnapshots.get(filePath) || [];
      return ids
        .slice()
        .reverse()
        .map((id) => this.snapshots.get(id))
        .filter((s): s is PatchSnapshot => s !== undefined)
        .sort((a, b) => b.timestamp - a.timestamp);
    }
    return Array.from(this.snapshots.values()).sort((a, b) => b.timestamp - a.timestamp);
  }

  /**
   * Retrieves the latest active (non-rolled-back) snapshot for a file.
   */
  public getLatestSnapshot(filePath: string): PatchSnapshot | undefined {
    const ids = this.fileSnapshots.get(filePath) || [];
    for (let i = ids.length - 1; i >= 0; i--) {
      const snap = this.snapshots.get(ids[i]);
      if (snap && !snap.rolledBack) {
        return snap;
      }
    }
    return undefined;
  }

  /**
   * 1-Click Rollback by snapshot ID: restores original content (synchronous).
   */
  public rollback(snapshotId: string): RollbackResult {
    const snapshot = this.snapshots.get(snapshotId);
    if (!snapshot) {
      return {
        success: false,
        content: '',
        filePath: '',
        reason: `Snapshot ID "${snapshotId}" not found in rollback registry`,
        snapshotId,
      };
    }

    if (snapshot.rolledBack) {
      return {
        success: false,
        content: snapshot.originalContent,
        filePath: snapshot.filePath,
        reason: `Snapshot ID "${snapshotId}" was already rolled back`,
        snapshotId,
      };
    }

    const existedBefore = snapshot.existedBefore ?? true;
    const target = this.snapshotTargets.get(snapshotId);
    if (target) {
      try {
        const op = !existedBefore
          ? target.deleteFile(snapshot.filePath)
          : target.writeFile(snapshot.filePath, snapshot.originalContent);
        void Promise.resolve(op).catch(() => {});
      } catch {
        // Ignore synchronous dispatch failures on virtual/local target
      }
    }

    snapshot.rolledBack = true;

    return {
      success: true,
      content: snapshot.originalContent,
      filePath: snapshot.filePath,
      snapshotId: snapshot.id,
      existedBefore,
      action: existedBefore ? 'restored' : 'deleted',
      backend: snapshot.backend || 'virtual',
    };
  }

  /**
   * Async rollback that executes against the bound (or overridden) workspace target,
   * restoring modified files or deleting newly created files (`existedBefore === false`).
   */
  public async rollbackAsync(
    snapshotId: string,
    workspaceOverride?: RollbackWorkspaceTarget
  ): Promise<RollbackResult> {
    const snapshot = this.snapshots.get(snapshotId);
    if (!snapshot) {
      return {
        success: false,
        content: '',
        filePath: '',
        reason: `Snapshot ID "${snapshotId}" not found in rollback registry`,
        snapshotId,
      };
    }

    if (snapshot.rolledBack) {
      return {
        success: false,
        content: snapshot.originalContent,
        filePath: snapshot.filePath,
        reason: `Snapshot ID "${snapshotId}" was already rolled back`,
        snapshotId,
      };
    }

    const existedBefore = snapshot.existedBefore ?? true;
    const action: 'restored' | 'deleted' = existedBefore ? 'restored' : 'deleted';
    const target = workspaceOverride || this.snapshotTargets.get(snapshotId);

    if (target) {
      if (!existedBefore) {
        await target.deleteFile(snapshot.filePath);
      } else {
        await target.writeFile(snapshot.filePath, snapshot.originalContent);
      }
    }

    snapshot.rolledBack = true;

    return {
      success: true,
      content: snapshot.originalContent,
      filePath: snapshot.filePath,
      snapshotId: snapshot.id,
      existedBefore,
      action,
      backend: snapshot.backend || 'virtual',
    };
  }

  /**
   * 1-Click Rollback latest revision for a specific file (synchronous).
   */
  public rollbackFile(filePath: string): RollbackResult {
    const latest = this.getLatestSnapshot(filePath);
    if (!latest) {
      return {
        success: false,
        content: '',
        filePath,
        reason: `No active rollback snapshot found for file "${filePath}"`,
      };
    }
    return this.rollback(latest.id);
  }

  /**
   * Async rollback of the latest active snapshot for a specific file.
   */
  public async rollbackFileAsync(
    filePath: string,
    workspaceOverride?: RollbackWorkspaceTarget
  ): Promise<RollbackResult> {
    const latest = this.getLatestSnapshot(filePath);
    if (!latest) {
      return {
        success: false,
        content: '',
        filePath,
        reason: `No active rollback snapshot found for file "${filePath}"`,
      };
    }
    return this.rollbackAsync(latest.id, workspaceOverride);
  }

  /**
   * Transactional rollback: rolls back all snapshots belonging to a transaction in reverse order.
   */
  public rollbackTransaction(transactionId: string): Array<RollbackResult> {
    const ids = this.transactions.get(transactionId);
    if (!ids || ids.length === 0) {
      return [];
    }

    const results: RollbackResult[] = [];
    for (let i = ids.length - 1; i >= 0; i--) {
      const id = ids[i];
      const res = this.rollback(id);
      results.push(res);
    }

    return results;
  }

  /**
   * Async transactional rollback: restores/deletes all snapshots in reverse order against workspace targets.
   */
  public async rollbackTransactionAsync(
    transactionId: string,
    workspaceOverride?: RollbackWorkspaceTarget
  ): Promise<Array<RollbackResult>> {
    const ids = this.transactions.get(transactionId);
    if (!ids || ids.length === 0) {
      return [];
    }

    const results: RollbackResult[] = [];
    for (let i = ids.length - 1; i >= 0; i--) {
      const id = ids[i];
      const res = await this.rollbackAsync(id, workspaceOverride);
      results.push(res);
    }

    return results;
  }

  /**
   * Clears all snapshot history (useful for tests and workspace reset).
   */
  public clear(): void {
    this.snapshots.clear();
    this.fileSnapshots.clear();
    this.transactions.clear();
    this.snapshotTargets.clear();
    this.idCounter = 0;
  }
}

// Global singleton instance
export const rollbackManager = new RollbackManager();

/**
 * Interface contract matching PROJECT.md:
 * export function rollbackPatch(snapshotId: string): { success: boolean; content: string; filePath: string };
 */
export function rollbackPatch(snapshotId: string): {
  success: boolean;
  content: string;
  filePath: string;
} {
  const result = rollbackManager.rollback(snapshotId);
  return {
    success: result.success,
    content: result.content,
    filePath: result.filePath,
  };
}
