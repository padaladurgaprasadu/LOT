#!/usr/bin/env node
"use strict";

/**
 * LOT Code — Local CLI & Git Worktree Coding Agent
 */

const fs = require("fs");
const path = require("path");
const https = require("https");
const readline = require("readline");

const REAL_BIN = fs.realpathSync(__filename);
const RUNTIME_PATH = path.resolve(path.dirname(REAL_BIN), "../lib/workspace/localRuntime.js");
const PKG_PATH = path.resolve(path.dirname(REAL_BIN), "../package.json");
const localRuntime = require(RUNTIME_PATH);

function getVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
    return pkg.version || "1.1.0";
  } catch {
    return "1.1.0";
  }
}

const VALID_MODES = new Set(["plan", "act", "audit", "auto"]);

const BANNER = [
  "================================================================",
  "                 LOT CODE - LOCAL WORKSPACE CLI                 ",
  "================================================================",
  "Type /help for commands, /mode to switch modes, or enter a task.",
].join("\n");

function printHelp() {
  console.log(`LOT Code CLI v${getVersion()}

Usage:
  lot [options]
  lot [options] <subcommand> [args]

Options:
  --cwd <dir>               Set workspace root directory (default: current directory)
  --mode <mode>             Set mode: plan | act | audit | auto (default: act)
  --worktree [branch]       Run inside an isolated Git worktree for the given branch
  --auto-apply              Automatically apply edits in agent loop
  --prompt "<task>"         Run a non-interactive coding task
  --json                    Emit machine-readable JSON output
  --version, -v             Print CLI version
  --help, -h                Show this help message

Subcommands:
  files [--dir <dir>]
  read <path> [--start <N>] [--end <N>]
  search <query> [--path <dir>] [--regex] [--case-sensitive] [--max <N>]
  edit <path> (--search <S> --replace <R> | --patch <P> | --content <C>)
  bash <command>
  exec <command>
  worktree create <branch> [--path <dir>] [--base <ref>]
  worktree list
  worktree switch <branch|path>
  worktree status
  worktree diff
  worktree cleanup <path> [--delete-branch] [--branch <name>]`);
}

function loadApiConfig(cwd) {
  const envKeys = ["NVIDIA_API_KEY", "NVIDIA_NIM_API_KEY", "LOT_BACKEND_KEY"];
  let apiKey = "";
  for (const name of envKeys) {
    const val = (process.env[name] || "").trim();
    if (val) {
      apiKey = val;
      break;
    }
  }
  if (!apiKey) {
    try {
      const envPath = path.join(cwd, ".env.local");
      if (fs.existsSync(envPath)) {
        const raw = fs.readFileSync(envPath, "utf8");
        const match = raw.match(/(?:NVIDIA_API_KEY|NVIDIA_NIM_API_KEY|LOT_BACKEND_KEY)=([^\r\n]+)/);
        if (match) apiKey = match[1].trim().replace(/^["']|["']$/g, "");
      }
    } catch {}
  }
  const model = (process.env.LOT_CODE_MODEL || "nvidia/nemotron-3.5-super-vl-120b-a12b").trim();
  return { apiKey, model };
}

const SUBCOMMANDS = new Set(["files", "read", "search", "edit", "bash", "exec", "worktree"]);

const BOOLEAN_SUBCOMMAND_FLAGS = new Set([
  "delete-branch",
  "regex",
  "case-sensitive",
  "force",
  "json",
  "auto-apply",
  "help",
  "version",
]);

const VALUE_SUBCOMMAND_FLAGS = new Set([
  "path",
  "dir",
  "branch",
  "start",
  "end",
  "max",
  "search",
  "replace",
  "patch",
  "content",
  "cwd",
  "mode",
  "worktree",
  "prompt",
  "base",
]);

function parseCliArgs(argv) {
  const opts = {
    cwd: process.cwd(),
    mode: "act",
    worktree: null,
    autoApply: false,
    prompt: null,
    json: false,
    help: false,
    version: false,
  };
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--version" || arg === "-v") {
      opts.version = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--auto-apply") {
      opts.autoApply = true;
    } else if (arg === "--cwd" && i + 1 < argv.length) {
      opts.cwd = path.resolve(argv[++i]);
    } else if (arg.startsWith("--cwd=")) {
      opts.cwd = path.resolve(arg.slice("--cwd=".length));
    } else if (arg === "--mode" && i + 1 < argv.length) {
      opts.mode = argv[++i].toLowerCase();
    } else if (arg.startsWith("--mode=")) {
      opts.mode = arg.slice("--mode=".length).toLowerCase();
    } else if (arg === "--prompt" || arg === "-p") {
      if (i + 1 < argv.length) opts.prompt = argv[++i];
    } else if (arg.startsWith("--prompt=")) {
      opts.prompt = arg.slice("--prompt=".length);
    } else if (arg === "--worktree") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-") && !SUBCOMMANDS.has(next.toLowerCase())) {
        opts.worktree = argv[++i];
      } else {
        opts.worktree = `lot-work-${Date.now()}`;
      }
    } else if (arg.startsWith("--worktree=")) {
      opts.worktree = arg.slice("--worktree=".length) || `lot-work-${Date.now()}`;
    } else {
      positional.push(arg);
      if (SUBCOMMANDS.has(arg.toLowerCase())) {
        positional.push(...argv.slice(i + 1));
        break;
      }
    }
  }

  return { opts, positional };
}

function parseSubcommandFlags(args) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      rest.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        const key = a.slice(2, eq);
        const val = a.slice(eq + 1);
        if (BOOLEAN_SUBCOMMAND_FLAGS.has(key)) {
          flags[key] = val !== "false" && val !== "0";
        } else {
          flags[key] = val;
        }
      } else {
        const key = a.slice(2);
        if (BOOLEAN_SUBCOMMAND_FLAGS.has(key)) {
          flags[key] = true;
        } else if (VALUE_SUBCOMMAND_FLAGS.has(key)) {
          if (i + 1 < args.length) {
            flags[key] = args[++i];
          } else {
            flags[key] = true;
          }
        } else {
          const next = args[i + 1];
          if (next !== undefined && !next.startsWith("--")) {
            flags[key] = args[++i];
          } else {
            flags[key] = true;
          }
        }
      }
    } else {
      rest.push(a);
    }
  }
  return { flags, rest };
}

function formatLineNumbered(content, startLine = 1, endLine) {
  const allLines = content.split(/\r?\n/);
  const totalLines = allLines.length;
  const start = Math.max(1, Number(startLine) || 1);
  const end = endLine !== undefined ? Math.min(totalLines, Math.max(start, Number(endLine) || totalLines)) : totalLines;
  const slice = allLines.slice(start - 1, end);
  const numbered = slice.map((line, idx) => `${start + idx} | ${line}`).join("\n");
  return {
    totalLines,
    startLine: start,
    endLine: end,
    content: numbered,
    rawContent: slice.join("\n"),
  };
}

function applyEditToContent(originalContent, { search, replace, patch, content }) {
  if (typeof content === "string") {
    return { ok: true, newContent: content, mode: "full_replace" };
  }
  if (typeof search === "string") {
    if (typeof replace !== "string") {
      return { ok: false, error: "--replace is required when using --search." };
    }
    const idx = originalContent.indexOf(search);
    if (idx === -1) {
      return { ok: false, error: "Search block did not match target file contents." };
    }
    const newContent = originalContent.slice(0, idx) + replace + originalContent.slice(idx + search.length);
    return { ok: true, newContent, mode: "search_replace" };
  }
  if (typeof patch === "string") {
    if (patch.includes("<<<<<<< SEARCH") && patch.includes("=======") && patch.includes(">>>>>>> REPLACE")) {
      const rx = /<<<<<<< SEARCH\r?\n([\s\S]*?)=======\r?\n([\s\S]*?)>>>>>>> REPLACE/g;
      let updated = originalContent;
      let applied = 0;
      let match;
      while ((match = rx.exec(patch)) !== null) {
        const s = match[1];
        const r = match[2];
        const idx = updated.indexOf(s);
        if (idx !== -1) {
          updated = updated.slice(0, idx) + r + updated.slice(idx + s.length);
          applied++;
        }
      }
      if (applied === 0) {
        return { ok: false, error: "None of the SEARCH/REPLACE blocks matched." };
      }
      return { ok: true, newContent: updated, mode: "patch" };
    }
    return { ok: true, newContent: patch, mode: "patch" };
  }
  return { ok: false, error: "Provide --search and --replace, --patch, or --content." };
}

function validateSyntaxIfSupported(filePath, content) {
  if (/\.json$/i.test(filePath)) {
    try {
      JSON.parse(content);
      return { ok: true, errors: [] };
    } catch (err) {
      return { ok: false, errors: [err.message || "Invalid JSON syntax"] };
    }
  }
  if (/\.(js|cjs|mjs)$/i.test(filePath)) {
    try {
      new Function(content);
      return { ok: true, errors: [] };
    } catch (err) {
      // ESM import/export throws in new Function; allow ESM modules gracefully
      if (!/Cannot use import statement|Unexpected token 'export'/.test(String(err.message || ""))) {
        return { ok: false, errors: [err.message || "Invalid JavaScript syntax"] };
      }
    }
  }
  return { ok: true, errors: [] };
}

function requestModelCompletion(apiKey, model, messages) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({
      model,
      messages,
      temperature: 0.2,
      max_tokens: 3072,
      stream: false,
    });

    const req = https.request(
      {
        hostname: "integrate.api.nvidia.com",
        port: 443,
        path: "/v1/chat/completions",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          "Content-Length": Buffer.byteLength(postData),
        },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`Model HTTP ${res.statusCode}: ${body.slice(0, 300)}`));
            return;
          }
          try {
            const parsed = JSON.parse(body);
            const text = parsed?.choices?.[0]?.message?.content;
            if (typeof text !== "string") {
              reject(new Error("Model response missing content."));
              return;
            }
            resolve(text);
          } catch (err) {
            reject(err);
          }
        });
        res.on("error", reject);
      }
    );

    req.on("error", reject);
    req.write(postData);
    req.end();
  });
}

function parseAgentAction(reply) {
  const thoughtMatch = reply.match(/<thought>([\s\S]*?)<\/thought>/i);
  const thought = thoughtMatch ? thoughtMatch[1].trim() : "";
  const actionMatch = reply.match(/<action\b([^>]*)>([\s\S]*?)<\/action>/i);
  if (!actionMatch) {
    return { thought, name: "finish", attrs: {}, body: reply.trim(), parsed: false };
  }
  const attrStr = actionMatch[1] || "";
  const body = (actionMatch[2] || "").replace(/^\n/, "").replace(/\n\s*$/, "");
  const getAttr = (k) => {
    const dq = attrStr.match(new RegExp(`${k}\\s*=\\s*"([^"]*)"`));
    if (dq) return dq[1];
    const sq = attrStr.match(new RegExp(`${k}\\s*=\\s*'([^']*)'`));
    return sq ? sq[1] : undefined;
  };
  return {
    thought,
    name: (getAttr("name") || "").trim().toLowerCase(),
    path: getAttr("path"),
    query: getAttr("query"),
    body,
    parsed: true,
  };
}

async function runAgentPrompt(state, prompt, jsonMode) {
  const { apiKey, model } = loadApiConfig(state.activeRoot);
  if (!apiKey) {
    const errMsg = "Error: No API credentials configured. Set LOT_BACKEND_KEY in your environment or .env.local.";
    if (jsonMode) {
      console.log(JSON.stringify({ success: false, error: errMsg }));
    } else {
      console.error(errMsg);
    }
    return 1;
  }

  const allowWrite = state.mode === "act" || state.mode === "auto";
  const readFiles = new Set();
  const files = localRuntime.listFiles(state.activeRoot);

  const systemPrompt = [
    "You are LOT Code, an English-only autonomous software engineering assistant.",
    `Active workspace: ${state.activeRoot}`,
    `Mode: ${state.mode} (${allowWrite ? "read/write" : "read-only"}).`,
    "Respond in English only. On each turn reply with one <thought>...</thought> and one <action name=\"...\" ...>...</action>.",
    "Valid actions: list_files, read_file path=\"...\", search_code query=\"...\", edit_file path=\"...\", run_bash, finish.",
  ].join("\n");

  const messages = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: `TASK:\n${prompt}\n\nFILES (${files.length}):\n${files.slice(0, 100).join("\n")}`,
    },
  ];

  let summary = "";
  const steps = [];

  for (let iter = 0; iter < 8; iter++) {
    const reply = await requestModelCompletion(apiKey, model, messages);
    const action = parseAgentAction(reply);
    messages.push({ role: "assistant", content: reply });
    steps.push({ iter: iter + 1, action: action.name, path: action.path });

    if (!action.parsed || action.name === "finish") {
      summary = action.body || "Task complete.";
      break;
    }

    let observation = "";
    try {
      if (action.name === "list_files") {
        observation = localRuntime.listFiles(state.activeRoot).join("\n") || "(empty)";
      } else if (action.name === "read_file") {
        const target = action.path || "";
        const content = localRuntime.readFile(state.activeRoot, target);
        if (content === null) {
          observation = `File not found: ${target}`;
        } else {
          readFiles.add(target);
          observation = formatLineNumbered(content).content.slice(0, 6000);
        }
      } else if (action.name === "search" || action.name === "search_code") {
        const hits = localRuntime.searchFiles(state.activeRoot, action.query || "", { maxResults: 30 });
        observation = hits.length
          ? hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n")
          : `No matches for "${action.query || ""}".`;
      } else if (action.name === "edit_file" || action.name === "create_file") {
        const target = action.path || "";
        if (!allowWrite) {
          observation = `Write blocked: mode "${state.mode}" is read-only.`;
        } else {
          const existed = localRuntime.fileExists(state.activeRoot, target);
          if (existed && action.name === "edit_file" && !readFiles.has(target)) {
            observation = `Read-before-edit required: call read_file on "${target}" first.`;
          } else {
            const original = existed ? localRuntime.readFile(state.activeRoot, target) : "";
            const patched = applyEditToContent(original || "", { patch: action.body });
            if (!patched.ok) {
              observation = `Edit failed: ${patched.error}`;
            } else {
              const syntax = validateSyntaxIfSupported(target, patched.newContent);
              if (!syntax.ok) {
                observation = `Pre-write syntax check failed: ${syntax.errors.join("; ")}`;
              } else {
                localRuntime.writeFile(state.activeRoot, target, patched.newContent);
                observation = `Updated ${target}.`;
              }
            }
          }
        }
      } else if (action.name === "run_bash" || action.name === "bash") {
        const res = await localRuntime.execCommand(state.activeRoot, action.body, { timeoutMs: 20000 });
        observation = `exitCode=${res.exitCode}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`;
      } else {
        observation = `Unknown action "${action.name}".`;
      }
    } catch (err) {
      observation = `Error: ${err.message || err}`;
    }

    messages.push({ role: "user", content: `<observation>\n${observation}\n</observation>` });
  }

  if (jsonMode) {
    console.log(JSON.stringify({ success: true, mode: state.mode, rootDir: state.activeRoot, summary, steps }));
  } else {
    console.log(summary || "Done.");
  }
  return 0;
}

async function executeCommand(state, positional, jsonMode) {
  const cmd = (positional[0] || "").toLowerCase();
  const args = positional.slice(1);
  const emit = (payload, textLines) => {
    if (jsonMode) {
      console.log(JSON.stringify(payload));
    } else if (Array.isArray(textLines)) {
      console.log(textLines.join("\n"));
    } else if (textLines !== undefined && textLines !== "") {
      console.log(textLines);
    }
  };

  try {
    if (cmd === "files") {
      const { flags } = parseSubcommandFlags(args);
      const dir = typeof flags.dir === "string" ? flags.dir : undefined;
      const files = localRuntime.listFiles(state.activeRoot, dir);
      emit({ ok: true, rootDir: state.activeRoot, files }, files);
      return 0;
    }

    if (cmd === "read") {
      const { flags, rest } = parseSubcommandFlags(args);
      const target = rest[0];
      if (!target) {
        throw new Error("Usage: read <path> [--start N] [--end N]");
      }
      const raw = localRuntime.readFile(state.activeRoot, target);
      if (raw === null) {
        throw new Error(`File not found: ${target}`);
      }
      const formatted = formatLineNumbered(
        raw,
        flags.start ? Number(flags.start) : 1,
        flags.end ? Number(flags.end) : undefined
      );
      emit(
        {
          ok: true,
          path: target,
          startLine: formatted.startLine,
          endLine: formatted.endLine,
          totalLines: formatted.totalLines,
          content: formatted.rawContent,
        },
        formatted.content
      );
      return 0;
    }

    if (cmd === "search") {
      const { flags, rest } = parseSubcommandFlags(args);
      const query = rest[0];
      if (!query) {
        throw new Error("Usage: search <query> [--path dir] [--regex] [--case-sensitive] [--max N]");
      }
      const hits = localRuntime.searchFiles(state.activeRoot, query, {
        path: typeof flags.path === "string" ? flags.path : undefined,
        isRegex: Boolean(flags.regex),
        caseSensitive: Boolean(flags["case-sensitive"]),
        maxResults: flags.max ? Number(flags.max) : 200,
      });
      emit(
        { ok: true, query, total_count: hits.length, hits },
        hits.length ? hits.map((h) => `${h.path}:${h.line}: ${h.text}`) : `No matches for "${query}".`
      );
      return 0;
    }

    if (cmd === "edit") {
      if (state.mode === "plan" || state.mode === "audit") {
        throw new Error(`Write blocked: mode "${state.mode}" is read-only.`);
      }
      const { flags, rest } = parseSubcommandFlags(args);
      const target = rest[0];
      if (!target) {
        throw new Error("Usage: edit <path> (--search S --replace R | --patch P | --content C)");
      }
      const existed = localRuntime.fileExists(state.activeRoot, target);
      const original = existed ? localRuntime.readFile(state.activeRoot, target) : "";
      const applied = applyEditToContent(original || "", {
        search: typeof flags.search === "string" ? flags.search : undefined,
        replace: typeof flags.replace === "string" ? flags.replace : undefined,
        patch: typeof flags.patch === "string" ? flags.patch : undefined,
        content: typeof flags.content === "string" ? flags.content : undefined,
      });
      if (!applied.ok) {
        throw new Error(applied.error);
      }
      const syntax = validateSyntaxIfSupported(target, applied.newContent);
      if (!syntax.ok) {
        throw new Error(`Pre-write syntax check failed: ${syntax.errors.join("; ")}`);
      }
      localRuntime.writeFile(state.activeRoot, target, applied.newContent);
      emit(
        { ok: true, path: target, existedBefore: existed, mode: applied.mode },
        `Updated ${target} (${applied.mode}).`
      );
      return 0;
    }

    if (cmd === "bash" || cmd === "exec") {
      let cmdArgs = args;
      if (cmdArgs[0] === "--") {
        cmdArgs = cmdArgs.slice(1);
      }
      if (cmdArgs.length === 0 || (cmdArgs.length === 1 && !cmdArgs[0].trim())) {
        throw new Error(`Usage: ${cmd} <command>`);
      }
      const res =
        cmdArgs.length === 1
          ? await localRuntime.execCommand(state.activeRoot, cmdArgs[0].trim())
          : await localRuntime.execCommand(state.activeRoot, "", { argv: cmdArgs });
      if (jsonMode) {
        console.log(JSON.stringify({ ok: res.exitCode === 0, ...res }));
      } else {
        if (res.stdout) process.stdout.write(res.stdout.endsWith("\n") ? res.stdout : res.stdout + "\n");
        if (res.stderr) process.stderr.write(res.stderr.endsWith("\n") ? res.stderr : res.stderr + "\n");
      }
      return res.exitCode === 0 ? 0 : 1;
    }

    if (cmd === "worktree") {
      const sub = (args[0] || "").toLowerCase();
      const subArgs = args.slice(1);
      const { flags, rest } = parseSubcommandFlags(subArgs);

      if (sub === "create") {
        const branch = rest[0];
        if (!branch) throw new Error("Usage: worktree create <branch> [--path dir] [--base ref]");
        const info = localRuntime.createWorktree({
          repoRoot: state.repoRoot || state.activeRoot,
          branch,
          worktreePath: typeof flags.path === "string" ? flags.path : undefined,
          baseRef: typeof flags.base === "string" ? flags.base : undefined,
        });
        state.activeRoot = info.worktreePath;
        state.repoRoot = info.repoRoot;
        emit({ ok: true, ...info }, `Created worktree "${info.branch}" at ${info.worktreePath}`);
        return 0;
      }

      if (sub === "list") {
        const worktrees = localRuntime.listWorktrees(state.repoRoot || state.activeRoot);
        emit(
          { ok: true, worktrees },
          worktrees.map((w) => `${w.path} [${w.branch || (w.detached ? "detached" : "unknown")}]`)
        );
        return 0;
      }

      if (sub === "switch") {
        const target = rest[0];
        if (!target) throw new Error("Usage: worktree switch <branch|path>");
        const worktrees = localRuntime.listWorktrees(state.repoRoot || state.activeRoot);
        const resolvedTarget = path.resolve(target);
        const match = worktrees.find(
          (w) => w.branch === target || path.resolve(w.path) === resolvedTarget
        );
        if (!match) {
          throw new Error(`Worktree not found for "${target}".`);
        }
        state.activeRoot = fs.realpathSync(match.path);
        emit({ ok: true, activeRoot: state.activeRoot, branch: match.branch }, `Switched active workspace to ${state.activeRoot}`);
        return 0;
      }

      if (sub === "status") {
        const status = localRuntime.worktreeStatus(state.activeRoot);
        emit(
          { ok: true, rootDir: state.activeRoot, ...status },
          [`Branch: ${status.branch}`, status.clean ? "Working tree clean." : status.changes.join("\n")]
        );
        return 0;
      }

      if (sub === "diff") {
        const diffRes = localRuntime.worktreeDiff(state.activeRoot);
        emit(
          { ok: true, rootDir: state.activeRoot, ...diffRes },
          [diffRes.diff, diffRes.stagedDiff, diffRes.untracked.length ? `Untracked:\n${diffRes.untracked.join("\n")}` : ""]
            .filter(Boolean)
            .join("\n") || "(no changes)"
        );
        return 0;
      }

      if (sub === "cleanup") {
        const targetPath = rest[0] || (typeof flags.path === "string" ? flags.path : "");
        if (!targetPath) throw new Error("Usage: worktree cleanup <path> [--delete-branch] [--branch name]");
        const repoRoot = state.repoRoot || localRuntime.getGitRoot(state.activeRoot);
        const res = localRuntime.cleanupWorktree({
          repoRoot,
          worktreePath: targetPath,
          deleteBranch: Boolean(flags["delete-branch"]),
          branch: typeof flags.branch === "string" ? flags.branch : undefined,
        });
        if (path.resolve(state.activeRoot) === path.resolve(targetPath)) {
          state.activeRoot = repoRoot;
        }
        emit({ ok: true, ...res }, `Removed worktree ${res.worktreePath}`);
        return 0;
      }

      throw new Error("Usage: worktree <create|list|switch|status|diff|cleanup>");
    }

    throw new Error(`Unknown command "${cmd}". Run "lot --help" for usage.`);
  } catch (err) {
    const msg = err?.message || String(err);
    if (jsonMode) {
      console.log(JSON.stringify({ ok: false, error: msg }));
    } else {
      console.error(`Error: ${msg}`);
    }
    return 1;
  }
}

async function runRepl(state) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: `[LOT:${state.mode}] > `,
  });

  console.log(BANNER);
  rl.prompt();

  let rlClosed = false;
  rl.on("close", () => {
    rlClosed = true;
  });

  for await (const rawLine of rl) {
    const input = rawLine.trim();
    if (!input) {
      if (!rlClosed) rl.prompt();
      continue;
    }

    if (input === "/exit" || input === "exit" || input === "/quit") {
      console.log("Exiting LOT Code CLI.");
      rl.close();
      break;
    }

    if (input === "/clear") {
      console.clear();
      console.log(BANNER);
      if (!rlClosed) rl.prompt();
      continue;
    }

    if (input === "/help") {
      console.log(`Available REPL Commands:
  /mode [plan|act|audit|auto]    Switch operational mode (Current: ${state.mode})
  /files [dir]                   List workspace files
  /read <path> [start] [end]     Read line-numbered file
  /search <query>                Search workspace files
  /bash <command>                Run shell command in workspace
  /worktree <subcommand>         Manage Git worktrees (create|list|switch|status|diff|cleanup)
  /clear                         Clear terminal
  /exit                          Exit CLI`);
      if (!rlClosed) rl.prompt();
      continue;
    }

    if (input.startsWith("/mode")) {
      const nextMode = (input.split(/\s+/)[1] || "").toLowerCase();
      if (VALID_MODES.has(nextMode)) {
        state.mode = nextMode;
        rl.setPrompt(`[LOT:${state.mode}] > `);
        console.log(`Switched to ${nextMode.toUpperCase()} mode.`);
      } else {
        console.log("Usage: /mode [plan|act|audit|auto]");
      }
      if (!rlClosed) rl.prompt();
      continue;
    }

    if (input.startsWith("/")) {
      if (/^\/(bash|exec)\s+/i.test(input)) {
        const spaceIdx = input.search(/\s/);
        const subCmd = input.slice(1, spaceIdx).toLowerCase();
        const rawCmd = input.slice(spaceIdx + 1).trim();
        await executeCommand(state, [subCmd, rawCmd], false);
      } else {
        const tokens = input.slice(1).match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
        const cleaned = tokens.map((t) => t.replace(/^["']|["']$/g, ""));
        await executeCommand(state, cleaned, false);
      }
      if (!rlClosed) rl.prompt();
      continue;
    }

    try {
      await runAgentPrompt(state, input, false);
    } catch (err) {
      console.error(`Error: ${err?.message || err}`);
    }
    if (!rlClosed) rl.prompt();
  }

  process.exit(0);
}

async function main() {
  const { opts, positional } = parseCliArgs(process.argv.slice(2));

  if (opts.version) {
    console.log(getVersion());
    process.exit(0);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (!VALID_MODES.has(opts.mode)) {
    console.error(`Invalid mode "${opts.mode}". Expected one of: plan, act, audit, auto.`);
    process.exit(1);
  }

  if (!fs.existsSync(opts.cwd)) {
    console.error(`Workspace directory does not exist: ${opts.cwd}`);
    process.exit(1);
  }

  const initialRoot = fs.realpathSync(opts.cwd);
  const state = {
    activeRoot: initialRoot,
    repoRoot: localRuntime.isGitRepo(initialRoot) ? localRuntime.getGitRoot(initialRoot) : null,
    mode: opts.mode,
    autoApply: opts.autoApply || opts.mode === "auto",
  };

  if (opts.worktree) {
    try {
      const wt = localRuntime.createWorktree({
        repoRoot: state.repoRoot || state.activeRoot,
        branch: opts.worktree,
      });
      state.activeRoot = wt.worktreePath;
      state.repoRoot = wt.repoRoot;
    } catch (err) {
      const msg = err?.message || String(err);
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: msg }));
      } else {
        console.error(`Error creating worktree: ${msg}`);
      }
      process.exit(1);
    }
  }

  if (opts.prompt) {
    const code = await runAgentPrompt(state, opts.prompt, opts.json);
    process.exit(code);
  }

  if (positional.length > 0) {
    const code = await executeCommand(state, positional, opts.json);
    process.exit(code);
  }

  await runRepl(state);
}

main().catch((err) => {
  console.error(`Fatal error: ${err?.message || err}`);
  process.exit(1);
});
