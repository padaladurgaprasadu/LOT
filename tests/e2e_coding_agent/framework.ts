/**
 * LOT AI Coding Agent E2E Test Framework & Harness
 * Strict, self-contained assertion library, NextRequest mock factory,
 * test registry, and structured JSON report writer.
 */

import * as fs from "fs";
import * as path from "path";

export type TestStatus = "PASSED" | "FAILED" | "PENDING" | "SKIPPED";

export interface TestCase {
  id: string;
  tier: 1 | 2 | 3 | 4;
  feature: string;
  description: string;
  fn: () => Promise<void> | void;
}

export interface TestResult {
  id: string;
  tier: 1 | 2 | 3 | 4;
  feature: string;
  description: string;
  status: TestStatus;
  durationMs: number;
  error?: string;
}

export interface TierSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  skipped: number;
}

export interface ResultsPayload {
  timestamp: string;
  baseUrl: string;
  serverReachable: boolean;
  totalDurationMs: number;
  summary: TierSummary & { passRate: string };
  tierBreakdown: Record<1 | 2 | 3 | 4, TierSummary>;
  results: TestResult[];
}

export class TestAssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TestAssertionError";
  }
}

export class PendingTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PendingTestError";
  }
}

export class SkippedTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkippedTestError";
  }
}

// ---------------------------------------------------------------------------
// Strict Assertion Utilities
// ---------------------------------------------------------------------------

export function assert(condition: unknown, message = "Assertion failed"): asserts condition {
  if (!condition) {
    throw new TestAssertionError(message);
  }
}

export function assertEqual<T>(actual: T, expected: T, message?: string): void {
  const actualStr = safeJson(actual);
  const expectedStr = safeJson(expected);
  if (actual !== expected && actualStr !== expectedStr) {
    throw new TestAssertionError(
      message
        ? `${message}: expected ${expectedStr}, got ${actualStr}`
        : `Expected ${expectedStr}, got ${actualStr}`
    );
  }
}

export function assertNotEqual<T>(actual: T, expected: T, message?: string): void {
  const actualStr = safeJson(actual);
  const expectedStr = safeJson(expected);
  if (actual === expected || actualStr === expectedStr) {
    throw new TestAssertionError(
      message
        ? `${message}: expected value to differ from ${expectedStr}`
        : `Expected value to not equal ${expectedStr}`
    );
  }
}

export function assertTrue(actual: unknown, message = "Expected true"): asserts actual is true {
  if (actual !== true) {
    throw new TestAssertionError(`${message}: expected true, got ${safeJson(actual)}`);
  }
}

export function assertFalse(actual: unknown, message = "Expected false"): asserts actual is false {
  if (actual !== false) {
    throw new TestAssertionError(`${message}: expected false, got ${safeJson(actual)}`);
  }
}

export function assertDefined<T>(
  actual: T | null | undefined,
  message = "Expected defined non-null value"
): asserts actual is T {
  if (actual === null || actual === undefined) {
    throw new TestAssertionError(message);
  }
}

export function assertMatch(actual: string, pattern: RegExp, message?: string): void {
  if (!pattern.test(actual)) {
    throw new TestAssertionError(
      message
        ? `${message}: ${safeJson(actual)} does not match ${pattern}`
        : `${safeJson(actual)} does not match ${pattern}`
    );
  }
}

export function assertIncludes(actual: string | readonly unknown[], search: unknown, message?: string): void {
  if (typeof actual === "string") {
    const needle = String(search);
    if (!actual.includes(needle)) {
      throw new TestAssertionError(
        message
          ? `${message}: string does not include ${safeJson(needle)}`
          : `String does not include ${safeJson(needle)}`
      );
    }
  } else if (Array.isArray(actual)) {
    if (!actual.includes(search)) {
      throw new TestAssertionError(
        message
          ? `${message}: array does not include ${safeJson(search)}`
          : `Array does not include ${safeJson(search)}`
      );
    }
  } else {
    throw new TestAssertionError("assertIncludes requires a string or array");
  }
}

export function assertNotIncludes(actual: string | readonly unknown[], search: unknown, message?: string): void {
  if (typeof actual === "string") {
    const needle = String(search);
    if (actual.includes(needle)) {
      throw new TestAssertionError(
        message
          ? `${message}: string unexpectedly includes ${safeJson(needle)}`
          : `String unexpectedly includes ${safeJson(needle)}`
      );
    }
  } else if (Array.isArray(actual)) {
    if (actual.includes(search)) {
      throw new TestAssertionError(
        message
          ? `${message}: array unexpectedly includes ${safeJson(search)}`
          : `Array unexpectedly includes ${safeJson(search)}`
      );
    }
  } else {
    throw new TestAssertionError("assertNotIncludes requires a string or array");
  }
}

export function assertThrows(
  fn: () => unknown,
  expectedErrorPattern?: RegExp | string,
  message?: string
): void {
  try {
    fn();
  } catch (err: unknown) {
    checkErrorPattern(err, expectedErrorPattern);
    return;
  }
  throw new TestAssertionError(message || "Expected function to throw, but it succeeded");
}

export async function assertThrowsAsync(
  fn: () => Promise<unknown>,
  expectedErrorPattern?: RegExp | string,
  message?: string
): Promise<void> {
  try {
    await fn();
  } catch (err: unknown) {
    checkErrorPattern(err, expectedErrorPattern);
    return;
  }
  throw new TestAssertionError(message || "Expected async function to throw, but it succeeded");
}

function checkErrorPattern(err: unknown, expectedErrorPattern?: RegExp | string): void {
  if (!expectedErrorPattern) return;
  const errMsg = err instanceof Error ? err.message : String(err);
  if (typeof expectedErrorPattern === "string") {
    if (!errMsg.includes(expectedErrorPattern)) {
      throw new TestAssertionError(
        `Expected error containing ${safeJson(expectedErrorPattern)}, got ${safeJson(errMsg)}`
      );
    }
  } else if (!expectedErrorPattern.test(errMsg)) {
    throw new TestAssertionError(
      `Expected error matching ${expectedErrorPattern}, got ${safeJson(errMsg)}`
    );
  }
}

export function markPending(reason: string): never {
  throw new PendingTestError(reason);
}

export function markSkipped(reason: string): never {
  throw new SkippedTestError(reason);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// ---------------------------------------------------------------------------
// Mock NextRequest & Fetch Utilities
// ---------------------------------------------------------------------------

export interface MockRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export type MockNextRequest = Request & {
  nextUrl: URL;
  cookies: {
    get: (name: string) => { name: string; value: string } | undefined;
    has: (name: string) => boolean;
    getAll: () => Array<{ name: string; value: string }>;
  };
};

export function createMockNextRequest(url: string, options: MockRequestOptions = {}): MockNextRequest {
  const method = (options.method || "POST").toUpperCase();
  const headers = new Headers(options.headers || {});
  if (!headers.has("content-type") && options.body !== undefined && typeof options.body !== "string") {
    headers.set("content-type", "application/json");
  }

  const serializedBody =
    options.body === undefined
      ? undefined
      : typeof options.body === "string"
        ? options.body
        : JSON.stringify(options.body);

  const req = new Request(url, {
    method,
    headers,
    body: method !== "GET" && method !== "HEAD" ? serializedBody : undefined,
  }) as MockNextRequest;

  const cookieHeader = headers.get("cookie") || "";
  const cookieMap: Record<string, string> = {};
  for (const pair of cookieHeader.split(";")) {
    const idx = pair.indexOf("=");
    if (idx > 0) {
      cookieMap[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
  }

  Object.defineProperty(req, "nextUrl", {
    value: new URL(url),
    configurable: true,
  });

  Object.defineProperty(req, "cookies", {
    value: {
      get: (name: string) => (cookieMap[name] !== undefined ? { name, value: cookieMap[name] } : undefined),
      has: (name: string) => cookieMap[name] !== undefined,
      getAll: () => Object.entries(cookieMap).map(([name, value]) => ({ name, value })),
    },
    configurable: true,
  });

  return req;
}

export const createMockRequest = createMockNextRequest;

let savedFetch: typeof globalThis.fetch | undefined;

export function setupMockFetch(
  mockFn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): void {
  if (!savedFetch) {
    savedFetch = globalThis.fetch;
  }
  globalThis.fetch = mockFn as typeof globalThis.fetch;
}

export function restoreMockFetch(): void {
  if (savedFetch) {
    globalThis.fetch = savedFetch;
    savedFetch = undefined;
  }
}

// ---------------------------------------------------------------------------
// Test Registry & Results Writer
// ---------------------------------------------------------------------------

export class TestRegistry {
  private static instance: TestRegistry;
  private tests: TestCase[] = [];

  private constructor() {}

  public static getInstance(): TestRegistry {
    if (!TestRegistry.instance) {
      TestRegistry.instance = new TestRegistry();
    }
    return TestRegistry.instance;
  }

  public register(testCase: TestCase): void {
    this.tests.push(testCase);
  }

  public getTests(): TestCase[] {
    return [...this.tests];
  }

  public clear(): void {
    this.tests = [];
  }

  public async runAll(options: {
    filterTier?: number;
    filterFeature?: string;
    bail?: boolean;
    onProgress?: (result: TestResult, index: number, total: number) => void;
  } = {}): Promise<TestResult[]> {
    const featureCodeMatch = /^F0*(\d+)$/i.exec((options.filterFeature || "").trim());
    const featureShortRegex = featureCodeMatch
      ? new RegExp(`\\bF0*${parseInt(featureCodeMatch[1], 10)}\\b`, "i")
      : null;
    const featureIdRegex = featureCodeMatch
      ? new RegExp(`-F${String(parseInt(featureCodeMatch[1], 10)).padStart(2, "0")}-`, "i")
      : null;

    const filtered = this.tests.filter((t) => {
      if (options.filterTier && t.tier !== options.filterTier) return false;
      if (options.filterFeature) {
        if (featureShortRegex && featureIdRegex) {
          if (!featureShortRegex.test(t.feature) && !featureIdRegex.test(t.id)) {
            return false;
          }
        } else {
          const needle = options.filterFeature.toLowerCase();
          if (
            !t.feature.toLowerCase().includes(needle) &&
            !t.id.toLowerCase().includes(needle) &&
            !t.description.toLowerCase().includes(needle)
          ) {
            return false;
          }
        }
      }
      return true;
    });

    const results: TestResult[] = [];
    for (let i = 0; i < filtered.length; i++) {
      const test = filtered[i];
      const start = Date.now();
      let status: TestStatus = "PASSED";
      let error: string | undefined;

      try {
        await test.fn();
      } catch (err: unknown) {
        if (err instanceof SkippedTestError) {
          status = "SKIPPED";
          error = err.message;
        } else if (err instanceof PendingTestError) {
          status = "PENDING";
          error = err.message;
        } else {
          status = "FAILED";
          error = err instanceof Error ? err.message : String(err);
        }
      } finally {
        restoreMockFetch();
      }

      const res: TestResult = {
        id: test.id,
        tier: test.tier,
        feature: test.feature,
        description: test.description,
        status,
        durationMs: Date.now() - start,
        error,
      };
      results.push(res);
      options.onProgress?.(res, i + 1, filtered.length);

      if (options.bail && status === "FAILED") {
        break;
      }
    }

    return results;
  }
}

export function registerTest(testCase: TestCase): void {
  TestRegistry.getInstance().register(testCase);
}

export function writeResultsJson(filePath: string, payload: ResultsPayload): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf-8");
}
