/**
 * TIER 6: Full Platform E2E Verification Suite (T6-01 .. T6-12)
 * Covers:
 *  - MCP Client, Registry & SSRF Guardrails + /api/mcp gateway validation
 *  - Open-Higgsfield Cinema Studio presets, deterministic storyboard fallback, SVG previews & /api/cinema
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

const CINEMA_KEY_ENV_VARS = [
  ...NIM_ENV_KEYS,
  "HF_TOKEN",
  "HUGGINGFACE_API_KEY",
  "FAL_KEY",
  "REPLICATE_API_TOKEN",
] as const;

const ROUTE_PATH_TO_FILE: Record<string, string> = {
  "/api/mcp": "app/api/mcp/route.ts",
  "/api/cinema": "app/api/cinema/route.ts",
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
// T6-04 .. T6-06: Open-Higgsfield Cinema Studio
// ============================================================================

registerTest({
  id: "T6-04",
  tier: TIER_6,
  feature: "Open-Higgsfield Cinema Presets & SVG",
  description: "higgsfieldStudio exports camera bodies, lenses, apertures, motions, rig normalization, and valid SVG keyframe previews",
  fn: async () => {
    const cinemaMod = await loadContractModule<Record<string, any>>("lib/cinema/higgsfieldStudio.ts", [
      "CAMERA_BODIES",
      "LENS_PRESETS",
      "FOCAL_LENGTHS",
      "APERTURES",
      "MOTION_PRESETS",
      "ASPECT_RATIOS",
      "CINEMA_PRESETS",
      "normalizeRigConfig",
      "generateStoryboardKeyframeSvg",
      "svgToDataUrl",
    ]);

    for (const body of ["70mm Film", "Full-Frame Cine", "S35 Digital", "16mm Film"]) {
      assertIncludes(cinemaMod.CAMERA_BODIES, body, `Missing camera body ${body}`);
    }
    for (const lens of ["Anamorphic", "Extreme Macro", "70s Cinema Prime", "Compact Tilt"]) {
      assertIncludes(cinemaMod.LENS_PRESETS, lens, `Missing lens preset ${lens}`);
    }
    for (const ap of ["f/1.4", "f/2.0", "f/2.8", "f/4.0", "f/5.6", "f/8.0", "f/11"]) {
      assertIncludes(cinemaMod.APERTURES, ap, `Missing aperture ${ap}`);
    }
    for (const motion of ["Crash Zoom", "Tracking Shot", "FPV Drone Sweep", "Crane", "Snorricam"]) {
      assertIncludes(cinemaMod.MOTION_PRESETS, motion, `Missing motion preset ${motion}`);
    }

    const normalized = cinemaMod.normalizeRigConfig({
      cameraBody: "70mm Film",
      lens: "70s Cinema Prime",
      focalLength: "50mm",
      aperture: "f/1.4",
      motionPreset: "Crash Zoom",
      aspectRatio: "16:9",
    });
    assertEqual(normalized.cameraBody, "70mm Film");
    assertEqual(normalized.lens, "70s Cinema Prime");
    assertEqual(normalized.aperture, "f/1.4");
    assertEqual(normalized.motionPreset, "Crash Zoom");

    const fallbackRig = cinemaMod.normalizeRigConfig({
      cameraBody: "InvalidCamera",
      lens: "InvalidLens",
    });
    assertEqual(fallbackRig.cameraBody, "Full-Frame Cine");
    assertEqual(fallbackRig.lens, "Anamorphic");

    const svg = cinemaMod.generateStoryboardKeyframeSvg(
      {
        shotNumber: 1,
        title: "Neon Rain & Horizon <Shot>",
        cameraBody: "70mm Film",
        lens: "Anamorphic",
        focalLength: "35mm",
        aperture: "f/2.0",
        motionPreset: "FPV Drone Sweep",
        lighting: "Rim backlit mist",
        visualPrompt: "Solitary courier crossing wet tarmac",
      },
      "2.39:1"
    );
    assertIncludes(svg, "<svg", "SVG preview must contain <svg root");
    assertIncludes(svg, "</svg>", "SVG preview must be properly closed");
    assertIncludes(svg, "70MM FILM", "SVG HUD must include camera body");
    assertIncludes(svg, "FPV DRONE SWEEP", "SVG HUD must include motion preset");
    assertIncludes(svg, "&lt;Shot&gt;", "SVG preview must XML-escape special characters");

    const dataUrl = cinemaMod.svgToDataUrl(svg);
    assert(dataUrl.startsWith("data:image/svg+xml;utf8,"), "svgToDataUrl must return UTF-8 SVG data URL");
  },
});

registerTest({
  id: "T6-05",
  tier: TIER_6,
  feature: "Open-Higgsfield Storyboard & Media Fallback",
  description: "planCinemaStoryboard deterministic fallback and generateCinemaMedia storyboard_svg preview work cleanly",
  fn: async () => {
    const cinemaMod = await loadContractModule<Record<string, any>>("lib/cinema/higgsfieldStudio.ts", [
      "planCinemaStoryboard",
      "generateCinemaMedia",
      "getCinemaJobStatus",
    ]);

    await withClearedEnv(CINEMA_KEY_ENV_VARS, async () => {
      const plan = await cinemaMod.planCinemaStoryboard({
        prompt: "Astronaut walking across obsidian salt flats at dusk",
        cameraBody: "70mm Film",
        lens: "Anamorphic",
        focalLength: "35mm",
        aperture: "f/2.0",
        motionPreset: "Tracking Shot",
        aspectRatio: "2.39:1",
        shotsCount: 4,
        referenceNotes: "Charcoal flight suit, amber visor reflection",
      });

      assertEqual(plan.plannerMode, "deterministic_fallback");
      assertEqual(plan.shotsCount, 4);
      assertEqual(plan.shots.length, 4);
      assertIncludes(plan.continuityLock, "Charcoal flight suit");

      for (let i = 0; i < plan.shots.length; i++) {
        const shot = plan.shots[i];
        assertEqual(shot.shotNumber, i + 1);
        assertEqual(shot.cameraBody, "70mm Film");
        assertEqual(shot.lens, "Anamorphic");
        assertIncludes(shot.svgPreview, "<svg");
        assert(shot.svgDataUrl.startsWith("data:image/svg+xml;utf8,"), "Each shot must have svgDataUrl");
      }

      const job = await cinemaMod.generateCinemaMedia({
        prompt: "Obsidian salt flats monolith reveal",
        cameraBody: "16mm Film",
        lens: "Extreme Macro",
        aperture: "f/1.4",
        motionPreset: "Crane",
      });

      assertEqual(job.status, "completed");
      assertEqual(job.mode, "storyboard_svg");
      assertEqual(job.provider, "storyboard_svg");
      assertTrue(job.isFallbackPreview);
      assertEqual(job.mediaType, "image/svg+xml");
      assertIncludes(job.svgMarkup, "<svg");
      assert(job.previewDataUrl.startsWith("data:image/svg+xml;utf8,"));

      const polled = await cinemaMod.getCinemaJobStatus(job.jobId);
      assertDefined(polled, "getCinemaJobStatus must return generated job");
      assertEqual(polled.jobId, job.jobId);
      assertEqual(polled.status, "completed");
    });
  },
});

registerTest({
  id: "T6-06",
  tier: TIER_6,
  feature: "Open-Higgsfield Cinema API (/api/cinema)",
  description: "/api/cinema enforces 401/400/403 and returns 200 for presets, storyboard plan, and svg generation",
  fn: async () => {
    const getUnauth = await invokePlatformRoute("/api/cinema", { method: "GET" });
    assertEqual(getUnauth.status, 401, "GET /api/cinema without auth must return 401");

    const postUnauth = await invokePlatformRoute("/api/cinema", {
      method: "POST",
      body: { action: "plan", prompt: "Rainy neon alley" },
    });
    assertEqual(postUnauth.status, 401, "POST /api/cinema without auth must return 401");

    const auth = await getAuthBundleForApi();

    const getPresets = await invokePlatformRoute("/api/cinema", {
      method: "GET",
      headers: { Cookie: auth.cookieHeader },
    });
    assertEqual(getPresets.status, 200, "Authenticated GET /api/cinema must return 200");
    const presetsJson = (await getPresets.json()) as any;
    assertDefined(presetsJson.presets?.cameraBodies, "GET /api/cinema must return presets.cameraBodies");
    assertIncludes(presetsJson.providers, "storyboard_svg");

    const missingJob = await invokePlatformRoute("/api/cinema?jobId=nonexistent_t6_job", {
      method: "GET",
      headers: { Cookie: auth.cookieHeader },
    });
    assertEqual(missingJob.status, 404, "GET /api/cinema?jobId=nonexistent must return 404");

    const badOrigin = await invokePlatformRoute("/api/cinema", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader, Origin: "https://evil.attacker.example" },
      body: { action: "plan", prompt: "Test" },
    });
    assertEqual(badOrigin.status, 403, "POST /api/cinema untrusted Origin must return 403");

    const badAction = await invokePlatformRoute("/api/cinema", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { action: "invalid_action", prompt: "Test" },
    });
    assertEqual(badAction.status, 400, "POST /api/cinema invalid action must return 400");

    const missingPrompt = await invokePlatformRoute("/api/cinema", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { action: "plan", prompt: "   " },
    });
    assertEqual(missingPrompt.status, 400, "POST /api/cinema empty prompt must return 400");

    const statusMissingId = await invokePlatformRoute("/api/cinema", {
      method: "POST",
      headers: { Cookie: auth.cookieHeader },
      body: { action: "status" },
    });
    assertEqual(statusMissingId.status, 400, "POST /api/cinema status without jobId must return 400");

    await withClearedEnv(CINEMA_KEY_ENV_VARS, async () => {
      const planRes = await invokePlatformRoute("/api/cinema", {
        method: "POST",
        headers: { Cookie: auth.cookieHeader },
        body: {
          action: "plan",
          prompt: "Clockwork observatory opening under aurora",
          cameraBody: "70mm Film",
          lens: "Anamorphic",
          shotsCount: 3,
        },
      });
      assertEqual(planRes.status, 200, "Authenticated POST /api/cinema plan must return 200");
      const planJson = (await planRes.json()) as any;
      assertTrue(planJson.ok);
      assertEqual(planJson.action, "plan");
      assertEqual(planJson.plan?.shots?.length, 3);
      assertIncludes(planJson.plan.shots[0].svgPreview, "<svg");

      const genRes = await invokePlatformRoute("/api/cinema", {
        method: "POST",
        headers: { Cookie: auth.cookieHeader },
        body: {
          action: "generate",
          prompt: "Clockwork observatory dome",
          provider: "storyboard_svg",
        },
      });
      assertEqual(genRes.status, 200, "Authenticated POST /api/cinema generate must return 200");
      const genJson = (await genRes.json()) as any;
      assertTrue(genJson.ok);
      assertEqual(genJson.job?.mode, "storyboard_svg");
      assertIncludes(genJson.job?.svgMarkup, "<svg");

      const statusRes = await invokePlatformRoute("/api/cinema", {
        method: "POST",
        headers: { Cookie: auth.cookieHeader },
        body: { action: "status", jobId: genJson.job.jobId },
      });
      assertEqual(statusRes.status, 200, "POST /api/cinema status for created job must return 200");
      const statusJson = (await statusRes.json()) as any;
      assertEqual(statusJson.jobId, genJson.job.jobId);
    });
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
