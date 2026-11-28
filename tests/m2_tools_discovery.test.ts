import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { discoverInstructions, discoverLocalInstructions } from "../lib/agent/instructionDiscovery";
import { LOT_MODES } from "../lib/agent/modes";
import { StagedOverlayWorkspace } from "../lib/agent/stagedOverlay";
import { spawnSubagent } from "../lib/agent/subagents";
import {
  edit_file,
  executeStandardTool,
  getToolDefinitions,
  read_file,
  run_bash,
  search_code,
  spawn_subagent,
  STANDARD_TOOL_SCHEMAS,
  ToolContext,
} from "../lib/agent/tools";
import { RollbackManager } from "../lib/diff/rollbackManager";
import { LocalFilesystemWorkspace } from "../lib/workspace/localWorkspace";
import type { AgentWorkspace } from "../lib/workspace/types";
import { VirtualWorkspace } from "../lib/workspace/virtualWorkspace";

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err?.stack || err}`);
    failed++;
  }
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(process.cwd(), prefix));
}

function removeDirSafe(dirPath: string): void {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

async function main() {
  console.log("=================================================");
  console.log("   M2 TESTS: F6–F11 TOOLS & DISCOVERY");
  console.log("=================================================\n");

  // -------------------------------------------------------------------------
  // Registry & Bundling Safety Check
  // -------------------------------------------------------------------------
  await runTest("Tool registry exports 5 standardized schemas + snake_case/camelCase tools", async () => {
    assert.equal(STANDARD_TOOL_SCHEMAS.length, 5);
    const names = STANDARD_TOOL_SCHEMAS.map((s) => s.name);
    assert.deepEqual(names, ["read_file", "search_code", "edit_file", "run_bash", "spawn_subagent"]);
    const defs = getToolDefinitions();
    assert.equal(defs.length, 5);
    assert.equal(defs[0].type, "function");

    const toolFiles = fs.readdirSync(path.join(process.cwd(), "lib/agent/tools"));
    for (const f of toolFiles) {
      if (!f.endsWith(".ts")) continue;
      const src = fs.readFileSync(path.join(process.cwd(), "lib/agent/tools", f), "utf8");
      assert.ok(
        !/\bfrom\s+["'](?:node:)?(?:fs|child_process)["']/.test(src),
        `${f} must not statically import fs or child_process`
      );
    }
  });

  // -------------------------------------------------------------------------
  // F6: read_file
  // -------------------------------------------------------------------------
  await runTest("F6: read_file returns 1-based line numbers, windowing, and normalized readFiles tracking", async () => {
    const ws = new VirtualWorkspace({
      "src/math.ts": "line1\nline2\nline3\nline4\nline5",
      "src/empty.ts": "",
    });
    const readFiles = new Set<string>();
    const ctx: ToolContext = { workspace: ws, readFiles };

    const full = await read_file({ path: "./src\\math.ts" }, ctx);
    assert.equal(full.found, true);
    assert.equal(full.filePath, "src/math.ts");
    assert.equal(full.totalLines, 5);
    assert.equal(full.startLine, 1);
    assert.equal(full.endLine, 5);
    assert.equal(full.content, "1 | line1\n2 | line2\n3 | line3\n4 | line4\n5 | line5");
    assert.equal(readFiles.has("src/math.ts"), true);

    const windowed = await read_file({ path: "src/math.ts", startLine: 2, endLine: 4 }, ctx);
    assert.equal(windowed.startLine, 2);
    assert.equal(windowed.endLine, 4);
    assert.equal(windowed.content, "2 | line2\n3 | line3\n4 | line4");

    const beyond = await read_file({ path: "src/math.ts", startLine: 99 }, ctx);
    assert.equal(beyond.found, true);
    assert.equal(beyond.content, "");

    const empty = await read_file({ path: "src/empty.ts" }, ctx);
    assert.equal(empty.found, true);
    assert.equal(empty.totalLines, 0);
    assert.equal(readFiles.has("src/empty.ts"), true);

    const missing = await read_file({ path: "src/doesNotExist.ts" }, ctx);
    assert.equal(missing.found, false);
    assert.equal(readFiles.has("src/doesNotExist.ts"), false, "Missing file must NOT be added to readFiles");
  });

  await runTest("F6: read_file rejects path traversal on LocalFilesystemWorkspace", async () => {
    const tmp = makeTempDir(".m2_tmp_read_");
    try {
      const ws = new LocalFilesystemWorkspace(tmp);
      await ws.writeFile("inside.txt", "safe");
      const ctx: ToolContext = { workspace: ws, readFiles: new Set() };
      await assert.rejects(() => read_file({ path: "../../package.json" }, ctx), /escapes workspace root/i);
    } finally {
      removeDirSafe(tmp);
    }
  });

  // -------------------------------------------------------------------------
  // F7: search_code
  // -------------------------------------------------------------------------
  await runTest("F7: search_code overscans for accurate total_count/truncated, supports regex & RepoMap ranking", async () => {
    const manyLines = Array.from({ length: 12 }, (_, i) => `export const targetToken_${i} = ${i};`).join("\n");
    const ws = new VirtualWorkspace({
      "src/core.ts": "export function importantCoreHelper() { return 42; }\n",
      "src/consumer1.ts": "import { importantCoreHelper } from './core';\nexport const a = importantCoreHelper();\n// targetToken in consumer1\n",
      "src/consumer2.ts": "import { importantCoreHelper } from './core';\nexport const b = importantCoreHelper();\n",
      "src/hits.ts": manyLines,
    });
    const ctx: ToolContext = { workspace: ws };

    const truncRes = await search_code({ query: "targetToken", maxResults: 5 }, ctx);
    assert.equal(truncRes.matches.length, 5);
    assert.equal(truncRes.total_count, 13);
    assert.equal(truncRes.truncated, true);

    const regexRes = await search_code({ query: "targetToken_\\d+", isRegex: true, maxResults: 3 }, ctx);
    assert.equal(regexRes.matches.length, 3);
    assert.equal(regexRes.total_count, 12);
    assert.equal(regexRes.truncated, true);

    const badRegex = await search_code({ query: "[unclosed(", isRegex: true }, ctx);
    assert.equal(badRegex.matches.length, 0);
    assert.ok(badRegex.error && badRegex.error.length > 0);

    const repoMapRes = await search_code(
      { query: "importantCoreHelper", includeRepoMap: true, maxResults: 10 },
      ctx
    );
    assert.ok(repoMapRes.repoMapSymbols && repoMapRes.repoMapSymbols.length > 0);
    assert.equal(repoMapRes.matches[0].path, "src/core.ts", "PageRank boost places core definition file first");
  });

  // -------------------------------------------------------------------------
  // F8: edit_file + RollbackManager
  // -------------------------------------------------------------------------
  await runTest("F8: edit_file enforces read-before-edit, inline/patch edits, literal $1 safety, and ambiguity rejection", async () => {
    const ws = new VirtualWorkspace({
      "src/calc.ts": "export function add(a: number, b: number) {\n  return a + b;\n}\n",
      "src/dup.ts": "const x = 1;\nconst y = 1;\n",
    });
    const rb = new RollbackManager();
    const readFiles = new Set<string>();
    const ctx: ToolContext = { workspace: ws, readFiles, rollbackManager: rb, mode: "act" };

    // Must fail before read_file
    const unreadAttempt = await edit_file(
      { path: "src/calc.ts", search: "a + b", replace: "a + b + 0" },
      ctx
    );
    assert.equal(unreadAttempt.applied, false);
    assert.match(unreadAttempt.error || "", /read-before-edit|read_file/i);

    // Read then inline search/replace with $1 literal preservation
    await read_file({ path: "./src/calc.ts" }, ctx);
    const okEdit = await edit_file(
      { path: "src/calc.ts", search: "return a + b;", replace: "/* $1 $$ */ return a + b;" },
      ctx
    );
    assert.equal(okEdit.applied, true);
    assert.ok(okEdit.diff.includes("--- a/src/calc.ts"));
    assert.ok(okEdit.diff.includes("+++ b/src/calc.ts"));
    assert.ok(okEdit.newContent.includes("/* $1 $$ */ return a + b;"));

    // Ambiguous multi-match rejected
    await read_file({ path: "src/dup.ts" }, ctx);
    const dupEdit = await edit_file({ path: "src/dup.ts", search: "= 1;", replace: "= 2;" }, ctx);
    assert.equal(dupEdit.applied, false);
    assert.match(dupEdit.error || "", /ambiguous|multiple/i);

    // Rollback restores exact prior content
    const rolled = rb.rollback(okEdit.snapshotId);
    assert.equal(rolled.success, true);
    assert.equal(await ws.readFile("src/calc.ts"), "export function add(a: number, b: number) {\n  return a + b;\n}\n");
  });

  await runTest("F8: edit_file runs pre-write syntax checks (TS/JSON/Python) and rolls back new files", async () => {
    const ws = new VirtualWorkspace({
      "src/valid.ts": "export const ok = 1;\n",
      "config.json": '{"ok":true}\n',
      "script.py": "def greet(name):\n    return f'hi {name}'\n",
    });
    const rb = new RollbackManager();
    const readFiles = new Set<string>();
    const ctx: ToolContext = { workspace: ws, readFiles, rollbackManager: rb, mode: "auto" };

    // Invalid TS on new file -> rejected & not present in workspace
    const badTs = await edit_file({ path: "src/bad.ts", content: "export const x = ) ) );" }, ctx);
    assert.equal(badTs.applied, false);
    assert.equal(badTs.syntaxCheck.ok, false);
    assert.equal(await ws.fileExists("src/bad.ts"), false);

    // Invalid JSON on existing file -> rejected & original preserved
    await read_file({ path: "config.json" }, ctx);
    const badJson = await edit_file({ path: "config.json", content: "{ invalid json" }, ctx);
    assert.equal(badJson.applied, false);
    assert.equal(badJson.syntaxCheck.ok, false);
    assert.equal(await ws.readFile("config.json"), '{"ok":true}\n');

    // Invalid Python -> rejected & original preserved
    await read_file({ path: "script.py" }, ctx);
    const badPy = await edit_file({ path: "script.py", content: "def broken(x)\n    return x\n" }, ctx);
    assert.equal(badPy.applied, false);
    assert.equal(badPy.syntaxCheck.ok, false);
    assert.equal(await ws.readFile("script.py"), "def greet(name):\n    return f'hi {name}'\n");

    // Creating a valid new file, then rolling back via sync rb.rollback() deletes it
    const goodNew = await edit_file({ path: "src/brandNew.ts", content: "export const brandNew = true;\n" }, ctx);
    assert.equal(goodNew.applied, true);
    assert.equal(await ws.fileExists("src/brandNew.ts"), true);
    const delRes = rb.rollback(goodNew.snapshotId);
    assert.equal(delRes.success, true);
    assert.equal(delRes.action, "deleted");
    assert.equal(await ws.fileExists("src/brandNew.ts"), false);
  });

  // -------------------------------------------------------------------------
  // F9: run_bash + modes.ts
  // -------------------------------------------------------------------------
  await runTest("F9: modes.ts enables command execution in act/auto only, and run_bash enforces containment & bounds", async () => {
    assert.equal(LOT_MODES.plan.allowCommandExecution, false);
    assert.equal(LOT_MODES.plan.allowFileWrite, false);
    assert.equal(LOT_MODES.audit.allowCommandExecution, false);
    assert.equal(LOT_MODES.audit.allowFileWrite, false);
    assert.equal(LOT_MODES.act.allowCommandExecution, true);
    assert.equal(LOT_MODES.auto.allowCommandExecution, true);

    const tmp = makeTempDir(".m2_tmp_bash_");
    try {
      const ws = new LocalFilesystemWorkspace(tmp);
      await ws.writeFile("sub/marker.txt", "ok");

      // Denied in plan mode
      const planRes = await run_bash({ command: "echo hi" }, { workspace: ws, mode: "plan" });
      assert.equal(planRes.exitCode, 1);
      assert.match(planRes.stderr, /denied/i);

      // Empty command rejected
      const emptyRes = await run_bash({ command: "   " }, { workspace: ws, mode: "act" });
      assert.equal(emptyRes.exitCode, 1);
      assert.match(emptyRes.stderr, /empty/i);

      // Escaping cwd throws
      await assert.rejects(
        () => run_bash({ command: "echo hi", cwd: "../../../" }, { workspace: ws, mode: "act" }),
        /escapes/i
      );

      // Bounded output works
      const outRes = await executeStandardTool(
        "run_bash",
        { command: `node -e "process.stdout.write('X'.repeat(400))"`, cwd: "sub", maxOutputBytes: 64 },
        { workspace: ws, mode: "auto" }
      ) as { exitCode: number; stdout: string; truncated: boolean };
      assert.equal(outRes.exitCode, 0);
      assert.equal(outRes.truncated, true);
      assert.ok(Buffer.byteLength(outRes.stdout, "utf8") <= 64);
    } finally {
      removeDirSafe(tmp);
    }
  });

  // -------------------------------------------------------------------------
  // F10: spawn_subagent
  // -------------------------------------------------------------------------
  await runTest("F10: spawn_subagent isolates context/readFiles, enforces read-only roles & recursion depth, and audits without API key", async () => {
    const ws = new VirtualWorkspace({
      "src/auth.ts": "export function login(pwd: string) { return eval(pwd); }\n",
      "src/helper.ts": "export function helper() { return 1; }\n",
    });

    const parentReadFiles = new Set<string>(["src/helper.ts"]);
    const parentMessages = [{ role: "user" as const, content: "Parent conversation" }];

    // Scripted researcher attempting an illegal edit_file -> must be denied and parent readFiles untouched
    let sawEditDenied = false;
    let turn = 0;
    const researchRes = await spawn_subagent(
      {
        role: "researcher",
        prompt: "Inspect auth.ts",
        targetFiles: ["src/auth.ts"],
        maxIterations: 4,
      },
      {
        workspace: ws,
        readFiles: parentReadFiles,
        messages: parentMessages,
        depth: 0,
        maxSubagentDepth: 1,
        complete: async (msgs) => {
          turn++;
          // Verify isolated context window does NOT contain parent message
          assert.ok(!msgs.some((m) => m.content.includes("Parent conversation")));
          if (turn === 1) {
            return `<action name="read_file" path="src/auth.ts"></action>`;
          }
          if (turn === 2) {
            return `<action name="edit_file" path="src/auth.ts">hacked</action>`;
          }
          const lastObs = msgs[msgs.length - 1].content;
          if (/denied|read-only/i.test(lastObs)) sawEditDenied = true;
          return `<action name="finish">Reviewed auth.ts safely.</action>`;
        },
      }
    );

    assert.equal(sawEditDenied, true, "Read-only researcher must be blocked from edit_file");
    assert.equal(parentReadFiles.has("src/auth.ts"), false, "Parent readFiles must remain isolated");
    assert.equal(parentMessages.length, 1, "Parent messages array must remain untouched");
    assert.ok(researchRes.filesRead.includes("src/auth.ts"));

    // Recursion depth limit blocks nested spawn_subagent
    const blockedDepth = await spawn_subagent(
      { role: "researcher", prompt: "Nested call" },
      { workspace: ws, depth: 1, maxSubagentDepth: 1 }
    );
    assert.match(blockedDepth.summary, /recursion depth limit/i);

    // Deterministic security_auditor fallback without LLM callback/key
    const prevNvidia = process.env.NVIDIA_API_KEY;
    const prevGroq = process.env.GROQ_API_KEY;
    const prevOpenAI = process.env.OPENAI_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const auditRes = await spawnSubagent({
        role: "security_auditor",
        prompt: "Audit auth.ts for security issues",
        targetFiles: ["src/auth.ts", "src/ghost.ts"],
        workspace: ws,
      });
      assert.ok(auditRes.findings.length >= 1, "Security auditor must flag eval(pwd)");
      assert.ok(auditRes.filesRead.includes("src/auth.ts"));
      assert.ok(!auditRes.filesRead.includes("src/ghost.ts"));
    } finally {
      if (prevNvidia !== undefined) process.env.NVIDIA_API_KEY = prevNvidia;
      if (prevGroq !== undefined) process.env.GROQ_API_KEY = prevGroq;
      if (prevOpenAI !== undefined) process.env.OPENAI_API_KEY = prevOpenAI;
    }
  });

  // -------------------------------------------------------------------------
  // F11: AGENTS.md / LOT.md Auto-Discovery
  // -------------------------------------------------------------------------
  await runTest("F11: instructionDiscovery walks to Git root/worktree, orders root->leaf (AGENTS then LOT), and deduplicates", async () => {
    const tmp = makeTempDir(".m2_tmp_disc_");
    try {
      const outerDir = path.join(tmp, "outer");
      const repoDir = path.join(outerDir, "repo");
      const subDir = path.join(repoDir, "packages", "web");
      const worktreeDir = path.join(tmp, "wt");

      fs.mkdirSync(subDir, { recursive: true });
      fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
      fs.mkdirSync(worktreeDir, { recursive: true });

      // Outside git root — MUST NOT be discovered
      fs.writeFileSync(path.join(outerDir, "AGENTS.md"), "OUTER SHOULD NOT APPEAR");

      // Inside git root + subDir
      fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "ROOT AGENTS");
      fs.writeFileSync(path.join(repoDir, "LOT.md"), "ROOT LOT");
      fs.writeFileSync(path.join(subDir, "AGENTS.md"), "SUB AGENTS");
      fs.writeFileSync(path.join(subDir, "LOT.md"), "SUB LOT");

      const localRes = discoverLocalInstructions({ targetDir: subDir });
      assert.equal(localRes.gitRoot, fs.realpathSync(repoDir));
      assert.equal(localRes.instructions.length, 4);
      assert.deepEqual(
        localRes.instructions.map((i) => i.content),
        ["ROOT AGENTS", "ROOT LOT", "SUB AGENTS", "SUB LOT"]
      );
      assert.ok(!localRes.mergedPrompt.includes("OUTER SHOULD NOT APPEAR"));

      // Git worktree (.git file instead of directory)
      fs.writeFileSync(path.join(worktreeDir, ".git"), `gitdir: ${path.join(repoDir, ".git", "worktrees", "wt")}\n`);
      fs.writeFileSync(path.join(worktreeDir, "LOT.md"), "WORKTREE LOT");
      const wtSub = path.join(worktreeDir, "src");
      fs.mkdirSync(wtSub, { recursive: true });

      const wtRes = discoverLocalInstructions({ targetDir: wtSub });
      assert.equal(wtRes.gitRoot, fs.realpathSync(worktreeDir));
      assert.equal(wtRes.instructions.length, 1);
      assert.equal(wtRes.instructions[0].content, "WORKTREE LOT");

      // VirtualWorkspace discovery with targetFiles ancestor filtering + ../ normalization
      const vws = new VirtualWorkspace({
        "AGENTS.md": "V-ROOT AGENTS",
        "apps/api/LOT.md": "V-API LOT",
        "apps/web/LOT.md": "V-WEB LOT",
      });
      const vRes = await discoverInstructions({
        workspace: vws,
        targetFiles: ["apps/api/route.ts", "../evil/secret.ts"],
      });
      assert.deepEqual(
        vRes.instructions.map((i) => i.content),
        ["V-ROOT AGENTS", "V-API LOT"]
      );
    } finally {
      removeDirSafe(tmp);
    }
  });

  // -------------------------------------------------------------------------
  // Iteration 2 Regression Tests (D1-D7)
  // -------------------------------------------------------------------------
  await runTest("D1: discoverInstructions blocks sibling directory prefix-collision escape (../repo_evil)", async () => {
    const tmp = makeTempDir(".m2_tmp_d1_");
    try {
      const repoDir = path.join(tmp, "repo");
      const evilDir = path.join(tmp, "repo_evil");
      fs.mkdirSync(repoDir, { recursive: true });
      fs.mkdirSync(evilDir, { recursive: true });
      fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "SAFE_REPO_RULES");
      fs.writeFileSync(path.join(evilDir, "AGENTS.md"), "EVIL_SIBLING_INSTRUCTIONS");

      const lws = new LocalFilesystemWorkspace(repoDir);
      const res = await discoverInstructions({
        workspace: lws,
        targetFiles: ["../repo_evil/foo.ts"],
      });
      assert.ok(!res.mergedPrompt.includes("EVIL_SIBLING_INSTRUCTIONS"), "Must never leak sibling repo_evil AGENTS.md");
      assert.ok(res.mergedPrompt.includes("SAFE_REPO_RULES"));
    } finally {
      removeDirSafe(tmp);
    }
  });

  await runTest("D2: discoverInstructions merges multi-target targetFiles in deterministic root->leaf order and supports positional overload", async () => {
    const tmp = makeTempDir(".m2_tmp_d2_");
    try {
      const repoDir = path.join(tmp, "repo");
      const evilDir = path.join(tmp, "repo_evil");
      const pkgA = path.join(repoDir, "packages", "a");
      const pkgB = path.join(repoDir, "packages", "b");
      fs.mkdirSync(pkgA, { recursive: true });
      fs.mkdirSync(pkgB, { recursive: true });
      fs.mkdirSync(evilDir, { recursive: true });
      fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });

      fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "ROOT_AGENTS");
      fs.writeFileSync(path.join(pkgA, "AGENTS.md"), "PKG_A_AGENTS");
      fs.writeFileSync(path.join(pkgB, "LOT.md"), "PKG_B_LOT");
      fs.writeFileSync(path.join(evilDir, "AGENTS.md"), "EVIL_SIBLING");

      const lws = new LocalFilesystemWorkspace(repoDir);
      const res = await discoverInstructions({
        workspace: lws,
        targetFiles: ["packages/a/foo.ts", "packages/b/bar.ts", "../repo_evil/x.ts"],
      });

      assert.deepEqual(
        res.instructions.map((i) => i.content),
        ["ROOT_AGENTS", "PKG_A_AGENTS", "PKG_B_LOT"]
      );
      assert.ok(!res.mergedPrompt.includes("EVIL_SIBLING"));

      // Positional string overload compatibility
      const legacyRes = await discoverInstructions(pkgB, { rootBoundary: repoDir });
      assert.deepEqual(
        legacyRes.instructions.map((i) => i.content),
        ["ROOT_AGENTS", "PKG_B_LOT"]
      );
    } finally {
      removeDirSafe(tmp);
    }
  });

  await runTest("D3: edit_file Python validator handles triple-quoted docstrings and inline '#' while rejecting invalid headers", async () => {
    const ws = new VirtualWorkspace({});
    const ctx: ToolContext = { workspace: ws, readFiles: new Set(), mode: "auto" };

    const docRes = await edit_file(
      {
        path: "doc.py",
        content: `def example():\n    \"\"\"\n    def not_a_real_function()\n    \"\"\"\n    return 42\n`,
      },
      ctx
    );
    assert.equal(docRes.applied, true);
    assert.equal(docRes.syntaxCheck.ok, true);

    const inlineHashRes = await edit_file(
      {
        path: "inline_hash.py",
        content: `def f(): return "#"\n`,
      },
      ctx
    );
    assert.equal(inlineHashRes.applied, true);
    assert.equal(inlineHashRes.syntaxCheck.ok, true);

    const badRes = await edit_file(
      {
        path: "broken.py",
        content: `def broken(a: int)\n    return a\n`,
      },
      ctx
    );
    assert.equal(badRes.applied, false);
    assert.equal(badRes.syntaxCheck.ok, false);
  });

  await runTest("D4: read_file & edit_file collapse '//' and '/./' paths consistently on virtual and local workspaces", async () => {
    const vws = new VirtualWorkspace({ "src/foo.ts": "export const x = 1;\n" });
    const vReadFiles = new Set<string>();
    const vCtx: ToolContext = { workspace: vws, readFiles: vReadFiles, mode: "act" };

    const r1 = await read_file({ path: "src//foo.ts" }, vCtx);
    assert.equal(r1.found, true);
    assert.equal(r1.filePath, "src/foo.ts");
    assert.equal(vReadFiles.has("src/foo.ts"), true);

    const e1 = await edit_file(
      { path: "src/./foo.ts", search: "export const x = 1;", replace: "export const x = 2;" },
      vCtx
    );
    assert.equal(e1.applied, true);
    assert.equal(e1.filePath, "src/foo.ts");
    assert.equal(await vws.readFile("src/foo.ts"), "export const x = 2;\n");

    const tmp = makeTempDir(".m2_tmp_d4_");
    try {
      const lws = new LocalFilesystemWorkspace(tmp);
      await lws.writeFile("src/foo.ts", "export const y = 1;\n");
      const lReadFiles = new Set<string>();
      const lCtx: ToolContext = { workspace: lws, readFiles: lReadFiles, mode: "act" };

      const lr = await read_file({ path: "src/foo.ts" }, lCtx);
      assert.equal(lr.filePath, "src/foo.ts");
      const le = await edit_file(
        { path: "src/./foo.ts", search: "export const y = 1;", replace: "export const y = 2;" },
        lCtx
      );
      assert.equal(le.applied, true);
      assert.equal(le.filePath, "src/foo.ts");
    } finally {
      removeDirSafe(tmp);
    }
  });

  await runTest("D5: read_file endLine=0 does not leak lines beyond startLine", async () => {
    const ws = new VirtualWorkspace({ "five.ts": "L1\nL2\nL3\nL4\nL5" });
    const ctx: ToolContext = { workspace: ws, readFiles: new Set() };
    const res = await read_file({ path: "five.ts", startLine: 2, endLine: 0 }, ctx);
    assert.equal(res.found, true);
    assert.ok(res.endLine <= 2, `Expected endLine <= 2, got ${res.endLine}`);
    assert.ok(!res.content.includes("L3"), "endLine=0 must not leak lines 3-5");
  });

  await runTest("D6: direct spawnSubagent() enforces depth >= maxDepth at entry before invoking complete", async () => {
    const ws = new VirtualWorkspace({ "src/a.ts": "export const a = 1;\n" });
    let llmCalled = false;
    const res = await spawnSubagent({
      role: "researcher",
      prompt: "Should be blocked",
      workspace: ws,
      depth: 1,
      maxDepth: 1,
      complete: async () => {
        llmCalled = true;
        return "<action name=\"finish\">done</action>";
      },
    });
    assert.equal(llmCalled, false, "complete must not be invoked when depth >= maxDepth");
    assert.match(res.summary, /recursion depth limit/i);
  });

  await runTest("D7: edit_file applyUnifiedDiffHunks preserves trailing lines on partial unified diffs ending with newline", async () => {
    const ws = new VirtualWorkspace({ "src/multi.ts": "const a = 1;\nconst b = 2;\nconst c = 3;\n" });
    const ctx: ToolContext = { workspace: ws, readFiles: new Set(), mode: "auto" };
    await read_file({ path: "src/multi.ts" }, ctx);

    const patch =
      "--- a/src/multi.ts\n" +
      "+++ b/src/multi.ts\n" +
      "@@ -1,2 +1,2 @@\n" +
      " const a = 1;\n" +
      "-const b = 2;\n" +
      "+const b = 20;\n";

    const res = await edit_file({ path: "src/multi.ts", patch }, ctx);
    assert.equal(res.applied, true);
    assert.equal(res.newContent, "const a = 1;\nconst b = 20;\nconst c = 3;\n");
  });

  await runTest("D8: edit_file Python validator handles escaped triple quotes and multiline def/class headers", async () => {
    const ws = new VirtualWorkspace({});
    const ctx: ToolContext = { workspace: ws, readFiles: new Set(), mode: "auto" };

    const escTriple = await edit_file(
      {
        path: "esc.py",
        content: 'def f():\n    s = """escaped \\""""\n    return s\n',
      },
      ctx
    );
    assert.equal(escTriple.applied, true);
    assert.equal(escTriple.syntaxCheck.ok, true);

    const multiBad = await edit_file(
      {
        path: "multiline_bad.py",
        content: "def bad(\n  x: int\n)\n  return x\n",
      },
      ctx
    );
    assert.equal(multiBad.applied, false);
    assert.equal(multiBad.syntaxCheck.ok, false);
    assert.ok(multiBad.syntaxCheck.errors.some((e) => /Expected ':'/i.test(e)));

    const multiGood = await edit_file(
      {
        path: "multiline_good.py",
        content: "def good(\n  x: int\n) -> int:\n    return x\n",
      },
      ctx
    );
    assert.equal(multiGood.applied, true);
    assert.equal(multiGood.syntaxCheck.ok, true);
  });

  await runTest("D9: StagedOverlayWorkspace Cloud mode blocks cwd traversal before invoking inner execCommand", async () => {
    const execCalls: Array<{ command: string; cwd?: string }> = [];
    const cloudMock: AgentWorkspace = {
      mode: "cloud",
      rootDir: "/home/user/workspace",
      async readFile() {
        return null;
      },
      async writeFile() {},
      async deleteFile() {},
      async fileExists() {
        return false;
      },
      async listFiles() {
        return ["src/a.ts"];
      },
      async getWorkspaceFiles() {
        return { "src/a.ts": "export const a = 1;\n" };
      },
      async searchFiles() {
        return [];
      },
      async execCommand(command, opts) {
        execCalls.push({ command, cwd: opts?.cwd });
        return { exitCode: 0, stdout: "ok", stderr: "", truncated: false };
      },
    };

    const overlay = new StagedOverlayWorkspace(cloudMock, { "src/a.ts": "export const a = 2;\n" });
    const badRes = await overlay.execCommand("ls", { cwd: "../outside" });
    assert.equal(badRes.exitCode, 1);
    assert.match(badRes.stderr, /escapes workspace root/i);
    assert.equal(execCalls.length, 0);

    const goodRes = await overlay.execCommand("ls", { cwd: "./src" });
    assert.equal(goodRes.exitCode, 0);
    assert.equal(execCalls.length, 1);
    assert.match(execCalls[0].command, /\/'src'/);
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
