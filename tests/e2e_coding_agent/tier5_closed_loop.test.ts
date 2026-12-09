/**
 * TIER 5: Closed-Loop Coding Agent Integration & Protocol Verification (T5-01 .. T5-10)
 * Covers:
 *  - Multi-step LotCodeEngine ReAct loop: search_code -> read_file -> run_bash fail ->
 *    edit_file SEARCH/REPLACE -> bounded repairCallback self-heal -> run_bash pass -> finish
 *  - Bounded repairCallback & repairRunner termination guarantees
 *  - Surgical per-hunk accept/reject via lib/ide/diffState.ts (no whole-file clobber)
 *  - Multi-file RollbackManager transaction checkpoint & rollback across created + modified files
 *  - codingStreamProtocol SSE contract & backward-compatible { delta } validation across
 *    /api/agent/lot-code, /api/agent, /api/agent/lot-code/approve, and non-mocked LotCodeAgent.execute
 *  - lib/ide/previewBundler.ts multi-file bundle assembly + LOT_CONSOLE_LOG / LOT_RUNTIME_ERROR bridge
 */

import * as fs from "fs";
import * as path from "path";
import {
  assert,
  assertDefined,
  assertEqual,
  assertFalse,
  assertIncludes,
  assertNotIncludes,
  assertTrue,
  createMockNextRequest,
  registerTest,
  restoreMockFetch,
  setupMockFetch,
} from "./framework";
import {
  fileExistsInRepo,
  loadContractModule,
  readRepoFile,
} from "./contractLoader";
import { withTempDir } from "./tempWorkspace";
import { parseSseStream } from "./sseClient";
import { getRuntimeServerState, invokeRouteOrLive } from "./serverManager";
import {
  assertNoWatermarks,
  FORBIDDEN_OUTPUT_WATERMARKS,
  getAuthBundleForApi,
  loadWorkspaceClass,
} from "./testHelpers";

const TIER_5 = 5 as unknown as 4;

const NODE_BUILTIN_IMPORT_RE =
  /\b(?:from\s+["'](?:node:)?(?:fs|path|child_process|os|net|tls|http|https|module|worker_threads)["']|require\(\s*["'](?:node:)?(?:fs|path|child_process|os|net|tls|http|https|module|worker_threads)["']\s*\))/;

const CANONICAL_STREAM_EVENT_TYPES = [
  "metadata",
  "plan_step",
  "thought",
  "tool_call",
  "tool_result",
  "diff_hunk",
  "diff_generated",
  "verification",
  "checkpoint",
  "hitl_request",
  "delta",
  "error",
  "done",
] as const;

function resolvePreviewBundlerFn(
  mod: Record<string, any>
): ((files: Record<string, any>) => unknown) | null {
  const candidateNames = [
    "assemblePreviewHtml",
    "buildPreviewBundle",
    "bundlePreviewFiles",
    "assembleMultiFilePreview",
    "buildPreviewHtml",
    "createPreviewBundle",
    "createPreviewSrcDoc",
    "assemblePreviewBundle",
    "default",
  ];
  for (const name of candidateNames) {
    if (typeof mod[name] === "function") {
      return mod[name];
    }
  }
  for (const val of Object.values(mod)) {
    if (typeof val === "function") {
      return val as (files: Record<string, any>) => unknown;
    }
  }
  return null;
}

function createBaseIdeSessionState(
  mod: Record<string, any>,
  initialFiles: Record<string, { path: string; content: string; language: string }>
): Record<string, any> {
  if (typeof mod.createInitialIdeSessionState === "function") {
    return mod.createInitialIdeSessionState(initialFiles);
  }
  const clonedFiles: Record<string, { path: string; content: string; language: string }> = {};
  const clonedBase: Record<string, { path: string; content: string; language: string }> = {};
  for (const [k, v] of Object.entries(initialFiles)) {
    clonedFiles[k] = { ...v };
    clonedBase[k] = { ...v };
  }
  return {
    files: clonedFiles,
    baseFiles: clonedBase,
    fileDiffs: {},
    planSteps: [],
    timeline: [],
    transactions: [],
    pendingHitl: null,
    verification: null,
  };
}

registerTest({
  id: "T5-01",
  tier: TIER_5,
  feature: "T5-01: LotCodeEngine Multi-Step Self-Heal Loop",
  description:
    "LotCodeEngine runs search_code -> read_file -> run_bash fail -> edit_file SEARCH/REPLACE -> bounded repairCallback heal -> run_bash pass",
  fn: async () => {
    const engineMod = await loadContractModule<Record<string, any>>(
      "lib/agents/lotCodeEngine.ts",
      ["LotCodeEngine"]
    );
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");

    await withTempDir(
      async (dir) => {
        const ws = new LocalFilesystemWorkspace(dir);
        let turn = 0;
        let repairCalls = 0;
        const observedEvents: Array<Record<string, any>> = [];

        const complete = async () => {
          turn++;
          if (turn === 1) {
            return `<thought>Locate the multiply bug via search_code.</thought><action name="search_code" query="return a + b"></action>`;
          }
          if (turn === 2) {
            return `<thought>Read src/calc.js before editing.</thought><action name="read_file" path="src/calc.js"></action>`;
          }
          if (turn === 3) {
            return `<thought>Run baseline tests to confirm reproduction.</thought><action name="run_bash" command="node test.js"></action>`;
          }
          if (turn === 4) {
            return (
              `<thought>Apply SEARCH/REPLACE edit to src/calc.js.</thought>` +
              `<action name="edit_file" path="src/calc.js">\n` +
              `<<<<<<< SEARCH\n` +
              `  return a + b;\n` +
              `=======\n` +
              `  return a + b + 1;\n` +
              `>>>>>>> REPLACE\n` +
              `</action>`
            );
          }
          if (turn === 5) {
            return `<thought>Verify tests pass after bounded repair.</thought><action name="run_bash" command="node test.js"></action>`;
          }
          return `<thought>All tests pass.</thought><action name="finish">Fixed multiply in src/calc.js and verified node test.js passes.</action>`;
        };

        const repairCallback = async (ctx: Record<string, any>) => {
          repairCalls++;
          assertEqual(ctx.failedStage, "tests", "Expected repairCallback to receive tests failure stage");
          assert(ctx.errors.length > 0, "Expected test failure details in repairCallback context");
          return [
            "<<<<<<< SEARCH",
            "  return a + b + 1;",
            "=======",
            "  return a * b;",
            ">>>>>>> REPLACE",
          ].join("\n");
        };

        const result = await engineMod.LotCodeEngine.runTask({
          prompt: "Fix multiply(a, b) in src/calc.js so node test.js passes.",
          mode: "auto",
          workspace: ws,
          autoApply: true,
          stage2Confirmed: true,
          runVerification: true,
          maxIterations: 8,
          complete,
          verificationOptions: {
            maxAttempts: 2,
            testCommand: "node test.js",
            skipLintTypecheck: true,
            repairCallback,
          },
          onEvent: (ev: Record<string, any>) => observedEvents.push(ev),
        });

        assertTrue(result.success, "LotCodeEngine closed loop must succeed");
        assertEqual(repairCalls, 1, "Bounded repairCallback should heal on first repair attempt");
        assertEqual(result.verification?.status, "passed", "Verification status must be passed");
        assertTrue(result.verification?.testsOk, "Tests stage must pass after repair");

        const toolSequence = observedEvents
          .filter((e) => e.type === "tool_call")
          .map((e) => e.toolName);
        assertEqual(
          toolSequence,
          ["search_code", "read_file", "run_bash", "edit_file", "run_bash"],
          "Tool sequence must match search_code -> read_file -> run_bash -> edit_file -> run_bash"
        );

        const bashResults = observedEvents
          .filter((e) => e.type === "tool_result" && e.toolName === "run_bash")
          .map((e) => String(e.message || ""));
        assertEqual(bashResults.length, 2, "Expected 2 run_bash tool_result events");
        assertNotIncludes(bashResults[0], "code 0", "Baseline run_bash must report test failure");
        assertIncludes(bashResults[1], "code 0", "Post-heal run_bash must exit with code 0");

        const finalDisk = fs.readFileSync(path.join(dir, "src/calc.js"), "utf-8");
        assertIncludes(finalDisk, "return a * b;");
        assertNotIncludes(finalDisk, "return a + b + 1;");
      },
      {
        "src/calc.js": "function multiply(a, b) {\n  return a + b;\n}\nmodule.exports = { multiply };\n",
        "test.js":
          "const assert = require('assert');\nconst { multiply } = require('./src/calc');\nassert.strictEqual(multiply(3, 4), 12);\nconsole.log('CALC_PASS');\n",
      }
    );
  },
});

registerTest({
  id: "T5-02",
  tier: TIER_5,
  feature: "T5-02: Bounded Self-Heal & RepairRunner",
  description:
    "executeSelfHealingLoop enforces bounded maxAttempts without infinite spin, and lib/agent/repairRunner.ts exports a bounded LLM repair factory",
  fn: async () => {
    const healMod = await loadContractModule<Record<string, any>>(
      "lib/agent/selfHealingLoop.ts",
      ["executeSelfHealingLoop"]
    );
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");

    await withTempDir(
      async (dir) => {
        const ws = new LocalFilesystemWorkspace(dir);
        let calls = 0;
        const brokenCode = "function add(a, b) {\n  return a - b;\n}\nmodule.exports = { add };\n";
        await ws.writeFile("src/add.js", brokenCode);

        const res = await healMod.executeSelfHealingLoop("src/add.js", brokenCode, {
          maxAttempts: 2,
          workspace: ws,
          testCommand: "node test.js",
          skipLintTypecheck: true,
          repairCallback: async () => {
            calls++;
            return "function add(a, b) {\n  return a - b - 1;\n}\nmodule.exports = { add };\n";
          },
        });

        assertFalse(res.healed, "Persistently failing tests must not report healed=true");
        assertEqual(res.attempts, 2, "Loop must halt cleanly at maxAttempts=2");
        assertEqual(calls, 1, "repairCallback should execute once between attempt 1 and attempt 2");
        assertEqual(res.verification.status, "failed");
      },
      {
        "src/add.js": "function add(a, b) {\n  return a - b;\n}\nmodule.exports = { add };\n",
        "test.js":
          "const assert = require('assert');\nconst { add } = require('./src/add');\nassert.strictEqual(add(2, 3), 5);\n",
      }
    );

    const repairMod = await loadContractModule<Record<string, any>>(
      "lib/agent/repairRunner.ts",
      []
    );
    const repairFn = Object.values(repairMod).find((v) => typeof v === "function");
    assertDefined(repairFn, "lib/agent/repairRunner.ts must export a repairCallback factory function");
  },
});

registerTest({
  id: "T5-03",
  tier: TIER_5,
  feature: "T5-03: Surgical Per-Hunk Accept/Reject (diffState)",
  description:
    "lib/ide/diffState.ts rejects Hunk #2 while preserving accepted Hunk #1 in the same file without whole-file clobber",
  fn: async () => {
    const diffStateSrc = readRepoFile("lib/ide/diffState.ts");
    assertFalse(
      NODE_BUILTIN_IMPORT_RE.test(diffStateSrc),
      "lib/ide/diffState.ts must remain 100% browser-safe (no Node built-in imports)"
    );

    const diffMod = await loadContractModule<Record<string, any>>("lib/ide/diffState.ts", [
      "applyCodingStreamEvent",
      "setHunkStatus",
      "setAllHunksStatus",
      "rollbackTransaction",
      "toLotAgentIdeDiffs",
    ]);

    const baseContent = [
      "export function alpha(): number {",
      "  return 1;",
      "}",
      "",
      "export function beta(): number {",
      "  return 2;",
      "}",
      "",
    ].join("\n");

    const proposedContent = [
      "export function alpha(): number {",
      "  return 101;",
      "}",
      "",
      "export function beta(): number {",
      "  return 202;",
      "}",
      "",
    ].join("\n");

    const hunk1 = {
      id: "hunk-1",
      filePath: "src/multi.ts",
      hunkIndex: 0,
      searchBlock: "export function alpha(): number {\n  return 1;\n}",
      replaceBlock: "export function alpha(): number {\n  return 101;\n}",
      oldLines: ["export function alpha(): number {", "  return 1;", "}"],
      newLines: ["export function alpha(): number {", "  return 101;", "}"],
      confidence: 1,
      status: "pending",
    };

    const hunk2 = {
      id: "hunk-2",
      filePath: "src/multi.ts",
      hunkIndex: 1,
      searchBlock: "export function beta(): number {\n  return 2;\n}",
      replaceBlock: "export function beta(): number {\n  return 202;\n}",
      oldLines: ["export function beta(): number {", "  return 2;", "}"],
      newLines: ["export function beta(): number {", "  return 202;", "}"],
      confidence: 1,
      status: "pending",
    };

    const patch = {
      filePath: "src/multi.ts",
      operation: "modify",
      hunks: [hunk1, hunk2],
      baseContent,
      proposedContent,
      unifiedDiff: "--- a/src/multi.ts\n+++ b/src/multi.ts\n@@ -1,7 +1,7 @@",
      requiresApproval: true,
      applied: false,
    };

    let state = createBaseIdeSessionState(diffMod, {
      "src/multi.ts": { path: "src/multi.ts", content: baseContent, language: "typescript" },
      "src/keep.ts": { path: "src/keep.ts", content: "export const keep = true;\n", language: "typescript" },
    });

    state = diffMod.applyCodingStreamEvent(state, {
      type: "diff_hunk",
      patch,
      hunk: hunk1,
      message: "Hunk 1 for src/multi.ts",
      timestamp: Date.now(),
    });
    state = diffMod.applyCodingStreamEvent(state, {
      type: "diff_hunk",
      patch,
      hunk: hunk2,
      message: "Hunk 2 for src/multi.ts",
      timestamp: Date.now(),
    });

    state = diffMod.setHunkStatus(state, "src/multi.ts", "hunk-1", "accepted");
    state = diffMod.setHunkStatus(state, "src/multi.ts", "hunk-2", "rejected");

    const updatedContent = String(state.files["src/multi.ts"]?.content || "");
    assertIncludes(updatedContent, "return 101;", "Accepted Hunk #1 must be preserved");
    assertIncludes(updatedContent, "return 2;", "Rejected Hunk #2 must revert to original line");
    assertNotIncludes(updatedContent, "return 202;", "Rejected Hunk #2 replacement must be absent");
    assertEqual(state.files["src/keep.ts"]?.content, "export const keep = true;\n");

    const ideDiffs = diffMod.toLotAgentIdeDiffs(state);
    assert(Array.isArray(ideDiffs) && ideDiffs.length === 1, "Expected 1 file diff record");
    assertEqual(ideDiffs[0].hunks.map((h: any) => h.status), ["accepted", "rejected"]);

    const allRejected = diffMod.setAllHunksStatus(state, "rejected");
    assertEqual(
      allRejected.files["src/multi.ts"]?.content,
      baseContent,
      "Rejecting all hunks must restore exact baseContent"
    );

    const rolledBack = diffMod.rollbackTransaction(state, "src/multi.ts");
    assertEqual(
      rolledBack.files["src/multi.ts"]?.content,
      baseContent,
      "rollbackTransaction must restore pre-turn baseContent"
    );
  },
});

registerTest({
  id: "T5-04",
  tier: TIER_5,
  feature: "T5-04: Multi-File RollbackManager Transaction",
  description:
    "RollbackManager transaction checkpoints & rolls back created and modified files atomically on disk and virtual workspaces",
  fn: async () => {
    const rbMod = await loadContractModule<Record<string, any>>(
      "lib/diff/rollbackManager.ts",
      ["RollbackManager"]
    );
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");

    await withTempDir(
      async (dir) => {
        const ws = new LocalFilesystemWorkspace(dir);
        const rb = new rbMod.RollbackManager();
        const txId = rb.beginTransaction();

        await rb.captureFromWorkspace("src/modA.ts", ws, {
          transactionId: txId,
          description: "Modify modA",
        });
        await rb.captureFromWorkspace("src/modB.ts", ws, {
          transactionId: txId,
          description: "Modify modB",
        });
        await rb.captureFromWorkspace("src/createdC.ts", ws, {
          transactionId: txId,
          description: "Create new file createdC",
        });

        await ws.writeFile("src/modA.ts", "export const a = 999;\n");
        await ws.writeFile("src/modB.ts", "export const b = 888;\n");
        await ws.writeFile("src/createdC.ts", "export const c = true;\n");

        assertTrue(await ws.fileExists("src/createdC.ts"), "Created file must exist before rollback");

        const results = await rb.rollbackTransactionAsync(txId, ws);
        assertEqual(results.length, 3, "Expected 3 rollback results in transaction");
        assertTrue(results.every((r: any) => r.success), "Every snapshot in transaction must roll back cleanly");
        assertEqual(results[0].filePath, "src/createdC.ts", "Transaction rollback must execute in reverse order");
        assertEqual(results[0].action, "deleted");
        assertEqual(results[1].action, "restored");
        assertEqual(results[2].action, "restored");

        assertFalse(await ws.fileExists("src/createdC.ts"), "Created file must be deleted on rollback");
        assertEqual(await ws.readFile("src/modA.ts"), "export const a = 1;\n");
        assertEqual(await ws.readFile("src/modB.ts"), "export const b = 2;\n");

        const second = await rb.rollbackTransactionAsync(txId, ws);
        assertTrue(
          second.every((r: any) => !r.success),
          "Re-running an already rolled-back transaction must be safely idempotent"
        );
      },
      {
        "src/modA.ts": "export const a = 1;\n",
        "src/modB.ts": "export const b = 2;\n",
      }
    );
  },
});

registerTest({
  id: "T5-05",
  tier: TIER_5,
  feature: "T5-05: codingStreamProtocol Browser-Safe Contract",
  description:
    "lib/agent/codingStreamProtocol.ts is browser-safe and defines all canonical CodingStreamEvent types",
  fn: async () => {
    const protoSrc = readRepoFile("lib/agent/codingStreamProtocol.ts");
    assertFalse(
      NODE_BUILTIN_IMPORT_RE.test(protoSrc),
      "lib/agent/codingStreamProtocol.ts must have zero Node built-in imports"
    );

    await loadContractModule<Record<string, any>>("lib/agent/codingStreamProtocol.ts", []);

    for (const evType of CANONICAL_STREAM_EVENT_TYPES) {
      assert(
        protoSrc.includes(`"${evType}"`) || protoSrc.includes(`'${evType}'`),
        `codingStreamProtocol.ts missing canonical event variant "${evType}"`
      );
    }
    for (const sym of [
      "CodingHunkStatus",
      "CodingDiffHunk",
      "CodingFilePatch",
      "CodingCheckpointRef",
      "CodingPlanStep",
      "CodingStreamEvent",
    ]) {
      assertIncludes(protoSrc, sym, `codingStreamProtocol.ts missing exported type ${sym}`);
    }
  },
});

registerTest({
  id: "T5-06",
  tier: TIER_5,
  feature: "T5-06: /api/agent SSE & { delta } Compatibility",
  description:
    "POST /api/agent enforces 401 auth and streams SSE containing backward-compatible { delta } frames + valid CodingStreamEvent types",
  fn: async () => {
    const unauthRes = await invokeRouteOrLive("/api/agent", {
      method: "POST",
      body: { messages: [{ role: "user", content: "Create helper" }], files: {} },
    });
    assertEqual(unauthRes.status, 401, "Unauthenticated POST /api/agent must return 401");

    const auth = await getAuthBundleForApi();
    const res = await invokeRouteOrLive("/api/agent", {
      method: "POST",
      headers: { cookie: auth.cookieHeader },
      body: {
        messages: [{ role: "user", content: "Update src/util.ts to export sum(a, b)" }],
        files: { "src/util.ts": "export const version = 1;\n" },
      },
      timeoutMs: 35000,
    });
    assertEqual(res.status, 200, "Authenticated POST /api/agent must return HTTP 200");
    assertIncludes(res.headers.get("content-type") || "", "text/event-stream");

    const sse = await parseSseStream(res, { timeoutMs: 30000 });
    const objEvents = sse.events.filter(
      (e): e is Record<string, any> => typeof e === "object" && e !== null
    );
    assert(objEvents.length > 0, "Expected at least one JSON SSE event from /api/agent");

    const hasDelta = objEvents.some((e) => typeof e.delta === "string" || e.type === "delta");
    assertTrue(hasDelta, "/api/agent must preserve backward-compatible { delta } SSE frames");

    const validSet = new Set<string>(CANONICAL_STREAM_EVENT_TYPES);
    for (const ev of objEvents) {
      if (typeof ev.type === "string") {
        assertTrue(
          validSet.has(ev.type),
          `Unexpected CodingStreamEvent type from /api/agent: "${ev.type}"`
        );
      }
    }
    assertNoWatermarks(sse.rawText, FORBIDDEN_OUTPUT_WATERMARKS, "T5-06 /api/agent");
  },
});

registerTest({
  id: "T5-07",
  tier: TIER_5,
  feature: "T5-07: /api/agent/lot-code Validation & SSE Contract",
  description:
    "POST /api/agent/lot-code preserves 401/400/503 gates and streams canonical CodingStreamEvent / AgentStepEvent SSE when configured",
  fn: async () => {
    const unauth = await invokeRouteOrLive("/api/agent/lot-code", {
      method: "POST",
      body: { prompt: "Inspect src/index.ts", mode: "plan", workspaceFiles: {} },
    });
    assertEqual(unauth.status, 401, "Unauthenticated POST /api/agent/lot-code must return 401");

    const auth = await getAuthBundleForApi();
    const modelClientMod = await loadContractModule<Record<string, any>>(
      "lib/agent/modelClient.ts",
      ["isModelConfigured"]
    );
    const configured = Boolean(modelClientMod.isModelConfigured());

    const invalidModeRes = await invokeRouteOrLive("/api/agent/lot-code", {
      method: "POST",
      headers: { cookie: auth.cookieHeader },
      body: { prompt: "Test", mode: "nonexistent_mode", workspaceFiles: {} },
    });
    if (configured) {
      assertEqual(invalidModeRes.status, 400, "Invalid mode must return 400 when configured");
      const okRes = await invokeRouteOrLive("/api/agent/lot-code", {
        method: "POST",
        headers: { cookie: auth.cookieHeader },
        body: {
          prompt: "Inspect src/index.ts and report version.",
          mode: "plan",
          workspaceFiles: { "src/index.ts": "export const version = '1.0.0';\n" },
        },
        timeoutMs: 35000,
      });
      assertEqual(okRes.status, 200);
      const sse = await parseSseStream(okRes, { stopOnFirstEventTypes: ["done"], timeoutMs: 30000 });
      const objEvents = sse.events.filter(
        (e): e is Record<string, any> => typeof e === "object" && e !== null
      );
      assert(objEvents.length > 0, "Expected structured SSE events from /api/agent/lot-code");
      const validSet = new Set<string>(CANONICAL_STREAM_EVENT_TYPES);
      for (const ev of objEvents) {
        if (typeof ev.type === "string") {
          assertTrue(validSet.has(ev.type), `Invalid SSE event type "${ev.type}"`);
        }
      }
    } else {
      assertEqual(invalidModeRes.status, 503, "Unconfigured server must fail fast with 503");
    }
  },
});

registerTest({
  id: "T5-08",
  tier: TIER_5,
  feature: "T5-08: /api/agent/lot-code/approve HITL & Rollback Route",
  description:
    "POST /api/agent/lot-code/approve enforces auth, validates payloads, and handles approve/reject/rollback transactions",
  fn: async () => {
    const state = getRuntimeServerState();
    const invokeApprove = async (headers: Record<string, string>, body: unknown): Promise<Response> => {
      if (state.serverReachable) {
        return fetch(`${state.baseUrl}/api/agent/lot-code/approve`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15000),
        });
      }
      const routeMod = await loadContractModule<Record<string, (req: Request) => Promise<Response>>>(
        "app/api/agent/lot-code/approve/route.ts",
        ["POST"]
      );
      const req = createMockNextRequest(`${state.baseUrl}/api/agent/lot-code/approve`, {
        method: "POST",
        headers,
        body,
      });
      return routeMod.POST(req);
    };

    const unauthRes = await invokeApprove({}, { action: "approve", transactionId: "tx-missing" });
    assertEqual(unauthRes.status, 401, "Unauthenticated /api/agent/lot-code/approve must return 401");

    const auth = await getAuthBundleForApi();
    const badRes = await invokeApprove(
      { cookie: auth.cookieHeader },
      { action: "invalid_action_xyz" }
    );
    assertEqual(badRes.status, 400, "Invalid approve action must return 400");

    const approveRes = await invokeApprove(
      { cookie: auth.cookieHeader },
      {
        action: "approve",
        transactionId: "tx-e2e-approve-1",
        filePath: "src/app.ts",
        approved: true,
      }
    );
    assert(
      approveRes.status === 200 || approveRes.status === 404,
      `Expected 200 or 404 for approve payload, got ${approveRes.status}`
    );

    const rbMod = await loadContractModule<Record<string, any>>("lib/diff/rollbackManager.ts", [
      "RollbackManager",
      "rollbackManager",
    ]);
    const txId = rbMod.rollbackManager.beginTransaction();
    rbMod.rollbackManager.createSnapshot(
      "src/approve_test.ts",
      "export const before = true;\n",
      "export const before = false;\n",
      [],
      txId,
      "T5-08 approve/rollback test"
    );

    const rollbackRes = await invokeApprove(
      { cookie: auth.cookieHeader },
      {
        action: "rollback",
        transactionId: txId,
      }
    );
    assertEqual(
      rollbackRes.status,
      200,
      "Rollback of active rollbackManager transaction must return 200"
    );
    const rbPayload = (await rollbackRes.json()) as Record<string, any>;
    assertTrue(
      rbPayload.ok === true || rbPayload.success === true || rbPayload.rolledBack === true || Array.isArray(rbPayload.results),
      `Unexpected rollback response payload: ${JSON.stringify(rbPayload)}`
    );
  },
});

registerTest({
  id: "T5-09",
  tier: TIER_5,
  feature: "T5-09: Non-Mocked LotCodeAgent.execute Delegation",
  description:
    "lib/agent/domains/codeAgent.ts delegates LotCodeAgent.execute to LotCodeEngine.runTask without hardcoded mock diffs",
  fn: async () => {
    const src = readRepoFile("lib/agent/domains/codeAgent.ts");
    assertNotIncludes(
      src,
      "// target implementation",
      "codeAgent.ts must not contain legacy hardcoded mock search block"
    );
    assertNotIncludes(
      src,
      "// verified production implementation",
      "codeAgent.ts must not contain legacy hardcoded mock replace block"
    );
    assertIncludes(
      src,
      "LotCodeEngine",
      "codeAgent.ts must delegate execution to LotCodeEngine"
    );

    const codeAgentMod = await loadContractModule<Record<string, any>>(
      "lib/agent/domains/codeAgent.ts",
      ["LotCodeAgent", "lotCodeAgent"]
    );
    const agent = new codeAgentMod.LotCodeAgent();

    // Mock fetch in case nativeToolClient uses fetch when keys exist
    setupMockFetch(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content:
                  `<thought>Inspecting workspace.</thought><action name="finish">Analyzed src/index.ts cleanly.</action>`,
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    try {
      const res = await agent.execute({
        instruction: "Inspect src/index.ts and verify exports.",
        files: ["src/index.ts"],
        context: "export const version = '1.0.0';",
      });
      assertDefined(res, "LotCodeAgent.execute must return a result object");
      assert(Array.isArray(res.plan), "CodeAgentResult.plan must be an array");
      assertEqual(typeof res.diffs, "string", "CodeAgentResult.diffs must be a string");
      assert(Array.isArray(res.modifiedFiles), "CodeAgentResult.modifiedFiles must be an array");
      assertEqual(
        typeof res.selfVerification,
        "string",
        "CodeAgentResult.selfVerification must be a string"
      );
      assertNotIncludes(res.diffs, "// target implementation");
    } finally {
      restoreMockFetch();
    }
  },
});

registerTest({
  id: "T5-10",
  tier: TIER_5,
  feature: "T5-10: Multi-File PreviewBundler & Error Bridge",
  description:
    "lib/ide/previewBundler.ts assembles multi-file HTML/CSS/JS/TSX bundles with LOT_CONSOLE_LOG & LOT_RUNTIME_ERROR postMessage bridge",
  fn: async () => {
    const bundlerRel = "lib/ide/previewBundler.ts";
    assertTrue(fileExistsInRepo(bundlerRel), "lib/ide/previewBundler.ts must exist");
    const bundlerSrc = readRepoFile(bundlerRel);
    assertFalse(
      NODE_BUILTIN_IMPORT_RE.test(bundlerSrc),
      "lib/ide/previewBundler.ts must be 100% browser-safe (no Node built-ins)"
    );
    assertNotIncludes(
      bundlerSrc,
      "fullstackBundler",
      "lib/ide/previewBundler.ts must not reference deleted fullstackBundler"
    );
    assertNotIncludes(
      bundlerSrc,
      "pyodideClient",
      "lib/ide/previewBundler.ts must not reference deleted pyodideClient"
    );

    const mod = await loadContractModule<Record<string, any>>(bundlerRel, []);
    const bundleFn = resolvePreviewBundlerFn(mod);
    assertDefined(bundleFn, "lib/ide/previewBundler.ts must export a preview bundler function");

    const sampleFiles = {
      "index.html": {
        path: "index.html",
        content: '<!DOCTYPE html><html><head></head><body><div id="app">Hello LOT</div></body></html>',
        language: "html",
      },
      "styles.css": {
        path: "styles.css",
        content: "body { background: #111; color: #eee; }",
        language: "css",
      },
      "app.js": {
        path: "app.js",
        content: "console.log('PREVIEW_BOOT_OK'); document.getElementById('app').dataset.ready = '1';",
        language: "javascript",
      },
    };

    const rawOut = bundleFn(sampleFiles);
    const html =
      typeof rawOut === "string"
        ? rawOut
        : typeof (rawOut as any)?.html === "string"
          ? (rawOut as any).html
          : typeof (rawOut as any)?.srcDoc === "string"
            ? (rawOut as any).srcDoc
            : "";

    assert(html.length > 0, "Preview bundler must return non-empty HTML srcDoc string");
    assertIncludes(html, "Hello LOT", "Assembled preview must include index.html markup");
    assertIncludes(html, "background: #111", "Assembled preview must inline styles.css");
    assertIncludes(html, "PREVIEW_BOOT_OK", "Assembled preview must inline app.js");
    assertIncludes(html, "LOT_CONSOLE_LOG", "Assembled preview must inject LOT_CONSOLE_LOG bridge");
    assertIncludes(html, "LOT_RUNTIME_ERROR", "Assembled preview must inject LOT_RUNTIME_ERROR bridge");
    assertIncludes(html, "postMessage", "Error bridge must forward events via postMessage");
  },
});
