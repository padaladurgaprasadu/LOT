/**
 * LOT AI Coding Agent — 6-Tier Opaque-Box E2E Suite Entrypoint
 *
 * Usage:
 *   npx tsx tests/e2e_coding_agent/run_all.ts [--tier 1|2|3|4|5|6|all] [--json] [--feature F1] [--live-url http://localhost:3000] [--autostart] [--require-live] [--verbose] [--bail]
 */

import * as fs from "fs";
import * as path from "path";
import {
  ResultsPayload,
  TestRegistry,
  TestResult,
  TierSummary,
  writeResultsJson,
} from "./framework";
import {
  configureRuntimeServerState,
  ensureServer,
  stopAutostartedServer,
} from "./serverManager";

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const CYAN = "\x1b[36m";
const GRAY = "\x1b[90m";

export interface CliOptions {
  tier?: number;
  feature?: string;
  json: boolean;
  liveUrl?: string;
  autostart: boolean;
  requireLive: boolean;
  verbose: boolean;
  bail: boolean;
}

function loadEnvLocalNonDestructive(): void {
  const envPath = path.resolve(__dirname, "../../.env.local");
  if (!fs.existsSync(envPath)) return;
  try {
    const content = fs.readFileSync(envPath, "utf-8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      if (key === "NODE_ENV") continue;
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore unreadable .env.local
  }
}

function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    json: false,
    autostart: false,
    requireLive: false,
    verbose: false,
    bail: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--autostart") {
      opts.autostart = true;
    } else if (arg === "--require-live") {
      opts.requireLive = true;
    } else if (arg === "--verbose") {
      opts.verbose = true;
    } else if (arg === "--bail") {
      opts.bail = true;
    } else if (arg.startsWith("--tier=")) {
      const val = arg.slice("--tier=".length).trim().toLowerCase();
      if (val !== "all") {
        const parsed = parseInt(val, 10);
        if (!Number.isNaN(parsed)) opts.tier = parsed;
      }
    } else if (arg === "--tier" && argv[i + 1]) {
      const val = argv[++i].trim().toLowerCase();
      if (val !== "all") {
        const parsed = parseInt(val, 10);
        if (!Number.isNaN(parsed)) opts.tier = parsed;
      }
    } else if (arg.startsWith("--feature=")) {
      opts.feature = arg.slice("--feature=".length).trim();
    } else if (arg === "--feature" && argv[i + 1]) {
      opts.feature = argv[++i].trim();
    } else if (arg.startsWith("--live-url=")) {
      opts.liveUrl = arg.slice("--live-url=".length).trim();
    } else if (arg === "--live-url" && argv[i + 1]) {
      opts.liveUrl = argv[++i].trim();
    }
  }

  return opts;
}

function emptyTierSummary(): TierSummary {
  return { total: 0, passed: 0, failed: 0, pending: 0, skipped: 0 };
}

async function main(): Promise<void> {
  loadEnvLocalNonDestructive();
  const options = parseCliArgs(process.argv.slice(2));

  configureRuntimeServerState({
    baseUrl: options.liveUrl || process.env.LOT_BASE_URL || "http://localhost:3000",
    autostart: options.autostart || process.env.LOT_E2E_AUTOSTART === "1",
    requireLive: options.requireLive,
  });

  const handleSignal = () => {
    stopAutostartedServer();
    process.exit(1);
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  const serverState = await ensureServer();

  if (options.requireLive && !serverState.serverReachable) {
    stopAutostartedServer();
    const errMsg = `Live server required (--require-live) but unreachable at ${serverState.baseUrl}`;
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            timestamp: new Date().toISOString(),
            baseUrl: serverState.baseUrl,
            serverReachable: false,
            error: errMsg,
            totalDurationMs: 0,
            summary: {
              total: 0,
              passed: 0,
              failed: 1,
              pending: 0,
              skipped: 0,
              passRate: "0.0%",
            },
            results: [],
          },
          null,
          2
        )
      );
    } else {
      console.error(`\n${RED}ERROR: ${errMsg}${RESET}\n`);
    }
    process.exitCode = 1;
    return;
  }

  try {
    // Load all 6 tiers dynamically after runtime server state is ready
    await import("./tier1_features.test");
    await import("./tier2_boundaries.test");
    await import("./tier3_interactions.test");
    await import("./tier4_scenarios.test");
    await import("./tier5_closed_loop.test");
    await import("./tier6_full_platform.test");

    const registry = TestRegistry.getInstance();
    const allRegistered = registry.getTests();

    if (!options.json) {
      console.log(`\n${BOLD}${CYAN}========================================================================${RESET}`);
      console.log(`${BOLD}${CYAN}   LOT AI CODING AGENT — 6-TIER OPAQUE-BOX E2E SUITE${RESET}`);
      console.log(`${CYAN}========================================================================${RESET}`);
      console.log(`${GRAY}Registered Tests: ${allRegistered.length} | Base URL: ${serverState.baseUrl} | Live Server: ${serverState.serverReachable ? "ONLINE" : "OFFLINE"}${RESET}`);
      if (options.tier) console.log(`${GRAY}Filter Tier: ${options.tier}${RESET}`);
      if (options.feature) console.log(`${GRAY}Filter Feature: ${options.feature}${RESET}`);
      console.log("");
    }

    const startTime = Date.now();
    const results = await registry.runAll({
      filterTier: options.tier,
      filterFeature: options.feature,
      bail: options.bail,
      onProgress: (res: TestResult, idx: number, total: number) => {
        if (options.json) return;

        let statusTag = "";
        if (res.status === "PASSED") statusTag = `${GREEN}PASS${RESET}`;
        else if (res.status === "SKIPPED") statusTag = `${YELLOW}SKIP${RESET}`;
        else if (res.status === "PENDING") statusTag = `${YELLOW}PEND${RESET}`;
        else statusTag = `${RED}FAIL${RESET}`;

        const idCol = res.id.padEnd(11, " ");
        console.log(
          `  [${String(idx).padStart(3, " ")}/${total}] ${statusTag} [T${res.tier}] ${BOLD}${idCol}${RESET} ${res.description.slice(0, 64)} ${GRAY}(${res.durationMs}ms)${RESET}`
        );
        if ((res.status === "FAILED" || (options.verbose && res.error)) && res.error) {
          console.log(`           ${res.status === "FAILED" ? RED : YELLOW}${res.error}${RESET}`);
        }
      },
    });

    const totalDurationMs = Date.now() - startTime;
    const passed = results.filter((r) => r.status === "PASSED").length;
    const failed = results.filter((r) => r.status === "FAILED").length;
    const pending = results.filter((r) => r.status === "PENDING").length;
    const skipped = results.filter((r) => r.status === "SKIPPED").length;

    const tierBreakdown: Record<1 | 2 | 3 | 4 | 5 | 6, TierSummary> = {
      1: emptyTierSummary(),
      2: emptyTierSummary(),
      3: emptyTierSummary(),
      4: emptyTierSummary(),
      5: emptyTierSummary(),
      6: emptyTierSummary(),
    };

    for (const r of results) {
      const bucket = (tierBreakdown as Record<number, TierSummary>)[r.tier];
      if (!bucket) continue;
      bucket.total++;
      if (r.status === "PASSED") bucket.passed++;
      else if (r.status === "FAILED") bucket.failed++;
      else if (r.status === "PENDING") bucket.pending++;
      else if (r.status === "SKIPPED") bucket.skipped++;
    }

    const executableCount = Math.max(1, results.length - pending - skipped);
    const payload: ResultsPayload = {
      timestamp: new Date().toISOString(),
      baseUrl: serverState.baseUrl,
      serverReachable: serverState.serverReachable,
      totalDurationMs,
      summary: {
        total: results.length,
        passed,
        failed,
        pending,
        skipped,
        passRate: `${((passed / executableCount) * 100).toFixed(1)}%`,
      },
      tierBreakdown: tierBreakdown as ResultsPayload["tierBreakdown"],
      results,
    };

    const resultsJsonPath = path.resolve(__dirname, "results.json");
    writeResultsJson(resultsJsonPath, payload);

    const exitFailure = failed > 0 || (options.requireLive && (skipped > 0 || !serverState.serverReachable));

    if (options.json) {
      console.log(JSON.stringify(payload, null, 2));
      process.exitCode = exitFailure ? 1 : 0;
      return;
    }

    console.log(`\n${CYAN}------------------------------------------------------------------------${RESET}`);
    console.log(`${BOLD}  SUMMARY${RESET}: ${passed} passed | ${failed} failed | ${skipped} skipped | ${pending} pending | ${results.length} total (${(totalDurationMs / 1000).toFixed(2)}s)`);
    for (const t of [1, 2, 3, 4, 5, 6] as const) {
      const s = tierBreakdown[t];
      console.log(
        `    Tier ${t}: ${String(s.total).padStart(3, " ")} total | ${GREEN}${s.passed} passed${RESET} | ${RED}${s.failed} failed${RESET} | ${YELLOW}${s.skipped} skipped${RESET}`
      );
    }
    console.log(`${GRAY}  Report: ${resultsJsonPath}${RESET}`);
    console.log(`${CYAN}------------------------------------------------------------------------${RESET}\n`);

    process.exitCode = exitFailure ? 1 : 0;
  } finally {
    stopAutostartedServer();
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
  }
}

main().catch((err) => {
  stopAutostartedServer();
  console.error("Fatal E2E runner error:", err);
  process.exit(1);
});
