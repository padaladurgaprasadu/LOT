/**
 * Live Server Probe, Optional --autostart Lifecycle Manager & Route Invoker
 * Handles LOT_BASE_URL probing (/api/auth/me), Windows-safe Next.js autostart/taskkill,
 * and automatic fallback to in-process Next.js route handlers via createMockNextRequest.
 */

import * as fs from "fs";
import * as path from "path";
import { ChildProcess, execFileSync, spawn } from "child_process";
import { createMockNextRequest, TestAssertionError } from "./framework";
import { loadContractModule } from "./contractLoader";

export interface RuntimeServerState {
  baseUrl: string;
  serverReachable: boolean;
  autostart: boolean;
  requireLive: boolean;
  startedByRunner: boolean;
  childProcess?: ChildProcess;
}

const REPO_ROOT = path.resolve(__dirname, "../..");

const runtimeState: RuntimeServerState = {
  baseUrl: process.env.LOT_BASE_URL || "http://localhost:3000",
  serverReachable: false,
  autostart: process.env.LOT_E2E_AUTOSTART === "1",
  requireLive: false,
  startedByRunner: false,
};

export function getRuntimeServerState(): Readonly<RuntimeServerState> {
  return runtimeState;
}

export function configureRuntimeServerState(opts: {
  baseUrl?: string;
  autostart?: boolean;
  requireLive?: boolean;
}): void {
  if (opts.baseUrl) runtimeState.baseUrl = opts.baseUrl.replace(/\/+$/, "");
  if (opts.autostart !== undefined) runtimeState.autostart = opts.autostart;
  if (opts.requireLive !== undefined) runtimeState.requireLive = opts.requireLive;
}

export async function probeServer(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/api/auth/me`, {
      method: "GET",
      signal: AbortSignal.timeout(2000),
    });
    return res.status === 200 || res.status === 401;
  } catch {
    return false;
  }
}

export async function ensureServer(): Promise<RuntimeServerState> {
  const reachable = await probeServer(runtimeState.baseUrl);
  if (reachable) {
    runtimeState.serverReachable = true;
    return runtimeState;
  }

  if (!runtimeState.autostart) {
    runtimeState.serverReachable = false;
    return runtimeState;
  }

  const parsedUrl = new URL(runtimeState.baseUrl);
  const port = parsedUrl.port || (parsedUrl.protocol === "https:" ? "443" : "80");
  const hasBuild = fs.existsSync(path.join(REPO_ROOT, ".next", "BUILD_ID"));
  const npmScript = hasBuild ? "start" : "dev";

  let child: ChildProcess;
  if (process.platform === "win32") {
    child = spawn("cmd.exe", ["/c", "npm.cmd", "run", npmScript], {
      cwd: REPO_ROOT,
      stdio: "ignore",
      shell: false,
      detached: false,
      env: { ...process.env, PORT: String(port) },
    });
  } else {
    child = spawn("npm", ["run", npmScript], {
      cwd: REPO_ROOT,
      stdio: "ignore",
      shell: false,
      detached: false,
      env: { ...process.env, PORT: String(port) },
    });
  }

  runtimeState.childProcess = child;
  runtimeState.startedByRunner = true;

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      break;
    }
    const ok = await probeServer(runtimeState.baseUrl);
    if (ok) {
      runtimeState.serverReachable = true;
      return runtimeState;
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  stopAutostartedServer();
  runtimeState.serverReachable = false;
  return runtimeState;
}

export function stopAutostartedServer(): void {
  const child = runtimeState.childProcess;
  if (!child || !child.pid) return;

  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        shell: false,
      });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // Process may already have exited
  } finally {
    runtimeState.childProcess = undefined;
    runtimeState.startedByRunner = false;
  }
}

const ROUTE_MODULE_MAP: Record<string, string> = {
  "/api/agent/lot-code": "app/api/agent/lot-code/route.ts",
  "/api/coding": "app/api/coding/route.ts",
  "/api/chat": "app/api/chat/route.ts",
  "/api/agent": "app/api/agent/route.ts",
  "/api/sandbox/execute": "app/api/sandbox/execute/route.ts",
  "/api/auth/signup": "app/api/auth/signup/route.ts",
  "/api/auth/me": "app/api/auth/me/route.ts",
};

/**
 * Invokes an API route via live HTTP when the server is reachable,
 * or falls back cleanly to invoking the Next.js route handler directly
 * via createMockNextRequest when no server is running.
 */
export async function invokeRouteOrLive(
  routePath: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
    forceInProcess?: boolean;
  } = {}
): Promise<Response> {
  const method = options.method || "POST";

  if (runtimeState.serverReachable && !options.forceInProcess) {
    const reqHeaders = new Headers(options.headers || {});
    if (!reqHeaders.has("content-type") && options.body !== undefined && typeof options.body !== "string") {
      reqHeaders.set("content-type", "application/json");
    }
    const serialized =
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body);

    return fetch(`${runtimeState.baseUrl}${routePath}`, {
      method,
      headers: reqHeaders,
      body: method !== "GET" ? serialized : undefined,
      signal: AbortSignal.timeout(options.timeoutMs ?? 45000),
    });
  }

  if (runtimeState.requireLive && !runtimeState.serverReachable) {
    throw new TestAssertionError(
      `Live server required (--require-live) for ${method} ${routePath}, but server is unreachable at ${runtimeState.baseUrl}`
    );
  }

  const relRoute = ROUTE_MODULE_MAP[routePath];
  if (!relRoute) {
    throw new TestAssertionError(`No route module mapping configured for ${routePath}`);
  }

  const routeMod = await loadContractModule<Record<string, (req: Request) => Promise<Response>>>(
    relRoute,
    [method]
  );

  const req = createMockNextRequest(`${runtimeState.baseUrl}${routePath}`, {
    method,
    headers: options.headers,
    body: options.body,
  });

  return routeMod[method](req);
}
