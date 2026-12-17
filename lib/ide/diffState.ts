// lib/ide/diffState.ts
/**
 * Browser-safe surgical diff, hunk review, and multi-turn transaction state manager.
 * Zero Node built-in imports so Next.js client components can bundle it directly.
 */

import type { AgentFile, AgentStep } from "@/lib/lotSuperAgent";
import type { DiffVerificationSummary } from "@/lib/agent/selfHealingLoop";
import type {
  CodingCheckpointRef,
  CodingDiffHunk,
  CodingHunkStatus,
  CodingStreamEvent,
} from "@/lib/agent/codingStreamProtocol";
import {
  applySingleHunk,
  parseSearchReplaceHunks,
  type DiffHunk,
} from "@/lib/diff/diffEngine";

export interface IdeFileDiffRecord {
  path: string;
  operation: "create" | "modify" | "delete";
  baseContent: string;
  hunks: CodingDiffHunk[];
  requiresApproval: boolean;
  applied: boolean;
  snapshotId?: string;
  verification?: DiffVerificationSummary;
  proposedContent?: string;
}

export interface IdeWorkspaceTransaction {
  transactionId: string;
  label: string;
  createdAt: number;
  baseFiles: Record<string, AgentFile>;
  checkpoints: CodingCheckpointRef[];
}

export interface IdeAgentSessionState {
  files: Record<string, AgentFile>;
  baseFiles: Record<string, AgentFile>;
  fileDiffs: Record<string, IdeFileDiffRecord>;
  planSteps: AgentStep[];
  timeline: CodingStreamEvent[];
  transactions: IdeWorkspaceTransaction[];
  pendingHitl: Extract<CodingStreamEvent, { type: "hitl_request" }> | null;
  verification: DiffVerificationSummary | null;
  fallbackUsed?: boolean;
  verificationOutput?: { stdout?: string; stderr?: string };
}

export function createInitialIdeSessionState(
  initialFiles: Record<string, AgentFile> = {}
): IdeAgentSessionState {
  const cloned = cloneAgentFiles(initialFiles);
  return {
    files: cloned,
    baseFiles: cloneAgentFiles(cloned),
    fileDiffs: {},
    planSteps: [],
    timeline: [],
    transactions: [],
    pendingHitl: null,
    verification: null,
    fallbackUsed: false,
  };
}

export function beginIdeTransaction(
  state: IdeAgentSessionState,
  label: string,
  transactionId?: string
): IdeAgentSessionState {
  const tx: IdeWorkspaceTransaction = {
    transactionId:
      transactionId || `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    label,
    createdAt: Date.now(),
    baseFiles: cloneAgentFiles(state.files),
    checkpoints: [],
  };

  return {
    ...state,
    baseFiles: cloneAgentFiles(state.files),
    fileDiffs: {},
    pendingHitl: null,
    transactions: [...state.transactions.slice(-15), tx],
  };
}

/**
 * Session Fork helper: isolates a full deep-cloned IDE workspace state for speculative
 * branching without mutating the parent session's files or pending diffs.
 */
export function forkIdeSessionState(
  state: IdeAgentSessionState,
  forkLabel: string = "Forked session"
): IdeAgentSessionState {
  return {
    files: cloneAgentFiles(state.files),
    baseFiles: cloneAgentFiles(state.baseFiles),
    fileDiffs: Object.fromEntries(
      Object.entries(state.fileDiffs).map(([path, rec]) => [
        path,
        {
          ...rec,
          hunks: rec.hunks.map((h) => ({ ...h })),
        },
      ])
    ),
    planSteps: state.planSteps.map((s) => ({ ...s })),
    timeline: [...state.timeline],
    transactions: [
      ...state.transactions.slice(-14).map((t) => ({
        ...t,
        baseFiles: cloneAgentFiles(t.baseFiles),
        checkpoints: t.checkpoints.map((c) => ({ ...c })),
      })),
      {
        transactionId: `fork-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        label: forkLabel,
        createdAt: Date.now(),
        baseFiles: cloneAgentFiles(state.files),
        checkpoints: [],
      },
    ],
    pendingHitl: state.pendingHitl ? { ...state.pendingHitl } : null,
    verification: state.verification ? { ...state.verification, errors: [...state.verification.errors] } : null,
    fallbackUsed: state.fallbackUsed,
    verificationOutput: state.verificationOutput ? { ...state.verificationOutput } : undefined,
  };
}

function cloneAgentFiles(
  files: Record<string, AgentFile>
): Record<string, AgentFile> {
  const out: Record<string, AgentFile> = {};
  for (const [k, v] of Object.entries(files || {})) {
    if (v) {
      out[k] = { ...v };
    }
  }
  return out;
}

function inferLanguage(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase();
  return ext || "txt";
}

function toEngineHunk(hunk: CodingDiffHunk): DiffHunk {
  return {
    id: hunk.id,
    filePath: hunk.filePath,
    hunkIndex: hunk.hunkIndex,
    searchBlock: hunk.searchBlock,
    replaceBlock: hunk.replaceBlock,
    matchedRange: hunk.matchedRange,
    matchType: hunk.matchType,
    confidence: hunk.confidence,
    status: hunk.status,
  };
}

function normalizeCodingHunk(
  h: Partial<CodingDiffHunk> & { searchBlock: string; replaceBlock: string },
  filePath: string,
  fallbackIndex: number,
  defaultStatus: CodingHunkStatus = "pending"
): CodingDiffHunk {
  const hunkIndex = typeof h.hunkIndex === "number" ? h.hunkIndex : fallbackIndex;
  const oldLines = Array.isArray(h.oldLines)
    ? h.oldLines
    : h.searchBlock
    ? h.searchBlock.split(/\r?\n/)
    : [];
  const newLines = Array.isArray(h.newLines)
    ? h.newLines
    : h.replaceBlock
    ? h.replaceBlock.split(/\r?\n/)
    : [];

  return {
    id: h.id || `hunk-${filePath}-${hunkIndex}`,
    filePath: h.filePath || filePath,
    hunkIndex,
    searchBlock: h.searchBlock,
    replaceBlock: h.replaceBlock,
    oldLines,
    newLines,
    matchedRange: h.matchedRange,
    matchType: h.matchType,
    confidence: typeof h.confidence === "number" ? h.confidence : 1,
    status: h.status || defaultStatus,
  };
}

/**
 * Recomputes a single file's content strictly from its base snapshot plus all
 * non-rejected hunks applied in hunkIndex order.
 * Rejecting Hunk #2 preserves accepted/pending Hunk #1 cleanly.
 */
function recomputeFileFromRecord(
  baseFiles: Record<string, AgentFile>,
  currentFiles: Record<string, AgentFile>,
  record: IdeFileDiffRecord
): Record<string, AgentFile> {
  const nextFiles = { ...currentFiles };
  const filePath = record.path;
  const baseFile = baseFiles[filePath];
  const baseContent = baseFile ? baseFile.content : record.baseContent ?? "";

  const sortedHunks = [...record.hunks].sort(
    (a, b) => a.hunkIndex - b.hunkIndex
  );
  const activeHunks = sortedHunks.filter(
    (h) => h.status !== "rejected" && h.status !== "streaming"
  );

  // If the diff is a file deletion and at least one hunk (or no hunks) isn't rejected
  if (record.operation === "delete") {
    const allRejected =
      sortedHunks.length > 0 && sortedHunks.every((h) => h.status === "rejected");
    if (allRejected) {
      if (baseFile) {
        nextFiles[filePath] = { ...baseFile };
      }
    } else {
      delete nextFiles[filePath];
    }
    return nextFiles;
  }

  // If this was a newly created file and all hunks were rejected, remove it if absent from baseFiles
  if (
    record.operation === "create" &&
    !baseFile &&
    sortedHunks.length > 0 &&
    activeHunks.length === 0
  ) {
    delete nextFiles[filePath];
    return nextFiles;
  }

  let content = baseContent;
  let lastMatchedLine = 0;
  let allAppliedCleanly = true;

  for (const hunk of activeHunks) {
    if (hunk.searchBlock === "" && content === "") {
      content = hunk.replaceBlock;
      lastMatchedLine = Math.max(0, hunk.replaceBlock.split(/\r?\n/).length);
      continue;
    }

    if (hunk.searchBlock === "" && content !== "") {
      if (
        (record.operation === "create" && activeHunks.length === 1) ||
        (record.proposedContent !== undefined && record.proposedContent === hunk.replaceBlock)
      ) {
        content = hunk.replaceBlock;
      } else {
        content = `${content}\n${hunk.replaceBlock}`;
      }
      continue;
    }

    // Try with rolling cursor first, then retry from start if an earlier hunk was rejected
    let res = applySingleHunk(content, toEngineHunk(hunk), lastMatchedLine);
    if (!res.success && lastMatchedLine > 0) {
      res = applySingleHunk(content, toEngineHunk(hunk), 0);
    }

    if (res.success) {
      content = res.updatedContent;
      if (res.matchedHunk?.matchedRange) {
        lastMatchedLine = Math.max(0, res.matchedHunk.matchedRange.startLine - 1);
      }
    } else {
      allAppliedCleanly = false;
    }
  }

  // Fallback for full-file patches where proposedContent was supplied and nothing is rejected
  if (
    !allAppliedCleanly &&
    record.proposedContent !== undefined &&
    sortedHunks.every((h) => h.status !== "rejected")
  ) {
    content = record.proposedContent;
  }

  nextFiles[filePath] = {
    path: filePath,
    content,
    language:
      currentFiles[filePath]?.language ||
      baseFile?.language ||
      inferLanguage(filePath),
    lastModified: Date.now(),
  };

  return nextFiles;
}

function attachCheckpointToTransactions(
  transactions: IdeWorkspaceTransaction[],
  checkpoint: CodingCheckpointRef,
  fallbackBaseFiles: Record<string, AgentFile>
): IdeWorkspaceTransaction[] {
  if (transactions.length === 0) {
    return [
      {
        transactionId: checkpoint.transactionId,
        label: checkpoint.label,
        createdAt: checkpoint.createdAt,
        baseFiles: cloneAgentFiles(fallbackBaseFiles),
        checkpoints: [checkpoint],
      },
    ];
  }

  const idx = transactions.findIndex(
    (t) => t.transactionId === checkpoint.transactionId
  );
  if (idx >= 0) {
    return transactions.map((t, i) =>
      i === idx
        ? {
            ...t,
            checkpoints: t.checkpoints.some(
              (c) =>
                c.transactionId === checkpoint.transactionId &&
                c.createdAt === checkpoint.createdAt
            )
              ? t.checkpoints
              : [...t.checkpoints, checkpoint],
          }
        : t
    );
  }

  // Attach to latest active transaction
  const lastIdx = transactions.length - 1;
  return transactions.map((t, i) =>
    i === lastIdx
      ? { ...t, checkpoints: [...t.checkpoints, checkpoint] }
      : t
  );
}

export function applyCodingStreamEvent(
  state: IdeAgentSessionState,
  event: CodingStreamEvent
): IdeAgentSessionState {
  const nextTimeline = [...state.timeline, event];

  switch (event.type) {
    case "metadata": {
      return {
        ...state,
        timeline: nextTimeline,
        fallbackUsed: event.fallbackUsed,
      };
    }

    case "plan_step": {
      const normalizedStatus: AgentStep["status"] =
        event.step.status === "pending" ? "running" : event.step.status;
      const existingIdx = state.planSteps.findIndex(
        (s) => s.id === event.step.id
      );
      const nextStep: AgentStep = {
        id: event.step.id,
        label: event.step.label,
        status: normalizedStatus,
      };
      const nextPlanSteps =
        existingIdx >= 0
          ? state.planSteps.map((s, i) => (i === existingIdx ? nextStep : s))
          : [...state.planSteps, nextStep];

      return {
        ...state,
        planSteps: nextPlanSteps,
        timeline: nextTimeline,
      };
    }

    case "diff_hunk": {
      const filePath = event.patch.filePath || event.hunk.filePath;
      const nextBaseFiles = { ...state.baseFiles };
      if (!nextBaseFiles[filePath] && state.files[filePath] && !state.fileDiffs[filePath]) {
        nextBaseFiles[filePath] = { ...state.files[filePath] };
      }

      const existingRecord = state.fileDiffs[filePath];
      const baseContent =
        nextBaseFiles[filePath]?.content ??
        existingRecord?.baseContent ??
        event.patch.baseContent ??
        "";

      const incomingHunk = normalizeCodingHunk(
        event.hunk,
        filePath,
        event.hunk.hunkIndex ?? 0,
        event.patch.requiresApproval === false && event.patch.applied
          ? "accepted"
          : event.hunk.status || "pending"
      );

      const prevHunks = existingRecord ? [...existingRecord.hunks] : [];
      const matchIdx = prevHunks.findIndex((h) => h.id === incomingHunk.id);
      if (matchIdx >= 0) {
        // Preserve user's explicit accept/reject decision if already reviewed
        const existingStatus = prevHunks[matchIdx].status;
        const resolvedStatus =
          existingStatus === "accepted" || existingStatus === "rejected"
            ? existingStatus
            : incomingHunk.status;
        prevHunks[matchIdx] = { ...incomingHunk, status: resolvedStatus };
      } else {
        prevHunks.push(incomingHunk);
      }

      const nextRecord: IdeFileDiffRecord = {
        path: filePath,
        operation: event.patch.operation || existingRecord?.operation || "modify",
        baseContent,
        hunks: prevHunks,
        requiresApproval: event.patch.requiresApproval,
        applied: event.patch.applied,
        snapshotId: event.patch.snapshotId ?? existingRecord?.snapshotId,
        verification: event.patch.verification ?? existingRecord?.verification,
        proposedContent:
          event.patch.proposedContent ?? existingRecord?.proposedContent,
      };

      const nextFiles = recomputeFileFromRecord(
        nextBaseFiles,
        state.files,
        nextRecord
      );

      return {
        ...state,
        files: nextFiles,
        baseFiles: nextBaseFiles,
        fileDiffs: {
          ...state.fileDiffs,
          [filePath]: nextRecord,
        },
        verification:
          event.patch.verification ?? state.verification,
        timeline: nextTimeline,
      };
    }

    case "diff_generated": {
      const { diffBlock } = event;
      const filePath = diffBlock.filePath;
      const nextBaseFiles = { ...state.baseFiles };
      if (!nextBaseFiles[filePath] && state.files[filePath] && !state.fileDiffs[filePath]) {
        nextBaseFiles[filePath] = { ...state.files[filePath] };
      }

      const existedBefore =
        Boolean(nextBaseFiles[filePath]) ||
        state.fileDiffs[filePath]?.operation === "modify";
      const baseContent =
        nextBaseFiles[filePath]?.content ??
        state.fileDiffs[filePath]?.baseContent ??
        "";

      const defaultStatus: CodingHunkStatus =
        diffBlock.requiresApproval === false && diffBlock.applied
          ? "accepted"
          : "pending";

      let hunks: CodingDiffHunk[] = [];
      if (Array.isArray(diffBlock.hunks) && diffBlock.hunks.length > 0) {
        hunks = diffBlock.hunks.map((h, i) =>
          normalizeCodingHunk(h, filePath, i, defaultStatus)
        );
      } else if (diffBlock.diff) {
        const parsed = parseSearchReplaceHunks(diffBlock.diff, filePath);
        hunks = parsed.map((h, i) =>
          normalizeCodingHunk(
            {
              ...h,
              id: `hunk-${filePath}-${i}`,
            },
            filePath,
            i,
            defaultStatus
          )
        );
      }

      if (hunks.length === 0 && diffBlock.newContent !== undefined) {
        hunks = [
          normalizeCodingHunk(
            {
              id: `hunk-${filePath}-0`,
              filePath,
              hunkIndex: 0,
              searchBlock: baseContent,
              replaceBlock: diffBlock.newContent,
              confidence: 1,
              status: defaultStatus,
            },
            filePath,
            0,
            defaultStatus
          ),
        ];
      }

      // Preserve user's prior decisions if re-emitted for the same hunk IDs
      const prevRecord = state.fileDiffs[filePath];
      if (prevRecord) {
        const prevById = new Map(prevRecord.hunks.map((h) => [h.id, h.status]));
        hunks = hunks.map((h) => {
          const prevStatus = prevById.get(h.id);
          if (prevStatus === "accepted" || prevStatus === "rejected") {
            return { ...h, status: prevStatus };
          }
          return h;
        });
      }

      const operation: IdeFileDiffRecord["operation"] = existedBefore
        ? diffBlock.newContent === "" && baseContent !== ""
          ? "delete"
          : "modify"
        : "create";

      const nextRecord: IdeFileDiffRecord = {
        path: filePath,
        operation,
        baseContent,
        hunks,
        requiresApproval: diffBlock.requiresApproval,
        applied: diffBlock.applied,
        snapshotId: diffBlock.snapshotId ?? prevRecord?.snapshotId,
        verification:
          diffBlock.verification ?? event.verification ?? prevRecord?.verification,
        proposedContent: diffBlock.newContent,
      };

      const nextFiles = recomputeFileFromRecord(
        nextBaseFiles,
        state.files,
        nextRecord
      );

      return {
        ...state,
        files: nextFiles,
        baseFiles: nextBaseFiles,
        fileDiffs: {
          ...state.fileDiffs,
          [filePath]: nextRecord,
        },
        verification:
          event.verification ?? diffBlock.verification ?? state.verification,
        timeline: nextTimeline,
      };
    }

    case "verification": {
      return {
        ...state,
        verification: event.verification,
        verificationOutput: {
          stdout: event.stdout,
          stderr: event.stderr,
        },
        timeline: nextTimeline,
      };
    }

    case "checkpoint": {
      return {
        ...state,
        transactions: attachCheckpointToTransactions(
          state.transactions,
          event.checkpoint,
          state.baseFiles
        ),
        timeline: nextTimeline,
      };
    }

    case "hitl_request": {
      return {
        ...state,
        pendingHitl: event,
        timeline: nextTimeline,
      };
    }

    case "done": {
      const nextTransactions = event.checkpoint
        ? attachCheckpointToTransactions(
            state.transactions,
            event.checkpoint,
            state.baseFiles
          )
        : state.transactions;
      return {
        ...state,
        transactions: nextTransactions,
        pendingHitl: null,
        timeline: nextTimeline,
      };
    }

    case "thought":
    case "tool_call":
    case "tool_result":
    case "delta":
    case "error":
    default: {
      return {
        ...state,
        timeline: nextTimeline,
      };
    }
  }
}

export function setHunkStatus(
  state: IdeAgentSessionState,
  filePath: string,
  hunkId: string,
  status: Exclude<CodingHunkStatus, "streaming">
): IdeAgentSessionState {
  const existing = state.fileDiffs[filePath];
  if (!existing) {
    return state;
  }

  let changed = false;
  const nextHunks = existing.hunks.map((h) => {
    if (h.id === hunkId) {
      changed = true;
      return { ...h, status };
    }
    return h;
  });

  if (!changed) {
    return state;
  }

  const allAccepted =
    nextHunks.length > 0 && nextHunks.every((h) => h.status === "accepted");

  const nextRecord: IdeFileDiffRecord = {
    ...existing,
    hunks: nextHunks,
    applied: allAccepted ? true : existing.applied,
  };

  const nextFiles = recomputeFileFromRecord(
    state.baseFiles,
    state.files,
    nextRecord
  );

  return {
    ...state,
    files: nextFiles,
    fileDiffs: {
      ...state.fileDiffs,
      [filePath]: nextRecord,
    },
  };
}

export function setAllHunksStatus(
  state: IdeAgentSessionState,
  status: "accepted" | "rejected"
): IdeAgentSessionState {
  let nextFiles = { ...state.files };
  const nextFileDiffs: Record<string, IdeFileDiffRecord> = {};

  for (const [filePath, record] of Object.entries(state.fileDiffs)) {
    const nextHunks = record.hunks.map((h) => ({ ...h, status }));
    const nextRecord: IdeFileDiffRecord = {
      ...record,
      hunks: nextHunks,
      applied: status === "accepted",
      requiresApproval: status === "accepted" ? false : record.requiresApproval,
    };
    nextFileDiffs[filePath] = nextRecord;
    nextFiles = recomputeFileFromRecord(
      state.baseFiles,
      nextFiles,
      nextRecord
    );
  }

  return {
    ...state,
    files: nextFiles,
    fileDiffs: nextFileDiffs,
  };
}

export function rollbackTransaction(
  state: IdeAgentSessionState,
  filePath?: string
): IdeAgentSessionState {
  const topTx =
    state.transactions.length > 0
      ? state.transactions[state.transactions.length - 1]
      : null;

  if (filePath) {
    const snapshotSource = topTx ? topTx.baseFiles : state.baseFiles;
    const nextFiles = { ...state.files };
    const nextBaseFiles = { ...state.baseFiles };
    const nextFileDiffs = { ...state.fileDiffs };

    if (snapshotSource[filePath]) {
      nextFiles[filePath] = { ...snapshotSource[filePath] };
      nextBaseFiles[filePath] = { ...snapshotSource[filePath] };
    } else {
      delete nextFiles[filePath];
      delete nextBaseFiles[filePath];
    }
    delete nextFileDiffs[filePath];

    return {
      ...state,
      files: nextFiles,
      baseFiles: nextBaseFiles,
      fileDiffs: nextFileDiffs,
    };
  }

  if (topTx) {
    const restored = cloneAgentFiles(topTx.baseFiles);
    const remaining = state.transactions.slice(0, -1);
    return {
      ...state,
      files: restored,
      baseFiles: cloneAgentFiles(restored),
      fileDiffs: {},
      pendingHitl: null,
      transactions: remaining,
    };
  }

  if (Object.keys(state.baseFiles).length > 0 || Object.keys(state.fileDiffs).length > 0) {
    const restored = cloneAgentFiles(state.baseFiles);
    return {
      ...state,
      files: restored,
      fileDiffs: {},
      pendingHitl: null,
    };
  }

  return state;
}

export function toLotAgentIdeDiffs(
  state: IdeAgentSessionState
): IdeFileDiffRecord[] {
  return Object.values(state.fileDiffs);
}

/**
 * Applies an external or chat-originated code patch (e.g. DiffViewer Accept)
 * into the IDE session so it appears immediately in both Code (N) and Diffs (N)
 * with hunk tracking and 1-click rollback support.
 */
export function applyExternalPatchToSession(
  state: IdeAgentSessionState,
  filePath: string,
  content: string
): IdeAgentSessionState {
  const normalizedPath = (filePath || "src/App.tsx").trim() || "src/App.tsx";
  const nextBaseFiles = { ...state.baseFiles };
  if (!nextBaseFiles[normalizedPath] && state.files[normalizedPath]) {
    nextBaseFiles[normalizedPath] = { ...state.files[normalizedPath] };
  }

  const existedBefore = Boolean(nextBaseFiles[normalizedPath]);
  const baseContent =
    nextBaseFiles[normalizedPath]?.content ??
    state.fileDiffs[normalizedPath]?.baseContent ??
    "";

  const nextTransactions =
    state.transactions.length > 0
      ? state.transactions
      : [
          {
            transactionId: `tx-chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            label: `Chat patch: ${normalizedPath}`,
            createdAt: Date.now(),
            baseFiles: cloneAgentFiles(state.files),
            checkpoints: [],
          },
        ];

  const hunk = normalizeCodingHunk(
    {
      id: `hunk-${normalizedPath}-0`,
      filePath: normalizedPath,
      hunkIndex: 0,
      searchBlock: baseContent,
      replaceBlock: content,
      confidence: 1,
      status: "accepted",
    },
    normalizedPath,
    0,
    "accepted"
  );

  const operation: IdeFileDiffRecord["operation"] = existedBefore
    ? content === "" && baseContent !== ""
      ? "delete"
      : "modify"
    : "create";

  const nextRecord: IdeFileDiffRecord = {
    path: normalizedPath,
    operation,
    baseContent,
    hunks: [hunk],
    requiresApproval: false,
    applied: true,
    proposedContent: content,
  };

  const nextFiles = recomputeFileFromRecord(
    nextBaseFiles,
    state.files,
    nextRecord
  );

  return {
    ...state,
    files: nextFiles,
    baseFiles: nextBaseFiles,
    fileDiffs: {
      ...state.fileDiffs,
      [normalizedPath]: nextRecord,
    },
    transactions: nextTransactions,
  };
}

/**
 * Compatibility helper for legacy `<lotPlan>`, `<lotFile>`, and `<lotDiff>`
 * delta streams. Converts markup into surgical IdeFileDiffRecords without
 * clobbering existing accepted/rejected hunk statuses.
 */
export function applyLegacyMarkupToSession(
  state: IdeAgentSessionState,
  rawStream: string
): { nextState: IdeAgentSessionState; cleanChatText: string } {
  const safeRaw = typeof rawStream === "string" ? rawStream : "";
  let nextState = state;

  // 1. <lotPlan>
  const planMatch = safeRaw.match(/<lotPlan>([\s\S]*?)(?:<\/lotPlan>|$)/i);
  if (planMatch) {
    const lines = planMatch[1]
      .split("\n")
      .map((l) => l.replace(/^[-*•\d.)\s]+/, "").trim())
      .filter(Boolean);
    const isClosed = /<\/lotPlan>/i.test(safeRaw);
    nextState = {
      ...nextState,
      planSteps: lines.map((label, idx) => ({
        id: `step-${idx}`,
        label,
        status: isClosed ? "done" : "running",
      })),
    };
  }

  // 2. <lotFile>
  const fileRegex =
    /<lotFile\s+path="([^"]+)"(?:\s+language="([^"]+)")?>([\s\S]*?)(?:<\/lotFile>|$)/gi;
  let fileMatch: RegExpExecArray | null;
  while ((fileMatch = fileRegex.exec(safeRaw)) !== null) {
    const filePath = fileMatch[1].trim();
    const content = fileMatch[3].trim();
    const baseContent = nextState.baseFiles[filePath]?.content ?? "";
    const existedBefore = Boolean(nextState.baseFiles[filePath]);
    const prevRecord = nextState.fileDiffs[filePath];
    const prevHunkStatus = prevRecord?.hunks[0]?.status;
    const status: CodingHunkStatus =
      prevHunkStatus === "accepted" || prevHunkStatus === "rejected"
        ? prevHunkStatus
        : "pending";

    const hunk = normalizeCodingHunk(
      {
        id: `hunk-${filePath}-0`,
        filePath,
        hunkIndex: 0,
        searchBlock: baseContent,
        replaceBlock: content,
        confidence: 1,
        status,
      },
      filePath,
      0,
      status
    );

    const record: IdeFileDiffRecord = {
      path: filePath,
      operation: existedBefore ? "modify" : "create",
      baseContent,
      hunks: [hunk],
      requiresApproval: true,
      applied: status === "accepted",
      proposedContent: content,
    };

    const nextFiles = recomputeFileFromRecord(
      nextState.baseFiles,
      nextState.files,
      record
    );
    nextState = {
      ...nextState,
      files: nextFiles,
      fileDiffs: {
        ...nextState.fileDiffs,
        [filePath]: record,
      },
    };
  }

  // 3. <lotDiff>
  const diffRegex = /<lotDiff\s+path="([^"]+)">([\s\S]*?)(?:<\/lotDiff>|$)/gi;
  let diffMatch: RegExpExecArray | null;
  while ((diffMatch = diffRegex.exec(safeRaw)) !== null) {
    const filePath = diffMatch[1].trim();
    const diffBody = diffMatch[2];
    const nextBaseFiles = { ...nextState.baseFiles };
    if (!nextBaseFiles[filePath] && nextState.files[filePath] && !nextState.fileDiffs[filePath]) {
      nextBaseFiles[filePath] = { ...nextState.files[filePath] };
    }
    const baseContent = nextBaseFiles[filePath]?.content ?? "";
    const parsedHunks = parseSearchReplaceHunks(diffBody, filePath);
    if (parsedHunks.length === 0) continue;

    const prevRecord = nextState.fileDiffs[filePath];
    const prevById = new Map(
      (prevRecord?.hunks || []).map((h) => [h.id, h.status])
    );

    const hunks = parsedHunks.map((h, i) => {
      const id = `hunk-${filePath}-${i}`;
      const existingStatus = prevById.get(id);
      const status: CodingHunkStatus =
        existingStatus === "accepted" || existingStatus === "rejected"
          ? existingStatus
          : "pending";
      return normalizeCodingHunk({ ...h, id, status }, filePath, i, status);
    });

    const record: IdeFileDiffRecord = {
      path: filePath,
      operation: nextBaseFiles[filePath] ? "modify" : "create",
      baseContent,
      hunks,
      requiresApproval: true,
      applied: hunks.every((h) => h.status === "accepted"),
    };

    const nextFiles = recomputeFileFromRecord(
      nextBaseFiles,
      nextState.files,
      record
    );
    nextState = {
      ...nextState,
      files: nextFiles,
      baseFiles: nextBaseFiles,
      fileDiffs: {
        ...nextState.fileDiffs,
        [filePath]: record,
      },
    };
  }

  const cleanChatText = safeRaw
    .replace(/<lotPlan>[\s\S]*?(?:<\/lotPlan>|$)/gi, "")
    .replace(
      /<lotFile\s+path="([^"]+)"[^>]*>[\s\S]*?(?:<\/lotFile>|$)/gi,
      "\n✅ **Synthesized File:** `$1`\n"
    )
    .replace(
      /<lotDiff\s+path="([^"]+)">[\s\S]*?(?:<\/lotDiff>|$)/gi,
      "\n⚡ **Prepared Surgical Diff:** `$1`\n"
    )
    .replace(/\[FOLLOWUPS:[\s\S]*$/i, "")
    .trim();

  return { nextState, cleanChatText };
}
