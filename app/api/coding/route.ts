// app/api/coding/route.ts
// Autonomous Coding Endpoint (lotCodeEngine)
import { NextRequest, NextResponse } from "next/server";
import { verifyWorkspaceSession } from "@/lib/platform/auth";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import {
  LotCodeEngine,
  extractReactArtifact,
  extractPcbSpecification,
  extractAutonomousAction,
} from "@/lib/agents/lotCodeEngine";
import { LotAgentMode, LOT_MODES } from "@/lib/agent/modes";
import { AgentWorkspace, WorkspaceMode, createAgentWorkspace } from "@/lib/workspace";

export const runtime = "nodejs";
export const maxDuration = 60;

const VALID_WORKSPACE_MODES = new Set<WorkspaceMode>(["virtual", "local", "cloud"]);

export async function POST(req: NextRequest) {
  let workspace: AgentWorkspace | null = null;
  let isEphemeral = false;

  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "coding",
      requireAuth: true,
      authRpm: 20,
    });
    if (!security.ok) {
      return security.response;
    }
    verifyWorkspaceSession(req.headers);

    const body = await req.json();
    const {
      prompt,
      mode = "act",
      targetFiles = [],
      workspaceFiles = {},
      autoApply,
      workspaceMode,
      backend,
      workspaceConfig = {},
    } = body || {};

    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      return NextResponse.json({ error: "Prompt string is required" }, { status: 400 });
    }

    const requestedMode = (workspaceMode ?? backend ?? "virtual") as string;
    if (!VALID_WORKSPACE_MODES.has(requestedMode as WorkspaceMode)) {
      return NextResponse.json(
        { error: `Unknown workspaceMode "${requestedMode}". Expected one of: virtual, local, cloud.` },
        { status: 400 }
      );
    }

    if (typeof mode !== "string" || !(mode in LOT_MODES)) {
      return NextResponse.json(
        { error: `Unknown mode "${mode}". Expected one of: ${Object.keys(LOT_MODES).join(", ")}.` },
        { status: 400 }
      );
    }

    if (workspaceFiles === null || typeof workspaceFiles !== "object" || Array.isArray(workspaceFiles)) {
      return NextResponse.json({ error: "workspaceFiles must be an object" }, { status: 400 });
    }

    const normalizedFiles: Record<string, string> = {};
    for (const [filePath, content] of Object.entries(workspaceFiles as Record<string, unknown>)) {
      if (typeof content !== "string") {
        return NextResponse.json(
          { error: `Workspace file "${filePath}" must be a string.` },
          { status: 400 }
        );
      }
      normalizedFiles[filePath] = content;
    }

    // Quick extraction if prompt or content contains an artifact request
    const reactArtifact = extractReactArtifact(prompt);
    const pcbSpec = extractPcbSpecification(prompt);
    const actionPayload = extractAutonomousAction(prompt);

    const cfg = (workspaceConfig && typeof workspaceConfig === "object" ? workspaceConfig : {}) as Record<string, any>;
    if (requestedMode === "local") {
      if (!cfg.rootDir || typeof cfg.rootDir !== "string") {
        return NextResponse.json(
          { error: "workspaceConfig.rootDir is required for local workspace mode." },
          { status: 400 }
        );
      }
      const useWorktree = Boolean(cfg.useWorktree);
      isEphemeral = useWorktree && cfg.cleanupWorktreeOnDestroy !== false;
      workspace = await createAgentWorkspace({
        mode: "local",
        rootDir: cfg.rootDir,
        useWorktree,
        branch: typeof cfg.branch === "string" ? cfg.branch : undefined,
        worktreeDir: typeof cfg.worktreeDir === "string" ? cfg.worktreeDir : undefined,
        baseRef: typeof cfg.baseRef === "string" ? cfg.baseRef : undefined,
        cleanupWorktreeOnDestroy: isEphemeral,
      });
    } else if (requestedMode === "cloud") {
      isEphemeral = !cfg.sandboxId;
      workspace = await createAgentWorkspace({
        mode: "cloud",
        rootDir: typeof cfg.rootDir === "string" ? cfg.rootDir : undefined,
        sandboxId: typeof cfg.sandboxId === "string" ? cfg.sandboxId : undefined,
        template: typeof cfg.template === "string" ? cfg.template : undefined,
        timeoutSeconds: typeof cfg.timeoutSeconds === "number" ? cfg.timeoutSeconds : undefined,
        apiKey: typeof cfg.apiKey === "string" ? cfg.apiKey : undefined,
        baseUrl: typeof cfg.baseUrl === "string" ? cfg.baseUrl : undefined,
        initialFiles: Object.keys(normalizedFiles).length > 0 ? normalizedFiles : undefined,
      });
    } else {
      workspace = await createAgentWorkspace({
        mode: "virtual",
        initialFiles: normalizedFiles,
      });
    }

    const resolvedMode = mode as LotAgentMode;
    const result = await LotCodeEngine.runTask({
      prompt,
      workspace,
      mode: resolvedMode,
      targetFiles: Array.isArray(targetFiles) ? targetFiles : [],
      autoApply: typeof autoApply === "boolean" ? autoApply : resolvedMode === "auto",
    });

    return NextResponse.json({
      success: true,
      summary: result.summary,
      steps: result.steps,
      appliedPatches: result.appliedPatches,
      generatedDiffs: result.generatedDiffs,
      finalFiles: result.finalFiles,
      reactArtifact,
      pcbSpec,
      actionPayload,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Coding execution failed" }, { status: 500 });
  } finally {
    if (workspace && isEphemeral) {
      await workspace.destroy?.().catch(() => {});
    }
  }
}
