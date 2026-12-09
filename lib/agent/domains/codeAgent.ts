/**
 * LOT CODE Sovereign Software Engineering Agent
 * Fullstack, ReAct autonomous cycle, AST workspace indexing, and Unified Git Diffs.
 * Delegates execution directly to `LotCodeEngine.runTask`.
 */

import { LotCodeEngine, type LotCodeRunResult } from "../../agents/lotCodeEngine";
import { lotCodeWorkspace } from "../lotCodeWorkspace";
import type { ChatMessage } from "../modelClient";
import type { LotAgentMode } from "../modes";
import type { DiffVerificationSummary } from "../selfHealingLoop";
import { VirtualWorkspace } from "../../workspace/virtualWorkspace";

export interface CodeAgentTask {
  instruction: string;
  files?: string[];
  context?: string;
  workspaceFiles?: Record<string, string>;
  mode?: LotAgentMode;
  autoApply?: boolean;
  complete?: (messages: ChatMessage[]) => Promise<string>;
}

export interface CodeAgentResult {
  plan: string[];
  diffs: string;
  modifiedFiles: string[];
  selfVerification: string;
  success?: boolean;
  summary?: string;
  verification?: DiffVerificationSummary;
  generatedDiffs?: LotCodeRunResult["generatedDiffs"];
  transactionId?: string;
}

export class LotCodeAgent {
  public name = "LOT CODE";
  public description = "Autonomous Software Engineering & Fullstack Agent";

  public async execute(task: CodeAgentTask): Promise<CodeAgentResult> {
    if (!task.instruction || !task.instruction.trim()) {
      return {
        plan: [],
        diffs: "",
        modifiedFiles: [],
        selfVerification: "No instruction provided.",
        success: false,
        summary: "No instruction provided.",
      };
    }

    const initialFiles: Record<string, string> = {
      ...(task.workspaceFiles ?? lotCodeWorkspace.getAllFiles()),
    };

    const workspace = new VirtualWorkspace(initialFiles);
    const fullPrompt = task.context
      ? `${task.instruction.trim()}\n\nContext:\n${task.context.trim()}`
      : task.instruction.trim();

    const runResult = await LotCodeEngine.runTask({
      prompt: fullPrompt,
      mode: task.mode ?? "act",
      workspace,
      targetFiles: task.files,
      autoApply: task.autoApply ?? false,
      complete: task.complete,
    });

    const plan = runResult.steps
      .filter((s) => s.type === "plan_step" || s.type === "thought")
      .map((s) => s.message)
      .filter(Boolean);

    const diffs = runResult.generatedDiffs.map((d) => d.diff).filter(Boolean).join("\n\n");
    const modifiedFiles = Array.from(
      new Set(
        runResult.generatedDiffs.map((d) => d.filePath).filter(Boolean)
      )
    );

    const verificationStatus = runResult.verification
      ? `Verification ${runResult.verification.status} (syntax=${runResult.verification.syntaxOk}, lintTypecheck=${runResult.verification.lintTypecheckOk}, tests=${runResult.verification.testsOk})`
      : runResult.summary;

    return {
      plan: plan.length > 0 ? plan : [runResult.summary || "Completed task analysis."],
      diffs,
      modifiedFiles,
      selfVerification: verificationStatus,
      success: runResult.success,
      summary: runResult.summary,
      verification: runResult.verification,
      generatedDiffs: runResult.generatedDiffs,
      transactionId: runResult.transactionId,
    };
  }
}

export const lotCodeAgent = new LotCodeAgent();
