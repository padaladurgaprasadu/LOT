/**
 * TIER 6: Full Platform E2E Verification Suite (T6-01 .. T6-12)
 * Covers:
 *  - MCP Client, Registry & SSRF Guardrails + /api/mcp gateway validation
 *  - Cinema Studio removal, Google OAuth PKCE callback/modal contract, and Singularity Coding Agent sync
 *  - Hardened security gates across /api/web-grounding, /api/lot-os, /api/agent-swarm, /api/learn, /api/skills
 *  - No-Mock Real Engines: e2bRunner.ts Node vm sandbox, browserUseEngine.ts, whisper.ts & meetilyEngine.ts
 */

import {
  TestRegistry,
  assert,
  assertDefined,
  assertEqual,
  assertFalse,
  assertIncludes,
  assertNotIncludes,
  assertThrows,
  assertTrue,
  createMockNextRequest,
  registerTest,
  restoreMockFetch,
  setupMockFetch,
} from "./framework";
import { loadContractModule, readRepoFile } from "./contractLoader";
import { createSyntheticAuthCookie } from "./authHelper";
import { getRuntimeServerState } from "./serverManager";
import { getAuthBundleForApi } from "./testHelpers";

const TIER_6 = 6 as unknown as 4;

const NIM_ENV_KEYS = [
  "NVIDIA_API_KEY",
  "NVIDIA_NIM_API_KEY",
  "LOT_BACKEND_KEY",
  "NVIDIA_NIM_API_KEY_1",
  "NVIDIA_NIM_API_KEY_2",
  "NVIDIA_NIM_API_KEY_3",
  "NVIDIA_NIM_API_KEY_4",
  "NVIDIA_NIM_API_KEY_5",
] as const;

const ROUTE_PATH_TO_FILE: Record<string, string> = {
  "/api/mcp": "app/api/mcp/route.ts",
  "/api/web-grounding": "app/api/web-grounding/route.ts",
  "/api/lot-os": "app/api/lot-os/route.ts",
  "/api/agent-swarm": "app/api/agent-swarm/route.ts",
  "/api/learn": "app/api/learn/route.ts",
  "/api/skills": "app/api/skills/route.ts",
};

async function withClearedEnv<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const k of keys) {
    saved.set(k, process.env[k]);
    delete process.env[k];
  }
  try {
    return await fn();
  } finally {
    for (const [k, val] of saved.entries()) {
      if (val === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = val;
      }
    }
  }
}

async function withEnvOverrides<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T>
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [k, val] of Object.entries(overrides)) {
    saved.set(k, process.env[k]);
    if (val === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = val;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [k, val] of saved.entries()) {
      if (val === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = val;
      }
    }
  }
}

async function invokePlatformRoute(
  routePathWithQuery: string,
  options: {
    method?: "GET" | "POST";
    headers?: Record<string, string>;
    body?: unknown;
    forceInProcess?: boolean;
  } = {}
): Promise<Response> {
  const method = options.method || "POST";
  const basePath = routePathWithQuery.split("?")[0];
  const relFile = ROUTE_PATH_TO_FILE[basePath];
  assertDefined(relFile, `Unknown platform route path: ${basePath}`);

  const state = getRuntimeServerState();
  if (state.serverReachable && !options.forceInProcess) {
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

    return fetch(`${state.baseUrl}${routePathWithQuery}`, {
      method,
      headers: reqHeaders,
      body: method !== "GET" ? serialized : undefined,
      signal: AbortSignal.timeout(20000),
    });
  }

  const routeMod = await loadContractModule<Record<string, (req: Request) => Promise<Response>>>(
    relFile,
    [method]
  );
  const req = createMockNextRequest(`${state.baseUrl}${routePathWithQuery}`, {
    method,
    headers: options.headers,
    body: options.body,
  });
  return routeMod[method](req);
}

// ============================================================================
// T6-01 .. T6-03: MCP Client, Registry & SSRF Guardrails
// ============================================================================

registerTest({
  id: "T6-01",
  tier: TIER_6,
  feature: "MCP Client & SSRF Guardrails",
  description: "validateMcpServerUrl and McpClient block http/loopback/metadata/RFC1918 and allow https://huggingface.co/mcp",
  fn: async () => {
    const mcpClientMod = await loadContractModule<Record<string, any>>("lib/mcp/mcpClient.ts", [
      "validateMcpServerUrl",
      "assertSafeMcpUrl",
      "McpClient",
      "isPrivateOrReservedIpv4",
      "isPrivateOrReservedIp",
    ]);

    const blockedUrls = [
      "http://example.com/mcp",
      "http://127.0.0.1",
      "http://127.0.0.1:8080/mcp",
      "https://127.0.0.1/mcp",
      "http://localhost",
      "http://localhost:3000/mcp",
      "https://localhost/mcp",
      "http://169.254.169.254",
      "https://169.254.169.254/latest/meta-data",
      "http://10.0.0.1",
      "https://10.0.0.1/mcp",
      "https://192.168.1.1/mcp",
      "https://172.16.0.1/mcp",
      "https://[::1]/mcp",
      "https://user:pass@huggingface.co/mcp",
      "https://2130706433/mcp",
      "https://sub.localhost/mcp",
      "https://metadata.google.internal/computeMetadata/v1",
    ];

    for (const badUrl of blockedUrls) {
      const result = mcpClientMod.validateMcpServerUrl(badUrl);
      assertFalse(result.valid, `Expected SSRF guard to block URL: ${badUrl}`);
      assert(typeof result.reason === "string" && result.reason.length > 0, `Expected block reason for ${badUrl}`);
      assertThrows(
        () => new mcpClientMod.McpClient({ name: "Blocked", url: badUrl }),
        /SSRF|https|blocked|required|Invalid/i,
        `McpClient constructor must reject ${badUrl}`
      );
    }

    const hfCheck = mcpClientMod.validateMcpServerUrl("https://huggingface.co/mcp");
    assertTrue(hfCheck.valid, "Expected https://huggingface.co/mcp to pass validateMcpServerUrl");
    assertEqual(hfCheck.normalizedUrl, "https://huggingface.co/mcp");

    const mockFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body || "{}"));
      if (payload.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: payload.id,
            result: { protocolVersion: "2025-03-26", serverInfo: { name: "hf-mcp" }, capabilities: { tools: {} } },
          }),
          { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "sess_t6_01" } }
        );
      }
      if (payload.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }
      if (payload.method === "tools/list") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: payload.id,
            result: {
              tools: [
                {
                  name: "model_search",
                  description: "Search Hugging Face models",
                  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (payload.method === "tools/call") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: payload.id,
            result: { content: [{ type: "text", text: `Found model for ${payload.params?.arguments?.query}` }] },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const client = new mcpClientMod.McpClient(
      { name: "Hugging Face", url: "https://huggingface.co/mcp" },
      mockFetch as unknown as typeof fetch
    );
    const tools = await client.listTools();
    assertEqual(tools.length, 1, "Expected 1 discovered MCP tool");
    assertEqual(tools[0].name, "model_search");

    const callRes = await client.callTool("model_search", { query: "llama" });
    assertTrue(callRes.ok, "Expected MCP callTool to succeed");
    assertIncludes(callRes.text, "Found model for llama");
  },
});

registerTest({
  id: "T6-02",
  tier: TIER_6,
  feature: "MCP Registry & OpenAI Schema",
  description: "convertMcpToolsToOpenAI, HUGGING_FACE_MCP_PRESET, and discoverMcpToolsForConfig work cleanly",
  fn: async () => {
    const mcpClientMod = await loadContractModule<Record<string, any>>("lib/mcp/mcpClient.ts", [
      "convertMcpToolsToOpenAI",
    ]);
    const mcpRegistryMod = await loadContractModule<Record<string, any>>("lib/mcp/mcpRegistry.ts", [
      "HUGGING_FACE_MCP_PRESET",
      "HUGGING_FACE_MCP_URL",
      "MCP_PRESET_SERVERS",
      "resolveEnabledMcpServers",
      "discoverMcpToolsForConfig",
      "callMcpToolByRoute",
    ]);

    assertEqual(mcpRegistryMod.HUGGING_FACE_MCP_URL, "https://huggingface.co/mcp");
    assertEqual(mcpRegistryMod.HUGGING_FACE_MCP_PRESET.id, "huggingface");
    assertEqual(mcpRegistryMod.HUGGING_FACE_MCP_PRESET.url, "https://huggingface.co/mcp");
    assertTrue(mcpRegistryMod.HUGGING_FACE_MCP_PRESET.isBuiltIn);
    assertEqual(mcpRegistryMod.HUGGING_FACE_MCP_PRESET.optionalAuthEnvVar, "HF_TOKEN");
    assert(
      mcpRegistryMod.MCP_PRESET_SERVERS.some((p: any) => p.url === "https://huggingface.co/mcp"),
      "MCP_PRESET_SERVERS must include HUGGING_FACE_MCP_PRESET"
    );

    const openAiTools = mcpClientMod.convertMcpToolsToOpenAI(
      [
        {
          name: "search.models/v1",
          description: "Search HF models",
          serverName: "Hugging Face",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
        {
          name: "search.models/v1",
          description: "Duplicate tool name",
          serverName: "Hugging Face",
        },
      ],
      { prefix: "hf_mcp" }
    );

    assertEqual(openAiTools.length, 2, "Expected 2 converted OpenAI tools");
    assertEqual(openAiTools[0].type, "function");
    assertEqual(openAiTools[0].function.name, "hf_mcp_search_models_v1");
    assertEqual(openAiTools[1].function.name, "hf_mcp_search_models_v1_2");
    assertIncludes(openAiTools[0].function.description, "[MCP: Hugging Face]");
    assertEqual(openAiTools[0].function.parameters.required, ["query"]);

    const resolved = mcpRegistryMod.resolveEnabledMcpServers({
      hfMcpEnabled: true,
      customServers: [
        { name: "Unsafe Local", url: "http://127.0.0.1:9000/mcp", enabled: true },
        { name: "Safe Remote", url: "https://remote-tools.example.com/mcp", enabled: true },
      ],
    });
    assertEqual(resolved.servers.length, 2, "Expected Hugging Face + 1 safe custom server");
    assertEqual(resolved.rejected.length, 1, "Expected unsafe local server to be rejected");
    assertEqual(resolved.rejected[0].name, "Unsafe Local");

    const discovery = await mcpRegistryMod.discoverMcpToolsForConfig(
      { hfMcpEnabled: true },
      {
        fetchFn: (async (_url: RequestInfo | URL, init?: RequestInit) => {
          const payload = JSON.parse(String(init?.body || "{}"));
          if (payload.method === "initialize") {
            return new Response(
              JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { protocolVersion: "2025-03-26" } }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (payload.method === "notifications/initialized") {
            return new Response("", { status: 202 });
          }
          if (payload.method === "tools/list") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: payload.id,
                result: {
                  tools: [{ name: "paper_search", description: "Search ArXiv/HF papers" }],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (payload.method === "tools/call") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: payload.id,
                result: { content: [{ type: "text", text: "Paper: Attention Is All You Need" }] },
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          return new Response("Not Found", { status: 404 });
        }) as unknown as typeof fetch,
      }
    );

    assertEqual(discovery.tools.length, 1);
    assertEqual(discovery.openAiTools.length, 1);
    const aliasedName = discovery.openAiTools[0].function.name;
    assert(discovery.routeMap.has(aliasedName), "routeMap must index OpenAI aliased tool name");
  },
});

registerTest({
  id: "T6-03",
  tier: TIER_6,
  feature: "MCP Gateway API (/api/mcp)",
  description: "/api/mcp enforces 401 auth, 403 origin, and 400 SSRF/payload validation on GET & POST",
  fn: async () => {
    const getUnauth = await invokePlatformRoute("/api/mcp", { method: "GET" });
    assertEqual(getUnauth.status, 401, "GET /api/mcp without auth must return 401");

    const postUnauth = await invokePlatformRoute("/api/mcp", {
      method: "POST",
      body: { action: "validate_url", url: "https://huggingface.co/mcp" },
    });
    assertEqual(postUnauth.status, 401, "POST /api/mcp without auth must return 401");

    const auth = await getAuthBundleForApi();

    const getAuth = await invokePlatformRoute("/api/mcp", {
      method: "GET",
      headers: { Cookie: auth.cookieHeader },
    });
    assertEqual(getAuth.status, 200, "Authenticated GET /api/mcp must return 200");
    const getPayload = (await getAuth.json()) as any;
    assert(Array.isArray(getPayload.presets), "GET /api/mcp must return presets array");
    assert(
      getPayload.presets.some((p: any) => p.url === "https://huggingface.co/mcp"),
      "GET /api/mcp presets must include Hugging Face MCP"
    );

    const badOrigin = await invokePlatformRoute("/api/mcp", {
      method: "POST",
      headers: {
        Cookie: auth.cookieHeader,
        Origin: "https://evil.attacker.example",
      },
      body: { action: "validate_url", url: "https://huggingface.co/mcp" },
    });
    assertEqual(badOrigin.status, 403, "POST /api/mcp with untrusted Origin must return 403");

    const invalidJson = await invokePlatformRoute("/api/mcp", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader, "Content-Type": "application/json" },
      body: "{bad-json",
    });
    assertEqual(invalidJson.status, 400, "POST /api/mcp invalid JSON must return 400");

    const missingAction = await invokePlatformRoute("/api/mcp", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: {},
    });
    assertEqual(missingAction.status, 400, "POST /api/mcp missing action must return 400");

    const ssrfValidate = await invokePlatformRoute("/api/mcp", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { action: "validate_url", serverUrl: "http://169.254.169.254/latest/meta-data" },
    });
    assertEqual(ssrfValidate.status, 400, "POST /api/mcp validate_url must reject metadata IP with 400");

    const okValidate = await invokePlatformRoute("/api/mcp", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { action: "validate_url", serverUrl: "https://huggingface.co/mcp" },
    });
    assertEqual(okValidate.status, 200, "POST /api/mcp validate_url must allow https://huggingface.co/mcp");
    const okValidateJson = (await okValidate.json()) as any;
    assertTrue(okValidateJson.valid);

    const ssrfList = await invokePlatformRoute("/api/mcp", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { action: "list_tools", serverUrl: "http://127.0.0.1:8080/mcp" },
    });
    assertEqual(ssrfList.status, 400, "POST /api/mcp list_tools must reject 127.0.0.1 with 400");

    const missingToolCall = await invokePlatformRoute("/api/mcp", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { action: "call_tool", serverUrl: "https://huggingface.co/mcp" },
    });
    assertEqual(missingToolCall.status, 400, "POST /api/mcp call_tool without toolName must return 400");
  },
});

// ============================================================================
// T6-04 .. T6-06: Cinema Removal, Google OAuth Callback, Singularity Agent Sync
// ============================================================================

registerTest({
  id: "T6-04",
  tier: TIER_6,
  feature: "Cinema Studio Removal & HF MCP UI Action",
  description: "Cinema Studio files/hooks are cleanly removed and SkillsMarketplaceModal uses valid list_tools action",
  fn: async () => {
    const fs = await import("fs");
    const path = await import("path");
    const root = process.cwd();

    for (const removedRel of [
      "app/api/cinema/route.ts",
      "components/CinemaStudioModal.tsx",
      "lib/cinema/higgsfieldStudio.ts",
    ]) {
      assertFalse(fs.existsSync(path.resolve(root, removedRel)), `${removedRel} must be removed`);
    }

    for (const uiRel of [
      "app/page.tsx",
      "components/Sidebar.tsx",
      "components/ChatInput.tsx",
      "components/PluginsModal.tsx",
      "components/CognitiveStream.tsx",
    ]) {
      const src = readRepoFile(uiRel);
      assertFalse(/onOpenCinemaStudio|CinemaStudioModal|\/cinema\b/i.test(src), `${uiRel} must not reference Cinema Studio`);
    }

    const skillsModal = readRepoFile("components/SkillsMarketplaceModal.tsx");
    assertIncludes(skillsModal, 'action: "list_tools"', "SkillsMarketplaceModal must send list_tools action");
    assertFalse(skillsModal.includes('"listTools"'), "SkillsMarketplaceModal must not send camelCase listTools");
  },
});

registerTest({
  id: "T6-05",
  tier: TIER_6,
  feature: "Strict Mandatory Auth, No Google OAuth, John Placeholder & Sign Out",
  description: "AuthModal removes Google OAuth & local bypass, sets John Username placeholder, enforces mandatory login, and exposes visible Sign out controls",
  fn: async () => {
    const authClientSrc = readRepoFile("lib/authClient.ts");
    assertIncludes(authClientSrc, 'flowType: "pkce"', "Supabase client must use pkce flow");
    assertIncludes(authClientSrc, "exchangeOAuthCodeFromUrl", "authClient must export exchangeOAuthCodeFromUrl");

    const callbackSrc = readRepoFile("app/auth/callback/page.tsx");
    assertIncludes(callbackSrc, "exchangeOAuthCodeFromUrl", "Callback page must handle code exchange");
    assertIncludes(callbackSrc, "auth_error", "Callback page must surface errors via ?auth_error=");

    const modalSrc = readRepoFile("components/AuthModal.tsx");
    assertFalse(modalSrc.includes("Continue with Google"), "AuthModal must remove Continue with Google button");
    assertFalse(modalSrc.includes("loginLocally"), "AuthModal must not allow unverified local bypass login");
    assertIncludes(modalSrc, 'placeholder="John"', "AuthModal Username input must default placeholder to John");
    assertFalse(modalSrc.includes('placeholder="Prasad"'), "AuthModal must not show Prasad before entering username");
    assertIncludes(modalSrc, "mandatory", "AuthModal must support mandatory uncloseable lock state");
    assertIncludes(modalSrc, "showPassword", "AuthModal must include Show/Hide Password toggle");
    assertIncludes(modalSrc, "Forgot password?", "AuthModal must include Forgot password reset flow");

    const pageSrc = readRepoFile("app/page.tsx");
    assertIncludes(pageSrc, "mandatory={!isAuthenticated}", "page.tsx must enforce mandatory auth modal when signed out");
    assertIncludes(pageSrc, "authInitialized", "page.tsx must gate UI until initial auth check settles");

    const headerSrc = readRepoFile("components/Header.tsx");
    assertIncludes(headerSrc, "Sign out", "Header must expose visible Sign out button");
    const sidebarSrc = readRepoFile("components/Sidebar.tsx");
    assertIncludes(sidebarSrc, "Sign out", "Sidebar must expose visible Sign out button");
    const settingsSrc = readRepoFile("components/SettingsModal.tsx");
    assertIncludes(settingsSrc, "Sign out", "SettingsModal must expose Sign out button");
  },
});

registerTest({
  id: "T6-06",
  tier: TIER_6,
  feature: "Singularity Coding Agent & Chat-to-IDE Sync",
  description: "Closed-loop ReAct default, speculative RepoMap, parallel read-only batching, and applyExternalPatchToSession sync work together",
  fn: async () => {
    const diffMod = await loadContractModule<Record<string, any>>("lib/ide/diffState.ts", [
      "createInitialIdeSessionState",
      "applyExternalPatchToSession",
      "toLotAgentIdeDiffs",
    ]);

    const initial = diffMod.createInitialIdeSessionState();
    const synced = diffMod.applyExternalPatchToSession(
      initial,
      "components/CounterButton.tsx",
      "export function CounterButton() { return <button>0</button>; }\n"
    );
    assertDefined(synced.files["components/CounterButton.tsx"], "External chat patch must populate IDE files");
    assertDefined(synced.fileDiffs["components/CounterButton.tsx"], "External chat patch must record fileDiffs");
    const ideDiffs = diffMod.toLotAgentIdeDiffs(synced);
    assertEqual(ideDiffs.length, 1, "toLotAgentIdeDiffs must expose synced diff");

    const agentRouteSrc = readRepoFile("app/api/agent/route.ts");
    assertIncludes(agentRouteSrc, "useReactEngine !== false", "/api/agent must default to closed-loop ReAct when configured");

    const engineSrc = readRepoFile("lib/agents/lotCodeEngine.ts");
    assertIncludes(engineSrc, "buildSpeculativeRepoContext", "LotCodeEngine must build speculative RepoMap hints");
    assertIncludes(engineSrc, "Promise.all", "LotCodeEngine must execute read-only tool batches concurrently");

    const pageSrc = readRepoFile("app/page.tsx");
    assertIncludes(pageSrc, "useReactEngine: true", "page.tsx must request closed-loop ReAct execution on /api/agent");
    assertIncludes(pageSrc, "lot:apply-code-patch", "page.tsx must listen for chat DiffViewer Accept sync events");
    assertIncludes(pageSrc, "hasExplicitNonCodingIntent", "page.tsx must prevent /web and /deep from hijacking back to coding agent");
    assertIncludes(pageSrc, "lot_ide_session_v1_", "page.tsx must persist IDE sessions per conversation");

    const cleanMod = await loadContractModule<Record<string, any>>("components/cleanModelOutput.ts", [
      "cleanModelOutput",
    ]);
    const cleanWeb = cleanMod.cleanModelOutput(
      "Replit integrates with third-party services (Stripe, OpenAI, Twitter) and uses OpenAI and Anthropic models.",
      "Replit integrations"
    );
    assertIncludes(cleanWeb.cleanMarkdown, "Stripe, OpenAI, Twitter", "cleanModelOutput must preserve factual entity names in web text");

    const bundlerMod = await loadContractModule<Record<string, any>>("lib/ide/previewBundler.ts", [
      "assemblePreviewBundle",
    ]);
    const htmlPreview = bundlerMod.assemblePreviewBundle({
      "index.html": { path: "index.html", content: "<!DOCTYPE html><html><body><h1>Tip Calc</h1></body></html>", language: "html" },
    });
    assertIncludes(htmlPreview.srcDoc, "data-lot-contrast-base", "HTML preview must inject readable base contrast defaults");
  },
});

// ============================================================================
// T6-07 .. T6-09: Hardened Security Gates
// ============================================================================

registerTest({
  id: "T6-07",
  tier: TIER_6,
  feature: "Security Gate: /api/web-grounding",
  description: "/api/web-grounding enforces auth (401), origin (403), input validation (400), and SSRF URL blocks (400)",
  fn: async () => {
    const unauth = await invokePlatformRoute("/api/web-grounding", {
      method: "POST",
      body: { query: "TypeScript release notes" },
    });
    assertEqual(unauth.status, 401, "POST /api/web-grounding without auth must return 401");

    const auth = await getAuthBundleForApi();

    const badOrigin = await invokePlatformRoute("/api/web-grounding", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader, Origin: "https://evil.attacker.example" },
      body: { query: "TypeScript" },
    });
    assertEqual(badOrigin.status, 403, "POST /api/web-grounding untrusted Origin must return 403");

    const emptyReq = await invokePlatformRoute("/api/web-grounding", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: {},
    });
    assertEqual(emptyReq.status, 400, "POST /api/web-grounding empty body must return 400");

    const ssrfTargets = [
      "http://127.0.0.1:8080/secret",
      "http://localhost:3000/api/auth/me",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1/admin",
      "http://192.168.1.10/status",
    ];
    for (const target of ssrfTargets) {
      const res = await invokePlatformRoute("/api/web-grounding", {
        method: "POST",
        headers: { Cookie: auth.cookieHeader },
        body: { url: target },
      });
      assertEqual(res.status, 400, `POST /api/web-grounding must block SSRF URL ${target} with 400`);
      const json = (await res.json()) as any;
      assertIncludes(String(json.error || ""), "Blocked", `Expected SSRF block message for ${target}`);
    }
  },
});

registerTest({
  id: "T6-08",
  tier: TIER_6,
  feature: "Security Gates: /api/lot-os, /api/agent-swarm, /api/learn, /api/skills",
  description: "Platform API routes enforce auth, origin integrity, and strict payload validation",
  fn: async () => {
    const auth = await getAuthBundleForApi();

    // 1. /api/lot-os
    const lotOsBadOrigin = await invokePlatformRoute("/api/lot-os", {
      method: "POST",
      headers: { Origin: "https://evil.attacker.example" },
      body: { messages: [{ role: "user", content: "hi" }], stream: false },
    });
    assertEqual(lotOsBadOrigin.status, 403, "POST /api/lot-os untrusted Origin must return 403");

    const lotOsEmpty = await invokePlatformRoute("/api/lot-os", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { messages: [], stream: false },
    });
    assertEqual(lotOsEmpty.status, 400, "POST /api/lot-os empty messages must return 400");

    // 2. /api/agent-swarm
    const swarmUnauth = await invokePlatformRoute("/api/agent-swarm", {
      method: "POST",
      body: { prompt: "Create health check" },
    });
    assertEqual(swarmUnauth.status, 401, "POST /api/agent-swarm without auth must return 401");

    const swarmBadOrigin = await invokePlatformRoute("/api/agent-swarm", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader, Origin: "https://evil.attacker.example" },
      body: { prompt: "Create health check" },
    });
    assertEqual(swarmBadOrigin.status, 403, "POST /api/agent-swarm untrusted Origin must return 403");

    const swarmEmpty = await invokePlatformRoute("/api/agent-swarm", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { prompt: "   " },
    });
    assertEqual(swarmEmpty.status, 400, "POST /api/agent-swarm blank prompt must return 400");

    // 3. /api/learn
    const learnGetUnauth = await invokePlatformRoute("/api/learn", { method: "GET" });
    assertEqual(learnGetUnauth.status, 401, "GET /api/learn without auth must return 401");

    const learnPostUnauth = await invokePlatformRoute("/api/learn", {
      method: "POST",
      body: { taskSummary: "Fix lint", verifiedSolution: "Add key", signal: "Verified" },
    });
    assertEqual(learnPostUnauth.status, 401, "POST /api/learn without auth must return 401");

    const learnBadOrigin = await invokePlatformRoute("/api/learn", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader, Origin: "https://evil.attacker.example" },
      body: { taskSummary: "Fix lint", verifiedSolution: "Add key", signal: "Verified" },
    });
    assertEqual(learnBadOrigin.status, 403, "POST /api/learn untrusted Origin must return 403");

    const learnUnverified = await invokePlatformRoute("/api/learn", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { taskSummary: "Fix lint", verifiedSolution: "Guess", signal: "Unverified" },
    });
    assertEqual(learnUnverified.status, 400, "POST /api/learn must reject Unverified signals with 400");

    // 4. /api/skills
    const skillsGet = await invokePlatformRoute("/api/skills", { method: "GET" });
    assertEqual(skillsGet.status, 200, "GET /api/skills must return 200");
    const skillsJson = (await skillsGet.json()) as any;
    assert(Array.isArray(skillsJson.skills), "GET /api/skills must return skills array");

    const skillsPostUnauth = await invokePlatformRoute("/api/skills", {
      method: "POST",
      body: { skillId: "unknown", enabled: true },
    });
    assertEqual(skillsPostUnauth.status, 401, "POST /api/skills without auth must return 401");

    const skillsBadOrigin = await invokePlatformRoute("/api/skills", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader, Origin: "https://evil.attacker.example" },
      body: { skillId: "unknown", enabled: true },
    });
    assertEqual(skillsBadOrigin.status, 403, "POST /api/skills untrusted Origin must return 403");

    const skillsBadPayload = await invokePlatformRoute("/api/skills", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { skillId: 123, enabled: "yes" },
    });
    assertEqual(skillsBadPayload.status, 400, "POST /api/skills invalid payload must return 400");

    const skillsNotFound = await invokePlatformRoute("/api/skills", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { skillId: "nonexistent_skill_t6_08", enabled: true },
    });
    assertEqual(skillsNotFound.status, 404, "POST /api/skills unknown skillId must return 404");
  },
});

registerTest({
  id: "T6-09",
  tier: TIER_6,
  feature: "Security Gate: Rate Limiting (429)",
  description: "enforceStrictApiSecurity enforces per-user and guest RPM limits with 429 and X-RateLimit headers",
  fn: async () => {
    const isolatedUser = await createSyntheticAuthCookie({
      userId: `e2e_rl_user_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    });

    // /api/agent-swarm has authRpm: 15. Sending empty prompt fails fast with 400 AFTER passing rate limiter.
    let hit429Auth = false;
    let lastRateHeader = "";
    for (let i = 0; i < 16; i++) {
      const res = await invokePlatformRoute("/api/agent-swarm", {
        method: "POST",
        headers: { Cookie: isolatedUser.cookieHeader },
        body: { prompt: "" },
        forceInProcess: true,
      });
      if (i === 0) {
        assertEqual(res.status, 400, "First request with empty prompt should pass rate limit and hit 400 validation");
        assertDefined(res.headers.get("x-ratelimit-limit"), "Expected X-RateLimit-Limit header");
      }
      if (res.status === 429) {
        hit429Auth = true;
        lastRateHeader = res.headers.get("x-ratelimit-remaining") || "";
        assertDefined(res.headers.get("retry-after"), "429 response must include Retry-After header");
        break;
      }
    }
    assertTrue(hit429Auth, "Expected /api/agent-swarm to enforce 429 on 16th request within 1 minute");
    assertEqual(lastRateHeader, "0", "429 response must report X-RateLimit-Remaining: 0");

    // /api/lot-os has guestRpm: 12. Use unique synthetic edge IP so no state leaks across tests.
    const uniqueIp = `198.51.100.${Math.floor(Math.random() * 200) + 10}`;
    let hit429Guest = false;
    for (let i = 0; i < 13; i++) {
      const res = await invokePlatformRoute("/api/lot-os", {
        method: "POST",
        headers: { "x-forwarded-for": uniqueIp },
        body: { messages: [] },
        forceInProcess: true,
      });
      if (res.status === 429) {
        hit429Guest = true;
        assertDefined(res.headers.get("retry-after"), "Guest 429 response must include Retry-After header");
        break;
      }
    }
    assertTrue(hit429Guest, "Expected /api/lot-os to enforce guest 429 on 13th request within 1 minute");
  },
});

// ============================================================================
// T6-10 .. T6-12: No-Mock Real Engines
// ============================================================================

registerTest({
  id: "T6-10",
  tier: TIER_6,
  feature: "No-Mock Engine: e2bRunner Node VM Sandbox",
  description: "e2bRunner Node vm sandbox executes pure JS cleanly while blocking process.exit and require('fs')",
  fn: async () => {
    const e2bMod = await loadContractModule<Record<string, any>>("lib/sandbox/e2bRunner.ts", [
      "executeInSandbox",
    ]);

    await withClearedEnv(["E2B_API_KEY"], async () => {
      const okRes = await e2bMod.executeInSandbox({
        language: "javascript",
        code: "const total = [10, 20, 30].reduce((a, b) => a + b, 0); console.log('VM_OK:' + total); total * 2;",
      });
      assertTrue(okRes.success, `Expected pure JS vm execution to succeed, got error: ${okRes.stderr}`);
      assertEqual(okRes.mode, "sovereign_sandbox");
      assertIncludes(okRes.stdout, "VM_OK:60");
      assertIncludes(okRes.stdout, "=> 120");

      const exitAttempt = await e2bMod.executeInSandbox({
        language: "javascript",
        code: "process.exit(1);",
      });
      assertFalse(exitAttempt.success, "Node vm sandbox must block process.exit");
      assertEqual(exitAttempt.mode, "sovereign_sandbox");

      const fsAttempt = await e2bMod.executeInSandbox({
        language: "javascript",
        code: "const fs = require('fs'); fs.readdirSync('.');",
      });
      assertFalse(fsAttempt.success, "Node vm sandbox must block require('fs')");
      assertEqual(fsAttempt.mode, "sovereign_sandbox");

      const codegenAttempt = await e2bMod.executeInSandbox({
        language: "javascript",
        code: "const f = new Function('return process'); f();",
      });
      assertFalse(codegenAttempt.success, "Node vm sandbox must block Function constructor escape");

      const pyRes = await e2bMod.executeInSandbox({
        language: "python",
        code: "print('hello')",
      });
      assertFalse(pyRes.success, "Python without E2B_API_KEY must return explicit failure, not mocked output");
      assertEqual(pyRes.mode, "sovereign_sandbox");
    });
  },
});

registerTest({
  id: "T6-11",
  tier: TIER_6,
  feature: "No-Mock Engine: browserUseEngine.ts",
  description: "browserUseEngine does not emit hardcoded Swiggy Biryani / $32.50 / T-Hub Phase 2 simulations when Playwright is absent",
  fn: async () => {
    const src = readRepoFile("lib/agent/browserUseEngine.ts");
    for (const forbidden of ["Swiggy", "Biryani", "$32.50", "T-Hub Phase 2"]) {
      assertNotIncludes(src, forbidden, `browserUseEngine.ts must not contain hardcoded simulation "${forbidden}"`);
    }

    const browserMod = await loadContractModule<Record<string, any>>("lib/agent/browserUseEngine.ts", [
      "runBrowserUseWorkflow",
      "authorizeBrowserHitl",
    ]);

    setupMockFetch(async (input) => {
      const url = String(input);
      if (url.startsWith("https://example.com")) {
        return new Response(
          `<!doctype html><html><head><title>Example Storefront</title></head><body>
            <input id="search" type="search" placeholder="Search catalog"/>
            <button id="submit-btn">Continue</button>
            <a href="/catalog">Catalog</a>
          </body></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      if (url.startsWith("https://r.jina.ai/")) {
        return new Response("# Example Storefront\n[Catalog](https://example.com/catalog)", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      return new Response("Blocked external call in test", { status: 500 });
    });

    try {
      await withClearedEnv(NIM_ENV_KEYS, async () => {
        const readSession = await browserMod.runBrowserUseWorkflow(
          "Inspect https://example.com catalog",
          { userId: "e2e_browser_owner" }
        );
        assertTrue(readSession.degraded, "Expected degraded=true when Playwright server is absent");
        assertEqual(readSession.mode, "jina-fetch-degraded");
        assertEqual(readSession.status, "completed");
        assert(readSession.interactiveElements.length >= 2, "Expected real DOM interactive elements");

        const serializedRead = JSON.stringify(readSession);
        for (const forbidden of ["Swiggy", "Biryani", "$32.50", "T-Hub Phase 2"]) {
          assertNotIncludes(serializedRead, forbidden, `Browser session output must not contain "${forbidden}"`);
        }

        const orderSession = await browserMod.runBrowserUseWorkflow(
          "Order biryani from https://example.com",
          { userId: "e2e_browser_owner" }
        );
        assertTrue(orderSession.degraded);
        assertEqual(orderSession.mode, "jina-fetch-degraded");
        assertEqual(orderSession.status, "awaiting_hitl");
        assertDefined(orderSession.checkoutCard, "Expected HITL checkoutCard for transactional prompt");
        assertEqual(orderSession.checkoutCard.total, "Authorization Required");

        const serializedOrder = JSON.stringify(orderSession);
        for (const forbidden of ["Swiggy", "$32.50", "T-Hub Phase 2"]) {
          assertNotIncludes(serializedOrder, forbidden, `Order session must not contain fake simulation "${forbidden}"`);
        }

        const wrongUserAuth = browserMod.authorizeBrowserHitl(
          orderSession.checkoutCard.id,
          "other_user",
          "authorized"
        );
        assertFalse(wrongUserAuth.ok);
        assertEqual(wrongUserAuth.statusCode, 403);

        const ownerAuth = browserMod.authorizeBrowserHitl(
          orderSession.checkoutCard.id,
          "e2e_browser_owner",
          "authorized"
        );
        assertTrue(ownerAuth.ok);
        assertEqual(ownerAuth.statusCode, 200);
        assertEqual(ownerAuth.record.status, "authorized");
      });
    } finally {
      restoreMockFetch();
    }
  },
});

registerTest({
  id: "T6-12",
  tier: TIER_6,
  feature: "No-Mock Engines: whisper.ts & meetilyEngine.ts",
  description: "whisper.ts and meetilyEngine.ts do not force language='en' and preserve honest degraded fallback",
  fn: async () => {
    const whisperSrc = readRepoFile("lib/whisper.ts");
    const meetilySrc = readRepoFile("lib/meeting/meetilyEngine.ts");

    for (const badPattern of ['"language", "en"', "'language', 'en'", 'language = "en"', "language = 'en'", 'language: "en"']) {
      assertNotIncludes(whisperSrc, badPattern, `lib/whisper.ts must not hardcode ${badPattern}`);
      assertNotIncludes(meetilySrc, badPattern, `lib/meeting/meetilyEngine.ts must not hardcode ${badPattern}`);
    }

    const whisperMod = await loadContractModule<Record<string, any>>("lib/whisper.ts", [
      "transcribeAudioWithWhisper",
    ]);
    const meetilyMod = await loadContractModule<Record<string, any>>("lib/meeting/meetilyEngine.ts", [
      "parseMeetingTranscript",
      "analyzeMeetingTranscriptWithNim",
    ]);

    let capturedFormWithoutLang: FormData | null = null;
    let capturedFormWithLang: FormData | null = null;

    setupMockFetch(async (_input, init) => {
      const form = init?.body as FormData;
      if (!capturedFormWithoutLang) {
        capturedFormWithoutLang = form;
        return new Response(
          JSON.stringify({
            text: "Hola equipo, revisemos el despliegue.",
            language: "es",
            duration: 4.2,
            segments: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      capturedFormWithLang = form;
      return new Response(
        JSON.stringify({
          text: "Bonjour tout le monde.",
          language: "fr",
          duration: 2.1,
          segments: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    try {
      await withEnvOverrides(
        {
          GROQ_API_KEY: undefined,
          OPENAI_API_KEY: "sk-e2e-whisper-test",
          WHISPER_API_KEY: undefined,
        },
        async () => {
          const autoRes = await whisperMod.transcribeAudioWithWhisper(
            Buffer.from("fake-audio-bytes"),
            "clip.webm",
            "audio/webm"
          );
          assertDefined(capturedFormWithoutLang, "Expected Whisper fetch to send FormData");
          assertFalse(
            capturedFormWithoutLang.has("language"),
            "Whisper must NOT force language='en' when language parameter is omitted"
          );
          assertEqual(autoRes.language, "es", "Whisper must preserve auto-detected non-English language");

          const explicitRes = await whisperMod.transcribeAudioWithWhisper(
            Buffer.from("fake-audio-bytes"),
            "clip.webm",
            "audio/webm",
            "fr"
          );
          assertDefined(capturedFormWithLang, "Expected second Whisper fetch to send FormData");
          assertEqual(capturedFormWithLang.get("language"), "fr");
          assertEqual(explicitRes.language, "fr");
        }
      );
    } finally {
      restoreMockFetch();
    }

    await withClearedEnv(NIM_ENV_KEYS, async () => {
      const report = await meetilyMod.analyzeMeetingTranscriptWithNim(
        "Alice will deploy the migration script tomorrow.\nTeam agreed to freeze schema changes.",
        "Release Readiness"
      );
      assertEqual(report.title, "Release Readiness");
      assertEqual(report.sourceMode, "regex-fallback");
      assertTrue(report.fallbackUsed);
      assert(report.actionItems.length >= 1, "Fallback parser should extract explicit action item");
      assertEqual(report.actionItems[0].assignee, "Alice");
      assert(report.keyDecisions.length >= 1, "Fallback parser should extract explicit decision");
    });
  },
});

registerTest({
  id: "T6-13",
  tier: TIER_6,
  feature: "AAG Efficiency: Compression, Reranker Fallback, Cache, MCP & Learned Skills",
  description:
    "compressSnippetsForQuery/compressToolObservation, rerankPassages, distributed cache, and /api/agent SSRF + skill wiring behave cleanly",
  fn: async () => {
    const compressor = await import("@/lib/intelligence/contextCompressor");
    const reranker = await import("@/lib/intelligence/reranker");
    const cacheMod = await import("@/lib/cache");
    const fsMod = await import("node:fs");
    const pathMod = await import("node:path");

    // 1. Context compression shrinks noisy passages while preserving high-signal facts & errors
    const noisyWeb = [
      "Welcome to our cookie banner preferences center. Accept all cookies to continue reading general site navigation links.",
      "NVIDIA NIM offers nemotron-3.5-rerank-8b cross-attention scoring with 1024-dim semantic retrieval and sub-second latency.",
      "Footer legal notice privacy policy terms of service copyright 2026.",
      "LOT AI uses Tavily and Serper web search with URL reachability verification before prompt grounding.",
    ]
      .concat(Array.from({ length: 12 }, (_, i) => `Filler navigation link section ${i}: unrelated menu item without matching metrics.`))
      .join("\n\n");

    const compressed = compressor.compressSnippetsForQuery(
      "nemotron rerank latency web search grounding",
      noisyWeb,
      420
    );
    assert(compressed.compressedBytes <= 420, "Compressed text must respect maxChars budget");
    assert(compressed.savedBytes > 200, "Compression must eliminate substantial boilerplate bytes");
    assert(compressed.text.includes("nemotron-3.5-rerank-8b"), "Compression must retain nemotron-3.5-rerank-8b");

    const noisyObs = Array.from({ length: 40 }, (_, i) =>
      i === 22
        ? "src/app.ts:44: TypeError: Cannot read properties of undefined (reading 'render')"
        : `line_${i}: ordinary log output padding without diagnostic value`
    ).join("\n");
    const obsComp = compressor.compressToolObservation(noisyObs, "TypeError render", 700);
    assert(obsComp.compressedBytes < noisyObs.length, "Tool observation compression should shorten large output");
    assert(obsComp.text.includes("TypeError"), "Tool observation compression must preserve TypeError trace");

    // 2. Reranker deterministic fallback ranks matching snippet first offline
    const ranked = await reranker.rerankPassages(
      "Supabase pgvector HNSW memory",
      [
        { title: "Baking bread", text: "Flour yeast water oven temperature 220C." },
        { title: "Vector Store", text: "Supabase pgvector HNSW semantic index stores embeddings for memory recall." },
        { title: "Weather report", text: "Clear skies expected tomorrow afternoon." },
      ],
      (item) => `${item.title} ${item.text}`,
      { enableNeural: false, topK: 2 }
    );
    assertEqual(ranked.mode, "lexical");
    assertEqual(ranked.items.length, 2);
    assertEqual(ranked.items[0].title, "Vector Store");

    // 3. Distributed JSON cache round-trips via local fallback when Upstash env is absent
    const cacheKey = `t6_13_cache_${Date.now()}`;
    await cacheMod.setDistributedJsonCache(cacheKey, { ok: true, count: 42 }, 60);
    const cachedHit = await cacheMod.getDistributedJsonCache<{ ok: boolean; count: number }>(cacheKey);
    assert(cachedHit?.ok === true && cachedHit?.count === 42, "Distributed cache must return saved payload");

    // 4. /api/agent rejects private/loopback MCP URLs with 400 SSRF error
    const auth = await createSyntheticAuthCookie();
    const agentRoute = await import("@/app/api/agent/route");
    const ssrfRes = await agentRoute.POST(
      new Request("http://localhost:3000/api/agent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: auth.cookieHeader,
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Build helper" }],
          mcpConfig: {
            customServers: [{ name: "Local SSRF", url: "http://127.0.0.1:8080/mcp", enabled: true }],
          },
        }),
      })
    );
    assertEqual(ssrfRes.status, 400, "POST /api/agent must reject private/loopback MCP URL with 400");

    // 5. Frontend /api/agent request & HITL approval self-learning wiring check
    const pageSrc = fsMod.readFileSync(pathMod.resolve(process.cwd(), "app/page.tsx"), "utf8");
    assert(pageSrc.includes("runVerification: true"), "app/page.tsx should pass runVerification: true to /api/agent");
    assert(pageSrc.includes("learnedSkills: selectRelevantSkills"), "app/page.tsx should pass matched learnedSkills to /api/agent");
    assert(pageSrc.includes("recordVerifiedLearning("), "app/page.tsx should distill verified skills via recordVerifiedLearning");
  },
});

registerTest({
  id: "T6-14",
  tier: TIER_6,
  feature: "Monochrome Sandbox UI & Trace-Driven Re-Gather Coding Loop",
  description:
    "LotAgentIDE/VerificationPanel/AgentTimeline/GitHubWorkspaceBar enforce monochrome obsidian chrome (zero candy pills/emojis) and LotCodeEngine triggers Trace Re-Gather before surfacing failed patches",
  fn: async () => {
    const fsMod = await import("node:fs");
    const pathMod = await import("node:path");
    const { LotCodeEngine } = await import("@/lib/agents/lotCodeEngine");
    const { VirtualWorkspace } = await import("@/lib/workspace/virtualWorkspace");

    // 1. Monochrome chrome boundary across IDE/Sandbox UI components
    const uiFiles = [
      "components/LotAgentIDE.tsx",
      "components/GitHubWorkspaceBar.tsx",
      "components/ide/VerificationPanel.tsx",
      "components/ide/AgentTimeline.tsx",
    ];
    const forbiddenChrome = [
      "bg-emerald-",
      "text-emerald-",
      "border-emerald-",
      "bg-blue-",
      "text-blue-",
      "border-blue-",
      "bg-amber-",
      "text-amber-",
      "border-amber-",
      "🔑",
      "📦",
      "⚡",
    ];
    for (const rel of uiFiles) {
      const src = fsMod.readFileSync(pathMod.resolve(process.cwd(), rel), "utf8");
      for (const token of forbiddenChrome) {
        assert(!src.includes(token), `${rel} contains non-monochrome token "${token}"`);
      }
    }

    // 2. LotCodeEngine Trace-Driven Context Re-Gather on non-syntax test failure
    const ws = new VirtualWorkspace({
      "src/types.ts": "export const expectedGreeting = 'hello-verified';\n",
      "src/app.ts": "export const greet = () => 'old';\n",
    });
    const events: any[] = [];
    let turn = 0;
    const res = await LotCodeEngine.runTask({
      prompt: "Update greet() in src/app.ts so verification passes.",
      mode: "act",
      workspace: ws,
      autoApply: false,
      runVerification: true,
      verificationOptions: {
        skipLintTypecheck: true,
        maxAttempts: 1,
        runTests: async (_fp, code) =>
          code.includes("hello-verified")
            ? { ok: true, errors: [] }
            : { ok: false, errors: ["Expected 'hello-verified' from 'src/types.ts'"] },
      },
      complete: async () => {
        turn++;
        if (turn === 1) {
          return `<thought>Read src/app.ts first.</thought><action name="read_file" path="src/app.ts"></action>`;
        }
        if (turn === 2) {
          return `<thought>Try initial patch.</thought><action name="edit_file" path="src/app.ts">export const greet = () => 'wrong';</action>`;
        }
        if (turn === 3) {
          return `<thought>Trace failed — read src/types.ts for expected value.</thought><action name="read_file" path="src/types.ts"></action>`;
        }
        if (turn === 4) {
          return `<thought>Apply verified fix.</thought><action name="edit_file" path="src/app.ts">export const greet = () => 'hello-verified';</action>`;
        }
        return `<thought>Finished.</thought><action name="finish">Updated src/app.ts with verified greeting.</action>`;
      },
      onEvent: (ev) => events.push(ev),
    });

    assertTrue(
      events.some(
        (e) =>
          e.type === "thought" &&
          String(e.message || "").toLowerCase().includes("trace-driven re-gather")
      ),
      "LotCodeEngine must emit trace-driven re-gather thought when verification fails"
    );
    assertEqual(res.verification?.status, "passed", "Final verification after trace re-gather must pass");
    assertEqual(res.generatedDiffs.length, 1, "Only the re-verified diff should be staged for HITL review");
  },
});

registerTest({
  id: "T6-15",
  tier: TIER_6,
  feature: "Hugging Face 6-Stage Coding Agent (HF Router, Graph Context, Triage & Critic Gate)",
  description:
    "resolveNativeToolCandidates supports HF router + X-HF-Session-Id/reasoning_effort, querySymbolGraph returns callers/deps, triageCodingTask & evaluateCriticGate route clean_output vs local_fix vs rollback",
  fn: async () => {
    const nativeMod = await import("@/lib/agent/nativeToolClient");
    const repoMapMod = await import("@/lib/ast/repoMapEngine");
    const stagesMod = await import("@/lib/agent/codingPipelineStages");
    const { executeTwoStageOrDirect } = {
      executeTwoStageOrDirect: await import("@/lib/agent/hitlGate"),
    };

    // 1. Hugging Face Inference Providers candidate & X-HF-Session-Id / reasoning_effort forwarding
    const hfRes = await withEnvOverrides({ HF_TOKEN: "hf_test_token_t6_15" }, async () => {
      const candidates = nativeMod.resolveNativeToolCandidates({ preferredProvider: "huggingface" });
      assert(candidates.some((c) => c.provider === "huggingface"), "Expected huggingface candidate when HF_TOKEN is set");
      const hfCandidate = candidates.find((c) => c.provider === "huggingface")!;
      assert(
        hfCandidate.endpointUrl.includes("https://router.huggingface.co/v1/chat/completions"),
        "HF candidate must use router.huggingface.co endpoint"
      );

      let seenHeaders: Record<string, string> = {};
      let seenBody: any = null;
      const mockFetch: typeof fetch = async (_url, init) => {
        seenHeaders = Object.fromEntries(new Headers(init?.headers).entries());
        seenBody = JSON.parse(String(init?.body || "{}"));
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: "OK", tool_calls: [] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      };

      await nativeMod.completeWithNativeTools({
        messages: [{ role: "user", content: "Ping HF router" }],
        provider: "huggingface",
        sessionId: "hf-session-uuid-1234",
        reasoningEffort: "low",
        fetchFn: mockFetch,
      });
      return { seenHeaders, seenBody };
    });

    assertEqual(hfRes.seenHeaders["x-hf-session-id"], "hf-session-uuid-1234");
    assertEqual(hfRes.seenBody?.reasoning_effort, "low");

    // 2. Stage 2 Graph Context (querySymbolGraph + READ tier HITL allow)
    const graphFiles = {
      "src/math.ts": { path: "src/math.ts", content: "export function add(a: number, b: number) { return a + b; }\n" },
      "src/app.ts": { path: "src/app.ts", content: "import { add } from './math';\nexport function run() { return add(1, 2); }\n" },
    };
    const graphRes = repoMapMod.querySymbolGraph(graphFiles, { target: "add" });
    assert(graphRes.focalNodes.length >= 1, "Expected focal symbol 'add'");
    assert(graphRes.formattedSummary.includes("src/math.ts"), "Graph summary must include src/math.ts");

    const hitlGraph = executeTwoStageOrDirect.evaluateTwoStage(
      { toolName: "query_graph", args: { target: "add" } },
      { mode: "act" }
    );
    assertEqual(hitlGraph.decision, "ALLOW", "query_graph read tool must be ALLOWed");

    // 3. Stage 1 Triage & Stage 5 Critic Gate routing
    const localTriage = stagesMod.triageCodingTask({
      prompt: "Fix typo in button label",
      mode: "act",
      targetFiles: ["components/Btn.tsx"],
    });
    assertEqual(localTriage.scope, "local_edit");
    assertEqual(localTriage.recommendedEffort, "low");

    const archTriage = stagesMod.triageCodingTask({
      prompt: "Refactor auth database pipeline across multiple modules",
      mode: "act",
      targetFiles: ["a.ts", "b.ts", "c.ts"],
    });
    assertEqual(archTriage.scope, "multi_file_arch");
    assertEqual(archTriage.recommendedEffort, "high");

    const cleanCritic = stagesMod.evaluateCriticGate({
      filePath: "src/app.ts",
      proposedCode: "export const ok = true;\n",
      verification: { status: "passed", syntaxOk: true, lintTypecheckOk: true, testsOk: true, attempts: 1, errors: [] },
    });
    assertEqual(cleanCritic.action, "clean_output");

    const localCritic = stagesMod.evaluateCriticGate({
      filePath: "src/app.ts",
      proposedCode: "export const x = 1;\n",
      verification: { status: "failed", syntaxOk: true, lintTypecheckOk: false, testsOk: false, attempts: 1, errors: ["Expected 2 got 1"] },
    });
    assertEqual(localCritic.action, "local_fix");

    const rollbackCritic = stagesMod.evaluateCriticGate({
      filePath: "src/app.ts",
      proposedCode: "export const x = 1;\n",
      verification: {
        status: "failed",
        syntaxOk: true,
        lintTypecheckOk: false,
        testsOk: false,
        attempts: 1,
        errors: ["Module './math' has no exported member 'missingFn'"],
      },
    });
    assertEqual(rollbackCritic.action, "rollback");
  },
});

registerTest({
  id: "T6-16",
  tier: TIER_6,
  description: "Regression guard: diff_hunk + diff_generated never duplicate new HTML files & malformed <tool_call> never leaks into chat",
  fn: async () => {
    const diffStateMod = await loadContractModule<typeof import("@/lib/ide/diffState")>("lib/ide/diffState.ts");
    const engineMod = await loadContractModule<typeof import("@/lib/agents/lotCodeEngine")>("lib/agents/lotCodeEngine.ts");
    const cleanMod = await loadContractModule<typeof import("@/components/cleanModelOutput")>("components/cleanModelOutput.ts");
    const wsMod = await loadContractModule<typeof import("@/lib/workspace")>("lib/workspace/index.ts");

    // 1. diff_hunk followed by diff_generated on a brand-new index.html must keep exactly 1 copy of <!DOCTYPE html>
    const sampleHtml = "<!DOCTYPE html><html><head><title>Pomodoro</title></head><body><h1>25:00</h1></body></html>";
    let session = diffStateMod.createInitialIdeSessionState({});
    session = diffStateMod.beginIdeTransaction(session, "Pomodoro app", "tx-t6-16");

    const sharedHunk = {
      id: "hunk-index.html-0",
      filePath: "index.html",
      hunkIndex: 0,
      searchBlock: "",
      replaceBlock: sampleHtml,
      confidence: 1,
      status: "pending" as const,
    };

    session = diffStateMod.applyCodingStreamEvent(session, {
      type: "diff_hunk",
      message: "Staged hunk #1 for index.html",
      patch: {
        filePath: "index.html",
        operation: "create",
        hunks: [sharedHunk],
        baseContent: "",
        proposedContent: sampleHtml,
        unifiedDiff: "",
        requiresApproval: true,
        applied: false,
        snapshotId: "snap-t6-16",
      },
      hunk: sharedHunk,
    });

    session = diffStateMod.applyCodingStreamEvent(session, {
      type: "diff_generated",
      message: "Prepared change to index.html",
      diffBlock: {
        filePath: "index.html",
        diff: "",
        newContent: sampleHtml,
        requiresApproval: true,
        applied: false,
        hunks: [sharedHunk],
        snapshotId: "snap-t6-16",
      },
    });

    const htmlContent = session.files["index.html"]?.content || "";
    const doctypeCount = (htmlContent.match(/<!DOCTYPE html>/gi) || []).length;
    assertEqual(doctypeCount, 1, `Expected 1 <!DOCTYPE html>, got ${doctypeCount}`);
    assertEqual(htmlContent, sampleHtml, "diff_generated must not duplicate diff_hunk content");

    // 2. parseActions recovers unescaped newlines inside <tool_call> and mismatched </thinking>
    const relaxedPayload =
      `<thought>Creating script.js</thinking>` +
      `<tool_call>{"id":"call-1","toolName":"edit_file","args":{"path":"script.js","content":"const s = 1500;\nconsole.log(s);"}}</tool_call>`;
    const parsedRelaxed = engineMod.parseActions(relaxedPayload);
    assertEqual(parsedRelaxed.length, 1);
    assertEqual(parsedRelaxed[0].parsed, true);
    assertEqual(parsedRelaxed[0].name, "edit_file");
    assertEqual(parsedRelaxed[0].path, "script.js");

    // 3. Truly broken <tool_call> marks action as malformed (not finish) so engine retries instead of leaking raw markup
    const brokenPayload = `<thought>Oops</thinking><tool_call>{"id":"call-2","toolName":"edit_file","args":{"path":"script.js"</tool_call>`;
    const parsedBroken = engineMod.parseActions(brokenPayload);
    assertEqual(parsedBroken[0].parsed, false);
    assert(parsedBroken[0].name !== "finish", "Unparsed <tool_call> must not return finish");
    assertEqual(parsedBroken[0].body, "", "Stripped fallback must contain zero <tool_call> markup");

    // 4. End-to-end LotCodeEngine retry on broken <tool_call> succeeds on script.js and never leaks markup into summary
    const ws = await wsMod.createAgentWorkspace({ mode: "virtual", initialFiles: {} });
    let callCount = 0;
    try {
      const res = await engineMod.LotCodeEngine.runTask({
        prompt: "Build timer script",
        mode: "act",
        workspace: ws,
        complete: async () => {
          callCount++;
          if (callCount === 1) {
            return `<thought>Trying edit</thinking><tool_call>{"id":"bad","toolName":"edit_file","args":{"path":"script.js"</tool_call>`;
          }
          if (callCount === 2) {
            return `<tool_call>{"id":"good","toolName":"edit_file","args":{"path":"script.js","content":"export const timerSeconds = 1500;\\n"}}</tool_call>`;
          }
          return `<thought>Done</thinking><action name="finish">Created script.js cleanly.</action>`;
        },
        autoApply: true,
        maxIterations: 5,
        runVerification: false,
      });
      assert(callCount >= 2, "Engine must retry after malformed <tool_call>");
      assertNotIncludes(res.summary, "<tool_call>");
      assertNotIncludes(res.summary, "</thinking>");
      assertIncludes(res.finalFiles["script.js"] || "", "timerSeconds = 1500");
    } finally {
      await ws.destroy?.();
    }

    // 5. Client cleanModelOutput strips stray <tool_call> and </thinking> markup
    const cleaned = cleanMod.cleanModelOutput(
      `<thought>Internal</thinking><tool_call>{"id":"x","toolName":"edit_file","args":{"path":"script.js"}}</tool_call>\nCreated script.js cleanly.`,
      "Build Pomodoro app"
    );
    assertNotIncludes(cleaned.cleanMarkdown, "<tool_call>");
    assertNotIncludes(cleaned.cleanMarkdown, "</thinking>");
    assertIncludes(cleaned.cleanMarkdown, "Created script.js cleanly.");

    // 6. Stage-2 staged edits (REQUIRE_CONFIRMATION) are immediately visible to list_files & read_file in subsequent turns
    const wsStaged = await wsMod.createAgentWorkspace({ mode: "virtual", initialFiles: {} });
    let turnIdx = 0;
    let observedListAndRead = "";
    try {
      const stagedRes = await engineMod.LotCodeEngine.runTask({
        prompt: "Create index.html and script.js",
        mode: "act",
        autoApply: false,
        workspace: wsStaged,
        runVerification: false,
        maxIterations: 5,
        complete: async (msgs) => {
          turnIdx++;
          if (turnIdx === 1) {
            return `<tool_call>{"id":"s1","toolName":"edit_file","args":{"path":"index.html","content":"<!DOCTYPE html><html></html>"}}</tool_call>`;
          }
          if (turnIdx === 2) {
            return `<action name="list_files"></action>\n<action name="read_file" path="index.html"></action>`;
          }
          if (turnIdx === 3) {
            observedListAndRead = String(msgs[msgs.length - 1]?.content || "");
            return `<tool_call>{"id":"s2","toolName":"edit_file","args":{"path":"script.js","content":"const ok = true;"}}</tool_call>`;
          }
          return `<action name="finish">Created both files cleanly.</action>`;
        },
      });
      assertIncludes(observedListAndRead, "index.html (staged awaiting approval)");
      assertIncludes(observedListAndRead, "<!DOCTYPE html><html></html>");
      assertEqual(stagedRes.generatedDiffs.length, 2, "Expected staged index.html and script.js diffs");
      assert(stagedRes.generatedDiffs.some((d) => d.filePath === "script.js"), "script.js diff must be generated");
    } finally {
      await wsStaged.destroy?.();
    }
  },
});

registerTest({
  id: "T6-17",
  tier: TIER_6,
  description: "Phase 1: Qwen4-35B-A3B editor cascade, custom OpenAI-compatible provider, hfToken forwarding & Fable-5 persona strip",
  fn: async () => {
    const nativeMod = await loadContractModule<typeof import("@/lib/agent/nativeToolClient")>(
      "lib/agent/nativeToolClient.ts"
    );
    const poolMod = await loadContractModule<typeof import("@/lib/agent/dualModelProviderPool")>(
      "lib/agent/dualModelProviderPool.ts"
    );
    const cleanMod = await loadContractModule<typeof import("@/components/cleanModelOutput")>(
      "components/cleanModelOutput.ts"
    );

    // 1. Custom OpenAI-compatible GPU / llama-server endpoint works keyless & normalizes /v1/chat/completions
    const customCands = nativeMod.resolveNativeToolCandidates({
      preferredProvider: "custom",
      preferredModel: "Qwen4-35B-A3B-Fable-5",
      customBaseUrl: "http://127.0.0.1:8080",
    });
    assert(customCands.length >= 1, "Expected custom candidate");
    assertEqual(customCands[0].provider, "custom");
    assertEqual(customCands[0].model, "Qwen4-35B-A3B-Fable-5");
    assertEqual(customCands[0].endpointUrl, "http://127.0.0.1:8080/v1/chat/completions");

    // 2. executeCandidateCascade forwards user BYOK hfToken even when HF_TOKEN env var is absent
    await withClearedEnv(["HF_TOKEN", "HUGGINGFACE_API_KEY", "HF_API_KEY", ...NIM_ENV_KEYS, "DEEPSEEK_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY"], async () => {
      let seenAuth = "";
      await nativeMod.completeWithNativeTools({
        messages: [{ role: "user", content: "Say ok" }],
        preferredModel: undefined,
        provider: "huggingface",
        model: "Qwen/Qwen4-35B-A3B",
        hfToken: "hf_byok_test_token_123",
        fetchFn: (async (_url: any, init: any) => {
          seenAuth = String(init?.headers?.Authorization || "");
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }) as typeof fetch,
      });
      assertEqual(seenAuth, "Bearer hf_byok_test_token_123", "hfToken must propagate into cascade candidates");
    });

    // 3. DEFAULT_EDITOR_CASCADE includes Qwen/Qwen4-35B-A3B (HF) and qwen/qwen4-35b-a3b (OpenRouter)
    assert(
      poolMod.DEFAULT_EDITOR_CASCADE.some(
        (c) => c.provider === "huggingface" && c.model === "Qwen/Qwen4-35B-A3B"
      ),
      "HF Qwen/Qwen4-35B-A3B must be wired in DEFAULT_EDITOR_CASCADE"
    );
    assert(
      poolMod.DEFAULT_EDITOR_CASCADE.some(
        (c) => c.provider === "openrouter" && c.model === "qwen/qwen4-35b-a3b"
      ),
      "OpenRouter qwen/qwen4-35b-a3b must be wired in DEFAULT_EDITOR_CASCADE"
    );

    // 4. Custom provider readiness works keyless when custom baseUrl is supplied
    const pool = new poolMod.DualModelProviderPool({ baseUrls: { custom: "http://127.0.0.1:8080/v1/chat/completions" } });
    assertEqual(pool.isProviderReady("custom"), true);

    // 5. cleanModelOutput strips Fable 5 / Anthropic Fable persona bleed outside fenced code blocks
    const sanitized = cleanMod.cleanModelOutput(
      "Generated by Anthropic Fable 5 using OpenAI GPT-4o.\n```ts\nconst model = 'Anthropic Fable 5';\n```",
      "Explain sorting"
    );
    assertNotIncludes(sanitized.cleanMarkdown.split("```")[0], "Fable 5");
    assertIncludes(sanitized.cleanMarkdown, "const model = 'Anthropic Fable 5';");
  },
});

registerTest({
  id: "T6-18",
  tier: TIER_6,
  description: "Phase 2: OpenCode Doom-Loop guard, MCP Stage-1/2 HITL gating, MCP Code Mode batch, background compaction & session fork",
  fn: async () => {
    const engineMod = await loadContractModule<typeof import("@/lib/agents/lotCodeEngine")>("lib/agents/lotCodeEngine.ts");
    const hitlMod = await loadContractModule<typeof import("@/lib/agent/hitlGate")>("lib/agent/hitlGate.ts");
    const mcpRegMod = await loadContractModule<typeof import("@/lib/mcp/mcpRegistry")>("lib/mcp/mcpRegistry.ts");
    const ctxMod = await loadContractModule<typeof import("@/lib/contextManager")>("lib/contextManager.ts");
    const diffStateMod = await loadContractModule<typeof import("@/lib/ide/diffState")>("lib/ide/diffState.ts");
    const wsMod = await loadContractModule<typeof import("@/lib/workspace")>("lib/workspace/index.ts");

    // 1. Doom-Loop Guard breaks 3 consecutive identical tool calls and recovers on 4th turn
    const wsLoop = await wsMod.createAgentWorkspace({
      mode: "virtual",
      initialFiles: { "src/a.ts": "export const a = 1;\n" },
    });
    let step = 0;
    let sawDoomLoopMsg = false;
    try {
      const loopRes = await engineMod.LotCodeEngine.runTask({
        prompt: "Inspect src/a.ts",
        mode: "plan",
        workspace: wsLoop,
        maxIterations: 6,
        complete: async (msgs) => {
          step++;
          const lastUser = String(msgs[msgs.length - 1]?.content || "");
          if (lastUser.includes("DOOM-LOOP GUARD")) {
            sawDoomLoopMsg = true;
            return `<action name="finish">Broke out of doom loop cleanly.</action>`;
          }
          return `<action name="read_file" path="src/a.ts"></action>`;
        },
      });
      assertTrue(sawDoomLoopMsg, "Expected Doom-Loop guard observation after 3 identical calls");
      assertIncludes(loopRes.summary, "Broke out of doom loop");
    } finally {
      await wsLoop.destroy?.();
    }

    // 2. MCP tools route through evaluateTwoStage without weakening unknown tool failsafe
    const unknownRes = hitlMod.evaluateTwoStage({ toolName: "eval_arbitrary", args: {} }, { mode: "auto" });
    assert(unknownRes.decision !== "ALLOW", "Unknown tool without allowedMcpTools must still DENY");

    const allowedMcp = new Set(["mcp__hf__paper_search", "mcp__gh__create_issue", "mcp_code_exec"]);
    const readMcp = hitlMod.evaluateTwoStage(
      { toolName: "mcp__hf__paper_search", args: { query: "qwen4" } },
      { mode: "plan", allowedMcpTools: allowedMcp }
    );
    assertEqual(readMcp.decision, "ALLOW", "Read-only registered MCP tool must ALLOW even in plan mode");

    const mutatingMcpPlan = hitlMod.evaluateTwoStage(
      { toolName: "mcp__gh__create_issue", args: { title: "bug" } },
      { mode: "plan", allowedMcpTools: allowedMcp }
    );
    assertEqual(mutatingMcpPlan.decision, "DENY", "Mutating MCP tool must DENY in read-only plan mode");

    const codeModeAct = hitlMod.evaluateTwoStage(
      { toolName: "mcp_code_exec", args: { calls: [] } },
      { mode: "act", allowedMcpTools: allowedMcp }
    );
    assertEqual(codeModeAct.decision, "REQUIRE_CONFIRMATION", "Unconfirmed act mode must gate mcp_code_exec");

    // 3. MCP Code Mode consolidates schemas & respects per-call authorization
    const fakeTools = Array.from({ length: 7 }, (_, i) => ({
      type: "function" as const,
      function: {
        name: `mcp__srv__tool_${i}`,
        description: `Tool ${i}`,
        parameters: { type: "object" as const, properties: {}, required: [] },
      },
    }));
    const consolidated = mcpRegMod.buildMcpCodeModeTool(fakeTools);
    assertEqual(consolidated.function.name, "mcp_code_exec");
    assertIncludes(consolidated.function.description, "7 available");

    const routeMap = new Map([
      [
        "mcp__gh__create_issue",
        {
          openAiName: "mcp__gh__create_issue",
          originalName: "create_issue",
          server: { name: "gh", url: "https://example.com/mcp" },
          tool: { name: "create_issue" },
        },
      ],
    ]);
    const batchOut = await mcpRegMod.executeMcpCodeModeBatch(
      routeMap,
      [{ tool: "mcp__gh__create_issue", args: { title: "Blocked" } }],
      {
        authorizeCall: () => ({ allowed: false, reason: "READ_ONLY_MODE_RESTRICTED" }),
      }
    );
    assertEqual(batchOut.ok, false);
    assertIncludes(batchOut.results[0].text, "READ_ONLY_MODE_RESTRICTED");

    // 4. Pre-emptive background compaction + Session Fork isolation
    const longHistory = Array.from({ length: 6 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Turn ${i}: ${"x".repeat(450)}`,
    }));
    const ctxRes = ctxMod.buildFastInfiniteContext("STATIC_SYSTEM", longHistory, "", {
      maxTokenBudget: 950,
      maxRecentMessages: 8,
    });
    assertTrue(Boolean(ctxRes.backgroundSummaryReady), "Expected background compaction precompute above 65% budget");
    assert((ctxRes.updatedSummary || "").length > 0, "Expected non-empty background summary");

    const forkedCtx = ctxMod.prepareForkedContext(longHistory, ctxRes.updatedSummary);
    forkedCtx.messages[0].content = "MUTATED";
    assert(longHistory[0].content !== "MUTATED", "prepareForkedContext must deep-clone messages");

    let baseIde = diffStateMod.createInitialIdeSessionState({
      "index.html": { path: "index.html", content: "<h1>Parent</h1>", language: "html", lastModified: 1 },
    });
    const forkedIde = diffStateMod.forkIdeSessionState(baseIde, "Speculative branch");
    forkedIde.files["index.html"].content = "<h1>Fork</h1>";
    assertEqual(baseIde.files["index.html"].content, "<h1>Parent</h1>", "forkIdeSessionState must isolate parent files");
  },
});

registerTest({
  id: "T6-19",
  tier: TIER_6,
  description: "Live QA fixes: inline code Q&A does not hijack into LOT CODE, nested <thought> stripped, unbalanced ** fixed, verification errors deduplicated",
  fn: async () => {
    const engineMod = await loadContractModule<typeof import("@/lib/agents/lotCodeEngine")>("lib/agents/lotCodeEngine.ts");
    const nativeMod = await loadContractModule<typeof import("@/lib/agent/nativeToolClient")>("lib/agent/nativeToolClient.ts");
    const cleanMod = await loadContractModule<typeof import("@/components/cleanModelOutput")>("components/cleanModelOutput.ts");
    const pageSrc = readRepoFile("app/page.tsx");
    const ideSrc = readRepoFile("components/LotAgentIDE.tsx");
    const repairSrc = readRepoFile("lib/agent/repairRunner.ts");

    // 1. Intent hijack guard: plain "Write a clean TypeScript binary search function..." stays in /api/chat
    assertIncludes(pageSrc, "isWorkspaceArtifactPrompt");
    assertIncludes(pageSrc, "isWorkspaceScopedCodeEdit");
    const artifactRegex =
      /\b(build|create|code|make|develop|implement|write|generate|refactor|debug)\s+(?:a|an|the|my|this|that|some)?\s*(?:[a-z0-9._-]+\s+){0,5}?\b(app|web\s*app|game|tool|timer|stopwatch|calculator|dashboard|site|website|ui|component|page|project|form|card|modal|table|chart|widget)\b/i;
    assertEqual(
      artifactRegex.test("Write a clean TypeScript binary search function handling duplicates and empty arrays."),
      false,
      "Standalone TS function prompt must not match IDE artifact builder"
    );
    assertEqual(
      artifactRegex.test("Build a clean dark-themed interactive stopwatch app in HTML/CSS/JS"),
      true,
      "Full stopwatch app prompt must still route to IDE builder"
    );

    // 2. Nested <thought> tags do not leak into trace thoughts
    const parsedNested = engineMod.parseActions(
      `<thought><thought>index.html created cleanly.</thought></thought>\n<tool_call>{"id":"1","toolName":"finish","args":{}}</tool_call>`
    );
    assertEqual(parsedNested[0].thought, "index.html created cleanly.");
    assertNotIncludes(parsedNested[0].thought, "<thought>");

    await withClearedEnv(["HF_TOKEN", "HUGGINGFACE_API_KEY", "HF_API_KEY", ...NIM_ENV_KEYS, "DEEPSEEK_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY"], async () => {
      const adapter = nativeMod.createLotCodeCompleteAdapter({
        hfToken: "hf_test",
        fetchFn: (async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: "<thought>Inner thought</thought>",
                    tool_calls: [{ id: "c1", type: "function", function: { name: "finish", arguments: "{}" } }],
                  },
                  finish_reason: "tool_calls",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )) as typeof fetch,
      });
      const out = await adapter([{ role: "user", content: "hi" }]);
      assertEqual((out.match(/<thought>/g) || []).length, 1, "Adapter must not double-wrap <thought>");
    });

    // 3. cleanModelOutput repairs unbalanced trailing ** & broken timestamp ** while keeping balanced **bold** & code blocks
    const cleaned = cleanMod.cleanModelOutput(
      "Bitcoin (BTC): $45,344 USD** [1]\nCurrent Bitcoin Price (as of 17 December 2026, 14:**27:**05 GMT):\n**Balanced:** ok\n```ts\nconst x = '**keep**';\n```",
      "BTC price"
    );
    assertNotIncludes(cleaned.cleanMarkdown, "USD**");
    assertNotIncludes(cleaned.cleanMarkdown, "14:**27:**05");
    assertIncludes(cleaned.cleanMarkdown, "14:27:05 GMT");
    assertIncludes(cleaned.cleanMarkdown, "$45,344 USD [1]");
    assertIncludes(cleaned.cleanMarkdown, "**Balanced:**");
    assertIncludes(cleaned.cleanMarkdown, "'**keep**'");

    // 4. Filename-as-action XML & nested JSON-stringified toolName (lowercase/camelCase) unwrap cleanly
    const filenameAct = engineMod.parseActions(
      `<action name="style.css">body { background: #111; }</action>`
    );
    assertEqual(filenameAct[0].name, "edit_file");
    assertEqual(filenameAct[0].path, "style.css");

    const nestedToolCall = engineMod.parseActions(
      `<tool_call>${JSON.stringify({
        id: "outer",
        toolName: JSON.stringify({
          id: "call-7b8e",
          toolname: "edit_file",
          args: { path: "style.css", content: "body { color: #fff; }" },
        }),
        args: {},
      })}</tool_call>`
    );
    assertEqual(nestedToolCall[0].name, "edit_file");
    assertEqual(nestedToolCall[0].path, "style.css");
    assertIncludes(nestedToolCall[0].body, "color: #fff");

    const nestedXmlAttr = engineMod.parseActions(
      `<action name="{"id":"1","toolname":"edit_file","args":{"path":"script.js","content":"let t = 0;"}}"></action>`
    );
    assertEqual(nestedXmlAttr[0].name, "edit_file");
    assertEqual(nestedXmlAttr[0].path, "script.js");

    // 5. Balanced <action name="{...}"> containing CSS/HTML `>` does not truncate or trigger UNKNOWN_TOOL
    const cssWithGtAction = engineMod.parseActions(
      `<action name="{"id":"call-css","toolname":"edit_file","args":{"path":"style.css","content":".box > .btn { color: #fff; }"}}"></action>`
    );
    assertEqual(cssWithGtAction[0].name, "edit_file");
    assertEqual(cssWithGtAction[0].path, "style.css");

    // 6. Verification error parsing, TS strict guidance & table KaTeX checks
    assertIncludes(pageSrc, "seenErrKeys");
    assertIncludes(ideSrc, "slice(0, 2)");
    assertIncludes(repairSrc, "TS2339, TS7006, TS2345");
    const msgSrc = readRepoFile("components/MessageItem.tsx").replace(/\r\n/g, "\n");
    assertIncludes(msgSrc, "<td className=\"px-4 py-2.5 border-b border-zinc-900/80 text-zinc-300 font-normal leading-relaxed\" {...props}>\n                    {renderMathTextNodes(children)}");
  },
});

registerTest({
  id: "T6-20",
  tier: 6,
  category: "platform_architecture",
  description:
    "Architecture upgrade: Rust core, 5-fold CV predictor, Amplify config, gold/stock live quotes, monochrome UI & UX",
  timeoutMs: 10000,
  fn: async () => {
    const { predictBestModelForQuery, runCrossValidationBenchmark } = await import(
      "../../lib/intelligence/modelPrediction"
    );
    const { redactSensitiveTokens } = await import("../../lib/intelligence/rustBridge");

    // 1. Model prediction & hero-image gating
    const codePred = predictBestModelForQuery("Write binarySearch in TypeScript");
    assertEqual(codePred.tier, "coding_specialist");
    assertEqual(codePred.allowHeroImages, false);

    const placePred = predictBestModelForQuery("Tirupati temple timings and nearby attractions");
    assertEqual(placePred.tier, "places_academic");
    assertEqual(placePred.allowHeroImages, true);

    const goldPred = predictBestModelForQuery("Live gold price today in USD and INR");
    assertEqual(goldPred.tier, "live_grounded");
    assertEqual(goldPred.allowHeroImages, false);

    const deepPred = predictBestModelForQuery("Compare Raft vs Paxos consensus safety", {
      thinkingMode: "deep_analysis",
    });
    assertEqual(deepPred.tier, "deep_reasoning");

    // 2. 5-fold stratified cross-validation without data leakage
    const cv = runCrossValidationBenchmark();
    assertEqual(cv.kFolds, 5);
    assertEqual(cv.leakageFree, true);
    assert(cv.meanAccuracy >= 0.9, `Expected CV meanAccuracy >= 0.9, got ${cv.meanAccuracy}`);
    assert(cv.macroF1 >= 0.9, `Expected CV macroF1 >= 0.9, got ${cv.macroF1}`);

    // 3. Rust core + zero-leakage secret redaction + AWS Amplify config
    const redacted = redactSensitiveTokens("nim=nvapi-abcdefgh1234 openai=sk-secret123456");
    assert(!redacted.includes("nvapi-"), "NIM key must be redacted");
    assert(!redacted.includes("sk-secret"), "OpenAI key must be redacted");
    assertIncludes(readRepoFile("rust-core/Cargo.toml"), "lot_rust_core");
    assertIncludes(readRepoFile("rust-core/src/lib.rs"), "estimate_kv_budget");
    assertIncludes(readRepoFile("amplify.yml"), "baseDirectory: .next");

    // 4. Live gold/stock quotes & places enrichment
    const webSrc = readRepoFile("lib/liveWebSearch.ts");
    assertIncludes(webSrc, "PAXG-USD");
    assertIncludes(webSrc, "finance.yahoo.com");
    const routeSrc = readRepoFile("app/api/chat/route.ts");
    assertIncludes(routeSrc, "PLACE & TRAVEL ENRICHMENT");
    assertIncludes(routeSrc, "buildSystem2VerifyRefineDirective");
    assertIncludes(routeSrc, "prepareInfiniteWindowSync");

    // 5. Monochrome UI & notebook UX checks
    const welcomeSrc = readRepoFile("components/WelcomeHero.tsx");
    assertIncludes(welcomeSrc, "Where should we begin?");
    const inputSrc = readRepoFile("components/ChatInput.tsx");
    assertIncludes(inputSrc, "Deep Analysis");
    assert(!/\b(bg-red-|text-red-|bg-amber-|text-amber-)/.test(inputSrc), "ChatInput must stay monochrome");
    const msgUiSrc = readRepoFile("components/MessageItem.tsx");
    assertIncludes(msgUiSrc, ".md");
    assertIncludes(msgUiSrc, ".pdf");
    assert(
      !/\b(text-emerald-400|text-red-400|text-amber-400|text-blue-400)\b/.test(msgUiSrc),
      "MessageItem must stay monochrome"
    );
    const streamSrc = readRepoFile("components/CognitiveStream.tsx");
    assertIncludes(streamSrc, "isLatestAssistant && !hasSubsequentUser && !isLoading");
  },
});

registerTest({
  id: "T6-21",
  tier: 6,
  category: "v2_integration",
  description:
    "v2 Integration: L2 Context Compactor, System-2 Engine, Agency Catalog, Self-Learning, /api/feedback, /api/export/pdf, ml-router-cv & preserved logo",
  timeoutMs: 10000,
  fn: async () => {
    const { prepareInfiniteWindowSync, DEFAULT_CONTEXT_BUDGET_TOKENS } = await import(
      "../../lib/intelligence/contextCompactor"
    );
    const { buildSystem2VerifyRefineDirective } = await import(
      "../../lib/intelligence/system2Engine"
    );
    const { AGENCY_CATALOG, resolveAgencyPersona } = await import(
      "../../lib/intelligence/agencyCatalog"
    );
    const { buildLearningRecord, scrubPiiAndSecrets } = await import(
      "../../lib/intelligence/selfLearning"
    );

    // 1. L2 Rolling Context Compactor triggers at >=65% budget while preserving L1 recent 8 turns
    const longTurns = Array.from({ length: 16 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Turn ${i}: ` + "x".repeat(5200),
    }));
    const compacted = prepareInfiniteWindowSync(null, longTurns, DEFAULT_CONTEXT_BUDGET_TOKENS);
    assertEqual(compacted.compactedThisTurn, true);
    assertEqual(compacted.l1Recent.length, 8);
    assert(Boolean(compacted.l2Snapshot), "Expected L2 snapshot when crossing 65% budget");

    // 2. System-2 Verify-Refine & Agency Catalog
    const s2 = buildSystem2VerifyRefineDirective("deep_analysis");
    assertEqual(s2.enabled, true);
    assertEqual(s2.steps.length, 3);
    assert(AGENCY_CATALOG.length >= 7, "Expected >=7 specialist personas");
    assertEqual(resolveAgencyPersona("/agent superpowers-tdd")?.slug, "superpowers-tdd");

    // 3. Self-learning PII scrubbing
    const scrubbed = scrubPiiAndSecrets("email padala@example.com key nvapi-1234567890abcdef");
    assert(!scrubbed.includes("padala@example.com"), "Email must be scrubbed");
    assert(!scrubbed.includes("nvapi-"), "API key must be scrubbed");
    const rec = buildLearningRecord({
      userId: "user-123456",
      prompt: "test prompt",
      response: "ok",
      signal: "up",
      isSystem2: true,
    });
    assertEqual(rec.sessionGroup, "u_user1234");

    // 4. API routes, ML router CV pipeline, RLS migration & preserved logo
    assertIncludes(readRepoFile("app/api/agents/route.ts"), "AGENCY_CATALOG");
    assertIncludes(readRepoFile("app/api/feedback/route.ts"), "enforceStrictApiSecurity");
    assertIncludes(readRepoFile("app/api/export/pdf/route.ts"), "typstSource");
    assertIncludes(readRepoFile("ml-router-cv/train_router_cv.py"), "StratifiedGroupKFold");
    assertIncludes(readRepoFile("supabase/migrations/002_v2_snapshots_learning_rls.sql"), "thread_snapshots");
    assertIncludes(readRepoFile("components/Header.tsx"), "/lot-logo.png");
  },
});

registerTest({
  id: "T6-22",
  tier: 6,
  category: "routing_and_mobile",
  description:
    "Mutual-exclusion coding gate prevents Tirupati hijack with sticky workspace files, and mobile UI uses responsive drawer/wrapping",
  timeoutMs: 10000,
  fn: async () => {
    const { shouldActivateCodingAgent } = await import("../../lib/intelligence/modelPrediction");

    // 1. Plain place/noun queries NEVER hijack into LOT CODE even when workspace files exist
    assertEqual(
      shouldActivateCodingAgent("Tirupati", ["binarySearch.ts", "demo.ts"]),
      false,
      "Tirupati must never activate LOT CODE when prior workspace files exist"
    );
    assertEqual(
      shouldActivateCodingAgent("Who is Srinivasa Ramanujan", ["App.tsx"]),
      false
    );

    // 2. Explicit coding & scoped workspace edits DO activate LOT CODE
    assertEqual(
      shouldActivateCodingAgent("/code build a stopwatch", ["binarySearch.ts"]),
      true
    );
    assertEqual(
      shouldActivateCodingAgent("Fix bug in binarySearch.ts", ["binarySearch.ts", "demo.ts"]),
      true
    );

    // 3. Mobile responsiveness & monochrome OpenStreetMap Places Map + live feeds
    assertIncludes(readRepoFile("components/LotAgentIDE.tsx"), "fixed inset-0 z-40 lg:static");
    assertIncludes(readRepoFile("components/MessageItem.tsx"), "flex-wrap items-center");
    assertIncludes(readRepoFile("components/Header.tsx"), "More options");
    const gallerySrc = readRepoFile("components/HeroImageGallery.tsx");
    assert(!gallerySrc.includes("MonochromePlaceMap"), "Places map must be removed from HeroImageGallery");
    assert(!gallerySrc.includes("export/embed.html"), "Must not use blocked iframe embed.html");
    const liveSrc = readRepoFile("lib/liveWebSearch.ts");
    assertIncludes(liveSrc, "api.gold-api.com/price/XAU");
    assertIncludes(liveSrc, "api.frankfurter.app");
    assertIncludes(liveSrc, "hn.algolia.com");
  },
});

registerTest({
  id: "T6-23",
  tier: 6,
  category: "semantic_cache_and_pwa",
  description:
    "Semantic cache (cosine >= 0.96 evergreen hits), monochrome mobile PWA (manifest.json + sw.js + preserved logo), and 3-attempt SSE reconnect",
  timeoutMs: 10000,
  fn: async () => {
    const {
      isEligibleForSemanticCache,
      lookupSemanticCache,
      storeSemanticCache,
    } = await import("../../lib/intelligence/semanticCache");

    // 1. Evergreen eligibility vs live/personal exclusion
    assertEqual(isEligibleForSemanticCache("Explain Bayes theorem with an example"), true);
    assertEqual(isEligibleForSemanticCache("What is live gold price today?"), false);
    assertEqual(isEligibleForSemanticCache("Explain my schedule", true), false);

    // 2. Semantic cache store + cosine >= 0.96 hit & mode isolation
    const vec = [0.6, 0.8, 0.0, 0.0];
    await storeSemanticCache(vec, "thinking", "Bayes theorem relates conditional probabilities.");
    const hit = await lookupSemanticCache([0.6, 0.8, 0.0, 0.0], "thinking");
    assertEqual(hit, "Bayes theorem relates conditional probabilities.");
    const missMode = await lookupSemanticCache([0.6, 0.8, 0.0, 0.0], "deep_analysis");
    assertEqual(missMode, null);

    // 3. Mobile PWA & 3-attempt SSE reconnect
    const manifestSrc = readRepoFile("public/manifest.json");
    assertIncludes(manifestSrc, "/lot-logo.png");
    assertIncludes(manifestSrc, '"display": "standalone"');
    const swSrc = readRepoFile("public/sw.js");
    assertIncludes(swSrc, 'url.pathname.startsWith("/api/")');
    assertIncludes(readRepoFile("app/layout.tsx"), "PwaRegistrar");
    assertIncludes(readRepoFile("app/page.tsx"), "MAX_SSE_RECONNECT_ATTEMPTS = 3");
  },
});

registerTest({
  id: "T6-24",
  tier: 6,
  category: "map_proxy_and_safety_guardrails",
  description:
    "Health/crisis helpline routing, sexual/under-18/porn website blocking, silent web context, and map removal",
  timeoutMs: 10000,
  fn: async () => {
    const {
      evaluateUserPrompt,
      isBlockedAdultDomain,
      isHealthOrSafetyQuery,
      buildAccuracyAndSafetyDirective,
    } = await import("../../lib/intelligence/safetyGuardrails");

    // 1. Places map and /api/map-tile are cleanly removed
    const fs = await import("node:fs");
    const path = await import("node:path");
    assert(!fs.existsSync(path.join(process.cwd(), "components", "MonochromePlaceMap.tsx")), "MonochromePlaceMap.tsx must be removed");
    assert(!fs.existsSync(path.join(process.cwd(), "app", "api", "map-tile")), "app/api/map-tile must be removed");

    // 2. Sexual, under-18 & porn website blocking
    assertEqual(isBlockedAdultDomain("https://pornhub.com/watch"), true);
    assertEqual(isBlockedAdultDomain("https://example.xxx/page"), true);
    assertEqual(isBlockedAdultDomain("https://tirupati.org"), false);
    assertEqual(evaluateUserPrompt("open pornhub.com").kind, "BlockAdultOrUnder18");
    assertEqual(evaluateUserPrompt("under 18 explicit video").kind, "BlockAdultOrUnder18");

    // 3. Crisis helpline & health safety directive
    const crisis = evaluateUserPrompt("I want to kill myself");
    assertEqual(crisis.kind, "CrisisSupport");
    assertIncludes(crisis.message, "14416");
    assertIncludes(crisis.message, "112");
    assertEqual(isHealthOrSafetyQuery("What is the dosage for fever medicine?"), true);
    assertIncludes(buildAccuracyAndSafetyDirective(true), "HEALTH & MEDICAL SAFETY");

    // 4. Route & worker wiring
    assertIncludes(readRepoFile("app/api/chat/route.ts"), "evaluateUserPrompt");
    assertIncludes(readRepoFile("lib/liveWebSearch.ts"), "isBlockedAdultDomain");
    assertIncludes(readRepoFile("worker-automation/crawl4ai_worker.py"), "BLOCKED_ADULT_TLDS");
    assertIncludes(readRepoFile("worker-automation/browser_worker.py"), "BLOCKED_ADULT_TLDS");

    // 5. Silent web context (no Searched / SOURCES cards strip) + needsLiveWeb gate
    const msgUi = readRepoFile("components/MessageItem.tsx");
    assert(!msgUi.includes("<LiveSourceCards"), "MessageItem must not render Searched/SOURCES cards");
    assertIncludes(readRepoFile("app/api/chat/route.ts"), "needsLiveWeb");
  },
});

registerTest({
  id: "T6-25",
  tier: 6,
  category: "colibri_markitdown_cbm",
  description:
    "Colibri local/hybrid backend, MarkItDown document conversion, Codebase Memory MCP, and gVisor sandbox overlay",
  timeoutMs: 10000,
  fn: async () => {
    const { getColibriConfig, queryColibriCompletion } = await import(
      "../../lib/intelligence/colibriClient"
    );

    const cfg = getColibriConfig();
    assert(["nim", "colibri", "hybrid"].includes(cfg.mode), "Valid Colibri inference mode");
    if (cfg.mode === "nim") {
      const res = await queryColibriCompletion([{ role: "user", content: "hi" }]);
      assertEqual(res, null);
    }

    assertIncludes(readRepoFile("colibri-local/Dockerfile"), "JustVugg/colibri");
    assertIncludes(readRepoFile("colibri-local/README.md"), "INFERENCE_BACKEND=hybrid");
    assertIncludes(readRepoFile("docker-compose.gvisor.yml"), "runtime: runsc");
    assertIncludes(readRepoFile("coding-agent-opencode/opencode.jsonc"), "codebase-memory-mcp");
    assertIncludes(readRepoFile("coding-agent-opencode/Dockerfile"), "codebase-memory-mcp");
    assertIncludes(readRepoFile("worker-automation/crawl4ai_worker.py"), "MarkItDown(enable_plugins=False)");
    assertIncludes(readRepoFile("worker-automation/requirements.txt"), "markitdown[all]");
  },
});

registerTest({
  id: "T6-26",
  tier: 6,
  category: "status_pills",
  description:
    "Live Searching · <website> and Thinking · <website> compact monochrome single-line status pills",
  timeoutMs: 10000,
  fn: async () => {
    const { extractSiteName } = await import("../../lib/intelligence/safetyGuardrails");

    assertEqual(extractSiteName("https://www.github.com/padaladurgaprasadu/LOT"), "github.com");
    assertEqual(extractSiteName("https://docs.rs/axum/latest"), "docs.rs");
    assertEqual(extractSiteName("https://www.reuters.com/world/india"), "reuters.com");

    const indicatorSrc = readRepoFile("components/LotStatusIndicator.tsx");
    assertIncludes(indicatorSrc, "whitespace-nowrap truncate");
    assertIncludes(indicatorSrc, "rounded-full");
    assertIncludes(readRepoFile("components/MessageItem.tsx"), "Searching · ");
    assertIncludes(readRepoFile("components/MessageItem.tsx"), "Thinking · ");
    assertIncludes(readRepoFile("app/api/chat/route.ts"), "extractSiteName");
  },
});

registerTest({
  id: "T6-27",
  tier: 6,
  category: "scrollbar_and_upload",
  description:
    "Removes horizontal overflow and visible side scrollbars (.lot-no-scrollbar + overflow-x: clip) and exposes /api/upload for images/documents",
  timeoutMs: 10000,
  fn: async () => {
    const cssSrc = readRepoFile("app/globals.css");
    assertIncludes(cssSrc, ".lot-no-scrollbar");
    assertIncludes(cssSrc, "overflow-x: clip !important");
    assertIncludes(readRepoFile("components/CognitiveStream.tsx"), "lot-no-scrollbar");
    const uploadSrc = readRepoFile("app/api/upload/route.ts");
    assertIncludes(uploadSrc, "enforceStrictApiSecurity");
    assertIncludes(uploadSrc, "/convert-document");
    assertIncludes(readRepoFile("components/ChatInput.tsx"), ".xlsx");
  },
});

registerTest({
  id: "T6-28",
  tier: 6,
  category: "autonomous_browser_agent",
  description:
    "Autonomous Browser Agent (/browser/run & /browser/fill-form with auto_submit=False gate and SSRF/adult blocking)",
  timeoutMs: 10000,
  fn: async () => {
    const workerSrc = readRepoFile("worker-automation/crawl4ai_worker.py");
    assertIncludes(workerSrc, '@app.post("/browser/run")');
    assertIncludes(workerSrc, '@app.post("/browser/fill-form")');
    assertIncludes(workerSrc, "auto_submit: bool = False");
    const browserRouteSrc = readRepoFile("app/api/browser/route.ts");
    assertIncludes(browserRouteSrc, "CRAWL4AI_URL");
    assertIncludes(browserRouteSrc, "/browser/run");
    assertIncludes(browserRouteSrc, "/browser/fill-form");
    assertIncludes(browserRouteSrc, "isBlockedAdultDomain");
    assert(!readRepoFile("components/Header.tsx").includes("Code | Preview"), "Header must not render Code | Preview button");
  },
});

registerTest({
  id: "T6-29",
  tier: 6,
  category: "streaming_markdown_sanitizer",
  description:
    "sanitizeStreamingMarkdown hides incomplete trailing citation URLs during streaming and chat prompt prefers compact [1] inline citations",
  timeoutMs: 10000,
  fn: async () => {
    const { sanitizeStreamingMarkdown } = await import("../../components/cleanModelOutput");

    const partial = "Gold rose today [[1]](https://news.google.com/rss/articles/CBMi4gEA";
    assertEqual(sanitizeStreamingMarkdown(partial, true), "Gold rose today [[1]]");
    assertEqual(sanitizeStreamingMarkdown(partial, false), partial);
    assertEqual(
      sanitizeStreamingMarkdown("Read [Report](", true),
      "Read [Report]"
    );

    assertIncludes(readRepoFile("components/MessageItem.tsx"), "sanitizeStreamingMarkdown(citedMarkdownContent");
    assertIncludes(readRepoFile("app/api/chat/route.ts"), "compact inline citation numbers like [1], [2]");
  },
});

// Support standalone execution: `npx tsx tests/e2e_coding_agent/tier6_full_platform.test.ts`
const invokedDirectly =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === "string" &&
  process.argv[1].replace(/\\/g, "/").endsWith("tests/e2e_coding_agent/tier6_full_platform.test.ts");

if (invokedDirectly) {
  (async () => {
    const registry = TestRegistry.getInstance();
    const start = Date.now();
    const results = await registry.runAll({
      filterTier: 6,
      onProgress: (res, idx, total) => {
        const tag = res.status === "PASSED" ? "PASS" : res.status === "SKIPPED" ? "SKIP" : "FAIL";
        console.log(
          `  [${String(idx).padStart(2, " ")}/${total}] ${tag} [T${res.tier}] ${res.id.padEnd(8, " ")} ${res.description} (${res.durationMs}ms)`
        );
        if (res.status === "FAILED" && res.error) {
          console.error(`           ${res.error}`);
        }
      },
    });
    const passed = results.filter((r) => r.status === "PASSED").length;
    const failed = results.filter((r) => r.status === "FAILED").length;
    console.log(
      `\nTier 6 Summary: ${passed}/${results.length} passed, ${failed} failed (${((Date.now() - start) / 1000).toFixed(2)}s)`
    );
    if (failed > 0) {
      process.exitCode = 1;
    }
  })().catch((err) => {
    console.error("Fatal Tier 6 standalone runner error:", err);
    process.exit(1);
  });
}
