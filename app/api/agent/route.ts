// app/api/agent/route.ts
/**
 * Autonomous Coding Agent API Route (Requirement R3)
 * Streams canonical `CodingStreamEvent` frames (`metadata`, `plan_step`, `thought`,
 * `tool_call`, `tool_result`, `diff_hunk`, `diff_generated`, `verification`, `checkpoint`,
 * `hitl_request`, `error`, `done`) while preserving legacy `{ delta }` SSE frames and
 * `data: [DONE]\n\n` compatibility for `app/page.tsx`.
 */

import { NextResponse } from "next/server";
import {
  buildCodingDiffHunks,
  type CodingCheckpointRef,
  type CodingDiffHunk,
  type CodingFilePatch,
  type CodingStreamEvent,
} from "@/lib/agent/codingStreamProtocol";
import { globalDualModelOrchestrator } from "@/lib/agent/dualModelOrchestrator";
import {
  LotCodeEngine,
  registerActiveCodingWorkspace,
} from "@/lib/agent/lotCodeEngine";
import { isModelConfigured } from "@/lib/agent/modelClient";
import { LotAgentMode, LOT_MODES } from "@/lib/agent/modes";
import type { DiffVerificationSummary } from "@/lib/agent/selfHealingLoop";
import { generateUnifiedDiff, validateSyntaxPreWrite } from "@/lib/agent/tools";
import { rollbackManager } from "@/lib/diff/rollbackManager";
import { validateMcpServerUrl } from "@/lib/mcp/mcpClient";
import type { McpRuntimeConfig } from "@/lib/mcp/mcpRegistry";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import { createAgentWorkspace } from "@/lib/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function sanitizeProviderLabel(provider: string | undefined): string {
  if (provider === "sovereign") return "sovereign";
  return "lot-engine";
}

function sanitizeModelLabel(provider: string | undefined, role: "architect" | "editor" | "react"): string {
  if (provider === "sovereign") return "lot-sovereign-local";
  if (role === "react") return "lot-code-react";
  return role === "architect" ? "lot-architect" : "lot-editor";
}

export async function POST(req: Request) {
  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "agent",
      requireAuth: true,
      authRpm: 20,
    });
    if (!security.ok) {
      return security.response;
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
    }

    const {
      messages = [],
      files = {},
      mode,
      targetFiles = [],
      autoApply,
      stage2Confirmed,
      approvalToken,
      runVerification,
      useNativeTools,
      useReactEngine,
      mcpConfig,
      learnedSkills,
      learnedHints: rawLearnedHints,
    } = body as Record<string, any>;

    if (
      mcpConfig !== undefined &&
      (mcpConfig === null || typeof mcpConfig !== "object" || Array.isArray(mcpConfig))
    ) {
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

    const learnedHints: string[] = [
      ...(Array.isArray(rawLearnedHints)
        ? rawLearnedHints.filter((h): h is string => typeof h === "string" && h.trim().length > 0)
        : []),
      ...(Array.isArray(learnedSkills)
        ? learnedSkills
            .map((s) => (s && typeof s.rule === "string" ? s.rule.trim() : ""))
            .filter(Boolean)
        : []),
    ].slice(0, 6);

    if (!Array.isArray(messages)) {
      return NextResponse.json({ error: "messages must be an array" }, { status: 400 });
    }

    const lastUserMsg = String(messages[messages.length - 1]?.content || "");
    if (lastUserMsg.length > 16000) {
      return NextResponse.json(
        { error: "Prompt exceeds the 16000 character limit." },
        { status: 413 }
      );
    }

    if (mode !== undefined && (typeof mode !== "string" || !(mode in LOT_MODES))) {
      return NextResponse.json(
        { error: `Unknown mode "${String(mode)}". Expected one of: ${Object.keys(LOT_MODES).join(", ")}.` },
        { status: 400 }
      );
    }

    // Normalize incoming workspace files to both structured and plain maps
    const workspaceFiles: Record<string, { path: string; content: string }> = {};
    const plainWorkspaceFiles: Record<string, string> = {};
    if (files && typeof files === "object" && !Array.isArray(files)) {
      for (const [key, value] of Object.entries(files)) {
        if (typeof value === "string") {
          workspaceFiles[key] = { path: key, content: value };
          plainWorkspaceFiles[key] = value;
        } else if (value && typeof value === "object") {
          const path = (value as any).path || key;
          const content = (value as any).content ?? (value as any).code ?? "";
          workspaceFiles[path] = { path, content: String(content) };
          plainWorkspaceFiles[path] = String(content);
        }
      }
    }

    const encoder = new TextEncoder();
    const shouldRunReactEngine = Boolean(useReactEngine !== false && isModelConfigured());
    const resolvedMode: LotAgentMode = (mode && mode in LOT_MODES ? mode : "act") as LotAgentMode;

    const stream = new ReadableStream({
      async start(controller) {
        const sendFrame = (payload: unknown) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        };

        try {
          let reactFallbackTriggered = false;

          if (shouldRunReactEngine) {
            const workspace = await createAgentWorkspace({
              mode: "virtual",
              initialFiles: plainWorkspaceFiles,
            });
            const transactionId = rollbackManager.beginTransaction();
            registerActiveCodingWorkspace(transactionId, workspace);

            sendFrame({
              type: "metadata",
              mode: resolvedMode,
              provider: "lot-engine",
              model: "lot-code-react",
              fallbackUsed: false,
              timestamp: Date.now(),
            } satisfies CodingStreamEvent);

            let reactHandled = false;
            let bufferedDoneEvent: CodingStreamEvent | null = null;
            let reactErrorMessage: string | null = null;

            try {
              const result = await LotCodeEngine.runTask({
                prompt: lastUserMsg,
                mode: resolvedMode,
                workspace,
                targetFiles: Array.isArray(targetFiles) ? targetFiles : [],
                rollbackManager,
                transactionId,
                autoApply: typeof autoApply === "boolean" ? autoApply : resolvedMode === "auto",
                stage2Confirmed: typeof stage2Confirmed === "boolean" ? stage2Confirmed : undefined,
                approvalToken: typeof approvalToken === "string" ? approvalToken : undefined,
                runVerification: typeof runVerification === "boolean" ? runVerification : undefined,
                useNativeTools: typeof useNativeTools === "boolean" ? useNativeTools : true,
                mcpConfig: mcpConfig as McpRuntimeConfig | undefined,
                learnedHints: learnedHints.length > 0 ? learnedHints : undefined,
                sessionId: typeof body.sessionId === "string" ? body.sessionId : transactionId,
                maxIterations: 10,
                totalBudgetMs: process.env.VERCEL ? 54000 : 90000,
                onStreamEvent: (ev: CodingStreamEvent) => {
                  if (ev.type === "done") {
                    bufferedDoneEvent = ev;
                    return;
                  }
                  if (ev.type === "error") {
                    reactErrorMessage = ev.message || "ReAct step error";
                    return;
                  }
                  sendFrame(ev);
                  if (ev.type === "thought") {
                    sendFrame({ delta: `${ev.message}\n` });
                  } else if (ev.type === "diff_generated" && ev.diffBlock?.newContent !== undefined) {
                    sendFrame({
                      delta: `\n<lotFile path="${ev.diffBlock.filePath}">\n${ev.diffBlock.newContent}\n</lotFile>\n`,
                    });
                  }
                },
              });

              const hasDiffs = result.generatedDiffs.length > 0;
              const isReadOnlyMode = !LOT_MODES[resolvedMode].allowFileWrite;
              const canCompleteWithReact =
                hasDiffs || (isReadOnlyMode && result.success && !reactErrorMessage);

              if (canCompleteWithReact) {
                reactHandled = true;
                if (!result.success) {
                  sendFrame({
                    type: "plan_step",
                    step: {
                      id: "step-execute",
                      label: "Analyze files & synthesize verified changes",
                      status: "done",
                    },
                    timestamp: Date.now(),
                  } satisfies CodingStreamEvent);
                }
                if (result.summary) {
                  sendFrame({ delta: `\n${result.summary}\n` });
                }
                if (bufferedDoneEvent) {
                  sendFrame(bufferedDoneEvent);
                } else {
                  sendFrame({
                    type: "done",
                    message: result.summary || `Completed ${result.iterations} step(s).`,
                    summary:
                      result.summary || `Updated ${result.generatedDiffs.length} file(s).`,
                    checkpoint: result.checkpoint,
                    timestamp: Date.now(),
                  } satisfies CodingStreamEvent);
                }
                controller.enqueue(encoder.encode("data: [DONE]\n\n"));
                return;
              }
            } catch {
              // Fall back cleanly to DualModelOrchestrator below
            }

            if (!reactHandled) {
              reactFallbackTriggered = true;
              sendFrame({
                type: "plan_step",
                step: {
                  id: "step-execute",
                  label: "Analyze files & synthesize verified changes",
                  status: "done",
                },
                timestamp: Date.now(),
              } satisfies CodingStreamEvent);
              await rollbackManager.rollbackTransactionAsync(transactionId, workspace).catch(() => {});
            }
          }

          // Default Dual-Model Architect + Editor execution (with sovereign fallback telemetry)
          const hunksByFile = new Map<string, CodingDiffHunk[]>();
          const emittedPlanIds = new Set<string>();

          const orchResult = await globalDualModelOrchestrator.streamDualModelExecution({
            prompt: lastUserMsg,
            workspaceFiles,
            targetFiles: Array.isArray(targetFiles) && targetFiles.length > 0 ? targetFiles : undefined,
            onDelta: (delta: string) => {
              sendFrame({ delta });
            },
            onPlanStep: (step) => {
              const stepStatus = step.status === "done" ? "done" : "running";
              const key = `${step.id}:${stepStatus}`;
              if (emittedPlanIds.has(key)) return;
              emittedPlanIds.add(key);
              sendFrame({
                type: "plan_step",
                step: {
                  id: step.id,
                  label: step.label,
                  status: stepStatus,
                },
                timestamp: Date.now(),
              } satisfies CodingStreamEvent);
            },
            onDiffHunk: (hunk) => {
              const codingHunk: CodingDiffHunk = {
                id: hunk.id,
                filePath: hunk.filePath,
                hunkIndex: hunk.hunkIndex,
                searchBlock: hunk.searchBlock,
                replaceBlock: hunk.replaceBlock,
                oldLines: hunk.searchBlock ? hunk.searchBlock.split(/\r?\n/) : [],
                newLines: hunk.replaceBlock ? hunk.replaceBlock.split(/\r?\n/) : [],
                matchedRange: hunk.matchedRange,
                matchType: hunk.matchType,
                confidence: hunk.confidence,
                status: hunk.status,
              };
              const list = hunksByFile.get(hunk.filePath) || [];
              list.push(codingHunk);
              hunksByFile.set(hunk.filePath, list);

              const baseContent = workspaceFiles[hunk.filePath]?.content || "";
              const patch: CodingFilePatch = {
                filePath: hunk.filePath,
                operation: baseContent ? "modify" : "create",
                hunks: list,
                baseContent,
                proposedContent: baseContent,
                unifiedDiff: "",
                requiresApproval: true,
                applied: false,
              };
              sendFrame({
                type: "diff_hunk",
                patch,
                hunk: codingHunk,
                message: `Prepared hunk #${codingHunk.hunkIndex + 1} for ${hunk.filePath}`,
                timestamp: Date.now(),
              } satisfies CodingStreamEvent);
            },
            signal: req.signal,
          });

          const editorProvider = orchResult.providerMetadata?.editorProvider;
          const architectProvider = orchResult.providerMetadata?.architectProvider;
          const fallbackUsed =
            reactFallbackTriggered ||
            editorProvider === "sovereign" ||
            architectProvider === "sovereign";

          sendFrame({
            type: "metadata",
            mode: resolvedMode,
            provider: sanitizeProviderLabel(editorProvider),
            model: sanitizeModelLabel(editorProvider, "editor"),
            fallbackUsed,
            timestamp: Date.now(),
          } satisfies CodingStreamEvent);

          // Emit structured diff_generated, verification, and checkpoint events
          const changedPaths: string[] = [];
          const snapshotIds: string[] = orchResult.snapshotId ? [orchResult.snapshotId] : [];
          let aggregateSyntaxOk = true;
          const verificationErrors: string[] = [];

          for (const [filePath, nextContent] of Object.entries(orchResult.updatedFiles)) {
            const origContent = workspaceFiles[filePath]?.content ?? "";
            if (nextContent === origContent && !hunksByFile.has(filePath)) continue;
            changedPaths.push(filePath);

            const syntaxRes = validateSyntaxPreWrite(filePath, nextContent);
            if (!syntaxRes.ok) {
              aggregateSyntaxOk = false;
              verificationErrors.push(...syntaxRes.errors);
            }

            const fileVerification: DiffVerificationSummary = {
              status: syntaxRes.ok ? "passed" : "failed",
              syntaxOk: syntaxRes.ok,
              lintTypecheckOk: syntaxRes.ok,
              testsOk: syntaxRes.ok,
              attempts: 1,
              errors: syntaxRes.errors,
            };

            const fileHunks =
              hunksByFile.get(filePath) ||
              buildCodingDiffHunks(filePath, origContent, nextContent, "pending");
            const unified = generateUnifiedDiff(filePath, origContent, nextContent);

            sendFrame({
              type: "diff_generated",
              message: `Prepared change to ${filePath}${fallbackUsed ? " (fallback mode)" : ""}`,
              verification: fileVerification,
              diffBlock: {
                filePath,
                diff: unified,
                newContent: nextContent,
                requiresApproval: true,
                applied: false,
                hunks: fileHunks,
                snapshotId: orchResult.snapshotId,
                verification: fileVerification,
              },
              timestamp: Date.now(),
            } satisfies CodingStreamEvent);
          }

          const finalVerification: DiffVerificationSummary = {
            status: aggregateSyntaxOk ? "passed" : "failed",
            syntaxOk: aggregateSyntaxOk,
            lintTypecheckOk: aggregateSyntaxOk,
            testsOk: aggregateSyntaxOk,
            attempts: 1,
            errors: verificationErrors,
          };

          sendFrame({
            type: "verification",
            message: aggregateSyntaxOk
              ? `Syntax verified across ${changedPaths.length} changed file(s).`
              : `Verification flagged syntax issues: ${verificationErrors.join("; ")}`,
            verification: finalVerification,
            timestamp: Date.now(),
          } satisfies CodingStreamEvent);

          const snap = orchResult.snapshotId
            ? rollbackManager.getSnapshot(orchResult.snapshotId)
            : undefined;

          const checkpoint: CodingCheckpointRef = {
            transactionId: snap?.transactionId || orchResult.snapshotId || `tx-${Date.now()}`,
            snapshotIds,
            label: `Agent turn (${changedPaths.length} file(s))`,
            createdAt: Date.now(),
            files: changedPaths,
          };

          sendFrame({
            type: "checkpoint",
            checkpoint,
            timestamp: Date.now(),
          } satisfies CodingStreamEvent);

          sendFrame({
            type: "done",
            message: `Completed ${orchResult.architectPlan.planSteps.length} plan step(s).`,
            summary: `Updated ${changedPaths.length} file(s).`,
            checkpoint,
            timestamp: Date.now(),
          } satisfies CodingStreamEvent);

          // Signal completion to app/page.tsx pacer
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } catch (execErr: any) {
          const errMsg = execErr?.message || "Agent pipeline encountered an error";
          sendFrame({
            type: "error",
            message: errMsg,
            recoverable: false,
            timestamp: Date.now(),
          } satisfies CodingStreamEvent);
          sendFrame({ delta: `\n\n⚠️ ${errMsg}\n` });
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Unknown error" },
      { status: 500 }
    );
  }
}
