/**
 * Portable Node.js Wrapper for LOT AI Coding Agent 4-Tier E2E Suite
 * Resolves local/cached tsx cleanly without Node v24 DEP0190 warnings.
 *
 * Usage:
 *   node tests/e2e_coding_agent/run_all.js [--tier 1|2|3|4|all] [--json] [--autostart]
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const repoRoot = path.resolve(__dirname, "../..");
const entryTs = path.resolve(__dirname, "run_all.ts");
const forwardArgs = process.argv.slice(2);

function findCachedTsxCli() {
  const localTsx = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
  if (fs.existsSync(localTsx)) return localTsx;

  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const npxCacheDir = path.join(process.env.LOCALAPPDATA, "npm-cache", "_npx");
    if (fs.existsSync(npxCacheDir)) {
      try {
        for (const entry of fs.readdirSync(npxCacheDir)) {
          const candidate = path.join(npxCacheDir, entry, "node_modules", "tsx", "dist", "cli.mjs");
          if (fs.existsSync(candidate)) return candidate;
        }
      } catch {
        // Fallback to npx
      }
    }
  }
  return null;
}

const tsxCli = findCachedTsxCli();
let result;

if (tsxCli) {
  result = spawnSync(process.execPath, [tsxCli, entryTs, ...forwardArgs], {
    cwd: repoRoot,
    stdio: "inherit",
    shell: false,
  });
} else if (process.platform === "win32") {
  result = spawnSync("cmd.exe", ["/c", "npx.cmd", "--yes", "tsx", entryTs, ...forwardArgs], {
    cwd: repoRoot,
    stdio: "inherit",
    shell: false,
  });
} else {
  result = spawnSync("npx", ["--yes", "tsx", entryTs, ...forwardArgs], {
    cwd: repoRoot,
    stdio: "inherit",
    shell: false,
  });
}

process.exit(result.status === null ? 1 : result.status);
