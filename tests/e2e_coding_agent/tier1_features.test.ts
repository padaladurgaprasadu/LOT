/**
 * TIER 1: Feature Coverage — Happy Path (100 Tests: 5 per Feature F1–F20)
 * Opaque-box tests exercising every documented contract across R1–R5.
 */

import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import {
  assert,
  assertDefined,
  assertEqual,
  assertFalse,
  assertIncludes,
  assertNotIncludes,
  assertTrue,
  registerTest,
  TestAssertionError,
} from "./framework";
import {
  loadContractModule,
  readRepoFile,
  renderReactComponentToHtml,
  resolveRepoPath,
  fileExistsInRepo,
} from "./contractLoader";
import { withTempDir, withTempGitRepo } from "./tempWorkspace";
import { parseSseStream } from "./sseClient";
import { invokeRouteOrLive } from "./serverManager";
import {
  assertEnglishOnlyProse,
  assertLotCodeSseCompleted,
  assertNoGlowOrPulse,
  assertNoWatermarks,
  cleanupWorktreeCompat,
  createCloudWorkspaceOptions,
  createToolContext,
  eslintBin,
  extractWorktreePath,
  findButtonElementByLabel,
  FORBIDDEN_OUTPUT_WATERMARKS,
  FORBIDDEN_UI_WATERMARKS,
  generateSyntheticTsFiles,
  getAuthBundleForApi,
  loadStandardTool,
  loadWorkspaceClass,
  npmBin,
  rollbackSnapshot,
  rollbackTx,
  runLotCli,
  runShellScriptCommand,
} from "./testHelpers";

// ============================================================================
// F1: Dual Workspace Interface & Cap Removal (R1) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F01-01",
  tier: 1,
  feature: "F1: Dual Workspace",
  description: "Authenticated POST /api/agent/lot-code (10 TS files, plan mode) streams SSE thought/done",
  fn: async () => {
    const auth = await getAuthBundleForApi();
    const files = generateSyntheticTsFiles(10);
    const res = await invokeRouteOrLive("/api/agent/lot-code", {
      method: "POST",
      headers: { cookie: auth.cookieHeader },
      body: {
        prompt: "Summarize the module exports in this workspace.",
        mode: "plan",
        workspaceFiles: files,
      },
      timeoutMs: 30000,
    });
    assertEqual(res.status, 200, "Expected HTTP 200 from /api/agent/lot-code");
    const ct = res.headers.get("content-type") || "";
    assertIncludes(ct, "text/event-stream", "Expected text/event-stream response");
    const sse = await parseSseStream(res, {
      stopOnFirstEventTypes: ["done"],
      timeoutMs: 45000,
    });
    assertLotCodeSseCompleted(sse, "T1-F01-01");
    const types = sse.events
      .filter((e): e is Record<string, any> => typeof e === "object" && e !== null)
      .map((e) => e.type);
    assertIncludes(types, "thought", "Expected initial thought SSE event");
  },
});

registerTest({
  id: "T1-F01-02",
  tier: 1,
  feature: "F1: Dual Workspace",
  description: "POST /api/agent/lot-code accepts 220 files (1.2 MB) without 413 cap rejection",
  fn: async () => {
    const auth = await getAuthBundleForApi();
    const files = generateSyntheticTsFiles(220, 5000);
    const res = await invokeRouteOrLive("/api/agent/lot-code", {
      method: "POST",
      headers: { cookie: auth.cookieHeader },
      body: {
        prompt: "List exported functions in src/mod_000.ts.",
        mode: "plan",
        workspaceFiles: files,
      },
      timeoutMs: 50000,
    });
    if (res.status === 413) {
      const txt = await res.text();
      throw new TestAssertionError(`200-file workspace cap still active (HTTP 413): ${txt}`);
    }
    assertEqual(res.status, 200, "Expected HTTP 200 for 220-file workspace");
    const sse = await parseSseStream(res, {
      stopOnFirstEventTypes: ["done"],
      timeoutMs: 45000,
    });
    assertLotCodeSseCompleted(sse, "T1-F01-02");
  },
});

registerTest({
  id: "T1-F01-03",
  tier: 1,
  feature: "F1: Dual Workspace",
  description: "POST /api/coding handles 10 files totaling 6.0 MB (>5 MB cap) without truncation",
  fn: async () => {
    const auth = await getAuthBundleForApi();
    const files = generateSyntheticTsFiles(10, 620 * 1024);
    const res = await invokeRouteOrLive("/api/coding", {
      method: "POST",
      headers: { cookie: auth.cookieHeader },
      body: {
        prompt: "Inspect src/mod_000.ts and summarize its exports.",
        mode: "plan",
        workspaceFiles: files,
      },
      timeoutMs: 35000,
    });
    assertEqual(res.status, 200, "Expected HTTP 200 from /api/coding for 6.0 MB payload");
    const data = (await res.json()) as Record<string, any>;
    assertTrue(data.success, "Expected success: true from /api/coding");
    assertDefined(data.finalFiles, "Expected finalFiles in /api/coding response");
    assertEqual(
      Object.keys(data.finalFiles).length,
      10,
      "Expected all 10 files preserved without truncation"
    );
  },
});

registerTest({
  id: "T1-F01-04",
  tier: 1,
  feature: "F1: Dual Workspace",
  description: "VirtualWorkspace supports 250 files with listFiles() and getWorkspaceFiles() intact",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const files = generateSyntheticTsFiles(250);
    const ws = new VirtualWorkspace(files);
    assertEqual(ws.mode, "virtual", "VirtualWorkspace.mode must be 'virtual'");
    const listed = await ws.listFiles();
    assertEqual(listed.length, 250, "VirtualWorkspace must list all 250 files");
    const all = await ws.getWorkspaceFiles();
    assertEqual(Object.keys(all).length, 250, "getWorkspaceFiles must return all 250 files");
    assertEqual(all["src/mod_249.ts"], files["src/mod_249.ts"], "File content must match exactly");
  },
});

registerTest({
  id: "T1-F01-05",
  tier: 1,
  feature: "F1: Dual Workspace",
  description: "LocalFilesystemWorkspace performs real readFile, writeFile, searchFiles, deleteFile on disk",
  fn: async () => {
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");
    await withTempDir(
      async (dir) => {
        const ws = new LocalFilesystemWorkspace(dir);
        assertEqual(ws.mode, "local", "LocalFilesystemWorkspace.mode must be 'local'");
        assertTrue(await ws.fileExists("a.ts"), "Pre-seeded a.ts must exist");
        await ws.writeFile("sub/new.ts", "export const tokenMarker = 'LOT_LOCAL_OK';\n");
        const content = await ws.readFile("sub/new.ts");
        assertIncludes(content || "", "LOT_LOCAL_OK", "readFile must return written content");
        const hits = await ws.searchFiles("LOT_LOCAL_OK");
        assert(hits.length >= 1, "searchFiles must locate written token on disk");
        await ws.deleteFile("sub/new.ts");
        assertFalse(await ws.fileExists("sub/new.ts"), "fileExists must be false after deleteFile");
      },
      { "a.ts": "export const a = 1;\n", "b.ts": "export const b = 2;\n", "c.ts": "export const c = 3;\n" }
    );
  },
});

// ============================================================================
// F2: Cloud Mode (e2bRunner.ts) (R1) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F02-01",
  tier: 1,
  feature: "F2: Cloud Mode (E2B)",
  description: "CloudE2bWorkspace init, writeFile, readFile, destroy lifecycle succeeds cleanly",
  fn: async () => {
    const CloudE2bWorkspace = await loadWorkspaceClass("cloud");
    const ws = new CloudE2bWorkspace(createCloudWorkspaceOptions());
    assertEqual(ws.mode, "cloud", "CloudE2bWorkspace.mode must be 'cloud'");
    if (typeof ws.init === "function") {
      await ws.init();
    }
    try {
      await ws.writeFile("app.py", "print(1)");
      const content = await ws.readFile("app.py");
      assertEqual(content, "print(1)", "CloudE2bWorkspace.readFile must return written file");
    } finally {
      if (typeof ws.destroy === "function") {
        await ws.destroy();
      }
    }
  },
});

registerTest({
  id: "T1-F02-02",
  tier: 1,
  feature: "F2: Cloud Mode (E2B)",
  description: "CloudE2bWorkspace listFiles and searchFiles return created paths and SearchHit[]",
  fn: async () => {
    const CloudE2bWorkspace = await loadWorkspaceClass("cloud");
    const ws = new CloudE2bWorkspace(createCloudWorkspaceOptions());
    if (typeof ws.init === "function") await ws.init();
    try {
      await ws.writeFile("src/hello.ts", "export const msg = 'hello cloud';\n");
      await ws.writeFile("src/other.ts", "export const num = 42;\n");
      const files = await ws.listFiles();
      assertIncludes(files, "src/hello.ts", "listFiles must include src/hello.ts");
      assertIncludes(files, "src/other.ts", "listFiles must include src/other.ts");
      const hits = await ws.searchFiles("hello");
      assert(hits.length >= 1, "searchFiles must return at least 1 hit for 'hello'");
    } finally {
      if (typeof ws.destroy === "function") await ws.destroy();
    }
  },
});

registerTest({
  id: "T1-F02-03",
  tier: 1,
  feature: "F2: Cloud Mode (E2B)",
  description: "CloudE2bWorkspace execCommand runs command and returns stdout with truncated: false",
  fn: async () => {
    const CloudE2bWorkspace = await loadWorkspaceClass("cloud");
    const ws = new CloudE2bWorkspace(createCloudWorkspaceOptions());
    if (typeof ws.init === "function") await ws.init();
    try {
      const res = await ws.execCommand("echo lot_cloud_ok");
      assertEqual(res.exitCode, 0, "execCommand exitCode must be 0");
      assertIncludes(res.stdout, "lot_cloud_ok", "stdout must contain echoed marker");
      assertFalse(res.truncated, "small command output must not be truncated");
    } finally {
      if (typeof ws.destroy === "function") await ws.destroy();
    }
  },
});

registerTest({
  id: "T1-F02-04",
  tier: 1,
  feature: "F2: Cloud Mode (E2B)",
  description: "POST /api/sandbox/execute runs JS code and returns stdout '42' and valid mode",
  fn: async () => {
    const auth = await getAuthBundleForApi();
    const res = await invokeRouteOrLive("/api/sandbox/execute", {
      method: "POST",
      headers: { cookie: auth.cookieHeader },
      body: { code: "console.log(6 * 7);", language: "javascript" },
    });
    assertEqual(res.status, 200, "Expected HTTP 200 from /api/sandbox/execute");
    const data = (await res.json()) as Record<string, any>;
    assertTrue(data.success, "Expected sandbox execution success: true");
    assertIncludes(String(data.stdout), "42", "Expected stdout to include '42'");
    assert(
      data.mode === "e2b_microvm" || data.mode === "sovereign_sandbox",
      `Unexpected sandbox mode: ${data.mode}`
    );
  },
});

registerTest({
  id: "T1-F02-05",
  tier: 1,
  feature: "F2: Cloud Mode (E2B)",
  description: "e2bRunner.executeInSandbox executes snippet cleanly (live Python when E2B_API_KEY set, sovereign JS fallback when unset)",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/sandbox/e2bRunner.ts", [
      "executeInSandbox",
    ]);
    if (process.env.E2B_API_KEY) {
      const res = await mod.executeInSandbox({ code: "print('ok')", language: "python" });
      assertTrue(res.success, "Expected live Python executeInSandbox success: true");
      assert(res.executionTimeMs >= 0, "executionTimeMs must be non-negative");
      assertIncludes(res.stdout || "", "ok");
    } else {
      const jsRes = await mod.executeInSandbox({ code: "console.log('ok')", language: "javascript" });
      assertTrue(jsRes.success, "Expected sovereign JS executeInSandbox success: true");
      assertEqual(jsRes.mode, "sovereign_sandbox");
      assertIncludes(jsRes.stdout || "", "ok");
      const pyRes = await mod.executeInSandbox({ code: "print('ok')", language: "python" });
      assertFalse(pyRes.success, "Python without E2B_API_KEY must return structured failure");
      assertEqual(pyRes.mode, "sovereign_sandbox");
    }
  },
});

// ============================================================================
// F3: Local CLI Mode (bin/lot.js + Git Worktree) (R1) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F03-01",
  tier: 1,
  feature: "F3: Local CLI Mode",
  description: "package.json declares bin.lot = './bin/lot.js' with node shebang",
  fn: async () => {
    const pkg = JSON.parse(readRepoFile("package.json")) as Record<string, any>;
    assertDefined(pkg.bin, "package.json must declare a 'bin' field");
    assertEqual(pkg.bin.lot, "./bin/lot.js", "package.json bin.lot must equal './bin/lot.js'");
    assertTrue(fileExistsInRepo("bin/lot.js"), "bin/lot.js must exist");
    const cliSrc = readRepoFile("bin/lot.js");
    assertTrue(cliSrc.startsWith("#!/usr/bin/env node"), "bin/lot.js must start with node shebang");
  },
});

registerTest({
  id: "T1-F03-02",
  tier: 1,
  feature: "F3: Local CLI Mode",
  description: "node bin/lot.js /help & /exit exits 0 with commands listed and zero watermarks",
  fn: async () => {
    await withTempDir(async (dir) => {
      const res = await runLotCli([], { stdinText: "/help\n/exit\n", cwd: dir });
      assertFalse(res.timedOut, "CLI timed out on /help + /exit");
      assertEqual(res.exitCode, 0, `Expected exit 0, got ${res.exitCode}; stderr=${res.stderr}`);
      assertIncludes(res.stdout, "/mode", "CLI /help must list /mode");
      assertIncludes(res.stdout, "/clear", "CLI /help must list /clear");
      assertIncludes(res.stdout, "/exit", "CLI /help must list /exit");
      assertNoWatermarks(res.stdout + res.stderr, FORBIDDEN_UI_WATERMARKS, "bin/lot.js /help");
    });
  },
});

registerTest({
  id: "T1-F03-03",
  tier: 1,
  feature: "F3: Local CLI Mode",
  description: "LocalFilesystemWorkspace creates isolated Git worktree and cleans it up cleanly",
  fn: async () => {
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");
    await withTempGitRepo({ "README.md": "# Test Repo\n" }, async (repoDir) => {
      const ws = new LocalFilesystemWorkspace(repoDir);
      assert(typeof ws.createWorktree === "function", "LocalFilesystemWorkspace missing createWorktree");
      assert(typeof ws.cleanupWorktree === "function", "LocalFilesystemWorkspace missing cleanupWorktree");

      const wt = await ws.createWorktree("feat/test-e2e");
      const wtPath = extractWorktreePath(wt);
      assertDefined(wtPath, "createWorktree must return worktree path");
      assertTrue(fs.existsSync(wtPath), "Created worktree path must exist on disk");

      const listBefore = execFileSync("git", ["worktree", "list"], {
        cwd: repoDir,
        encoding: "utf-8",
        shell: false,
      });
      assertIncludes(listBefore, "feat/test-e2e", "git worktree list must include created branch");

      await cleanupWorktreeCompat(ws, wt, wtPath);
      const listAfter = execFileSync("git", ["worktree", "list"], {
        cwd: repoDir,
        encoding: "utf-8",
        shell: false,
      });
      assertNotIncludes(listAfter, "feat/test-e2e", "cleanupWorktree must remove the worktree");
    });
  },
});

registerTest({
  id: "T1-F03-04",
  tier: 1,
  feature: "F3: Local CLI Mode",
  description: "node bin/lot.js switches modes (/mode plan, act, audit) cleanly",
  fn: async () => {
    await withTempDir(async (dir) => {
      const res = await runLotCli([], {
        stdinText: "/mode plan\n/mode act\n/mode audit\n/exit\n",
        cwd: dir,
      });
      assertFalse(res.timedOut, "CLI timed out on /mode switching");
      assertEqual(res.exitCode, 0, "Expected exit code 0 after /exit");
      assertIncludes(res.stdout.toUpperCase(), "PLAN", "Expected PLAN mode confirmation");
      assertIncludes(res.stdout.toUpperCase(), "ACT", "Expected ACT mode confirmation");
      assertIncludes(res.stdout.toUpperCase(), "AUDIT", "Expected AUDIT mode confirmation");
    });
  },
});

registerTest({
  id: "T1-F03-05",
  tier: 1,
  feature: "F3: Local CLI Mode",
  description: "node bin/lot.js supports headless --cwd/--workspace inspection without watermarks",
  fn: async () => {
    await withTempGitRepo(
      { "src/index.ts": "export const hello = 'world';\n" },
      async (repoDir) => {
        const res = await runLotCli(["--cwd", repoDir, "--help"], { cwd: repoDir });
        assertFalse(res.timedOut, "CLI --help timed out");
        assertEqual(res.exitCode, 0, `Expected exit 0 from CLI --help, got ${res.exitCode}`);
        assert(
          res.stdout.includes("--cwd") || res.stdout.includes("--prompt") || res.stdout.includes("--workspace"),
          "Headless CLI --help must document non-interactive workspace/prompt flags"
        );
        assertNoWatermarks(res.stdout + res.stderr, FORBIDDEN_UI_WATERMARKS, "CLI --help");
      }
    );
  },
});

// ============================================================================
// F4: Hybrid Repo Mapping (repoMapEngine.ts) (R4) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F04-01",
  tier: 1,
  feature: "F4: Hybrid Repo Map",
  description: "generateRepoMap ranks called calculateTax symbol high within token budget",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/ast/repoMapEngine.ts", [
      "generateRepoMap",
    ]);
    const files = {
      "src/tax.ts": {
        path: "src/tax.ts",
        content: "export function calculateTax(amount: number): number { return amount * 0.18; }\n",
      },
      "src/cart.ts": {
        path: "src/cart.ts",
        content: "import { calculateTax } from './tax';\nexport function checkout(n: number) { return calculateTax(n); }\n",
      },
      "src/invoice.ts": {
        path: "src/invoice.ts",
        content: "import { calculateTax } from './tax';\nexport function printInvoice(n: number) { return calculateTax(n); }\n",
      },
    };
    const res = mod.generateRepoMap(files, 1500);
    assert(res.symbolCount >= 3, `Expected >=3 symbols, got ${res.symbolCount}`);
    assert(res.tokenEstimate <= 1500, `Token estimate ${res.tokenEstimate} exceeded 1500`);
    const names = res.topSymbols.map((s: any) => s.name);
    assertIncludes(names, "calculateTax", "calculateTax must be in topSymbols");
  },
});

registerTest({
  id: "T1-F04-02",
  tier: 1,
  feature: "F4: Hybrid Repo Map",
  description: "generateRepoMap uses SHA-256 content-hash cache across identical runs",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/ast/repoMapEngine.ts", [
      "generateRepoMap",
    ]);
    if (typeof mod.clearRepoMapCache === "function") {
      mod.clearRepoMapCache();
    }
    const suffix = Date.now();
    const files = {
      [`src/cacheA_${suffix}.ts`]: {
        path: `src/cacheA_${suffix}.ts`,
        content: "export function alphaFn() { return 1; }\n",
      },
      [`src/cacheB_${suffix}.ts`]: {
        path: `src/cacheB_${suffix}.ts`,
        content: "import { alphaFn } from './cacheA_" + suffix + "';\nexport function betaFn() { return alphaFn(); }\n",
      },
    };
    const first = mod.generateRepoMap(files, 1500);
    const second = mod.generateRepoMap(files, 1500);
    const stats =
      second.cacheStats ??
      (typeof mod.getRepoMapCacheStats === "function" ? mod.getRepoMapCacheStats() : undefined);
    assertDefined(
      stats,
      "Expected cacheStats on RepoMapResult or getRepoMapCacheStats() export for SHA-256 cache verification"
    );
    assert(stats.hits >= 2, `Expected >=2 cache hits on second identical run, got ${JSON.stringify(stats)}`);
    assertEqual(first.symbolCount, second.symbolCount, "Cached run must produce identical symbolCount");
  },
});

registerTest({
  id: "T1-F04-03",
  tier: 1,
  feature: "F4: Hybrid Repo Map",
  description: "Modifying 1 of 5 files hits cache for 4 unchanged files and misses 1 modified file",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/ast/repoMapEngine.ts", [
      "generateRepoMap",
    ]);
    if (typeof mod.clearRepoMapCache === "function") {
      mod.clearRepoMapCache();
    }
    const tag = Date.now();
    const files: Record<string, { path: string; content: string }> = {};
    for (let i = 0; i < 5; i++) {
      const p = `src/f_${tag}_${i}.ts`;
      files[p] = { path: p, content: `export function fn_${i}(): number { return ${i}; }\n` };
    }
    mod.generateRepoMap(files, 1500);
    const targetPath = `src/f_${tag}_2.ts`;
    files[targetPath] = {
      path: targetPath,
      content: `export function fn_2_renamed(v: string): string { return v; }\n`,
    };
    const second = mod.generateRepoMap(files, 1500);
    const stats =
      second.cacheStats ??
      (typeof mod.getRepoMapCacheStats === "function" ? mod.getRepoMapCacheStats() : undefined);
    assertDefined(stats, "Expected SHA-256 cacheStats on RepoMapResult or getRepoMapCacheStats()");
    assert(stats.hits >= 4, `Expected >=4 cache hits for unchanged files, got ${JSON.stringify(stats)}`);
    assert(stats.misses >= 1, `Expected >=1 cache miss for modified file, got ${JSON.stringify(stats)}`);
    assertIncludes(second.formattedMap, "fn_2_renamed", "Modified symbol must appear in formattedMap");
  },
});

registerTest({
  id: "T1-F04-04",
  tier: 1,
  feature: "F4: Hybrid Repo Map",
  description: "formatRepoMap fits 60 symbols within maxTokens=300 prioritizing highest PageRank",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/ast/repoMapEngine.ts", [
      "formatRepoMap",
    ]);
    const symbols = Array.from({ length: 60 }, (_, i) => ({
      id: `src/f${i}.ts#sym_${i}`,
      name: `sym_${i}`,
      filePath: `src/f${i}.ts`,
      kind: "function",
      signature: `export function sym_${i}(arg: string): number`,
      line: 1,
      pageRank: (60 - i) / 1000,
      outgoingRefs: new Set(),
      incomingRefs: new Set(),
    }));
    const res = mod.formatRepoMap(symbols, 300);
    const estimated = Math.ceil(res.formattedMap.length / 4);
    assert(res.tokenEstimate <= 300, `tokenEstimate ${res.tokenEstimate} exceeded 300`);
    assert(estimated <= 300, `formattedMap char/4 (${estimated}) exceeded 300`);
    assertIncludes(res.formattedMap, "sym_0", "Highest PageRank symbol sym_0 must be included");
  },
});

registerTest({
  id: "T1-F04-05",
  tier: 1,
  feature: "F4: Hybrid Repo Map",
  description: "generateRepoMap parses mixed TypeScript and Python files into unified map",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/ast/repoMapEngine.ts", [
      "generateRepoMap",
    ]);
    const res = mod.generateRepoMap(
      {
        "app.ts": { path: "app.ts", content: "export function tsEntry(): void {}\n" },
        "utils.py": { path: "utils.py", content: "def py_helper(x):\n    return x * 2\n" },
      },
      1500
    );
    assertIncludes(res.formattedMap, "tsEntry", "Expected TypeScript symbol in repo map");
    assertIncludes(res.formattedMap, "py_helper", "Expected Python symbol in repo map");
  },
});

// ============================================================================
// F5: Per-Edit Rollback Checkpoints (rollbackManager.ts) (R4) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F05-01",
  tier: 1,
  feature: "F5: Rollback Checkpoints",
  description: "captureSnapshot & rollback restores exact original content in VirtualWorkspace",
  fn: async () => {
    const rbMod = await loadContractModule<Record<string, any>>("lib/diff/rollbackManager.ts", [
      "RollbackManager",
    ]);
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const ws = new VirtualWorkspace({ "a.ts": "v1" });
    const rb = new rbMod.RollbackManager();
    assert(typeof rb.captureSnapshot === "function", "RollbackManager must implement captureSnapshot");
    const snap = await rb.captureSnapshot("a.ts", true, "v1", ws);
    await ws.writeFile("a.ts", "v2");
    assertEqual(await ws.readFile("a.ts"), "v2");
    const res = await rollbackSnapshot(rb, snap.id);
    assertTrue(res.success, "rollback must succeed");
    assertEqual(await ws.readFile("a.ts"), "v1", "a.ts must be restored to exact 'v1'");
  },
});

registerTest({
  id: "T1-F05-02",
  tier: 1,
  feature: "F5: Rollback Checkpoints",
  description: "rollback unlinks newly created file when existedBefore=false",
  fn: async () => {
    const rbMod = await loadContractModule<Record<string, any>>("lib/diff/rollbackManager.ts", [
      "RollbackManager",
    ]);
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const ws = new VirtualWorkspace({});
    const rb = new rbMod.RollbackManager();
    assert(typeof rb.captureSnapshot === "function", "RollbackManager must implement captureSnapshot");
    const snap = await rb.captureSnapshot("new.ts", false, "", ws);
    await ws.writeFile("new.ts", "hello");
    assertTrue(await ws.fileExists("new.ts"));
    const res = await rollbackSnapshot(rb, snap.id);
    assertTrue(res.success, "rollback of new file must succeed");
    assertFalse(await ws.fileExists("new.ts"), "newly created file must be unlinked on rollback");
  },
});

registerTest({
  id: "T1-F05-03",
  tier: 1,
  feature: "F5: Rollback Checkpoints",
  description: "LocalFilesystemWorkspace file restored to exact bytes on disk via RollbackManager",
  fn: async () => {
    const rbMod = await loadContractModule<Record<string, any>>("lib/diff/rollbackManager.ts", [
      "RollbackManager",
    ]);
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");
    await withTempDir(
      async (dir) => {
        const ws = new LocalFilesystemWorkspace(dir);
        const rb = new rbMod.RollbackManager();
        assert(typeof rb.captureSnapshot === "function", "RollbackManager must implement captureSnapshot");
        const snap = await rb.captureSnapshot("src/x.ts", true, "export const x = 1;\n", ws);
        await ws.writeFile("src/x.ts", "export const x = 999;\n");
        const res = await rollbackSnapshot(rb, snap.id);
        assertTrue(res.success, "disk rollback must succeed");
        const diskText = fs.readFileSync(path.join(dir, "src/x.ts"), "utf-8");
        assertEqual(diskText, "export const x = 1;\n", "disk file must match exact original bytes");
      },
      { "src/x.ts": "export const x = 1;\n" }
    );
  },
});

registerTest({
  id: "T1-F05-04",
  tier: 1,
  feature: "F5: Rollback Checkpoints",
  description: "Multi-file transaction rollback restores all 3 edited files in reverse order",
  fn: async () => {
    const rbMod = await loadContractModule<Record<string, any>>("lib/diff/rollbackManager.ts", [
      "RollbackManager",
    ]);
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const ws = new VirtualWorkspace({ "a.ts": "A1", "b.ts": "B1", "c.ts": "C1" });
    const rb = new rbMod.RollbackManager();
    assert(typeof rb.captureSnapshot === "function", "RollbackManager must implement captureSnapshot");
    const tx = rb.beginTransaction();
    const s1 = await rb.captureSnapshot("a.ts", true, "A1", ws);
    rb.recordTransactionSnapshot(tx, s1.id);
    await ws.writeFile("a.ts", "A2");
    const s2 = await rb.captureSnapshot("b.ts", true, "B1", ws);
    rb.recordTransactionSnapshot(tx, s2.id);
    await ws.writeFile("b.ts", "B2");
    const s3 = await rb.captureSnapshot("c.ts", true, "C1", ws);
    rb.recordTransactionSnapshot(tx, s3.id);
    await ws.writeFile("c.ts", "C2");

    const results = await rollbackTx(rb, tx);
    assertEqual(results.length, 3, "Expected 3 rollback results");
    assertEqual(results[0].filePath, "c.ts", "Expected reverse-order rollback starting with c.ts");
    assertEqual(await ws.readFile("a.ts"), "A1");
    assertEqual(await ws.readFile("b.ts"), "B1");
    assertEqual(await ws.readFile("c.ts"), "C1");
  },
});

registerTest({
  id: "T1-F05-05",
  tier: 1,
  feature: "F5: Rollback Checkpoints",
  description: "Git worktree workspace edit rolled back leaves git status clean",
  fn: async () => {
    const rbMod = await loadContractModule<Record<string, any>>("lib/diff/rollbackManager.ts", [
      "RollbackManager",
    ]);
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");
    await withTempGitRepo({ "index.ts": "export const v = 1;\n" }, async (repoDir) => {
      const ws = new LocalFilesystemWorkspace(repoDir);
      const wt = await ws.createWorktree("feat/rb-test");
      const wtPath = extractWorktreePath(wt);
      assertDefined(wtPath, "createWorktree must return valid worktree path");
      const wtWs = wt && typeof wt.readFile === "function" ? wt : new LocalFilesystemWorkspace(wtPath);
      const rb = new rbMod.RollbackManager();
      assert(typeof rb.captureSnapshot === "function", "RollbackManager must implement captureSnapshot");
      try {
        const orig = (await wtWs.readFile("index.ts")) ?? "export const v = 1;\n";
        const snap = await rb.captureSnapshot("index.ts", true, orig, wtWs);
        await wtWs.writeFile("index.ts", "export const v = 2;\n");
        await rollbackSnapshot(rb, snap.id);
        const status = execFileSync("git", ["status", "--porcelain"], {
          cwd: wtPath,
          encoding: "utf-8",
          shell: false,
        }).trim();
        assertEqual(status, "", "Git worktree must be clean after rollback");
      } finally {
        await cleanupWorktreeCompat(ws, wt, wtPath);
      }
    });
  },
});

// ============================================================================
// F6: Tool: read_file (R2) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F06-01",
  tier: 1,
  feature: "F6: read_file",
  description: "read_file returns line-numbered content (1 | ...) and totalLines=5",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const readFileTool = await loadStandardTool("read_file");
    const ws = new VirtualWorkspace({
      "src/a.ts": "line1\nline2\nline3\nline4\nline5",
    });
    const ctx = await createToolContext(ws);
    const res = await readFileTool({ path: "src/a.ts" }, ctx);
    assertEqual(res.totalLines, 5, "totalLines must be 5");
    assertEqual(res.startLine, 1, "startLine must be 1");
    assertEqual(res.endLine, 5, "endLine must be 5");
    assertIncludes(res.content, "1 | line1", "Expected '1 | line1' formatting");
    assertIncludes(res.content, "5 | line5", "Expected '5 | line5' formatting");
  },
});

registerTest({
  id: "T1-F06-02",
  tier: 1,
  feature: "F6: read_file",
  description: "read_file startLine=20 endLine=30 slices 100-line file accurately",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const readFileTool = await loadStandardTool("read_file");
    const lines = Array.from({ length: 100 }, (_, i) => `const row_${i + 1} = ${i + 1};`).join("\n");
    const ws = new VirtualWorkspace({ "src/big.ts": lines });
    const ctx = await createToolContext(ws);
    const res = await readFileTool({ path: "src/big.ts", startLine: 20, endLine: 30 }, ctx);
    assertEqual(res.startLine, 20);
    assertEqual(res.endLine, 30);
    assertIncludes(res.content, "20 | const row_20");
    assertIncludes(res.content, "30 | const row_30");
    assertNotIncludes(res.content, "19 | const row_19");
    assertNotIncludes(res.content, "31 | const row_31");
  },
});

registerTest({
  id: "T1-F06-03",
  tier: 1,
  feature: "F6: read_file",
  description: "read_file records accessed path in session readFiles Set",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const readFileTool = await loadStandardTool("read_file");
    const ws = new VirtualWorkspace({ "src/a.ts": "export const x = 1;" });
    const ctx = await createToolContext(ws);
    await readFileTool({ path: "src/a.ts" }, ctx);
    assertTrue(ctx.readFiles.has("src/a.ts"), "readFiles Set must record 'src/a.ts'");
  },
});

registerTest({
  id: "T1-F06-04",
  tier: 1,
  feature: "F6: read_file",
  description: "read_file unlocks subsequent edit_file on existing file",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const readFileTool = await loadStandardTool("read_file");
    const editFileTool = await loadStandardTool("edit_file");
    const ws = new VirtualWorkspace({ "src/a.ts": "export const x = 1;\n" });
    const ctx = await createToolContext(ws);
    await readFileTool({ path: "src/a.ts" }, ctx);
    const editRes = await editFileTool(
      { path: "src/a.ts", search: "x = 1", replace: "x = 2" },
      ctx
    );
    assertTrue(editRes.applied, "edit_file must succeed after read_file");
  },
});

registerTest({
  id: "T1-F06-05",
  tier: 1,
  feature: "F6: read_file",
  description: "read_file normalizes ./src/a.ts to canonical path in readFiles",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const readFileTool = await loadStandardTool("read_file");
    const ws = new VirtualWorkspace({ "src/a.ts": "export const x = 1;\n" });
    const ctx = await createToolContext(ws);
    const res = await readFileTool({ path: "./src/a.ts" }, ctx);
    assertIncludes(res.content, "1 | export const x = 1;");
    assertTrue(ctx.readFiles.has("src/a.ts"), "readFiles must normalize './src/a.ts' to 'src/a.ts'");
  },
});

// ============================================================================
// F7: Tool: search_code (R2) — 5 tests (Node regex fallback safe, no rg assumed)
// ============================================================================

registerTest({
  id: "T1-F07-01",
  tier: 1,
  feature: "F7: search_code",
  description: "search_code finds exact matches across workspace with accurate total_count & truncated=false",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const searchCodeTool = await loadStandardTool("search_code");
    const ws = new VirtualWorkspace({
      "a.ts": "export function authenticateUser() { return true; }\n",
      "b.ts": "import { authenticateUser } from './a';\n",
      "c.ts": "export const other = 1;\n",
      "d.ts": "export const other2 = 2;\n",
      "e.ts": "export const other3 = 3;\n",
    });
    const ctx = await createToolContext(ws);
    const res = await searchCodeTool({ query: "authenticateUser" }, ctx);
    assertEqual(res.matches.length, 2, "Expected 2 matches");
    assertEqual(res.total_count, 2, "Expected total_count === 2");
    assertFalse(res.truncated, "Expected truncated === false");
  },
});

registerTest({
  id: "T1-F07-02",
  tier: 1,
  feature: "F7: search_code",
  description: "search_code sets truncated=true and preserves total_count >= 20 when maxResults=5",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const searchCodeTool = await loadStandardTool("search_code");
    const files: Record<string, string> = {};
    for (let i = 0; i < 20; i++) {
      files[`src/f${i}.ts`] = `export const item_${i} = ${i};\n`;
    }
    const ws = new VirtualWorkspace(files);
    const ctx = await createToolContext(ws);
    const res = await searchCodeTool({ query: "const", maxResults: 5 }, ctx);
    assertEqual(res.matches.length, 5, "matches must be capped at maxResults=5");
    assert(res.total_count >= 20, `Expected total_count >= 20, got ${res.total_count}`);
    assertTrue(res.truncated, "truncated must be true when matches exceed maxResults");
  },
});

registerTest({
  id: "T1-F07-03",
  tier: 1,
  feature: "F7: search_code",
  description: "search_code supports isRegex=true matching exported function declarations",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const searchCodeTool = await loadStandardTool("search_code");
    const ws = new VirtualWorkspace({
      "a.ts": "export function alphaHandler() {}\nconst notMatched = 1;\n",
      "b.ts": "function privateHelper() {}\nexport function betaHandler() {}\n",
    });
    const ctx = await createToolContext(ws);
    const res = await searchCodeTool({ query: "export\\s+function\\s+\\w+", isRegex: true }, ctx);
    assertEqual(res.matches.length, 2, "Regex must match exactly the 2 exported functions");
  },
});

registerTest({
  id: "T1-F07-04",
  tier: 1,
  feature: "F7: search_code",
  description: "search_code with includeRepoMap=true returns PageRank repoMapSymbols alongside matches",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const searchCodeTool = await loadStandardTool("search_code");
    const ws = new VirtualWorkspace({
      "src/core.ts": "export function handler() { return 'ok'; }\n",
      "src/routes.ts": "import { handler } from './core';\nexport const r = handler();\n",
    });
    const ctx = await createToolContext(ws);
    const res = await searchCodeTool({ query: "handler", includeRepoMap: true }, ctx);
    assert(res.matches.length >= 2, "Expected matches for handler");
    assert(
      Array.isArray(res.repoMapSymbols) && res.repoMapSymbols.length > 0,
      "Expected non-empty repoMapSymbols when includeRepoMap=true"
    );
  },
});

registerTest({
  id: "T1-F07-05",
  tier: 1,
  feature: "F7: search_code",
  description: "search_code scopes results to path prefix 'src/api'",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const searchCodeTool = await loadStandardTool("search_code");
    const ws = new VirtualWorkspace({
      "src/api/chat.ts": "export const route = '/api/chat';\n",
      "src/lib/util.ts": "export const route = '/lib/util';\n",
    });
    const ctx = await createToolContext(ws);
    const res = await searchCodeTool({ query: "route", path: "src/api" }, ctx);
    assertEqual(res.matches.length, 1, "Scoped search must return only src/api match");
    assertTrue(
      String(res.matches[0].path || res.matches[0].filePath).startsWith("src/api"),
      "Match path must start with src/api"
    );
  },
});

// ============================================================================
// F8: Tool: edit_file (R2) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F08-01",
  tier: 1,
  feature: "F8: edit_file",
  description: "edit_file applies SEARCH/REPLACE on read file with syntaxCheck.ok and snapshotId",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const readFileTool = await loadStandardTool("read_file");
    const editFileTool = await loadStandardTool("edit_file");
    const ws = new VirtualWorkspace({
      "src/math.ts": "export function add(a: number, b: number) { return a + b; }\n",
    });
    const ctx = await createToolContext(ws);
    await readFileTool({ path: "src/math.ts" }, ctx);
    const res = await editFileTool(
      { path: "src/math.ts", search: "a + b", replace: "a + b + 0" },
      ctx
    );
    assertTrue(res.applied, "Expected applied: true");
    assertTrue(res.syntaxCheck?.ok, "Expected syntaxCheck.ok: true");
    assert(typeof res.snapshotId === "string" && res.snapshotId.length > 0, "Expected non-empty snapshotId");
    assertIncludes(res.newContent, "a + b + 0");
  },
});

registerTest({
  id: "T1-F08-02",
  tier: 1,
  feature: "F8: edit_file",
  description: "edit_file applies SEARCH/REPLACE patch block cleanly",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const readFileTool = await loadStandardTool("read_file");
    const editFileTool = await loadStandardTool("edit_file");
    const ws = new VirtualWorkspace({
      "src/math.ts": "export const val = 10;\n",
    });
    const ctx = await createToolContext(ws);
    await readFileTool({ path: "src/math.ts" }, ctx);
    const patch = `<<<<<<< SEARCH\nexport const val = 10;\n=======\nexport const val = 20;\n>>>>>>> REPLACE`;
    const res = await editFileTool({ path: "src/math.ts", patch }, ctx);
    assertTrue(res.applied, "Expected applied: true for patch block");
    assertTrue(res.syntaxCheck?.ok, "Expected syntaxCheck.ok: true");
    assertIncludes(res.newContent, "val = 20");
  },
});

registerTest({
  id: "T1-F08-03",
  tier: 1,
  feature: "F8: edit_file",
  description: "edit_file creates brand-new file with rollback-to-delete snapshot",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const editFileTool = await loadStandardTool("edit_file");
    const ws = new VirtualWorkspace({});
    const ctx = await createToolContext(ws);
    const res = await editFileTool(
      { path: "src/brandNew.ts", content: "export const x = 1;\n" },
      ctx
    );
    assertTrue(res.applied, "Expected new file creation to apply");
    assertTrue(await ws.fileExists("src/brandNew.ts"), "New file must exist in workspace");
    assert(typeof res.snapshotId === "string" && res.snapshotId.length > 0, "Expected snapshotId");
    const rbRes = await rollbackSnapshot(ctx.rollbackManager, res.snapshotId);
    assertTrue(rbRes.success, "Rollback of created file must succeed");
    assertFalse(await ws.fileExists("src/brandNew.ts"), "New file must be deleted on rollback");
  },
});

registerTest({
  id: "T1-F08-04",
  tier: 1,
  feature: "F8: edit_file",
  description: "edit_file validates JSON syntax on package.json edits",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const readFileTool = await loadStandardTool("read_file");
    const editFileTool = await loadStandardTool("edit_file");
    const ws = new VirtualWorkspace({
      "package.json": '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n',
    });
    const ctx = await createToolContext(ws);
    await readFileTool({ path: "package.json" }, ctx);
    const res = await editFileTool(
      { path: "package.json", search: '"1.0.0"', replace: '"1.0.1"' },
      ctx
    );
    assertTrue(res.applied, "Valid JSON edit must apply");
    assertTrue(res.syntaxCheck?.ok, "Valid JSON must pass pre-write syntax check");
    assertEqual(JSON.parse(res.newContent).version, "1.0.1");
  },
});

registerTest({
  id: "T1-F08-05",
  tier: 1,
  feature: "F8: edit_file",
  description: "edit_file supports multi-hunk SEARCH/REPLACE patch on read file",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const readFileTool = await loadStandardTool("read_file");
    const editFileTool = await loadStandardTool("edit_file");
    const ws = new VirtualWorkspace({
      "src/multi.ts": "export const a = 1;\nexport const mid = 0;\nexport const b = 2;\n",
    });
    const ctx = await createToolContext(ws);
    await readFileTool({ path: "src/multi.ts" }, ctx);
    const patch = [
      "<<<<<<< SEARCH",
      "export const a = 1;",
      "=======",
      "export const a = 10;",
      ">>>>>>> REPLACE",
      "<<<<<<< SEARCH",
      "export const b = 2;",
      "=======",
      "export const b = 20;",
      ">>>>>>> REPLACE",
    ].join("\n");
    const res = await editFileTool({ path: "src/multi.ts", patch }, ctx);
    assertTrue(res.applied, "Multi-hunk patch must apply");
    assertIncludes(res.newContent, "a = 10");
    assertIncludes(res.newContent, "b = 20");
  },
});

// ============================================================================
// F9: Tool: run_bash (R2) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F09-01",
  tier: 1,
  feature: "F9: run_bash",
  description: "run_bash executes command in local workspace returning exitCode=0 & stdout='hi'",
  fn: async () => {
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");
    const runBashTool = await loadStandardTool("run_bash");
    await withTempDir(async (dir) => {
      const ws = new LocalFilesystemWorkspace(dir);
      const ctx = await createToolContext(ws);
      const res = await runBashTool({ command: `node -e "console.log('hi')"` }, ctx);
      assertEqual(res.exitCode, 0);
      assertEqual(res.stdout.trim(), "hi");
      assertFalse(res.truncated);
    });
  },
});

registerTest({
  id: "T1-F09-02",
  tier: 1,
  feature: "F9: run_bash",
  description: "run_bash captures stderr and non-zero exitCode=2",
  fn: async () => {
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");
    const runBashTool = await loadStandardTool("run_bash");
    await withTempDir(async (dir) => {
      const ws = new LocalFilesystemWorkspace(dir);
      const ctx = await createToolContext(ws);
      const res = await runBashTool(
        { command: `node -e "console.error('oops'); process.exit(2)"` },
        ctx
      );
      assertEqual(res.exitCode, 2, "Expected exitCode 2");
      assertIncludes(res.stderr, "oops", "Expected stderr to include 'oops'");
    });
  },
});

registerTest({
  id: "T1-F09-03",
  tier: 1,
  feature: "F9: run_bash",
  description: "run_bash respects subdirectory cwd='sub' inside workspace",
  fn: async () => {
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");
    const runBashTool = await loadStandardTool("run_bash");
    await withTempDir(
      async (dir) => {
        const ws = new LocalFilesystemWorkspace(dir);
        const ctx = await createToolContext(ws);
        const res = await runBashTool(
          { command: `node -e "console.log(process.cwd())"`, cwd: "sub" },
          ctx
        );
        assertEqual(res.exitCode, 0);
        assertTrue(res.stdout.trim().endsWith("sub"), `Expected cwd ending in 'sub', got: ${res.stdout}`);
      },
      { "sub/marker.txt": "ok" }
    );
  },
});

registerTest({
  id: "T1-F09-04",
  tier: 1,
  feature: "F9: run_bash",
  description: "run_bash executes stateless subprocesses (env mutations do not leak across calls)",
  fn: async () => {
    const LocalFilesystemWorkspace = await loadWorkspaceClass("local");
    const runBashTool = await loadStandardTool("run_bash");
    await withTempDir(async (dir) => {
      const ws = new LocalFilesystemWorkspace(dir);
      const ctx = await createToolContext(ws);
      await runBashTool(
        {
          command:
            process.platform === "win32"
              ? "set LOT_E2E_LEAK=secret_val"
              : "export LOT_E2E_LEAK=secret_val",
        },
        ctx
      );
      const res2 = await runBashTool(
        { command: `node -e "console.log(process.env.LOT_E2E_LEAK || 'UNSET')"` },
        ctx
      );
      assertEqual(res2.stdout.trim(), "UNSET", "Stateless subprocess must not persist env vars");
    });
  },
});

registerTest({
  id: "T1-F09-05",
  tier: 1,
  feature: "F9: run_bash",
  description: "LOT_MODES defines command execution policy per operational mode",
  fn: async () => {
    const modesMod = await loadContractModule<Record<string, any>>("lib/agent/modes.ts", ["LOT_MODES"]);
    assertFalse(modesMod.LOT_MODES.plan.allowCommandExecution, "plan mode must disallow command execution");
    assertFalse(modesMod.LOT_MODES.audit.allowCommandExecution, "audit mode must disallow command execution");
    assertTrue(
      Boolean(modesMod.LOT_MODES.auto?.allowCommandExecution || modesMod.LOT_MODES.act?.allowCommandExecution),
      "At least one writable mode (act/auto) must support command execution under guardrails"
    );
  },
});

// ============================================================================
// F10: Tool: spawn_subagent (R2) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F10-01",
  tier: 1,
  feature: "F10: spawn_subagent",
  description: "spawn_subagent executes researcher role and returns structured findings & filesRead",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const spawnSubagentTool = await loadStandardTool("spawn_subagent");
    const ws = new VirtualWorkspace({
      "src/a.ts": "export function alpha() { return 1; }\n",
      "src/b.ts": "export function beta() { return 2; }\n",
    });
    const ctx = await createToolContext(ws);
    const res = await spawnSubagentTool(
      { role: "researcher", prompt: "Summarize exports", targetFiles: ["src/a.ts", "src/b.ts"] },
      ctx
    );
    assertEqual(res.role, "researcher");
    assert(typeof res.summary === "string" && res.summary.length > 0, "Expected non-empty summary");
    assert(Array.isArray(res.findings), "Expected findings array");
    assert(Array.isArray(res.filesRead), "Expected filesRead array");
    assert(res.durationMs >= 0, "Expected durationMs >= 0");
  },
});

registerTest({
  id: "T1-F10-02",
  tier: 1,
  feature: "F10: spawn_subagent",
  description: "spawn_subagent runs in an isolated context window without polluting parent readFiles",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const spawnSubagentTool = await loadStandardTool("spawn_subagent");
    const ws = new VirtualWorkspace({
      "a.ts": "export const a = 1;\n",
      "b.ts": "export const b = 2;\n",
    });
    const ctx = await createToolContext(ws);
    ctx.readFiles.add("a.ts");
    const parentMessages = [{ role: "user", content: "initial" }];
    await spawnSubagentTool(
      { role: "researcher", prompt: "Read b.ts and summarize", targetFiles: ["b.ts"] },
      { ...ctx, messages: parentMessages }
    );
    assertTrue(ctx.readFiles.has("a.ts"), "Parent readFiles must retain a.ts");
    assertFalse(ctx.readFiles.has("b.ts"), "Subagent read of b.ts must NOT pollute parent readFiles");
    assertEqual(parentMessages.length, 1, "Parent messages array must remain unmodified");
  },
});

registerTest({
  id: "T1-F10-03",
  tier: 1,
  feature: "F10: spawn_subagent",
  description: "spawn_subagent executes security_auditor role returning structured findings",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const spawnSubagentTool = await loadStandardTool("spawn_subagent");
    const ws = new VirtualWorkspace({
      "auth.ts": "export function login(pwd: string) { return eval(pwd); }\n",
    });
    const ctx = await createToolContext(ws);
    const res = await spawnSubagentTool(
      { role: "security_auditor", prompt: "Audit auth.ts", targetFiles: ["auth.ts"] },
      ctx
    );
    assertEqual(res.role, "security_auditor");
    assert(Array.isArray(res.findings), "Expected findings array from security_auditor");
    assert(res.findings.length >= 1, "Security auditor should report findings on eval(pwd)");
  },
});

registerTest({
  id: "T1-F10-04",
  tier: 1,
  feature: "F10: spawn_subagent",
  description: "LotCodeEngine.runTask supports spawn_subagent tool execution and feeds summary back",
  fn: async () => {
    const engineMod = await loadContractModule<Record<string, any>>("lib/agents/lotCodeEngine.ts", [
      "LotCodeEngine",
    ]);
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const ws = new VirtualWorkspace({ "src/app.ts": "export const v = 1;\n" });
    let turn = 0;
    const events: any[] = [];
    const result = await engineMod.LotCodeEngine.runTask({
      prompt: "Delegate research to subagent",
      mode: "plan",
      workspace: ws,
      complete: async () => {
        turn++;
        if (turn === 1) {
          return `<thought>Delegate to researcher</thought><action name="spawn_subagent" role="researcher" path="src/app.ts">Summarize src/app.ts</action>`;
        }
        return `<thought>Done</thought><action name="finish">Completed with subagent summary</action>`;
      },
      onEvent: (e: any) => events.push(e),
    });
    assertTrue(result.success, "LotCodeEngine.runTask must succeed");
    const toolCalls = events.filter((e) => e.type === "tool_call" && e.toolName === "spawn_subagent");
    assert(toolCalls.length >= 1, "LotCodeEngine must emit tool_call for spawn_subagent");
  },
});

registerTest({
  id: "T1-F10-05",
  tier: 1,
  feature: "F10: spawn_subagent",
  description: "spawn_subagent enforces bounded maxIterations=2",
  fn: async () => {
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const spawnSubagentTool = await loadStandardTool("spawn_subagent");
    const ws = new VirtualWorkspace({ "src/a.ts": "export const a = 1;\n" });
    const ctx = await createToolContext(ws);
    let callCount = 0;
    const res = await spawnSubagentTool(
      { role: "coder", prompt: "Analyze", targetFiles: ["src/a.ts"], maxIterations: 2 },
      {
        ...ctx,
        complete: async () => {
          callCount++;
          return `<thought>loop</thought><action name="read_file" path="src/a.ts"></action>`;
        },
      }
    );
    assert(callCount <= 2, `Subagent exceeded maxIterations=2 (ran ${callCount})`);
    assertDefined(res.summary, "Expected bounded summary on termination");
  },
});

// ============================================================================
// F11: AGENTS.md / LOT.md Auto-Discovery (R3) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F11-01",
  tier: 1,
  feature: "F11: Instruction Discovery",
  description: "discoverInstructions locates AGENTS.md at Git repo root",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>(
      "lib/agent/instructionDiscovery.ts",
      ["discoverInstructions"]
    );
    await withTempGitRepo({ "AGENTS.md": "# Root Rules\nAlways write strict TS." }, async (repo) => {
      const res = await mod.discoverInstructions({ targetDir: repo });
      assertEqual(res.instructions.length, 1, "Expected 1 discovered instruction at repo root");
      assertIncludes(res.mergedPrompt, "Always write strict TS", "Must discover root AGENTS.md");
    });
  },
});

registerTest({
  id: "T1-F11-02",
  tier: 1,
  feature: "F11: Instruction Discovery",
  description: "discoverInstructions walks hierarchically in root-to-leaf order",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>(
      "lib/agent/instructionDiscovery.ts",
      ["discoverInstructions"]
    );
    await withTempGitRepo(
      {
        "AGENTS.md": "ROOT_RULE",
        "packages/api/LOT.md": "LEAF_RULE",
      },
      async (repo) => {
        const res = await mod.discoverInstructions({ targetDir: path.join(repo, "packages", "api") });
        const rootIdx = res.mergedPrompt.indexOf("ROOT_RULE");
        const leafIdx = res.mergedPrompt.indexOf("LEAF_RULE");
        assert(rootIdx >= 0 && leafIdx >= 0, "Must discover both root AGENTS.md and leaf LOT.md");
        assert(rootIdx < leafIdx, "Root instruction must precede leaf instruction");
      }
    );
  },
});

registerTest({
  id: "T1-F11-03",
  tier: 1,
  feature: "F11: Instruction Discovery",
  description: "discoverInstructions loads both AGENTS.md and LOT.md in the same directory",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>(
      "lib/agent/instructionDiscovery.ts",
      ["discoverInstructions"]
    );
    await withTempGitRepo(
      { "AGENTS.md": "FROM_AGENTS", "LOT.md": "FROM_LOT" },
      async (repo) => {
        const res = await mod.discoverInstructions({ targetDir: repo });
        assertIncludes(res.mergedPrompt, "FROM_AGENTS");
        assertIncludes(res.mergedPrompt, "FROM_LOT");
      }
    );
  },
});

registerTest({
  id: "T1-F11-04",
  tier: 1,
  feature: "F11: Instruction Discovery",
  description: "discoverInstructions stops at .git root and does not leak parent AGENTS.md above repo",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>(
      "lib/agent/instructionDiscovery.ts",
      ["discoverInstructions"]
    );
    await withTempDir(async (outerDir) => {
      fs.writeFileSync(path.join(outerDir, "AGENTS.md"), "OUTSIDE_SECRET_RULE", "utf-8");
      const innerRepo = path.join(outerDir, "repo");
      fs.mkdirSync(path.join(innerRepo, "sub"), { recursive: true });
      execFileSync("git", ["init"], { cwd: innerRepo, stdio: "pipe", shell: false });
      fs.writeFileSync(path.join(innerRepo, "LOT.md"), "INSIDE_RULE", "utf-8");

      const res = await mod.discoverInstructions({ targetDir: path.join(innerRepo, "sub") });
      assertIncludes(res.mergedPrompt, "INSIDE_RULE");
      assertNotIncludes(res.mergedPrompt, "OUTSIDE_SECRET_RULE", "Must NOT traverse above .git root");
      assertNotIncludes(JSON.stringify(res), "OUTSIDE_SECRET_RULE", "Must NOT traverse above .git root");
    });
  },
});

registerTest({
  id: "T1-F11-05",
  tier: 1,
  feature: "F11: Instruction Discovery",
  description: "Discovered instructions placed at index >= 1 without mutating index-0 systemPrompt",
  fn: async () => {
    const discMod = await loadContractModule<Record<string, any>>(
      "lib/agent/instructionDiscovery.ts",
      ["discoverInstructions"]
    );
    const ctxMod = await loadContractModule<Record<string, any>>("lib/contextManager.ts", [
      "buildFastInfiniteContext",
    ]);
    await withTempGitRepo({ "LOT.md": "Use strict types always." }, async (repo) => {
      const discovered = await discMod.discoverInstructions({ targetDir: repo });
      const instrText = String(discovered.mergedPrompt ?? discovered.combined ?? discovered.content ?? "");
      const sys = "STATIC_SYSTEM_PROMPT";
      const out = ctxMod.buildFastInfiniteContext(
        sys,
        [{ role: "user", content: "hi" }],
        instrText
      );
      assertEqual(out.optimizedMessages[0].content, sys, "Index-0 systemPrompt must remain byte-identical");
      const tailText = out.optimizedMessages.slice(1).map((m: any) => m.content).join("\n");
      assertIncludes(tailText, "Use strict types always", "Discovered instructions must appear at index >= 1");
    });
  },
});

// ============================================================================
// F12: Prefix-Cache Context Ordering (contextManager.ts) (R3) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F12-01",
  tier: 1,
  feature: "F12: Prefix-Cache Ordering",
  description: "buildFastInfiniteContext preserves exact systemPrompt at index 0 with no summary",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/contextManager.ts", [
      "buildFastInfiniteContext",
    ]);
    const sys = "STATIC_SYS";
    const msgs = [
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
      { role: "assistant", content: "a2" },
    ];
    const res = mod.buildFastInfiniteContext(sys, msgs, "");
    assertEqual(res.optimizedMessages[0].role, "system");
    assertEqual(res.optimizedMessages[0].content, sys);
  },
});

registerTest({
  id: "T1-F12-02",
  tier: 1,
  feature: "F12: Prefix-Cache Ordering",
  description: "Non-empty existingSummary is placed at index >= 1 while index 0 stays byte-identical",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/contextManager.ts", [
      "buildFastInfiniteContext",
    ]);
    const sys = "STATIC_SYS_PROMPT";
    const summary = "Prior turn summary about auth module";
    const res = mod.buildFastInfiniteContext(
      sys,
      [{ role: "user", content: "next" }],
      summary
    );
    assertEqual(res.optimizedMessages[0].content, sys, "Index 0 must stay byte-identical");
    const after0 = res.optimizedMessages.slice(1).map((m: any) => m.content).join("\n");
    assertIncludes(after0, summary, "Summary must live at index >= 1");
  },
});

registerTest({
  id: "T1-F12-03",
  tier: 1,
  feature: "F12: Prefix-Cache Ordering",
  description: "15-message compaction keeps index 0 byte-identical and places summary at index >= 1",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/contextManager.ts", [
      "buildFastInfiniteContext",
    ]);
    const sys = "STATIC_SYS_15";
    const msgs = Array.from({ length: 15 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Turn ${i} content`,
    }));
    const res = mod.buildFastInfiniteContext(sys, msgs, "");
    assertEqual(res.optimizedMessages[0].content, sys, "Compaction must NOT mutate index 0");
    assert(res.updatedSummary.length > 0, "Compaction must produce updatedSummary");
    const after0 = res.optimizedMessages.slice(1).map((m: any) => m.content).join("\n");
    assertIncludes(after0, "EARLIER CONVERSATION", "Summary marker must live at index >= 1");
  },
});

registerTest({
  id: "T1-F12-04",
  tier: 1,
  feature: "F12: Prefix-Cache Ordering",
  description: "Multi-turn sequence (Turn 1 -> 10 -> 20) keeps index-0 systemPrompt 100% identical",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/contextManager.ts", [
      "buildFastInfiniteContext",
    ]);
    const sys = "IMMUTABLE_PREFIX_SYSTEM_PROMPT";
    const makeMsgs = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Message #${i} payload`,
      }));
    const r1 = mod.buildFastInfiniteContext(sys, makeMsgs(1), "");
    const r10 = mod.buildFastInfiniteContext(sys, makeMsgs(10), r1.updatedSummary);
    const r20 = mod.buildFastInfiniteContext(sys, makeMsgs(20), r10.updatedSummary);
    assertEqual(r1.optimizedMessages[0].content, sys);
    assertEqual(r10.optimizedMessages[0].content, sys);
    assertEqual(r20.optimizedMessages[0].content, sys);
  },
});

registerTest({
  id: "T1-F12-05",
  tier: 1,
  feature: "F12: Prefix-Cache Ordering",
  description: "buildInfiniteContext keeps index 0 immutable and returns updatedSummary",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/contextManager.ts", [
      "buildInfiniteContext",
    ]);
    const sys = "ASYNC_STATIC_SYS";
    const msgs = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Msg ${i}`,
    }));
    const res = await mod.buildInfiniteContext(null, sys, msgs, "prior sum");
    assertEqual(res.optimizedMessages[0].content, sys);
    assert(res.updatedSummary.length > 0, "Expected non-empty updatedSummary");
  },
});

// ============================================================================
// F13: Reasoning-Blind 2-Stage Action Guards (hitlGate.ts) (R3) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F13-01",
  tier: 1,
  feature: "F13: Reasoning-Blind HITL",
  description: "evaluateTwoStage allows safe read_file in Stage 1",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/agent/hitlGate.ts", [
      "evaluateTwoStage",
    ]);
    const res = mod.evaluateTwoStage(
      { toolName: "read_file", args: { path: "src/a.ts" } },
      { mode: "act" }
    );
    assertEqual(res.stage, 1);
    assertEqual(res.decision, "ALLOW");
  },
});

registerTest({
  id: "T1-F13-02",
  tier: 1,
  feature: "F13: Reasoning-Blind HITL",
  description: "evaluateTwoStage allows safe search_code in plan mode at Stage 1",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/agent/hitlGate.ts", [
      "evaluateTwoStage",
    ]);
    const res = mod.evaluateTwoStage(
      { toolName: "search_code", args: { query: "foo" } },
      { mode: "plan" }
    );
    assertEqual(res.stage, 1);
    assertEqual(res.decision, "ALLOW");
  },
});

registerTest({
  id: "T1-F13-03",
  tier: 1,
  feature: "F13: Reasoning-Blind HITL",
  description: "evaluateTwoStage requires confirmation for edit_file without Stage 2 approval",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/agent/hitlGate.ts", [
      "evaluateTwoStage",
    ]);
    const res = mod.evaluateTwoStage(
      { toolName: "edit_file", args: { path: "src/a.ts" } },
      { mode: "act" }
    );
    assertEqual(res.decision, "REQUIRE_CONFIRMATION");
    assert(typeof res.policyRule === "string" && res.policyRule.length > 0, "Expected policyRule");
    assert(typeof res.reason === "string" && res.reason.length > 0, "Expected reason");

    const rejected = mod.evaluateTwoStage(
      { toolName: "edit_file", args: { path: "src/a.ts" } },
      { mode: "act", stage2Confirmed: false }
    );
    assertEqual(rejected.decision, "DENY", "Explicit stage2Confirmed=false must return DENY");
  },
});

registerTest({
  id: "T1-F13-04",
  tier: 1,
  feature: "F13: Reasoning-Blind HITL",
  description: "evaluateTwoStage allows edit_file at Stage 2 when stage2Confirmed=true",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/agent/hitlGate.ts", [
      "evaluateTwoStage",
    ]);
    const res = mod.evaluateTwoStage(
      { toolName: "edit_file", args: { path: "src/a.ts" } },
      { mode: "act", stage2Confirmed: true }
    );
    assertEqual(res.stage, 2);
    assertEqual(res.decision, "ALLOW");
  },
});

registerTest({
  id: "T1-F13-05",
  tier: 1,
  feature: "F13: Reasoning-Blind HITL",
  description: "run_bash safe test command requires confirmation in Stage 1 and allows in Stage 2",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/agent/hitlGate.ts", [
      "evaluateTwoStage",
    ]);
    const s1 = mod.evaluateTwoStage(
      { toolName: "run_bash", args: { command: "npm test" } },
      { mode: "act" }
    );
    assertEqual(s1.decision, "REQUIRE_CONFIRMATION");
    const s2 = mod.evaluateTwoStage(
      { toolName: "run_bash", args: { command: "npm test" } },
      { mode: "act", stage2Confirmed: true }
    );
    assertEqual(s2.stage, 2);
    assertEqual(s2.decision, "ALLOW");
  },
});

// ============================================================================
// F14: Automated Verification & Self-Healing Loop (R3) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F14-01",
  tier: 1,
  feature: "F14: Self-Healing Loop",
  description: "executeSelfHealingLoop returns DiffVerificationSummary passed for valid TS code",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/agent/selfHealingLoop.ts", [
      "executeSelfHealingLoop",
    ]);
    const res = await mod.executeSelfHealingLoop(
      "src/ok.ts",
      "export function sum(a: number, b: number): number { return a + b; }\n"
    );
    const summary = res.verification;
    assertEqual(summary.status, "passed");
    assertTrue(summary.syntaxOk);
    assertTrue(summary.lintTypecheckOk);
    assertTrue(summary.testsOk);
  },
});

registerTest({
  id: "T1-F14-02",
  tier: 1,
  feature: "F14: Self-Healing Loop",
  description: "executeSelfHealingLoop heals unclosed '{' in TS file",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/agent/selfHealingLoop.ts", [
      "executeSelfHealingLoop",
      "validateCodeSyntax",
    ]);
    const res = await mod.executeSelfHealingLoop("app.ts", "export function f() { return 1;");
    assertTrue(res.healed, "Expected healed: true");
    assert(res.attempts >= 1, "Expected attempts >= 1");
    assertTrue(mod.validateCodeSyntax("app.ts", res.finalCode).valid, "Healed code must be valid");
  },
});

registerTest({
  id: "T1-F14-03",
  tier: 1,
  feature: "F14: Self-Healing Loop",
  description: "LotCodeEngine.runTask emits structured verification (DiffVerificationSummary) on diff",
  fn: async () => {
    const engineMod = await loadContractModule<Record<string, any>>("lib/agents/lotCodeEngine.ts", [
      "LotCodeEngine",
    ]);
    const VirtualWorkspace = await loadWorkspaceClass("virtual");
    const ws = new VirtualWorkspace({ "src/a.ts": "export const x = 1;\n" });
    let turn = 0;
    const events: any[] = [];
    await engineMod.LotCodeEngine.runTask({
      prompt: "Update x to 2",
      mode: "act",
      workspace: ws,
      complete: async () => {
        turn++;
        if (turn === 1) return `<thought>read</thought><action name="read_file" path="src/a.ts"></action>`;
        if (turn === 2) {
          return `<thought>edit</thought><action name="edit_file" path="src/a.ts">\n<<<<<<< SEARCH\nexport const x = 1;\n=======\nexport const x = 2;\n>>>>>>> REPLACE\n</action>`;
        }
        return `<thought>done</thought><action name="finish">Updated x</action>`;
      },
      onEvent: (e: any) => events.push(e),
    });
    const verifyEvents = events.filter((e) => e.type === "verification");
    assert(verifyEvents.length >= 1, "Expected verification SSE event");
    const vObj = verifyEvents[verifyEvents.length - 1].verification;
    assertDefined(vObj, "verification event must carry DiffVerificationSummary object");
    assertEqual(vObj.status, "passed", "Expected verification.status === 'passed'");
  },
});

registerTest({
  id: "T1-F14-04",
  tier: 1,
  feature: "F14: Self-Healing Loop",
  description: "executeSelfHealingLoop retries with repairCallback and passes on attempt 2",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/agent/selfHealingLoop.ts", [
      "executeSelfHealingLoop",
    ]);
    let repaired = false;
    const res = await mod.executeSelfHealingLoop(
      "src/bad.ts",
      "export const n: number = 'wrong';\n",
      {
        maxAttempts: 3,
        repairCallback: async () => {
          repaired = true;
          return "export const n: number = 42;\n";
        },
      }
    );
    const summary = res.verification;
    assertTrue(repaired, "Expected repairCallback to be invoked on attempt 1 failure");
    assertEqual(summary.status, "passed", "Expected status 'passed' after repair");
    assert(summary.attempts >= 2, `Expected attempts >= 2, got ${summary.attempts}`);
  },
});

registerTest({
  id: "T1-F14-05",
  tier: 1,
  feature: "F14: Self-Healing Loop",
  description: "executeSelfHealingLoop rewrites excessive relative traversal ../../../../ to @/",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/agent/selfHealingLoop.ts", [
      "executeSelfHealingLoop",
    ]);
    const res = await mod.executeSelfHealingLoop(
      "Comp.tsx",
      `import { x } from "../../../../lib/x";\nexport default function App() { return null; }\n`
    );
    assertTrue(res.healed);
    assertIncludes(res.finalCode, "@/lib/x");
    assertNotIncludes(res.finalCode, "../../../../");
  },
});

// ============================================================================
// F15: Verify-Before-Preview UI (R3) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F15-01",
  tier: 1,
  feature: "F15: Verify-Before-Preview",
  description: "parseDiff strips diff --git, index, --- and +++ headers from ctx lines",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("components/DiffViewer.tsx", [
      "parseDiff",
    ]);
    const raw = [
      "diff --git a/src/f.ts b/src/f.ts",
      "index 1111111..2222222 100644",
      "--- a/src/f.ts",
      "+++ b/src/f.ts",
      "@@ -1,2 +1,2 @@",
      "-const a = 1;",
      "+const a = 2;",
      " const b = 3;",
    ].join("\n");
    const parsed = mod.parseDiff(raw);
    const nonHeaderContents = parsed.lines.map((l: any) => l.content).join("\n");
    assertNotIncludes(nonHeaderContents, "diff --git", "parseDiff must not emit diff --git as content");
    assertNotIncludes(nonHeaderContents, "--- a/src/f.ts", "parseDiff must not emit --- header as ctx");
    assertNotIncludes(nonHeaderContents, "+++ b/src/f.ts", "parseDiff must not emit +++ header as ctx");
    assert(parsed.lines.some((l: any) => l.type === "add" && l.content === "const a = 2;"));
    assert(parsed.lines.some((l: any) => l.type === "del" && l.content === "const a = 1;"));
  },
});

registerTest({
  id: "T1-F15-02",
  tier: 1,
  feature: "F15: Verify-Before-Preview",
  description: "DiffViewer enables Accept button and renders hunks when verification.status === 'passed'",
  fn: async () => {
    const html = await renderReactComponentToHtml("components/DiffViewer.tsx", "DiffViewer", {
      filePath: "src/app.ts",
      diffText: "@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;",
      blockUnverified: true,
      verification: {
        status: "passed",
        syntaxOk: true,
        lintTypecheckOk: true,
        testsOk: true,
        attempts: 1,
        errors: [],
      },
    });
    assertIncludes(html, "const a = 2;", "Verified diff hunk must render");
    const acceptBtn = findButtonElementByLabel(html, /\bAccept\b/i);
    assertDefined(acceptBtn, "Accept button must render when verification passed");
    assertFalse(acceptBtn.disabled, "Accept button must NOT be disabled when passed");
  },
});

registerTest({
  id: "T1-F15-03",
  tier: 1,
  feature: "F15: Verify-Before-Preview",
  description: "DiffViewer 3-Way mode enables Apply to Sandbox when verification.status === 'passed'",
  fn: async () => {
    const html = await renderReactComponentToHtml("components/DiffViewer.tsx", "DiffViewer", {
      filePath: "src/app.ts",
      candidateA: "export const a = 1;",
      candidateB: "export const a = 2;",
      synthesized: "export const a = 2;",
      blockUnverified: true,
      verification: {
        status: "passed",
        syntaxOk: true,
        lintTypecheckOk: true,
        testsOk: true,
        attempts: 1,
        errors: [],
      },
    });
    assertIncludes(html, "1-Click Apply to Sandbox");
    const applyBtn = findButtonElementByLabel(html, /Apply to Sandbox/i);
    assertDefined(applyBtn, "3-Way Apply to Sandbox button must render when passed");
    assertFalse(applyBtn.disabled, "3-Way Apply button must be enabled when passed");
  },
});

registerTest({
  id: "T1-F15-04",
  tier: 1,
  feature: "F15: Verify-Before-Preview",
  description: "LotCodeModal uses newContent (not raw diffText) when mirroring auto-applied diffs",
  fn: async () => {
    const src = readRepoFile("components/LotCodeModal.tsx");
    assertFalse(
      /setFiles\([\s\S]{0,200}\bblock\.diff\b/.test(src),
      "LotCodeModal must NOT overwrite files[path] with raw block.diff text"
    );
    assert(
      /\bblock\.newContent\b/.test(src) || /setFiles\([\s\S]{0,200}\bnewContent\b/.test(src),
      "LotCodeModal must wire diffBlock.newContent separately from diffText into setFiles"
    );
  },
});

registerTest({
  id: "T1-F15-05",
  tier: 1,
  feature: "F15: Verify-Before-Preview",
  description: "LotAgentIDE displays passed verification status when verificationReport.status === 'passed'",
  fn: async () => {
    const html = await renderReactComponentToHtml("components/LotAgentIDE.tsx", "LotAgentIDE", {
      files: { "src/a.ts": { path: "src/a.ts", content: "export const a = 1;", language: "typescript" } },
      diffs: [],
      planSteps: [],
      isStreaming: false,
      verificationReport: {
        status: "passed",
        totalChecks: 3,
        passedChecks: 3,
        syntaxErrors: [],
        runtimeErrors: [],
        timestamp: Date.now(),
      },
    });
    assert(
      html.toLowerCase().includes("passed") || html.toLowerCase().includes("verified"),
      "LotAgentIDE must display verified/passed indicator"
    );
  },
});

// ============================================================================
// F16: Non-Interactive ESLint Setup (R3) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F16-01",
  tier: 1,
  feature: "F16: Non-Interactive ESLint",
  description: "Root repository contains valid non-interactive ESLint configuration",
  fn: async () => {
    const candidates = [
      ".eslintrc.json",
      ".eslintrc.js",
      ".eslintrc.cjs",
      "eslint.config.mjs",
      "eslint.config.js",
    ];
    const found = candidates.find((c) => fileExistsInRepo(c));
    assertDefined(found, "Expected an ESLint config file (.eslintrc.json / eslint.config.*) in repo root");
    if (found.endsWith(".json")) {
      const parsed = JSON.parse(readRepoFile(found));
      assertDefined(parsed.extends || parsed.rules, "ESLint JSON config must define extends or rules");
    }
  },
});

registerTest({
  id: "T1-F16-02",
  tier: 1,
  feature: "F16: Non-Interactive ESLint",
  description: "npm run lint runs non-interactively with closed stdin and exits 0",
  fn: async () => {
    const res = await runShellScriptCommand(npmBin(), ["run", "lint"], {
      closeStdin: true,
      timeoutMs: 45000,
    });
    assertFalse(res.timedOut, "npm run lint hung/timed out (likely interactive prompt)");
    assertEqual(res.exitCode, 0, `npm run lint failed (${res.exitCode}): ${res.stdout}\n${res.stderr}`);
  },
});

registerTest({
  id: "T1-F16-03",
  tier: 1,
  feature: "F16: Non-Interactive ESLint",
  description: "npx eslint components/DiffViewer.tsx exits 0",
  fn: async () => {
    const eslintPath = eslintBin();
    assertTrue(fs.existsSync(eslintPath), `${eslintPath} must be installed`);
    const res = await runShellScriptCommand(eslintPath, ["components/DiffViewer.tsx"], {
      closeStdin: true,
      timeoutMs: 30000,
    });
    assertEqual(res.exitCode, 0, `eslint DiffViewer.tsx failed: ${res.stdout}\n${res.stderr}`);
  },
});

registerTest({
  id: "T1-F16-04",
  tier: 1,
  feature: "F16: Non-Interactive ESLint",
  description: "npx eslint app/api/agent/lot-code/route.ts exits 0",
  fn: async () => {
    const eslintPath = eslintBin();
    assertTrue(fs.existsSync(eslintPath), `${eslintPath} must be installed`);
    const res = await runShellScriptCommand(eslintPath, ["app/api/agent/lot-code/route.ts"], {
      closeStdin: true,
      timeoutMs: 30000,
    });
    assertEqual(res.exitCode, 0, `eslint lot-code/route.ts failed: ${res.stdout}\n${res.stderr}`);
  },
});

registerTest({
  id: "T1-F16-05",
  tier: 1,
  feature: "F16: Non-Interactive ESLint",
  description: "npm run typecheck exits 0",
  fn: async () => {
    const res = await runShellScriptCommand(npmBin(), ["run", "typecheck"], {
      closeStdin: true,
      timeoutMs: 60000,
    });
    assertEqual(res.exitCode, 0, `npm run typecheck failed: ${res.stdout}\n${res.stderr}`);
  },
});

// ============================================================================
// F17: English-Only Output Enforcement (R5) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F17-01",
  tier: 1,
  feature: "F17: English-Only Output",
  description: "cleanModelOutput extracts followUps and preserves fluent English prose",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("components/cleanModelOutput.ts", [
      "cleanModelOutput",
    ]);
    const raw =
      "<think>internal</think>Closures capture lexical scope cleanly.\n[FOLLOWUPS: What is hoisting? | Explain prototypes]";
    const out = mod.cleanModelOutput(raw, "Explain closures");
    assertIncludes(out.cleanMarkdown, "Closures capture lexical scope cleanly.");
    assertNotIncludes(out.cleanMarkdown, "<think>");
    assertEqual(out.followUps.length, 2);
    assertEnglishOnlyProse(out.cleanMarkdown, "T1-F17-01");
  },
});

registerTest({
  id: "T1-F17-02",
  tier: 1,
  feature: "F17: English-Only Output",
  description: "POST /api/chat (stream: false) responds in clean English for coding query",
  fn: async () => {
    const res = await invokeRouteOrLive("/api/chat", {
      method: "POST",
      body: {
        messages: [{ role: "user", content: "Explain binary search in TypeScript" }],
        stream: false,
      },
      timeoutMs: 35000,
    });
    assertEqual(res.status, 200);
    const data = (await res.json()) as Record<string, any>;
    assert(typeof data.message === "string" && data.message.length > 0, "Expected non-empty message");
    assertEnglishOnlyProse(data.message, "/api/chat binary search");
  },
});

registerTest({
  id: "T1-F17-03",
  tier: 1,
  feature: "F17: English-Only Output",
  description: "All coding agent system prompts (lotSuperAgent, lotCodeEngine, dualModelOrchestrator, bin/lot.js) enforce English-only",
  fn: async () => {
    const files = [
      "lib/lotSuperAgent.ts",
      "lib/agents/lotCodeEngine.ts",
      "lib/agent/dualModelOrchestrator.ts",
      "bin/lot.js",
    ];
    for (const f of files) {
      const content = readRepoFile(f);
      assert(
        /(respond\s+strictly\s+in[^.\n]*english|english[- ]only|fluent\s+english|strictly\s+in\s+(?:clean,\s*)?english)/i.test(
          content
        ),
        `Coding prompt file ${f} is missing explicit English-only output directive`
      );
    }
  },
});

registerTest({
  id: "T1-F17-04",
  tier: 1,
  feature: "F17: English-Only Output",
  description: "POST /api/chat greeting 'hello' returns clean English LOT greeting",
  fn: async () => {
    const res = await invokeRouteOrLive("/api/chat", {
      method: "POST",
      body: {
        messages: [{ role: "user", content: "hello" }],
        stream: false,
      },
    });
    assertEqual(res.status, 200);
    const data = (await res.json()) as Record<string, any>;
    assertEnglishOnlyProse(String(data.message || ""), "greeting");
    assertIncludes(String(data.message || ""), "LOT");
  },
});

registerTest({
  id: "T1-F17-05",
  tier: 1,
  feature: "F17: English-Only Output",
  description: "cleanModelOutput preserves clean technical English prose unmodified",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("components/cleanModelOutput.ts", [
      "cleanModelOutput",
    ]);
    const input = "Use async/await for promises and catch rejections cleanly.";
    const out = mod.cleanModelOutput(input, "js async");
    assertIncludes(out.cleanMarkdown, input);
  },
});

// ============================================================================
// F18: Zero Model or Vendor Watermarks (R5) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F18-01",
  tier: 1,
  feature: "F18: Zero Watermarks",
  description: "DiffViewer standard and 3-way renders contain zero vendor/model/competitor watermarks",
  fn: async () => {
    const stdHtml = await renderReactComponentToHtml("components/DiffViewer.tsx", "DiffViewer", {
      filePath: "src/a.ts",
      diffText: "@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;",
    });
    const threeWayHtml = await renderReactComponentToHtml("components/DiffViewer.tsx", "DiffViewer", {
      filePath: "src/a.ts",
      candidateA: "const a = 1;",
      candidateB: "const a = 2;",
      synthesized: "const a = 2;",
    });
    assertNoWatermarks(stdHtml, FORBIDDEN_UI_WATERMARKS, "DiffViewer standard");
    assertNoWatermarks(threeWayHtml, FORBIDDEN_UI_WATERMARKS, "DiffViewer 3-way");
  },
});

registerTest({
  id: "T1-F18-02",
  tier: 1,
  feature: "F18: Zero Watermarks",
  description: "SettingsModal renders zero Nemotron / MiniMax / vendor watermarks",
  fn: async () => {
    const html = await renderReactComponentToHtml("components/SettingsModal.tsx", "SettingsModal", {
      isOpen: true,
      onClose: () => {},
      customPrompt: "You are LOT.",
      onSaveCustomPrompt: () => {},
    });
    assertNoWatermarks(html, FORBIDDEN_UI_WATERMARKS, "SettingsModal");
  },
});

registerTest({
  id: "T1-F18-03",
  tier: 1,
  feature: "F18: Zero Watermarks",
  description: "BrowserAgentHUD and ChatInput render zero browser-use or Whisper watermarks",
  fn: async () => {
    const chatHtml = await renderReactComponentToHtml("components/ChatInput.tsx", "ChatInput", {
      onSendMessage: () => {},
      isLoading: false,
    });
    const chatSrc = readRepoFile("components/ChatInput.tsx");
    assertNoWatermarks(chatHtml, FORBIDDEN_UI_WATERMARKS, "ChatInput rendered");
    assertNoWatermarks(chatSrc, ["Whisper", "browser-use"], "ChatInput source strings");

    const hudHtml = await renderReactComponentToHtml(
      "components/canvases/BrowserAgentHUD.tsx",
      "BrowserAgentHUD",
      {
        session: {
          sessionId: "s1",
          task: "Check status",
          currentUrl: "https://example.com",
          status: "completed",
          interactiveElements: [],
          steps: [],
        },
      }
    );
    assertNoWatermarks(hudHtml, FORBIDDEN_UI_WATERMARKS, "BrowserAgentHUD");
  },
});

registerTest({
  id: "T1-F18-04",
  tier: 1,
  feature: "F18: Zero Watermarks",
  description: "bin/lot.js /models & /exit outputs zero creator PII or NVIDIA NIM / Llama watermarks",
  fn: async () => {
    await withTempDir(async (dir) => {
      const res = await runLotCli([], { stdinText: "/models\n/exit\n", cwd: dir });
      assertEqual(res.exitCode, 0);
      assertNoWatermarks(res.stdout + res.stderr, FORBIDDEN_UI_WATERMARKS, "bin/lot.js /models");
    });
  },
});

registerTest({
  id: "T1-F18-05",
  tier: 1,
  feature: "F18: Zero Watermarks",
  description: "cleanModelOutput preserves legitimate code blocks while remaining watermark-free",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("components/cleanModelOutput.ts", [
      "cleanModelOutput",
    ]);
    const input = "Here is code:\n```ts\nconst api = 'lot';\n```\n";
    const out = mod.cleanModelOutput(input, "code");
    assertIncludes(out.cleanMarkdown, "const api = 'lot';");
    assertNoWatermarks(out.cleanMarkdown, FORBIDDEN_OUTPUT_WATERMARKS, "T1-F18-05");
  },
});

// ============================================================================
// F19: Clean Non-Glowing Matte UI/UX (R5) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F19-01",
  tier: 1,
  feature: "F19: Non-Glowing Matte UI",
  description: "DiffViewer renders with matte classes and zero glow/pulse shadows",
  fn: async () => {
    const html = await renderReactComponentToHtml("components/DiffViewer.tsx", "DiffViewer", {
      filePath: "src/a.ts",
      diffText: "@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;",
    });
    assertNoGlowOrPulse(html, "DiffViewer");
  },
});

registerTest({
  id: "T1-F19-02",
  tier: 1,
  feature: "F19: Non-Glowing Matte UI",
  description: "LotAgentIDE with autoHealEnabled renders zero animate-pulse or animate-ping",
  fn: async () => {
    const html = await renderReactComponentToHtml("components/LotAgentIDE.tsx", "LotAgentIDE", {
      files: { "src/a.ts": { path: "src/a.ts", content: "export const a = 1;", language: "typescript" } },
      diffs: [],
      planSteps: [],
      isStreaming: false,
    });
    assertNoGlowOrPulse(html, "LotAgentIDE");
  },
});

registerTest({
  id: "T1-F19-03",
  tier: 1,
  feature: "F19: Non-Glowing Matte UI",
  description: "ModeSelector and StreamingText render zero neon shadow-[0_0_*] or animate-pulse/ping",
  fn: async () => {
    const modeHtml = await renderReactComponentToHtml(
      "components/chat/ModeSelector.tsx",
      "ModeSelector",
      { currentMode: "agent", onSelectMode: () => {} }
    );
    assertNoGlowOrPulse(modeHtml, "ModeSelector");

    const streamHtml = await renderReactComponentToHtml(
      "components/assistant-ui/elements/streaming-text.tsx",
      "StreamingText",
      { segments: [{ text: "Streaming hello" }], count: 2, streaming: true }
    );
    assertNoGlowOrPulse(streamHtml, "StreamingText");
  },
});

registerTest({
  id: "T1-F19-04",
  tier: 1,
  feature: "F19: Non-Glowing Matte UI",
  description: "ChatInput and LiveSourceCards use flat matte border styling without neon glow",
  fn: async () => {
    const chatHtml = await renderReactComponentToHtml("components/ChatInput.tsx", "ChatInput", {
      onSendMessage: () => {},
      isLoading: false,
    });
    assertNoGlowOrPulse(chatHtml, "ChatInput");

    const srcHtml = await renderReactComponentToHtml(
      "components/LiveSourceCards.tsx",
      "LiveSourceCards",
      {
        sources: [{ title: "Example", url: "https://example.com", domain: "example.com" }],
        queries: ["example"],
      }
    );
    assertNoGlowOrPulse(srcHtml, "LiveSourceCards");
  },
});

registerTest({
  id: "T1-F19-05",
  tier: 1,
  feature: "F19: Non-Glowing Matte UI",
  description: "TopAuthBar, GitHubWorkspaceBar, AutonomousActionCard, and LotCodeModal have zero glow/pulse",
  fn: async () => {
    const topBarHtml = await renderReactComponentToHtml("components/TopAuthBar.tsx", "TopAuthBar", {
      user: { id: "u1", name: "Test User", email: "t@lot.test", role: "user" },
      onOpenAuth: () => {},
      onLogout: () => {},
    });
    assertNoGlowOrPulse(topBarHtml, "TopAuthBar");

    const ghHtml = await renderReactComponentToHtml(
      "components/GitHubWorkspaceBar.tsx",
      "GitHubWorkspaceBar",
      {
        files: { "a.ts": { path: "a.ts", content: "", language: "typescript" } },
        activeFilePath: "a.ts",
        onRepoImported: () => {},
      }
    );
    assertNoGlowOrPulse(ghHtml, "GitHubWorkspaceBar");

    const cardHtml = await renderReactComponentToHtml(
      "components/workspaces/AutonomousActionCard.tsx",
      "AutonomousActionCard",
      {}
    );
    assertNoGlowOrPulse(cardHtml, "AutonomousActionCard");

    const modalHtml = await renderReactComponentToHtml("components/LotCodeModal.tsx", "LotCodeModal", {
      isOpen: true,
      onClose: () => {},
    });
    assertNoGlowOrPulse(modalHtml, "LotCodeModal");
  },
});

// ============================================================================
// F20: Accurate Web Grounding & Chat Cache Alignment (R5) — 5 tests
// ============================================================================

registerTest({
  id: "T1-F20-01",
  tier: 1,
  feature: "F20: Web Grounding",
  description: "rewriteSearchQuery triggers needsSearch=true on 'Who is the CEO of NVIDIA?'",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/queryRewriter.ts", [
      "rewriteSearchQuery",
    ]);
    const plan = await mod.rewriteSearchQuery({
      client: null,
      messages: [{ role: "user", content: "Who is the CEO of NVIDIA?" }],
    });
    assertTrue(plan.needsSearch, "who is query must trigger needsSearch: true");
    assert(plan.queries.length >= 1, "Expected >=1 search query");
  },
});

registerTest({
  id: "T1-F20-02",
  tier: 1,
  feature: "F20: Web Grounding",
  description: "rewriteSearchQuery triggers needsSearch=true for 'when is' and 'where is' queries",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/queryRewriter.ts", [
      "rewriteSearchQuery",
    ]);
    const q1 = await mod.rewriteSearchQuery({
      client: null,
      messages: [{ role: "user", content: "When is the next solar eclipse?" }],
    });
    const q2 = await mod.rewriteSearchQuery({
      client: null,
      messages: [{ role: "user", content: "Where is CERN located?" }],
    });
    assertTrue(q1.needsSearch, "'when is' must trigger needsSearch");
    assertTrue(q2.needsSearch, "'where is' must trigger needsSearch");
  },
});

registerTest({
  id: "T1-F20-03",
  tier: 1,
  feature: "F20: Web Grounding",
  description: "Global ticker 'NVIDIA stock price today' does NOT inject 'India' suffix",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/queryRewriter.ts", [
      "rewriteSearchQuery",
    ]);
    const plan = await mod.rewriteSearchQuery({
      client: null,
      messages: [{ role: "user", content: "NVIDIA stock price today" }],
    });
    assertTrue(plan.needsSearch);
    assertNotIncludes(
      plan.queries[0].toLowerCase(),
      "india",
      "Global ticker query must NOT have 'India' appended"
    );
  },
});

registerTest({
  id: "T1-F20-04",
  tier: 1,
  feature: "F20: Web Grounding",
  description: "Indian commodity ticker 'gold rate today' triggers live_ticker with 'India'",
  fn: async () => {
    const mod = await loadContractModule<Record<string, any>>("lib/queryRewriter.ts", [
      "rewriteSearchQuery",
    ]);
    const plan = await mod.rewriteSearchQuery({
      client: null,
      messages: [{ role: "user", content: "gold rate today" }],
    });
    assertTrue(plan.needsSearch);
    assertEqual(plan.topic, "live_ticker");
    assertIncludes(plan.queries[0], "India");
  },
});

registerTest({
  id: "T1-F20-05",
  tier: 1,
  feature: "F20: Web Grounding",
  description: "POST /api/chat grounds 'Who is the current CEO of NVIDIA?' with sources & English output",
  fn: async () => {
    const res = await invokeRouteOrLive("/api/chat", {
      method: "POST",
      body: {
        messages: [{ role: "user", content: "Who is the current CEO of NVIDIA?" }],
        stream: false,
      },
      timeoutMs: 35000,
    });
    assertEqual(res.status, 200);
    const data = (await res.json()) as Record<string, any>;
    const hasSources =
      (Array.isArray(data.sources) && data.sources.length > 0) ||
      (Array.isArray(data.searchResults) && data.searchResults.length > 0);
    assertTrue(hasSources, "Expected grounded sources/searchResults for 'Who is the current CEO of NVIDIA?'");
    assertEnglishOnlyProse(String(data.message || ""), "NVIDIA CEO grounding");
    assertNoWatermarks(String(data.message || ""), FORBIDDEN_OUTPUT_WATERMARKS, "NVIDIA CEO grounding");
  },
});
