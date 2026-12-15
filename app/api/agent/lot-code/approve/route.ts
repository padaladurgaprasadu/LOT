import { NextRequest, NextResponse } from "next/server";
import { getActiveCodingWorkspace } from "@/lib/agent/lotCodeEngine";
import { hitlGate } from "@/lib/agent/hitlGate";
import { resolveAuthenticatedRequest } from "@/lib/auth";
import { rollbackManager, type PatchSnapshot, type RollbackResult } from "@/lib/diff/rollbackManager";
import { checkRateLimit } from "@/lib/rateLimiter";
import { AgentWorkspace, WorkspaceMode, createAgentWorkspace } from "@/lib/workspace";

export const runtime = "nodejs";

type ApproveAction = "approve" | "reject" | "rollback";
const VALID_ACTIONS = new Set<ApproveAction>(["approve", "reject", "rollback"]);
const VALID_WORKSPACE_MODES = new Set<WorkspaceMode>(["virtual", "local", "cloud"]);

async function resolveTargetWorkspace(params: {
  transactionId?: string;
  workspaceMode?: unknown;
  workspaceFiles?: unknown;
  workspaceConfig?: unknown;
}): Promise<{ workspace?: AgentWorkspace; isEphemeral: boolean }> {
  if (params.transactionId) {
    const active = getActiveCodingWorkspace(params.transactionId);
    if (active) {
      return { workspace: active, isEphemeral: false };
    }
  }

  const modeRaw = typeof params.workspaceMode === "string" ? params.workspaceMode : undefined;
  const hasFiles =
    params.workspaceFiles &&
    typeof params.workspaceFiles === "object" &&
    !Array.isArray(params.workspaceFiles);

  if (!modeRaw && !hasFiles) {
    return { workspace: undefined, isEphemeral: false };
  }

  const mode = (modeRaw && VALID_WORKSPACE_MODES.has(modeRaw as WorkspaceMode)
    ? modeRaw
    : "virtual") as WorkspaceMode;

  const normalizedFiles: Record<string, string> = {};
  if (hasFiles) {
    for (const [k, v] of Object.entries(params.workspaceFiles as Record<string, unknown>)) {
      if (typeof v === "string") {
        normalizedFiles[k] = v;
      }
    }
  }

  const cfg =
    params.workspaceConfig && typeof params.workspaceConfig === "object"
      ? (params.workspaceConfig as Record<string, any>)
      : {};

  if (mode === "local" && typeof cfg.rootDir === "string" && cfg.rootDir) {
    const ws = await createAgentWorkspace({
      mode: "local",
      rootDir: cfg.rootDir,
      useWorktree: Boolean(cfg.useWorktree),
      branch: typeof cfg.branch === "string" ? cfg.branch : undefined,
      worktreeDir: typeof cfg.worktreeDir === "string" ? cfg.worktreeDir : undefined,
      baseRef: typeof cfg.baseRef === "string" ? cfg.baseRef : undefined,
      cleanupWorktreeOnDestroy: false,
    });
    return { workspace: ws, isEphemeral: false };
  }

  if (mode === "cloud" && typeof cfg.sandboxId === "string" && cfg.sandboxId) {
    const ws = await createAgentWorkspace({
      mode: "cloud",
      rootDir: typeof cfg.rootDir === "string" ? cfg.rootDir : undefined,
      sandboxId: cfg.sandboxId,
      apiKey: typeof cfg.apiKey === "string" ? cfg.apiKey : undefined,
      baseUrl: typeof cfg.baseUrl === "string" ? cfg.baseUrl : undefined,
    });
    return { workspace: ws, isEphemeral: false };
  }

  const ws = await createAgentWorkspace({
    mode: "virtual",
    initialFiles: normalizedFiles,
  });
  return { workspace: ws, isEphemeral: true };
}

export async function POST(req: NextRequest) {
  let targetWorkspace: AgentWorkspace | undefined;
  let isEphemeral = false;

  try {
    const session = await resolveAuthenticatedRequest(req);
    if (!session) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const rateCheck = checkRateLimit(`lotcode_approve_${session.userId}`, 40, 60 * 1000);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: `Rate limit reached. Please wait ${rateCheck.resetInSec}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
    }

    const {
      action: rawActionField,
      decision: rawDecisionField,
      approved: rawApprovedField,
      transactionId,
      snapshotId,
      requestId,
      filePath,
      workspaceMode,
      workspaceFiles,
      workspaceConfig,
    } = body as Record<string, any>;

    const action =
      typeof rawActionField === "string" && rawActionField.trim()
        ? rawActionField.trim().toLowerCase()
        : typeof rawDecisionField === "string" && rawDecisionField.trim()
        ? rawDecisionField.trim().toLowerCase()
        : typeof rawApprovedField === "boolean"
        ? rawApprovedField
          ? "approve"
          : "reject"
        : undefined;

    if (typeof action !== "string" || !VALID_ACTIONS.has(action as ApproveAction)) {
      return NextResponse.json(
        { error: `Invalid action "${String(action)}". Expected: approve, reject, or rollback.` },
        { status: 400 }
      );
    }

    if (!transactionId && !snapshotId && !requestId && !filePath) {
      return NextResponse.json(
        { error: "At least one of transactionId, snapshotId, requestId, or filePath is required." },
        { status: 400 }
      );
    }

    const resolved = await resolveTargetWorkspace({
      transactionId: typeof transactionId === "string" ? transactionId : undefined,
      workspaceMode,
      workspaceFiles,
      workspaceConfig,
    });
    targetWorkspace = resolved.workspace;
    isEphemeral = resolved.isEphemeral;

    if (action === "approve") {
      if (typeof requestId === "string" && requestId) {
        hitlGate.approve(requestId);
      }

      const snapshots: PatchSnapshot[] = [];
      if (typeof snapshotId === "string" && snapshotId) {
        const snap = rollbackManager.getSnapshot(snapshotId);
        if (snap) snapshots.push(snap);
      } else if (typeof transactionId === "string" && transactionId) {
        const txSnaps = rollbackManager
          .getHistory()
          .filter((s) => s.transactionId === transactionId && !s.rolledBack)
          .sort((a, b) => a.timestamp - b.timestamp);
        snapshots.push(...txSnaps);
      } else if (typeof filePath === "string" && filePath) {
        const latest = rollbackManager.getLatestSnapshot(filePath);
        if (latest) snapshots.push(latest);
      }

      const appliedFiles: Array<{ filePath: string; snapshotId: string; applied: boolean }> = [];
      for (const snap of snapshots) {
        if (snap.rolledBack) continue;
        if (targetWorkspace && typeof snap.patchedContent === "string") {
          await targetWorkspace.writeFile(snap.filePath, snap.patchedContent);
        }
        appliedFiles.push({
          filePath: snap.filePath,
          snapshotId: snap.id,
          applied: Boolean(targetWorkspace || snap.patchedContent !== undefined),
        });
      }

      const updatedFiles = targetWorkspace ? await targetWorkspace.getWorkspaceFiles() : undefined;

      return NextResponse.json({
        success: true,
        action: "approve",
        status: "APPROVED",
        requestId: typeof requestId === "string" ? requestId : undefined,
        transactionId: typeof transactionId === "string" ? transactionId : undefined,
        snapshotIds: appliedFiles.map((f) => f.snapshotId),
        appliedFiles,
        updatedFiles,
      });
    }

    // action === "reject" || action === "rollback"
    if (typeof requestId === "string" && requestId) {
      hitlGate.reject(requestId);
    }

    let results: RollbackResult[] = [];
    if (typeof transactionId === "string" && transactionId) {
      results = await rollbackManager.rollbackTransactionAsync(transactionId, targetWorkspace);
    } else if (typeof snapshotId === "string" && snapshotId) {
      results = [await rollbackManager.rollbackAsync(snapshotId, targetWorkspace)];
    } else if (typeof filePath === "string" && filePath) {
      results = [await rollbackManager.rollbackFileAsync(filePath, targetWorkspace)];
    }

    const updatedFiles = targetWorkspace ? await targetWorkspace.getWorkspaceFiles() : undefined;
    const anySucceeded = results.some((r) => r.success);

    return NextResponse.json({
      success: anySucceeded || Boolean(requestId),
      action,
      status: action === "reject" ? "REJECTED" : "ROLLED_BACK",
      requestId: typeof requestId === "string" ? requestId : undefined,
      transactionId: typeof transactionId === "string" ? transactionId : undefined,
      snapshotId: typeof snapshotId === "string" ? snapshotId : undefined,
      results,
      updatedFiles,
    });
  } catch (error: any) {
    console.error("[LOT CODE] approve/rollback failed:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to process approval/rollback transaction" },
      { status: 500 }
    );
  } finally {
    if (targetWorkspace && isEphemeral) {
      await targetWorkspace.destroy?.().catch(() => {});
    }
  }
}
