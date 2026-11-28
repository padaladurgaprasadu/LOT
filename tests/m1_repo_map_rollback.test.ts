/**
 * Milestone M1 Tests: Hybrid Repo Mapping (F4) & Per-Edit Rollback Checkpoints (F5)
 * Run with: npx tsx tests/m1_repo_map_rollback.test.ts
 */

import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

import {
  clearRepoMapCache,
  estimateRepoMapTokens,
  formatRepoMap,
  generateRepoMap,
  getRepoMapCacheStats,
} from "../lib/ast/repoMapEngine";
import { AstSymbol } from "../lib/ast/types";
import { RollbackManager } from "../lib/diff/rollbackManager";
import { LocalFilesystemWorkspace, VirtualWorkspace } from "../lib/workspace";

let passed = 0;
let total = 0;

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function testAsync(name: string, fn: () => Promise<void> | void): Promise<void> {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    console.error(`  [FAIL] ${name}: ${err?.message || err}`);
    throw err;
  }
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeDirSafe(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {}
}

function initTempGitRepo(): string {
  const repoDir = makeTempDir("lot-m1-rb-git-");
  execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@lot.ai"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "LOT Test"], { cwd: repoDir, stdio: "ignore" });
  fs.writeFileSync(path.join(repoDir, "tracked.ts"), "export const v = 1;\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });
  return repoDir;
}

async function runTests() {
  console.log("\n=== M1 Tests: Hybrid Repo Map (F4) & Per-Edit Rollback (F5) ===\n");

  // -----------------------------------------------------------------------
  // 1. F4: SHA-256 content-hash cache & graph mutation isolation
  // -----------------------------------------------------------------------
  await testAsync("F4: SHA-256 content-hash cache tracks hits/misses and isolates graph mutations", () => {
    clearRepoMapCache();

    const fileA = {
      path: "src/a.ts",
      content: `export function coreHelper(x: number): number { return x + 1; }\n`,
    };
    const fileB = {
      path: "src/b.ts",
      content: `import { coreHelper } from "./a";\nexport function runB(): number { return coreHelper(2); }\n`,
    };
    const fileC = {
      path: "src/c.ts",
      content: `import { coreHelper } from "./a";\nexport function runC(): number { return coreHelper(3); }\n`,
    };

    // Cold pass: 2 misses, 0 hits
    const r1 = generateRepoMap({ "src/a.ts": fileA, "src/b.ts": fileB });
    assert(r1.cacheStats?.misses === 2 && r1.cacheStats?.hits === 0, "Cold pass must miss both files");
    assert(getRepoMapCacheStats().size === 2, "Default cache size should be 2");

    // Warm pass: 2 hits, 0 misses
    const r2 = generateRepoMap({ "src/a.ts": fileA, "src/b.ts": fileB });
    assert(r2.cacheStats?.hits === 2 && r2.cacheStats?.misses === 0, "Warm pass must hit both files");
    assert(r2.formattedMap === r1.formattedMap, "Warm pass output must match cold pass");

    // Single-file edit + new file: a.ts hits, b.ts edited misses, c.ts new misses
    const fileBEdited = {
      path: "src/b.ts",
      content: `import { coreHelper } from "./a";\nexport function runB(): number { return coreHelper(20); }\n`,
    };
    const r3 = generateRepoMap({
      "src/a.ts": fileA,
      "src/b.ts": fileBEdited,
      "src/c.ts": fileC,
    });
    assert(r3.cacheStats?.hits === 1 && r3.cacheStats?.misses === 2, "Unchanged file hits cache, edited/new miss");

    // Verify graph mutation isolation: coreHelper should rank highest because both b and c call it
    assert(r3.topSymbols[0].name === "coreHelper", `Expected coreHelper top ranked, got ${r3.topSymbols[0].name}`);
    assert(r3.topSymbols.length === 3, "All 3 symbols present");

    // Custom Map cache injection
    const customCache = new Map();
    const c1 = generateRepoMap({ "src/a.ts": fileA }, { maxTokens: 500, cache: customCache });
    const c2 = generateRepoMap({ "src/a.ts": fileA }, { maxTokens: 500, cache: customCache });
    assert(c1.cacheStats?.misses === 1 && c2.cacheStats?.hits === 1, "Custom cache Map works independently");
  });

  // -----------------------------------------------------------------------
  // 2. F4: Binary-search token-budget formatting & edge cases
  // -----------------------------------------------------------------------
  await testAsync("F4: formatRepoMap binary search maximizes symbols within maxTokens and handles tiny budgets", () => {
    const symbols: AstSymbol[] = [];
    for (let i = 0; i < 50; i++) {
      const fileIdx = (i % 5) + 1;
      symbols.push({
        id: `src/f${fileIdx}.ts#fn_${i}`,
        name: `fn_${i}`,
        filePath: `src/f${fileIdx}.ts`,
        kind: "function",
        signature: `export function fn_${i}(argOne: string, argTwo: number): boolean`,
        line: i + 1,
        outgoingRefs: new Set<string>(),
        pageRank: (50 - i) / 1275,
      });
    }

    for (const budget of [50, 100, 250, 500, 1500]) {
      const res = formatRepoMap(symbols, budget);
      assert(
        res.tokenEstimate <= budget,
        `Budget ${budget}: tokenEstimate ${res.tokenEstimate} must be <= ${budget}`
      );
      assert(
        res.tokenEstimate === estimateRepoMapTokens(res.formattedMap),
        `Budget ${budget}: tokenEstimate must equal Math.ceil(len / 4)`
      );
      assert(res.topSymbols.length === 50, "topSymbols must preserve all 50 symbols");
    }

    // Verify maximality for budget=250: count included symbols vs one more symbol
    const res250 = formatRepoMap(symbols, 250);
    const includedLines = res250.formattedMap.split("\n").filter((l) => l.includes("├── [function]")).length;
    assert(includedLines > 0 && includedLines < 50, `Expected partial inclusion at 250 tokens, got ${includedLines}`);

    // Edge cases: 0, negative, tiny (5 tokens < header)
    const zeroRes = formatRepoMap(symbols, 0);
    assert(zeroRes.tokenEstimate <= 50, "Zero budget returns compact notice");
    const negRes = formatRepoMap(symbols, -10);
    assert(negRes.tokenEstimate <= 50, "Negative budget returns compact notice");
    const tinyRes = formatRepoMap(symbols, 5);
    assert(tinyRes.tokenEstimate <= 5, `Tiny budget=5 must cap tokenEstimate <= 5, got ${tinyRes.tokenEstimate}`);
  });

  // -----------------------------------------------------------------------
  // 3. F5: Per-edit rollback across Virtual, Local FS, and Git Worktree
  // -----------------------------------------------------------------------
  await testAsync("F5: RollbackManager restores modified files and deletes newly created files across virtual, local FS, and git worktree", async () => {
    const mgr = new RollbackManager();

    // A. VirtualWorkspace
    const vws = new VirtualWorkspace({ "src/existing.ts": "const a = 1;\n" });
    const vTx = mgr.beginTransaction();
    const s1 = await mgr.captureFromWorkspace("src/existing.ts", vws, { transactionId: vTx });
    await vws.writeFile("src/existing.ts", "const a = 999;\n");

    const s2 = await mgr.captureFromWorkspace("src/created.ts", vws, { transactionId: vTx });
    await vws.writeFile("src/created.ts", "export const created = true;\n");

    assert(s1.existedBefore === true && s1.backend === "virtual", "Existing file snapshot metadata");
    assert(s2.existedBefore === false && s2.backend === "virtual", "New file snapshot metadata");

    const vRb = await mgr.rollbackTransactionAsync(vTx);
    assert(vRb.length === 2 && vRb.every((r) => r.success), "Virtual transaction rollback succeeds");
    assert((await vws.readFile("src/existing.ts")) === "const a = 1;\n", "Virtual existing file restored");
    assert((await vws.fileExists("src/created.ts")) === false, "Virtual newly created file deleted");

    // B. LocalFilesystemWorkspace
    const tmpDir = makeTempDir("lot-m1-rb-local-");
    try {
      const lws = new LocalFilesystemWorkspace(tmpDir);
      await lws.writeFile("empty.txt", "");
      await lws.writeFile("crlf.ts", "line1\r\nline2\r\n");

      const lTx = mgr.beginTransaction();
      await mgr.captureFromWorkspace("empty.txt", lws, { transactionId: lTx });
      await lws.writeFile("empty.txt", "modified");

      await mgr.captureFromWorkspace("crlf.ts", lws, { transactionId: lTx });
      await lws.writeFile("crlf.ts", "broken");

      await mgr.captureFromWorkspace("nested/new.ts", lws, { transactionId: lTx });
      await lws.writeFile("nested/new.ts", "export const x = 1;");

      const lRb = await mgr.rollbackTransactionAsync(lTx);
      assert(lRb.length === 3 && lRb.every((r) => r.success), "Local transaction rollback succeeds");
      assert((await lws.readFile("empty.txt")) === "", "Empty file restored to empty string");
      assert((await lws.readFile("crlf.ts")) === "line1\r\nline2\r\n", "CRLF file restored byte-exact");
      assert(!fs.existsSync(path.join(tmpDir, "nested/new.ts")), "Newly created local file unlinked from disk");
    } finally {
      removeDirSafe(tmpDir);
    }

    // C. Git Worktree
    const repoDir = initTempGitRepo();
    let wtWs: LocalFilesystemWorkspace | null = null;
    try {
      wtWs = await LocalFilesystemWorkspace.fromWorktree({
        repoRoot: repoDir,
        branch: "feature/rb-test",
        cleanupWorktreeOnDestroy: true,
      });

      const originalTracked = await wtWs.readFile("tracked.ts");
      const gTx = mgr.beginTransaction();
      const gs1 = await mgr.captureFromWorkspace("tracked.ts", wtWs, { transactionId: gTx });
      assert(gs1.backend === "git_worktree" && Boolean(gs1.gitHeadSha), "Captures git_worktree backend and HEAD SHA");
      await wtWs.writeFile("tracked.ts", "export const v = 999;\n");

      const gs2 = await mgr.captureFromWorkspace("untracked.ts", wtWs, { transactionId: gTx });
      assert(gs2.existedBefore === false, "Untracked new file marked existedBefore=false");
      await wtWs.writeFile("untracked.ts", "temp");

      assert(wtWs.getWorktreeStatus().clean === false, "Worktree is dirty before rollback");

      const gRb = await mgr.rollbackTransactionAsync(gTx);
      assert(gRb.every((r) => r.success), "Worktree rollback succeeds");
      assert((await wtWs.readFile("tracked.ts")) === originalTracked, "Tracked file restored in worktree");
      assert((await wtWs.fileExists("untracked.ts")) === false, "Untracked file removed from worktree");
      assert(wtWs.getWorktreeStatus().clean === true, "Worktree git status is clean after rollback");
    } finally {
      if (wtWs) await wtWs.destroy();
      removeDirSafe(repoDir);
    }

    // D. Sync backward compatibility
    const syncMgr = new RollbackManager();
    const snap = syncMgr.createSnapshot("a.ts", "orig", "patched", []);
    assert(snap.snapshotId === snap.id, "snapshotId matches id");
    const rSync = syncMgr.rollback(snap.id);
    assert(rSync.success === true && rSync.content === "orig", "Sync rollback restores original content");
    const rDouble = syncMgr.rollback(snap.id);
    assert(rDouble.success === false && Boolean(rDouble.reason?.includes("already rolled back")), "Double rollback rejected");
    const rMissing = syncMgr.rollback("non-existent");
    assert(rMissing.success === false && Boolean(rMissing.reason?.includes("not found")), "Missing snapshot rejected");
  });

  console.log(`\n=== M1 Repo Map & Rollback Summary: ${passed}/${total} passed ===\n`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
