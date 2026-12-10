/**
 * LOT Cloud MicroVM & E2B Sandbox Execution Engine
 *
 * Uses standard fetch (or an injected E2bTransport for deterministic integration tests)
 * against the E2B control-plane (`api.e2b.dev`, `X-API-Key`) and envd data-plane
 * (`X-Access-Token`). Never imports the uninstalled `e2b` npm package directly so
 * Next.js production webpack bundling succeeds cleanly.
 */

import vm from "node:vm";

export interface SandboxExecutionRequest {
  code: string;
  language: "python" | "javascript" | "typescript" | "bash" | "verilog";
  timeoutMs?: number;
  envVars?: Record<string, string>;
}

export interface SandboxExecutionResult {
  success: boolean;
  stdout: string;
  stderr: string;
  results?: Array<{
    type: "text" | "image" | "html" | "json";
    data: string;
  }>;
  executionTimeMs: number;
  mode: "e2b_microvm" | "sovereign_sandbox";
  error?: string;
}

export interface E2bTransportRequest {
  method: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface E2bTransportResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<any>;
}

export interface E2bTransport {
  request(url: string, init: E2bTransportRequest): Promise<E2bTransportResponse>;
}

export interface E2bSandboxConfig {
  apiKey?: string;
  baseUrl?: string;
  template?: string;
  timeoutSeconds?: number;
  sandboxId?: string;
  envdAccessToken?: string;
  domain?: string;
  transport?: E2bTransport;
  requestTimeoutMs?: number;
}

export interface E2bSandboxInfo {
  sandboxId: string;
  template: string;
  domain: string;
  envdAccessToken?: string;
  createdAt: number;
}

export interface E2bCommandOptions {
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: Record<string, string>;
}

export interface E2bCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface E2bSearchHit {
  path: string;
  line: number;
  text: string;
  matchType?: "exact" | "regex";
}

const DEFAULT_E2B_BASE_URL = "https://api.e2b.dev";
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

function createFetchTransport(): E2bTransport {
  return {
    async request(url: string, init: E2bTransportRequest): Promise<E2bTransportResponse> {
      const res = await fetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        signal: init.signal,
      });
      return {
        ok: res.ok,
        status: res.status,
        text: () => res.text(),
        json: () => res.json(),
      };
    },
  };
}

function truncateUtf8(input: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(input || "", "utf8");
  if (buf.length <= maxBytes) {
    return { text: input || "", truncated: false };
  }
  return {
    text: buf.subarray(0, maxBytes).toString("utf8"),
    truncated: true,
  };
}

function shellEscape(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export class E2bSandboxClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly template: string;
  private readonly timeoutSeconds: number;
  private readonly requestTimeoutMs: number;
  private readonly transport: E2bTransport;

  private info: E2bSandboxInfo | null = null;
  private initialized = false;
  private destroyed = false;

  constructor(config: E2bSandboxConfig = {}) {
    const resolvedKey = (config.apiKey ?? process.env.E2B_API_KEY ?? "").trim();
    if (!resolvedKey && !config.transport) {
      throw new Error(
        "E2B_API_KEY is not configured. Set E2B_API_KEY for live Cloud Mode or inject an E2bTransport for testing."
      );
    }

    this.apiKey = resolvedKey;
    this.baseUrl = (config.baseUrl || DEFAULT_E2B_BASE_URL).replace(/\/+$/, "");
    this.template = config.template || "base";
    this.timeoutSeconds = config.timeoutSeconds ?? 300;
    this.requestTimeoutMs = config.requestTimeoutMs ?? 15000;
    this.transport = config.transport ?? createFetchTransport();

    if (config.sandboxId) {
      this.info = {
        sandboxId: config.sandboxId,
        template: this.template,
        domain: config.domain || "e2b.app",
        envdAccessToken: config.envdAccessToken,
        createdAt: Date.now(),
      };
      this.initialized = true;
    }
  }

  public get sandboxId(): string | null {
    return this.info?.sandboxId ?? null;
  }

  public get isInitialized(): boolean {
    return this.initialized;
  }

  public get isDestroyed(): boolean {
    return this.destroyed;
  }

  public getSandboxInfo(): E2bSandboxInfo | null {
    return this.info ? { ...this.info } : null;
  }

  private assertActive(): E2bSandboxInfo {
    if (this.destroyed) {
      throw new Error(`E2B sandbox "${this.info?.sandboxId || "unknown"}" has been destroyed.`);
    }
    if (!this.initialized || !this.info) {
      throw new Error("E2B sandbox has not been initialized. Call init() first.");
    }
    return this.info;
  }

  private controlHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers["X-API-Key"] = this.apiKey;
    }
    return headers;
  }

  private dataHeaders(info: E2bSandboxInfo, contentType?: string): Record<string, string> {
    const headers: Record<string, string> = {};
    if (contentType) {
      headers["Content-Type"] = contentType;
    }
    if (this.apiKey) {
      headers["X-API-Key"] = this.apiKey;
    }
    if (info.envdAccessToken) {
      headers["X-Access-Token"] = info.envdAccessToken;
    }
    return headers;
  }

  private getFilesBaseUrl(info: E2bSandboxInfo): string {
    if (info.envdAccessToken) {
      return `https://49983-${info.sandboxId}.${info.domain}`;
    }
    return `${this.baseUrl}/sandboxes/${encodeURIComponent(info.sandboxId)}`;
  }

  public async init(): Promise<E2bSandboxInfo> {
    if (this.destroyed) {
      throw new Error("Cannot initialize a destroyed E2B sandbox.");
    }
    if (this.initialized && this.info) {
      return { ...this.info };
    }

    const res = await this.transport.request(`${this.baseUrl}/sandboxes`, {
      method: "POST",
      headers: this.controlHeaders(),
      body: JSON.stringify({
        templateID: this.template,
        template: this.template,
        timeout: this.timeoutSeconds,
      }),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`E2B sandbox creation failed (HTTP ${res.status}): ${errBody.slice(0, 300)}`);
    }

    const data = await res.json();
    const sandboxId = data?.sandboxId || data?.sandboxID;
    if (!sandboxId || typeof sandboxId !== "string") {
      throw new Error("E2B sandbox creation response missing sandboxId.");
    }

    this.info = {
      sandboxId,
      template: data?.templateID || data?.template || this.template,
      domain: data?.domain || "e2b.app",
      envdAccessToken: data?.envdAccessToken,
      createdAt: Date.now(),
    };
    this.initialized = true;
    return { ...this.info };
  }

  private async ensureInitialized(): Promise<E2bSandboxInfo> {
    if (this.destroyed) {
      throw new Error(`E2B sandbox "${this.info?.sandboxId || "unknown"}" has been destroyed.`);
    }
    if (!this.initialized || !this.info) {
      return this.init();
    }
    return this.info;
  }

  public async readFile(filePath: string): Promise<string | null> {
    const info = await this.ensureInitialized();
    const base = this.getFilesBaseUrl(info);
    const res = await this.transport.request(`${base}/files?path=${encodeURIComponent(filePath)}`, {
      method: "GET",
      headers: this.dataHeaders(info),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`E2B readFile(${filePath}) failed (HTTP ${res.status}): ${errBody.slice(0, 300)}`);
    }

    return res.text();
  }

  public async writeFile(filePath: string, content: string): Promise<void> {
    const info = await this.ensureInitialized();
    const base = this.getFilesBaseUrl(info);
    const res = await this.transport.request(`${base}/files?path=${encodeURIComponent(filePath)}`, {
      method: "POST",
      headers: this.dataHeaders(info, "text/plain; charset=utf-8"),
      body: content,
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`E2B writeFile(${filePath}) failed (HTTP ${res.status}): ${errBody.slice(0, 300)}`);
    }
  }

  public async deleteFile(filePath: string): Promise<void> {
    const info = await this.ensureInitialized();
    const base = this.getFilesBaseUrl(info);
    const res = await this.transport.request(`${base}/files?path=${encodeURIComponent(filePath)}`, {
      method: "DELETE",
      headers: this.dataHeaders(info),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (res.status === 404) {
      return;
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`E2B deleteFile(${filePath}) failed (HTTP ${res.status}): ${errBody.slice(0, 300)}`);
    }
  }

  public async fileExists(filePath: string): Promise<boolean> {
    const content = await this.readFile(filePath);
    return content !== null;
  }

  public async listFiles(dir = "/"): Promise<string[]> {
    const info = await this.ensureInitialized();
    const base = this.getFilesBaseUrl(info);
    const res = await this.transport.request(`${base}/files/list?path=${encodeURIComponent(dir)}`, {
      method: "GET",
      headers: this.dataHeaders(info),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        return data.map((item) => (typeof item === "string" ? item : String(item?.path || item?.name || ""))).filter(Boolean);
      }
      if (Array.isArray(data?.files)) {
        return data.files.map((item: any) => (typeof item === "string" ? item : String(item?.path || item?.name || ""))).filter(Boolean);
      }
    }

    if (res.status === 404 || res.status === 405) {
      const cmdRes = await this.execCommand(
        `find ${shellEscape(dir)} -maxdepth 8 -type f -not -path '*/.git/*' -not -path '*/node_modules/*'`,
        { timeoutMs: this.requestTimeoutMs }
      );
      if (cmdRes.exitCode !== 0) {
        return [];
      }
      return cmdRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    }

    const errBody = await res.text().catch(() => "");
    throw new Error(`E2B listFiles(${dir}) failed (HTTP ${res.status}): ${errBody.slice(0, 300)}`);
  }

  public async searchFiles(
    query: string,
    opts: { path?: string; maxResults?: number; isRegex?: boolean; caseSensitive?: boolean } = {}
  ): Promise<E2bSearchHit[]> {
    await this.ensureInitialized();
    const searchRoot = opts.path || ".";
    const maxResults = opts.maxResults ?? 200;
    const flags = [
      "-rnH",
      opts.isRegex ? "-E" : "-F",
      opts.caseSensitive ? "" : "-i",
      "--exclude-dir=.git",
      "--exclude-dir=node_modules",
    ]
      .filter(Boolean)
      .join(" ");

    const cmd = `grep ${flags} -- ${shellEscape(query)} ${shellEscape(searchRoot)} | head -n ${Math.max(1, maxResults)}`;
    const res = await this.execCommand(cmd, { timeoutMs: this.requestTimeoutMs });

    if (res.exitCode !== 0 && !res.stdout.trim()) {
      return [];
    }

    const hits: E2bSearchHit[] = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      if (!rawLine) continue;
      const firstColon = rawLine.indexOf(":");
      if (firstColon <= 0) continue;
      const secondColon = rawLine.indexOf(":", firstColon + 1);
      if (secondColon <= firstColon) continue;
      const hitPath = rawLine.slice(0, firstColon);
      const lineNum = parseInt(rawLine.slice(firstColon + 1, secondColon), 10);
      const text = rawLine.slice(secondColon + 1);
      if (!Number.isFinite(lineNum)) continue;
      hits.push({
        path: hitPath,
        line: lineNum,
        text: text.trim(),
        matchType: opts.isRegex ? "regex" : "exact",
      });
      if (hits.length >= maxResults) break;
    }

    return hits;
  }

  public async execCommand(command: string, opts: E2bCommandOptions = {}): Promise<E2bCommandResult> {
    const info = await this.ensureInitialized();
    const timeoutMs = opts.timeoutMs ?? this.requestTimeoutMs;
    const maxOutputBytes = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

    const headers = this.controlHeaders();
    if (info.envdAccessToken) {
      headers["X-Access-Token"] = info.envdAccessToken;
    }

    const res = await this.transport.request(
      `${this.baseUrl}/sandboxes/${encodeURIComponent(info.sandboxId)}/commands`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          cmd: command,
          cwd: opts.cwd,
          envVars: opts.env,
          timeout: Math.ceil(timeoutMs / 1000),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`E2B execCommand failed (HTTP ${res.status}): ${errBody.slice(0, 300)}`);
    }

    const data = await res.json();
    const rawStdout = typeof data?.stdout === "string" ? data.stdout : "";
    const rawStderr = typeof data?.stderr === "string" ? data.stderr : "";
    const exitCode =
      typeof data?.exitCode === "number"
        ? data.exitCode
        : typeof data?.exit_code === "number"
          ? data.exit_code
          : 0;

    const outBounded = truncateUtf8(rawStdout, maxOutputBytes);
    const errBounded = truncateUtf8(rawStderr, maxOutputBytes);

    return {
      exitCode,
      stdout: outBounded.text,
      stderr: errBounded.text,
      truncated: Boolean(data?.truncated) || outBounded.truncated || errBounded.truncated,
    };
  }

  public async destroy(): Promise<void> {
    if (this.destroyed) {
      return;
    }
    if (!this.initialized || !this.info) {
      this.destroyed = true;
      return;
    }

    const info = this.assertActive();
    try {
      const res = await this.transport.request(
        `${this.baseUrl}/sandboxes/${encodeURIComponent(info.sandboxId)}`,
        {
          method: "DELETE",
          headers: this.controlHeaders(),
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        }
      );
      if (!res.ok && res.status !== 404) {
        const errBody = await res.text().catch(() => "");
        throw new Error(`E2B sandbox destroy failed (HTTP ${res.status}): ${errBody.slice(0, 300)}`);
      }
    } finally {
      this.destroyed = true;
    }
  }
}

export async function createE2bSandbox(config: E2bSandboxConfig = {}): Promise<E2bSandboxClient> {
  const client = new E2bSandboxClient(config);
  await client.init();
  return client;
}

/**
 * Legacy single-shot sandbox execution helper preserved for `app/api/sandbox/execute/route.ts`.
 */
export async function executeInSandbox(
  req: SandboxExecutionRequest
): Promise<SandboxExecutionResult> {
  const startTime = Date.now();
  const timeoutMs = req.timeoutMs || 15000;
  const e2bApiKey = process.env.E2B_API_KEY;

  if (e2bApiKey) {
    let client: E2bSandboxClient | null = null;
    try {
      client = await createE2bSandbox({
        apiKey: e2bApiKey,
        template: req.language === "python" ? "code-interpreter-v1" : "base",
        timeoutSeconds: Math.max(30, Math.ceil(timeoutMs / 1000)),
        requestTimeoutMs: timeoutMs,
      });

      const cmd =
        req.language === "python"
          ? `python3 -c ${JSON.stringify(req.code)}`
          : req.language === "javascript" || req.language === "typescript"
            ? `node -e ${JSON.stringify(req.code)}`
            : req.code;

      const execData = await client.execCommand(cmd, {
        timeoutMs,
        env: req.envVars,
      });

      return {
        success: execData.exitCode === 0,
        stdout: execData.stdout,
        stderr: execData.stderr,
        executionTimeMs: Date.now() - startTime,
        mode: "e2b_microvm",
      };
    } catch (err: any) {
      if (req.language !== "javascript") {
        return {
          success: false,
          stdout: "",
          stderr: err?.message || `E2B microVM execution failed for ${req.language}.`,
          executionTimeMs: Date.now() - startTime,
          mode: "e2b_microvm",
          error: err?.message || "E2B microVM execution failed.",
        };
      }
      console.warn("E2B MicroVM execution failed, falling back to isolated Node vm:", err?.message);
    } finally {
      if (client) {
        await client.destroy().catch(() => {});
      }
    }
  }

  // Isolated Node vm.createContext fallback for pure JavaScript when E2B_API_KEY is absent
  try {
    if (req.language === "javascript") {
      const logs: string[] = [];
      const formatArg = (a: unknown) => {
        if (typeof a === "string") return a;
        try {
          return typeof a === "object" ? JSON.stringify(a, null, 2) : String(a);
        } catch {
          return String(a);
        }
      };

      const sandboxConsole = Object.freeze({
        log: (...args: unknown[]) => {
          logs.push(args.map(formatArg).join(" "));
        },
        info: (...args: unknown[]) => {
          logs.push(args.map(formatArg).join(" "));
        },
        error: (...args: unknown[]) => {
          logs.push("[ERROR] " + args.map(formatArg).join(" "));
        },
        warn: (...args: unknown[]) => {
          logs.push("[WARN] " + args.map(formatArg).join(" "));
        },
      });

      // Null-prototype sandbox context with codeGeneration disabled blocks process/require/eval escapes
      const sandboxScope = Object.create(null);
      sandboxScope.console = sandboxConsole;
      sandboxScope.JSON = JSON;
      sandboxScope.Math = Math;
      sandboxScope.Date = Date;
      sandboxScope.Array = Array;
      sandboxScope.Object = Object;
      sandboxScope.String = String;
      sandboxScope.Number = Number;
      sandboxScope.Boolean = Boolean;
      sandboxScope.RegExp = RegExp;
      sandboxScope.Map = Map;
      sandboxScope.Set = Set;
      sandboxScope.Error = Error;
      sandboxScope.TypeError = TypeError;
      sandboxScope.RangeError = RangeError;
      sandboxScope.URL = URL;
      sandboxScope.URLSearchParams = URLSearchParams;
      sandboxScope.TextEncoder = TextEncoder;
      sandboxScope.TextDecoder = TextDecoder;

      const context = vm.createContext(sandboxScope, {
        name: "lot-sovereign-vm",
        codeGeneration: { strings: false, wasm: false },
      });

      const boundedTimeoutMs = Math.min(Math.max(timeoutMs, 100), 5000);
      const script = new vm.Script(`"use strict";\n${req.code}`, {
        filename: "sandbox-user-script.js",
      });
      const evalResult = script.runInContext(context, {
        timeout: boundedTimeoutMs,
        displayErrors: true,
      });

      let stdout = logs.join("\n");
      if (evalResult !== undefined && !logs.includes(String(evalResult))) {
        stdout += (stdout ? "\n" : "") + `=> ${formatArg(evalResult)}`;
      }

      return {
        success: true,
        stdout: stdout.trim(),
        stderr: "",
        executionTimeMs: Date.now() - startTime,
        mode: "sovereign_sandbox",
      };
    }

    const reason =
      req.language === "typescript"
        ? "TypeScript execution requires E2B_API_KEY (remote microVM) or client-side transpilation; raw TypeScript cannot run directly in the isolated local JS VM."
        : `E2B_API_KEY is not configured; remote ${req.language} microVM execution is unavailable locally.`;

    return {
      success: false,
      stdout: "",
      stderr: reason,
      executionTimeMs: Date.now() - startTime,
      mode: "sovereign_sandbox",
      error: reason,
    };
  } catch (err: any) {
    return {
      success: false,
      stdout: "",
      stderr: err?.message || "Isolated sandbox execution exception",
      executionTimeMs: Date.now() - startTime,
      mode: "sovereign_sandbox",
      error: err?.message || "Isolated sandbox execution exception",
    };
  }
}
