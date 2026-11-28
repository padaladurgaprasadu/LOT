/**
 * Milestone M1 Tests: Dual Workspace (F1), Cloud E2B Mode (F2), Local CLI & Git Worktree (F3)
 * Run with: npx tsx tests/m1_workspace_cli_cloud.test.ts
 */

import fs from "fs";
import os from "os";
import path from "path";
import https from "https";
import { EventEmitter } from "events";
import { execFileSync, spawnSync } from "child_process";

import {
  AgentWorkspace,
  CloudE2bWorkspace,
  LocalFilesystemWorkspace,
  VirtualWorkspace,
  createAgentWorkspace,
} from "../lib/workspace";
import {
  E2bTransport,
  E2bTransportRequest,
  E2bTransportResponse,
  createE2bSandbox,
} from "../lib/sandbox/e2bRunner";
import { LotCodeWorkspace } from "../lib/agent/lotCodeWorkspace";
import { LotCodeEngine } from "../lib/agents/lotCodeEngine";
import { signJwt } from "../lib/auth";
import { POST as lotCodePost } from "../app/api/agent/lot-code/route";
import { POST as codingPost } from "../app/api/coding/route";

let passed = 0;
let total = 0;

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function testAsync(name: string, fn: () => Promise<void>): Promise<void> {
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

function initTempGitRepo(prefix = "lot-m1-git-"): string {
  const repoDir = makeTempDir(prefix);
  execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@lot.ai"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "LOT Test"], { cwd: repoDir, stdio: "ignore" });
  fs.writeFileSync(path.join(repoDir, "README.md"), "# Test Repo\n", "utf8");
  fs.writeFileSync(
    path.join(repoDir, "app.ts"),
    "export function greet(name: string): string {\n  return `Hello ${name}`;\n}\n",
    "utf8"
  );
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoDir, stdio: "ignore" });
  return repoDir;
}

/**
 * Deterministic stateful E2B HTTP transport simulating api.e2b.dev + envd
 */
function createStatefulE2bTransport(expectedApiKey = "e2b_test_key"): {
  transport: E2bTransport;
  sandboxes: Map<string, { files: Map<string, string>; token: string; destroyed: boolean }>;
} {
  const sandboxes = new Map<string, { files: Map<string, string>; token: string; destroyed: boolean }>();
  let seq = 0;

  const makeResponse = (status: number, body: any): E2bTransportResponse => {
    const textVal = typeof body === "string" ? body : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      async text() {
        return textVal;
      },
      async json() {
        return typeof body === "string" ? JSON.parse(body) : body;
      },
    };
  };

  const transport: E2bTransport = {
    async request(url: string, init: E2bTransportRequest): Promise<E2bTransportResponse> {
      const parsed = new URL(url);
      const headers = init.headers || {};

      // Control plane: POST /sandboxes
      if (parsed.hostname === "api.e2b.dev" && parsed.pathname === "/sandboxes" && init.method === "POST") {
        if (headers["X-API-Key"] !== expectedApiKey) {
          return makeResponse(401, { error: "Invalid X-API-Key" });
        }
        seq++;
        const sandboxId = `sbx_test_${seq}`;
        const token = `envd_tok_${seq}`;
        sandboxes.set(sandboxId, { files: new Map(), token, destroyed: false });
        return makeResponse(201, {
          sandboxId,
          templateID: "base",
          domain: "e2b.app",
          envdAccessToken: token,
        });
      }

      // Control plane: DELETE /sandboxes/:id
      const delMatch = parsed.pathname.match(/^\/sandboxes\/([^/]+)$/);
      if (parsed.hostname === "api.e2b.dev" && delMatch && init.method === "DELETE") {
        if (headers["X-API-Key"] !== expectedApiKey) {
          return makeResponse(401, { error: "Invalid X-API-Key" });
        }
        const sbx = sandboxes.get(delMatch[1]);
        if (!sbx) return makeResponse(404, { error: "Not found" });
        sbx.destroyed = true;
        return makeResponse(204, "");
      }

      // Control plane: POST /sandboxes/:id/commands
      const cmdMatch = parsed.pathname.match(/^\/sandboxes\/([^/]+)\/commands$/);
      if (parsed.hostname === "api.e2b.dev" && cmdMatch && init.method === "POST") {
        if (headers["X-API-Key"] !== expectedApiKey) {
          return makeResponse(401, { error: "Invalid X-API-Key" });
        }
        const sbx = sandboxes.get(cmdMatch[1]);
        if (!sbx || sbx.destroyed) return makeResponse(404, { error: "Sandbox missing or destroyed" });
        const payload = JSON.parse(init.body || "{}");
        const cmd: string = payload.cmd || "";

        if (cmd.startsWith("grep ")) {
          const hits: string[] = [];
          const matchNeedle = cmd.match(/--\s+'([^']+)'/);
          const needle = matchNeedle ? matchNeedle[1] : "";
          for (const [fPath, content] of sbx.files.entries()) {
            const lines = content.split("\n");
            lines.forEach((line, idx) => {
              if (needle && line.toLowerCase().includes(needle.toLowerCase())) {
                hits.push(`${fPath}:${idx + 1}:${line}`);
              }
            });
          }
          return makeResponse(200, { exitCode: hits.length ? 0 : 1, stdout: hits.join("\n"), stderr: "" });
        }

        if (cmd.startsWith("echo-big")) {
          return makeResponse(200, { exitCode: 0, stdout: "A".repeat(4096), stderr: "" });
        }

        return makeResponse(200, {
          exitCode: 0,
          stdout: `ran:${cmd}@${payload.cwd || "/"}`,
          stderr: "",
        });
      }

      // Envd data plane: https://49983-<id>.e2b.app/files...
      const envdHostMatch = parsed.hostname.match(/^49983-([^.]+)\.e2b\.app$/);
      if (envdHostMatch) {
        const sbx = sandboxes.get(envdHostMatch[1]);
        if (!sbx || sbx.destroyed) return makeResponse(404, "Sandbox unavailable");
        if (headers["X-Access-Token"] !== sbx.token) {
          return makeResponse(401, "Missing or invalid X-Access-Token");
        }

        const filePath = parsed.searchParams.get("path") || "";
        if (parsed.pathname === "/files") {
          if (init.method === "POST") {
            sbx.files.set(filePath, init.body || "");
            return makeResponse(200, "ok");
          }
          if (init.method === "GET") {
            const val = sbx.files.get(filePath);
            if (val === undefined) return makeResponse(404, "Not found");
            return makeResponse(200, val);
          }
          if (init.method === "DELETE") {
            sbx.files.delete(filePath);
            return makeResponse(200, "deleted");
          }
        }

        if (parsed.pathname === "/files/list" && init.method === "GET") {
          const prefix = filePath.replace(/\/+$/, "");
          const files = Array.from(sbx.files.keys()).filter(
            (p) => !prefix || p === prefix || p.startsWith(prefix + "/")
          );
          return makeResponse(200, { files });
        }
      }

      return makeResponse(404, `Unhandled route: ${init.method} ${url}`);
    },
  };

  return { transport, sandboxes };
}

async function runTests() {
  console.log("\n=== M1 Tests: Dual Workspace, Cloud E2B, Local CLI & Git Worktree ===\n");

  // -----------------------------------------------------------------------
  // 1. VirtualWorkspace & /api/agent/lot-code cap removal (>250 files, >6 MB)
  // -----------------------------------------------------------------------
  await testAsync("F1: VirtualWorkspace and POST /api/agent/lot-code accept >250 files and >6 MB (no 413 cap)", async () => {
    const largeFiles: Record<string, string> = {};
    const chunk = "export const payload = '" + "x".repeat(25 * 1024) + "';\n"; // ~25 KB each
    for (let i = 0; i < 260; i++) {
      largeFiles[`src/mod_${i}.ts`] = `// module ${i}\n${chunk}`;
    }

    const totalBytes = Object.values(largeFiles).reduce((acc, v) => acc + Buffer.byteLength(v, "utf8"), 0);
    assert(Object.keys(largeFiles).length === 260, "Fixture must have 260 files (>200)");
    assert(totalBytes > 6 * 1024 * 1024, `Fixture must exceed 6 MB (got ${totalBytes})`);

    const vws = new VirtualWorkspace(largeFiles);
    assert((await vws.listFiles()).length === 260, "VirtualWorkspace must retain all 260 files");
    const all = await vws.getWorkspaceFiles();
    assert(Object.keys(all).length === 260, "getWorkspaceFiles must return all 260 files");

    // Mock https.request temporarily so completeWithModel finishes deterministically without external network
    const origNvidia = process.env.NVIDIA_API_KEY;
    const origHttpsRequest = https.request;
    process.env.NVIDIA_API_KEY = "test-nvapi-key-for-route";

    (https as any).request = (_opts: any, cb: any) => {
      const reqEmitter: any = new EventEmitter();
      reqEmitter.setTimeout = () => {};
      reqEmitter.destroy = () => {};
      reqEmitter.write = () => {};
      reqEmitter.end = () => {
        const resEmitter: any = new EventEmitter();
        resEmitter.statusCode = 200;
        cb(resEmitter);
        resEmitter.emit(
          "data",
          JSON.stringify({
            choices: [{ message: { content: "<thought>Done</thought><action name=\"finish\">Verified large workspace.</action>" } }],
          })
        );
        resEmitter.emit("end");
      };
      return reqEmitter;
    };

    try {
      const jwt = signJwt({ userId: "m1_test_user", email: "m1@lot.ai", name: "M1 Test", role: "user" });
      const { NextRequest } = await import("next/server");
      const req = new NextRequest("http://localhost:3000/api/agent/lot-code", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `lot_session_token=${jwt}`,
        },
        body: JSON.stringify({
          prompt: "Inspect modules and summarize.",
          mode: "plan",
          workspaceFiles: largeFiles,
        }),
      });

      const res = await lotCodePost(req);
      assert(res.status === 200, `Expected HTTP 200 without 413 cap, got ${res.status}`);
      const sseText = await res.text();
      assert(sseText.includes('"type":"done"'), "SSE stream must complete with done event");
    } finally {
      (https as any).request = origHttpsRequest;
      if (origNvidia === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = origNvidia;
    }
  });

  // -----------------------------------------------------------------------
  // 2. LocalFilesystemWorkspace containment, search, exec, and LotCodeEngine
  // -----------------------------------------------------------------------
  await testAsync("F1: LocalFilesystemWorkspace enforces path & symlink/junction containment and works with LotCodeEngine", async () => {
    const tmpRoot = makeTempDir("lot-m1-local-");
    const outsideDir = makeTempDir("lot-m1-outside-");
    try {
      fs.writeFileSync(path.join(outsideDir, "secret.txt"), "TOP_SECRET", "utf8");
      const ws = new LocalFilesystemWorkspace(tmpRoot);

      await ws.writeFile("src/hello.ts", "export const msg = 'hello world';\n");
      assert((await ws.readFile("src/hello.ts"))?.includes("hello world") === true, "readFile returns written content");
      assert((await ws.fileExists("src/hello.ts")) === true, "fileExists returns true");

      const hits = await ws.searchFiles("hello");
      assert(hits.length === 1 && hits[0].path === "src/hello.ts", "searchFiles locates match");

      // Traversal rejection
      let escaped = false;
      try {
        await ws.readFile("../secret.txt");
      } catch (err: any) {
        escaped = String(err.message).includes("escapes workspace root");
      }
      assert(escaped, "Must reject relative ../ traversal");

      let absEscaped = false;
      try {
        await ws.writeFile(path.join(outsideDir, "pwn.txt"), "bad");
      } catch (err: any) {
        absEscaped = String(err.message).includes("escapes workspace root");
      }
      assert(absEscaped, "Must reject absolute path outside workspace root");

      // Symlink / junction escape rejection
      const linkPath = path.join(tmpRoot, "escape_link");
      let linkCreated = false;
      try {
        fs.symlinkSync(outsideDir, linkPath, process.platform === "win32" ? "junction" : "dir");
        linkCreated = true;
      } catch {
        linkCreated = false;
      }
      if (linkCreated) {
        let symlinkRejected = false;
        try {
          await ws.readFile("escape_link/secret.txt");
        } catch (err: any) {
          symlinkRejected = String(err.message).includes("escapes workspace root");
        }
        assert(symlinkRejected, "Must reject reads escaping via symlink/junction");

        let symlinkWriteRejected = false;
        try {
          await ws.writeFile("escape_link/new.txt", "nope");
        } catch (err: any) {
          symlinkWriteRejected = String(err.message).includes("escapes workspace root");
        }
        assert(symlinkWriteRejected, "Must reject writes escaping via symlink/junction");
      }

      // Bounded execCommand
      const bigOut = await ws.execCommand(`node -e "process.stdout.write('Z'.repeat(500))"`, {
        maxOutputBytes: 100,
      });
      assert(bigOut.exitCode === 0, "execCommand exitCode 0");
      assert(bigOut.truncated === true && Buffer.byteLength(bigOut.stdout, "utf8") <= 100, "execCommand bounds output bytes");

      // LotCodeEngine against LocalFilesystemWorkspace (read-before-edit compliant)
      let stepCount = 0;
      const runRes = await LotCodeEngine.runTask({
        prompt: "Update src/hello.ts",
        mode: "auto",
        workspace: ws,
        complete: async () => {
          stepCount++;
          if (stepCount === 1) {
            return `<thought>Read file before editing</thought><action name="read_file" path="src/hello.ts"></action>`;
          }
          if (stepCount === 2) {
            return `<thought>Edit file</thought><action name="edit_file" path="src/hello.ts"><<<<<<< SEARCH\nexport const msg = 'hello world';\n=======\nexport const msg = 'updated locally';\n>>>>>>> REPLACE</action>`;
          }
          return `<thought>Done</thought><action name="finish">Updated file.</action>`;
        },
      });
      assert(runRes.success === true, "LotCodeEngine finishes on LocalFilesystemWorkspace");
      assert((await ws.readFile("src/hello.ts"))?.includes("updated locally") === true, "Local file updated on disk");
    } finally {
      removeDirSafe(tmpRoot);
      removeDirSafe(outsideDir);
    }
  });

  // -----------------------------------------------------------------------
  // 3. Cloud Mode (e2bRunner.ts + CloudE2bWorkspace)
  // -----------------------------------------------------------------------
  await testAsync("F2: CloudE2bWorkspace & createE2bSandbox fail fast without key/transport and pass full lifecycle with E2bTransport", async () => {
    const prevKey = process.env.E2B_API_KEY;
    delete process.env.E2B_API_KEY;
    try {
      let threwOnMissing = false;
      try {
        await createE2bSandbox({});
      } catch (err: any) {
        threwOnMissing = String(err.message).includes("E2B_API_KEY");
      }
      assert(threwOnMissing, "createE2bSandbox must fail fast when both E2B_API_KEY and transport are absent");

      const { transport, sandboxes } = createStatefulE2bTransport("e2b_test_key");
      const cloud = await createAgentWorkspace({
        mode: "cloud",
        apiKey: "e2b_test_key",
        transport,
        initialFiles: { "src/app.ts": "export const app = 1;\n" },
      }) as CloudE2bWorkspace;

      assert(cloud.mode === "cloud", "Mode is cloud");
      assert(Boolean(cloud.sandboxId), "Sandbox ID assigned");
      assert((await cloud.readFile("src/app.ts")) === "export const app = 1;\n", "Initial file seeded and read");

      await cloud.writeFile("src/extra.ts", "export const extra = 'findme';\n");
      assert((await cloud.fileExists("src/extra.ts")) === true, "fileExists true after write");

      const files = await cloud.listFiles();
      assert(files.includes("src/app.ts") && files.includes("src/extra.ts"), "listFiles returns relative paths");

      const hits = await cloud.searchFiles("findme");
      assert(hits.length === 1 && hits[0].path === "src/extra.ts", "searchFiles returns match");

      const cmdRes = await cloud.execCommand("echo-big", { maxOutputBytes: 256 });
      assert(cmdRes.truncated === true && Buffer.byteLength(cmdRes.stdout, "utf8") === 256, "Cloud execCommand enforces maxOutputBytes");

      const allFiles = await cloud.getWorkspaceFiles();
      assert(allFiles["src/extra.ts"]?.includes("findme"), "getWorkspaceFiles retrieves content");

      let cloudTraversalRejected = false;
      try {
        await cloud.readFile("../../etc/passwd");
      } catch (err: any) {
        cloudTraversalRejected = String(err.message).includes("escapes cloud workspace root");
      }
      assert(cloudTraversalRejected, "Cloud workspace rejects path traversal");

      await cloud.destroy();
      assert(cloud.isDestroyed === true, "Cloud workspace marked destroyed");
      assert(sandboxes.get(cloud.sandboxId!)?.destroyed === true, "Sandbox marked destroyed on server");

      let postDestroyRejected = false;
      try {
        await cloud.readFile("src/app.ts");
      } catch (err: any) {
        postDestroyRejected = String(err.message).includes("destroyed");
      }
      assert(postDestroyRejected, "Post-destroy operations must fail");
    } finally {
      if (prevKey !== undefined) process.env.E2B_API_KEY = prevKey;
    }
  });

  // -----------------------------------------------------------------------
  // 4. Local CLI Mode (bin/lot.js + package.json bin + Git worktree)
  // -----------------------------------------------------------------------
  await testAsync("F3: bin/lot.js executes real FS & git worktree commands with zero watermarks/PII", async () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
    assert(pkg.bin?.lot === "./bin/lot.js", "package.json must declare bin.lot = ./bin/lot.js");

    const cliSource = fs.readFileSync(path.resolve("bin/lot.js"), "utf8");
    const forbidden = ["Durga", "prasadu", "padala", "NVIDIA NIM", "Verified Sovereign Inference", "meta/llama", "meta/muse"];
    for (const token of forbidden) {
      assert(!cliSource.toLowerCase().includes(token.toLowerCase()), `bin/lot.js must not contain watermark/PII: ${token}`);
    }

    const binPath = path.resolve("bin/lot.js");
    const helpRes = spawnSync(process.execPath, [binPath, "--help"], { encoding: "utf8" });
    assert(helpRes.status === 0, "--help exits 0");
    for (const token of forbidden) {
      assert(!helpRes.stdout.toLowerCase().includes(token.toLowerCase()), `--help stdout must not contain ${token}`);
    }

    const repoDir = initTempGitRepo();
    let wtPath = "";
    try {
      // 1. Create worktree
      const wtCreate = spawnSync(
        process.execPath,
        [binPath, "--cwd", repoDir, "--json", "worktree", "create", "feature/cli-test"],
        { encoding: "utf8" }
      );
      assert(wtCreate.status === 0, `worktree create failed: ${wtCreate.stderr}`);
      const wtInfo = JSON.parse(wtCreate.stdout.trim());
      wtPath = wtInfo.worktreePath;
      assert(wtInfo.ok === true && fs.existsSync(wtPath), "Worktree directory created on disk");

      // 2. Edit inside worktree
      const editRes = spawnSync(
        process.execPath,
        [binPath, "--cwd", wtPath, "--json", "edit", "app.ts", "--search", "Hello ${name}", "--replace", "Hi ${name}"],
        { encoding: "utf8" }
      );
      assert(editRes.status === 0, `edit failed: ${editRes.stderr || editRes.stdout}`);

      // 3. Read-only mode blocks edit
      const planEdit = spawnSync(
        process.execPath,
        [binPath, "--cwd", wtPath, "--mode", "plan", "--json", "edit", "app.ts", "--content", "blocked"],
        { encoding: "utf8" }
      );
      assert(planEdit.status === 1, "plan mode must reject edit with exit code 1");

      // 4. Read (line-numbered) & search
      const readRes = spawnSync(process.execPath, [binPath, "--cwd", wtPath, "read", "app.ts"], { encoding: "utf8" });
      assert(readRes.status === 0 && readRes.stdout.includes("2 |   return `Hi ${name}`;"), "read outputs line-numbered updated content");

      const searchRes = spawnSync(process.execPath, [binPath, "--cwd", wtPath, "--json", "search", "Hi "], { encoding: "utf8" });
      assert(searchRes.status === 0 && JSON.parse(searchRes.stdout).total_count >= 1, "search locates updated line");

      // 5. Bash execution
      const bashRes = spawnSync(
        process.execPath,
        [binPath, "--cwd", wtPath, "bash", `node -e "console.log(21*2)"`],
        { encoding: "utf8" }
      );
      assert(bashRes.status === 0 && bashRes.stdout.trim() === "42", "bash executes real command in worktree");

      // 6. Worktree status & diff
      const statusRes = spawnSync(process.execPath, [binPath, "--cwd", wtPath, "--json", "worktree", "status"], { encoding: "utf8" });
      const statusJson = JSON.parse(statusRes.stdout);
      assert(statusJson.clean === false && statusJson.branch === "feature/cli-test", "worktree status detects dirty branch");

      const diffRes = spawnSync(process.execPath, [binPath, "--cwd", wtPath, "--json", "worktree", "diff"], { encoding: "utf8" });
      const diffJson = JSON.parse(diffRes.stdout);
      assert(diffJson.diff.includes("+  return `Hi ${name}`;"), "worktree diff shows change");

      // 7. Worktree cleanup
      const cleanRes = spawnSync(
        process.execPath,
        [binPath, "--cwd", repoDir, "--json", "worktree", "cleanup", wtPath, "--delete-branch", "--branch", "feature/cli-test"],
        { encoding: "utf8" }
      );
      assert(cleanRes.status === 0, `worktree cleanup failed: ${cleanRes.stderr || cleanRes.stdout}`);
      assert(!fs.existsSync(wtPath), "Worktree directory removed after cleanup");

      // 8. Piped REPL exits cleanly on EOF / /exit
      const replRes = spawnSync(process.execPath, [binPath, "--cwd", repoDir], {
        input: "/mode plan\n/exit\n",
        encoding: "utf8",
      });
      assert(replRes.status === 0 && replRes.stdout.includes("Switched to PLAN mode"), "REPL processes /mode and exits cleanly");

      // 9. Regression: F3-FLAG-PARSER-SEARCH (boolean flag --regex before positional query)
      const wt2Create = spawnSync(
        process.execPath,
        [binPath, "--cwd", repoDir, "--json", "worktree", "create", "feature/cli-flags"],
        { encoding: "utf8" }
      );
      assert(wt2Create.status === 0, `second worktree create failed: ${wt2Create.stderr || wt2Create.stdout}`);
      const wt2Path = JSON.parse(wt2Create.stdout.trim()).worktreePath;

      try {
        const regexBeforeQuery = spawnSync(
          process.execPath,
          [binPath, "--cwd", wt2Path, "--json", "search", "--regex", "return"],
          { encoding: "utf8" }
        );
        assert(
          regexBeforeQuery.status === 0 && JSON.parse(regexBeforeQuery.stdout).total_count >= 1,
          `search --regex return failed: ${regexBeforeQuery.stdout || regexBeforeQuery.stderr}`
        );

        // 10. Regression: F3-CLI-FLAG-HIJACK (bash/exec child flags like --help / --version are not hijacked)
        const bashHelp = spawnSync(
          process.execPath,
          [binPath, "--cwd", wt2Path, "bash", "echo", "--help"],
          { encoding: "utf8" }
        );
        assert(
          bashHelp.status === 0 &&
            bashHelp.stdout.trim() === "--help" &&
            !bashHelp.stdout.includes("LOT Code CLI"),
          `bash echo --help was hijacked: ${bashHelp.stdout}`
        );

        const execVersion = spawnSync(
          process.execPath,
          [binPath, "--cwd", wt2Path, "--json", "exec", "node", "-e", "console.log('--version')"],
          { encoding: "utf8" }
        );
        assert(
          execVersion.status === 0 && JSON.parse(execVersion.stdout).stdout.trim() === "--version",
          `exec --version was hijacked: ${execVersion.stdout}`
        );

        // 10b. Regression: F3-BASH-DOUBLE-DASH (bash -- echo --version & empty bash --)
        const bashDoubleDash = spawnSync(
          process.execPath,
          [binPath, "--cwd", wt2Path, "bash", "--", "echo", "--version"],
          { encoding: "utf8" }
        );
        assert(
          bashDoubleDash.status === 0 && bashDoubleDash.stdout.trim() === "--version",
          `bash -- echo --version failed: status=${bashDoubleDash.status}, stdout=${bashDoubleDash.stdout}, stderr=${bashDoubleDash.stderr}`
        );

        const bashEmptyDoubleDash = spawnSync(
          process.execPath,
          [binPath, "--cwd", wt2Path, "bash", "--"],
          { encoding: "utf8" }
        );
        assert(
          bashEmptyDoubleDash.status === 1 && bashEmptyDoubleDash.stderr.includes("Usage: bash"),
          `bash -- with no command should fail with usage error: status=${bashEmptyDoubleDash.status}, stderr=${bashEmptyDoubleDash.stderr}`
        );

        // 10c. Regression: F3-BASH-ARG-QUOTING (multi-arg quoting, whitespace preservation, single-string shell expr)
        const execQuotedArgs = spawnSync(
          process.execPath,
          [binPath, "--cwd", wt2Path, "exec", "node", "-e", "console.log('a', '--json')"],
          { encoding: "utf8" }
        );
        assert(
          execQuotedArgs.status === 0 && execQuotedArgs.stdout.trim() === "a --json",
          `exec node -e "console.log('a', '--json')" failed: status=${execQuotedArgs.status}, stdout=${execQuotedArgs.stdout}, stderr=${execQuotedArgs.stderr}`
        );

        const bashPreservesSpaces = spawnSync(
          process.execPath,
          [binPath, "--cwd", wt2Path, "bash", "node", "-e", "console.log(process.argv[1])", "hello   world"],
          { encoding: "utf8" }
        );
        assert(
          bashPreservesSpaces.status === 0 && bashPreservesSpaces.stdout.trim() === "hello   world",
          `bash node -e argv whitespace failed: status=${bashPreservesSpaces.status}, stdout=${JSON.stringify(bashPreservesSpaces.stdout)}, stderr=${bashPreservesSpaces.stderr}`
        );

        const bashSingleStringShell = spawnSync(
          process.execPath,
          [binPath, "--cwd", wt2Path, "bash", "echo a && echo b"],
          { encoding: "utf8" }
        );
        const singleLines = bashSingleStringShell.stdout.trim().split(/\r?\n/).map((l) => l.trim());
        assert(
          bashSingleStringShell.status === 0 && singleLines[0] === "a" && singleLines[1] === "b",
          `bash "echo a && echo b" failed: status=${bashSingleStringShell.status}, stdout=${JSON.stringify(bashSingleStringShell.stdout)}`
        );

        const bashMultiArgShellOperator = spawnSync(
          process.execPath,
          [binPath, "--cwd", wt2Path, "bash", "node", "-e", "console.log('a', '--json')", "&&", "echo", "chain_ok"],
          { encoding: "utf8" }
        );
        const opLines = bashMultiArgShellOperator.stdout.trim().split(/\r?\n/).map((l) => l.trim());
        assert(
          bashMultiArgShellOperator.status === 0 && opLines[0] === "a --json" && opLines[1] === "chain_ok",
          `bash multi-arg with && failed: status=${bashMultiArgShellOperator.status}, stdout=${JSON.stringify(bashMultiArgShellOperator.stdout)}, stderr=${bashMultiArgShellOperator.stderr}`
        );

        // 11. Regression: F3-FLAG-PARSER-CLEANUP (--delete-branch before positional <path>)
        const cleanBeforePath = spawnSync(
          process.execPath,
          [binPath, "--cwd", repoDir, "--json", "worktree", "cleanup", "--delete-branch", wt2Path, "--branch", "feature/cli-flags"],
          { encoding: "utf8" }
        );
        assert(
          cleanBeforePath.status === 0 && !fs.existsSync(wt2Path),
          `worktree cleanup --delete-branch <path> failed: ${cleanBeforePath.stdout || cleanBeforePath.stderr}`
        );
      } finally {
        if (wt2Path && fs.existsSync(wt2Path)) removeDirSafe(wt2Path);
      }

      // 12. Regression: F3-REPL-PREMATURE-EXIT (piped async /bash completes before EOF exit)
      const asyncReplRes = spawnSync(
        process.execPath,
        [binPath, "--cwd", repoDir],
        {
          input: `/bash node -e "setTimeout(()=>console.log('ASYNC_CMD_COMPLETED'), 150)"\n`,
          encoding: "utf8",
          timeout: 5000,
        }
      );
      assert(
        asyncReplRes.status === 0 && asyncReplRes.stdout.includes("ASYNC_CMD_COMPLETED"),
        `Piped REPL exited before async /bash completed: status=${asyncReplRes.status}, stdout=${asyncReplRes.stdout}`
      );
    } finally {
      if (wtPath && fs.existsSync(wtPath)) removeDirSafe(wtPath);
      removeDirSafe(repoDir);
    }
  });

  // -----------------------------------------------------------------------
  // 5. Regression: F1-SYMLINK-CYCLE (internal symlink/junction cycle)
  // -----------------------------------------------------------------------
  await testAsync("F1-SYMLINK-CYCLE: LocalFilesystemWorkspace.listFiles terminates cleanly on internal symlink/junction cycle", async () => {
    const tmpRoot = makeTempDir("lot-m1-cycle-");
    try {
      fs.mkdirSync(path.join(tmpRoot, "sub"), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, "sub", "hello.ts"), "export const cycleSafe = true;\n", "utf8");

      const loopPath = path.join(tmpRoot, "sub", "loop");
      let loopCreated = false;
      try {
        fs.symlinkSync(tmpRoot, loopPath, process.platform === "win32" ? "junction" : "dir");
        loopCreated = true;
      } catch {
        loopCreated = false;
      }
      assert(loopCreated, "Internal symlink/junction cycle fixture must be created");

      const runtimePath = path.resolve("lib/workspace/localRuntime.js");
      const cycleProbe = spawnSync(
        process.execPath,
        [
          "-e",
          `const rt = require(${JSON.stringify(runtimePath)}); console.log(JSON.stringify({ files: rt.listFiles(${JSON.stringify(tmpRoot)}), ws: Object.keys(rt.getWorkspaceFiles(${JSON.stringify(tmpRoot)})), hits: rt.searchFiles(${JSON.stringify(tmpRoot)}, "cycleSafe").length }));`,
        ],
        { encoding: "utf8", timeout: 3000 }
      );
      assert(cycleProbe.status === 0, `listFiles hung or failed on internal cycle: ${cycleProbe.stderr || cycleProbe.error?.message}`);
      const parsed = JSON.parse(cycleProbe.stdout.trim());
      assert(parsed.files.includes("sub/hello.ts") && parsed.files.length === 1, `Expected ["sub/hello.ts"], got ${JSON.stringify(parsed.files)}`);
      assert(parsed.ws.includes("sub/hello.ts") && parsed.hits === 1, "getWorkspaceFiles and searchFiles terminate cleanly");
    } finally {
      removeDirSafe(tmpRoot);
    }
  });

  // -----------------------------------------------------------------------
  // 6. Regression: F1-CREATE-FRONTMATTER (create_file with --- YAML frontmatter)
  // -----------------------------------------------------------------------
  await testAsync("F1-CREATE-FRONTMATTER: LotCodeEngine create_file writes Markdown/YAML starting with --- cleanly", async () => {
    const mdContent = "---\ntitle: Guide\nauthor: LOT\n---\n\n# Hello";

    // Virtual LotCodeWorkspace
    const vWs = new LotCodeWorkspace({});
    let stepV = 0;
    const vRes = await LotCodeEngine.runTask({
      prompt: "Create README.md",
      mode: "auto",
      workspace: vWs,
      complete: async () => {
        stepV++;
        if (stepV === 1) {
          return `<thought>Create markdown</thought><action name="create_file" path="README.md">${mdContent}</action>`;
        }
        return `<thought>Done</thought><action name="finish">Created README.md.</action>`;
      },
    });
    assert(vRes.success === true, "Virtual create_file task completes");
    assert(vWs.getFile("README.md")?.content === mdContent, "LotCodeWorkspace must store YAML frontmatter file intact");

    // LocalFilesystemWorkspace
    const tmpRoot = makeTempDir("lot-m1-frontmatter-");
    try {
      const lWs = new LocalFilesystemWorkspace(tmpRoot);
      let stepL = 0;
      const lRes = await LotCodeEngine.runTask({
        prompt: "Create README.md",
        mode: "auto",
        workspace: lWs,
        complete: async () => {
          stepL++;
          if (stepL === 1) {
            return `<thought>Create markdown</thought><action name="create_file" path="README.md">${mdContent}</action>`;
          }
          return `<thought>Done</thought><action name="finish">Created README.md.</action>`;
        },
      });
      assert(lRes.success === true, "Local create_file task completes");
      assert((await lWs.readFile("README.md")) === mdContent, "LocalFilesystemWorkspace must write YAML frontmatter file intact");
    } finally {
      removeDirSafe(tmpRoot);
    }
  });

  // -----------------------------------------------------------------------
  // 7. Regression: F2-GREP-SINGLE-FILE (grep -rnH on single-file search)
  // -----------------------------------------------------------------------
  await testAsync("F2-GREP-SINGLE-FILE: CloudE2bWorkspace.searchFiles passes -H and parses single-file grep output", async () => {
    let capturedCmd = "";
    const transport: E2bTransport = {
      async request(url: string, init: E2bTransportRequest): Promise<E2bTransportResponse> {
        const parsed = new URL(url);
        const makeResp = (status: number, body: any): E2bTransportResponse => ({
          ok: status >= 200 && status < 300,
          status,
          text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
          json: async () => (typeof body === "string" ? JSON.parse(body) : body),
        });
        if (parsed.pathname === "/sandboxes" && init.method === "POST") {
          return makeResp(201, { sandboxId: "sbx_grep_1", domain: "e2b.app", envdAccessToken: "tok_1" });
        }
        if (parsed.pathname === "/sandboxes/sbx_grep_1/commands" && init.method === "POST") {
          const payload = JSON.parse(init.body || "{}");
          capturedCmd = payload.cmd || "";
          // Simulate real GNU grep behavior: include filename ONLY when -H is present
          const hasH = /\s-[a-zA-Z]*H/.test(capturedCmd);
          const lineOut = hasH ? "/home/user/workspace/src/app.ts:12:const target = 42;" : "12:const target = 42;";
          return makeResp(200, { exitCode: 0, stdout: lineOut, stderr: "" });
        }
        if (parsed.pathname === "/sandboxes/sbx_grep_1" && init.method === "DELETE") {
          return makeResp(204, "");
        }
        return makeResp(404, "not found");
      },
    };

    const cloud = new CloudE2bWorkspace({ apiKey: "e2b_test_key", transport });
    try {
      await cloud.init();
      const hits = await cloud.searchFiles("target", { path: "src/app.ts" });
      assert(capturedCmd.includes("-rnH"), `Expected grep -rnH in command, got: ${capturedCmd}`);
      assert(hits.length === 1 && hits[0].path === "src/app.ts" && hits[0].line === 12, "Single-file cloud search returns match");
    } finally {
      await cloud.destroy();
    }
  });

  // -----------------------------------------------------------------------
  // 8. POST /api/coding handler smoke check (non-cap & workspaceMode)
  // -----------------------------------------------------------------------
  await testAsync("F1: POST /api/coding handler smoke check supports >200 files and local workspaceMode", async () => {
    const largeFiles: Record<string, string> = {};
    const chunk = "export const payload = '" + "y".repeat(25 * 1024) + "';\n";
    for (let i = 0; i < 220; i++) {
      largeFiles[`src/coding_${i}.ts`] = `// mod ${i}\n${chunk}`;
    }

    const origNvidia = process.env.NVIDIA_API_KEY;
    const origHttpsRequest = https.request;
    process.env.NVIDIA_API_KEY = "test-nvapi-key-for-coding-route";
    (https as any).request = (_opts: any, cb: any) => {
      const reqEmitter: any = new EventEmitter();
      reqEmitter.setTimeout = () => {};
      reqEmitter.destroy = () => {};
      reqEmitter.write = () => {};
      reqEmitter.end = () => {
        const resEmitter: any = new EventEmitter();
        resEmitter.statusCode = 200;
        cb(resEmitter);
        resEmitter.emit(
          "data",
          JSON.stringify({
            choices: [{ message: { content: `<thought>Done</thought><action name="finish">Coding route verified.</action>` } }],
          })
        );
        resEmitter.emit("end");
      };
      return reqEmitter;
    };

    const tmpLocal = makeTempDir("lot-m1-coding-local-");
    try {
      fs.writeFileSync(path.join(tmpLocal, "local_check.ts"), "export const localCheck = 123;\n", "utf8");
      const { NextRequest } = await import("next/server");

      // Virtual non-cap check (>200 files, >5 MB)
      const reqVirtual = new NextRequest("http://localhost:3000/api/coding", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-lot-session": "m1-coding-smoke" },
        body: JSON.stringify({
          prompt: "Inspect files",
          mode: "plan",
          workspaceMode: "virtual",
          workspaceFiles: largeFiles,
        }),
      });
      const resVirtual = await codingPost(reqVirtual);
      assert(resVirtual.status === 200, `Expected HTTP 200 from /api/coding virtual, got ${resVirtual.status}`);
      const jsonVirtual = await resVirtual.json();
      assert(jsonVirtual.success === true && Object.keys(jsonVirtual.finalFiles).length === 220, "Coding route retains all 220 files");

      // Local mode check
      const reqLocal = new NextRequest("http://localhost:3000/api/coding", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-lot-session": "m1-coding-smoke-local" },
        body: JSON.stringify({
          prompt: "Audit local file",
          mode: "audit",
          workspaceMode: "local",
          workspaceConfig: { rootDir: tmpLocal },
        }),
      });
      const resLocal = await codingPost(reqLocal);
      assert(resLocal.status === 200, `Expected HTTP 200 from /api/coding local, got ${resLocal.status}`);
      const jsonLocal = await resLocal.json();
      assert(
        jsonLocal.success === true && jsonLocal.finalFiles["local_check.ts"]?.includes("localCheck = 123"),
        "Coding route local mode reads local filesystem"
      );
    } finally {
      (https as any).request = origHttpsRequest;
      if (origNvidia === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = origNvidia;
      removeDirSafe(tmpLocal);
    }
  });

  console.log(`\n=== M1 Workspace/Cloud/CLI Summary: ${passed}/${total} passed ===\n`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
