import { NextRequest, NextResponse } from "next/server";
import {
  LotCodeEngine,
  registerActiveCodingWorkspace,
} from "@/lib/agent/lotCodeEngine";
import type { CodingStreamEvent } from "@/lib/agent/codingStreamProtocol";
import { LotAgentMode, LOT_MODES } from "@/lib/agent/modes";
import { resolveAuthenticatedRequest } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rateLimiter";
import { isModelConfigured } from "@/lib/agent/modelClient";
import { rollbackManager } from "@/lib/diff/rollbackManager";
import { AgentWorkspace, WorkspaceMode, createAgentWorkspace } from "@/lib/workspace";
import { validateMcpServerUrl } from "@/lib/mcp/mcpClient";
import type { McpRuntimeConfig } from "@/lib/mcp/mcpRegistry";

export const runtime = "nodejs";
// The agent runs a multi-step model loop; give it more than the default budget.
export const maxDuration = 60;

const VALID_WORKSPACE_MODES = new Set<WorkspaceMode>(["virtual", "local", "cloud"]);

export async function POST(req: NextRequest) {
  try {
    const session = await resolveAuthenticatedRequest(req);
    if (!session) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const rateCheck = checkRateLimit(`lotcode_${session.userId}`, 20, 60 * 1000);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: `Rate limit reached. Please wait ${rateCheck.resetInSec}s.` },
        { status: 429 }
      );
    }

    // The agent cannot do anything without a model provider; fail fast with a clear
    // message instead of running a loop that errors on the first call.
    if (!isModelConfigured()) {
      return NextResponse.json(
        { error: "No model provider configured on the server. Set NVIDIA_API_KEY (or GROQ_API_KEY)." },
        { status: 503 }
      );
    }

    const body = await req.json();
    const {
      prompt,
      mode = "act",
      targetFiles = [],
      workspaceFiles = {},
      autoApply,
      stage2Confirmed,
      approvalToken,
      runVerification,
      useNativeTools,
      workspaceMode,
      backend,
      workspaceConfig = {},
      mcpConfig,
    } = body || {};

    if (mcpConfig !== undefined && (mcpConfig === null || typeof mcpConfig !== "object" || Array.isArray(mcpConfig))) {
      return NextResponse.json({ error: "mcpConfig must be an object" }, { status: 400 });
    }
    if (mcpConfig && Array.isArray((mcpConfig as McpRuntimeConfig).customServers)) {
      for (const srv of (mcpConfig as McpRuntimeConfig).customServers || []) {
        if (srv && srv.enabled !== false && typeof srv.url === "string") {
          const check = validateMcpServerUrl(srv.url);
          if (!check.valid) {
            return NextResponse.json({ error: check.reason }, { status: 400 });
          }
        }
      }
    }

    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      return NextResponse.json(
        { error: "Prompt string is required" },
        { status: 400 }
      );
    }
    if (prompt.length > 8000) {
      return NextResponse.json({ error: "Prompt exceeds the 8000 character limit." }, { status: 413 });
    }
    if (autoApply !== undefined && typeof autoApply !== "boolean") {
      return NextResponse.json({ error: "autoApply must be a boolean" }, { status: 400 });
    }

    // Unknown modes previously fell through to "act", which allows file writes.
    // Fail closed instead of silently upgrading an unrecognised mode's permissions.
    if (typeof mode !== "string" || !(mode in LOT_MODES)) {
      return NextResponse.json(
        { error: `Unknown mode "${mode}". Expected one of: ${Object.keys(LOT_MODES).join(", ")}.` },
        { status: 400 }
      );
    }

    const requestedMode = (workspaceMode ?? backend ?? "virtual") as string;
    if (!VALID_WORKSPACE_MODES.has(requestedMode as WorkspaceMode)) {
      return NextResponse.json(
        { error: `Unknown workspaceMode "${requestedMode}". Expected one of: virtual, local, cloud.` },
        { status: 400 }
      );
    }

    if (!Array.isArray(targetFiles) || targetFiles.some((f) => typeof f !== "string")) {
      return NextResponse.json({ error: "targetFiles must be an array of strings" }, { status: 400 });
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

    if (workspaceConfig !== null && (typeof workspaceConfig !== "object" || Array.isArray(workspaceConfig))) {
      return NextResponse.json({ error: "workspaceConfig must be an object" }, { status: 400 });
    }

    const cfg = (workspaceConfig || {}) as Record<string, any>;
    let workspace: AgentWorkspace;
    let isEphemeral = false;

    try {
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
        // Provide default project scaffolding strictly for empty virtual workspaces
        if ((await workspace.listFiles()).length === 0) {
          await workspace.writeFile("src/index.ts", `// Application Entrypoint\nexport const version = "1.0.0";\n`);
          await workspace.writeFile("package.json", `{\n  "name": "lot-project",\n  "version": "1.0.0"\n}\n`);
        }
      }
    } catch (wsErr: any) {
      const msg = wsErr?.message || "Failed to initialize workspace.";
      const status = msg.includes("E2B_API_KEY") ? 503 : 400;
      return NextResponse.json({ error: msg }, { status });
    }

    const transactionId = rollbackManager.beginTransaction();
    if (!isEphemeral) {
      registerActiveCodingWorkspace(transactionId, workspace);
    }

    const encoder = new TextEncoder();
    const stream = new TransformStream();
    const writer = stream.writable.getWriter();

    // Serialise every write onto one chain and swallow post-disconnect failures.
    let writeChain: Promise<void> = Promise.resolve();
    let streamBroken = false;

    const enqueueEvent = (event: CodingStreamEvent) => {
      if (streamBroken) return;
      writeChain = writeChain
        .then(() => writer.write(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)))
        .catch(() => {
          streamBroken = true;
        });
    };

    // Execute agent in background and stream CodingStreamEvent frames via SSE
    (async () => {
      try {
        enqueueEvent({
          type: "metadata",
          mode: mode as LotAgentMode,
          provider: "lot-engine",
          model: "lot-code-react",
          fallbackUsed: false,
          timestamp: Date.now(),
        });

        await LotCodeEngine.runTask({
          prompt,
          mode: mode as LotAgentMode,
          workspace,
          targetFiles,
          rollbackManager,
          transactionId,
          autoApply: typeof autoApply === "boolean" ? autoApply : mode === "auto",
          stage2Confirmed: typeof stage2Confirmed === "boolean" ? stage2Confirmed : undefined,
          approvalToken: typeof approvalToken === "string" ? approvalToken : undefined,
          runVerification: typeof runVerification === "boolean" ? runVerification : undefined,
          useNativeTools: typeof useNativeTools === "boolean" ? useNativeTools : undefined,
          mcpConfig: mcpConfig as McpRuntimeConfig | undefined,
          sessionId: typeof body?.sessionId === "string" ? body.sessionId : transactionId,
          onStreamEvent: enqueueEvent,
        });
      } catch (err: any) {
        console.error("[LOT CODE] agent run failed:", err);
        enqueueEvent({
          type: "error",
          message: err?.message || "Agent execution failed",
          recoverable: false,
          timestamp: Date.now(),
        });
      } finally {
        if (isEphemeral) {
          await workspace.destroy?.().catch(() => {});
        }
        await writeChain.catch(() => {});
        await writer.close().catch(() => {});
      }
    })();

    return new Response(stream.readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (error: any) {
    console.error("[LOT CODE] route failed:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
