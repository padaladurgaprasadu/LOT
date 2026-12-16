/**
 * LOT Unified Chat & Execution API Gateway Route (app/api/chat/route.ts)
 *
 * Implements Milestone 4 (R4):
 * Unifies all platform and intelligence subsystems into a single deterministic,
 * zero-crash production endpoint:
 * 1. Resilient Input Parsing & Validation:
 *    - Validates JSON payload, detects malformed JSON and empty objects/arrays (HTTP 400).
 * 2. Platform Services Integration:
 *    - Session verification via `verifySession(request)`.
 *    - Sliding-window rate limiting via `checkRateLimit(session.sessionId, 30, 60000)`.
 *    - HTTP 429 with standard headers (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`).
 * 3. Query Intent Classification:
 *    - Deterministic sub-millisecond classification across 8 intents via `classifyQueryIntent`.
 * 4. Verified Live Web Grounding:
 *    - Multi-source grounding (Jina, Google News, Wikipedia) via `performWebGrounding`.
 * 5. Multi-Provider Failover Rotation:
 *    - Automatic rotation across NVIDIA NIM -> Groq -> OpenRouter -> Sovereign Zero-Key fallback.
 *    - Zero HTTP 500 guarantee even when API keys are absent or providers fail.
 * 6. Artifact & Action Extraction:
 *    - Self-contained React artifacts, structured PCB JSON, and autonomous action payloads.
 * 7. Deterministic Response:
 *    - Clean JSON response or Server-Sent Events stream with session and rate-limit headers.
 */

import { NextResponse } from "next/server";
import { verifySession, SessionContext } from "@/lib/platform/auth";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import { classifyQueryIntent, IntentClassification, QueryIntent } from "@/lib/intelligence/queryRouter";
import { performWebGrounding, WebSearchResult } from "@/lib/intelligence/webSearch";
import {
  executeModelWithFailover,
  synthesizeLocalDiagnostic,
  ModelResponse,
} from "@/lib/intelligence/modelRotation";
import {
  extractReactArtifact,
  extractPcbSpecification,
  extractAutonomousAction,
  ReactAppArtifact,
  PcbSpecification,
  AutonomousActionPayload,
} from "@/lib/agents/lotCodeEngine";
import OpenAI from "openai";
import { buildInfiniteContext } from "@/lib/contextManager";
import { planAgentSwarmPipeline, LOT_DOMAIN_AGENTS } from "@/lib/lotSwarmOrchestrator";
import { executeInstantWebSearch, LiveSource } from "@/lib/liveWebSearch";
import { rewriteSearchQuery } from "@/lib/queryRewriter";
import { extractDeepPages } from "@/lib/deepExtractor";
import {
  NIM_CODING_CANDIDATES,
  NIM_DEEP_CANDIDATES,
  NIM_EVERYDAY_CANDIDATES,
  VERIFIED_NIM_MODELS,
  getNimApiKeyPool,
} from "@/lib/intelligence/nimCatalog";
import {
  normalizeIndicText,
  preRerankSources,
  sanitizeUntrustedWebText,
  verifyAndDeduplicateSources,
} from "@/lib/intelligence/policyGuard";
import { compressSnippetsForQuery } from "@/lib/intelligence/contextCompressor";
import {
  chunkText,
  classifyFile,
  LearnedSkill,
  selectRelevantSkills,
} from "@/lib/scannerEngine";
import {
  extractDocumentTextServer,
  loadLearnedSkillsServer,
} from "@/lib/scannerServer";
import {
  saveCloudMemoryWithToken,
  searchCloudMemoriesWithToken,
} from "@/lib/intelligence/cloudMemoryServer";
import {
  extractPublicUrlsFromText,
  extractYouTubeVideoId,
  fetchDirectWebUrlSource,
  fetchYouTubeVideoSource,
  searchYouTubeSources,
  shouldSearchYouTube,
} from "@/lib/intelligence/urlAndYoutubeExtractor";
import { SearchFocusMode } from "@/lib/queryRewriter";
import { buildEditorialDiagramDirective } from "@/lib/diagrams/diagramCatalog";
import {
  hasEnabledMcpConfig,
  runBoundedMcpToolResolution,
  type McpExecutedToolObservation,
} from "@/lib/agent/nativeToolClient";
import type { McpRuntimeConfig, McpServerStatus } from "@/lib/mcp/mcpRegistry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ChatApiRequest {
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
  sessionId?: string;
  model?: string;
  modelOverride?: string;
  mode?: string;
  enableGrounding?: boolean;
  forceWebSearch?: boolean;
  deepResearch?: boolean;
  searchFocus?: SearchFocusMode;
  portableMemories?: string[];
  stream?: boolean;
  customPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  editorialDiagram?: boolean;
  diagramSkin?: "dark" | "terminal";
  summary?: string;
  existingSummary?: string;
  attachment?: {
    name?: string;
    type?: string;
    dataUrl?: string;
    extractedText?: string;
    scanKind?: "Image" | "Document" | "PlainOrCode";
  };
  learnedSkills?: Array<Partial<LearnedSkill>>;
  mcpConfig?: McpRuntimeConfig;
}

export interface ChatApiResponse {
  message: string;
  intent: QueryIntent;
  modelUsed: string;
  provider: string;
  searchResults?: WebSearchResult[];
  sources?: LiveSource[];
  queries?: string[];
  summary?: string;
  artifacts?: {
    reactApp?: ReactAppArtifact | null;
    pcbSpec?: PcbSpecification | null;
    autonomousAction?: AutonomousActionPayload | null;
  };
}

/**
 * GET /api/chat
 * Deterministically returns 405 Method Not Allowed
 */
export async function GET(): Promise<Response> {
  return NextResponse.json(
    { error: "Method Not Allowed. Use POST /api/chat." },
    { status: 405, headers: { Allow: "POST" } }
  );
}

/**
 * POST /api/chat
 * Unified zero-crash chat & execution endpoint
 */
export async function POST(req: Request): Promise<Response> {
  const reqStart = Date.now();

  try {
    // 1. Input Handling & Resilience
    let rawText: string;
    try {
      rawText = await req.text();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload" },
        { status: 400 }
      );
    }

    if (!rawText || !rawText.trim()) {
      return NextResponse.json(
        { error: "Invalid JSON payload" },
        { status: 400 }
      );
    }

    let body: any;
    try {
      body = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload" },
        { status: 400 }
      );
    }

    // Check for empty body object {} or non-object payload
    if (!body || typeof body !== "object" || Object.keys(body).length === 0) {
      return NextResponse.json(
        { error: "Invalid JSON payload" },
        { status: 400 }
      );
    }

    // Validate messages array (must have at least 1 message)
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return NextResponse.json(
        { error: "Invalid messages payload: messages must be a non-empty array" },
        { status: 400 }
      );
    }

    for (const m of body.messages) {
      if (!m || typeof m !== "object" || typeof m.role !== "string" || typeof m.content !== "string") {
        return NextResponse.json(
          { error: "Each message must have a string role and string content" },
          { status: 400 }
        );
      }
    }

    // 2. Strict Platform Security Gate: Origin Integrity + Auth + Distributed IP/User Limits
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "chat",
      requireAuth: false,
      authRpm: 30,
      guestRpm: 12,
      guestHourlyLimit: 15,
    });
    if (!security.ok) {
      return security.response;
    }

    const session: SessionContext = await verifySession(req);
    const sessionId =
      security.auth?.userId ||
      session.sessionId;
    const rateHeaders = security.rateHeaders;

    // 3. Intent Classification (with NFKC Indic/Hinglish normalization)
    const rawMessages: Array<{ role: string; content: string }> = body.messages;
    const lastUserMsg = [...rawMessages].reverse().find((m) => m.role === "user")?.content || "";
    const query = typeof lastUserMsg === "string" ? normalizeIndicText(lastUserMsg) : "";
    const mode = typeof body.mode === "string" ? body.mode : undefined;

    const intentClassification: IntentClassification = classifyQueryIntent(query, mode);

    const nimPool = getNimApiKeyPool();
    const apiKey = nimPool[0];
    const openaiClient = apiKey
      ? new OpenAI({
          baseURL: "https://integrate.api.nvidia.com/v1",
          apiKey: apiKey.trim(),
        })
      : null;

    // Current Indian Standard Time (IST) timestamp
    const currentDateTime = new Date().toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      dateStyle: "full",
      timeStyle: "short",
    });

    // 4. Fast 0ms Live Clock Check (India IST default + World Timezones)
    const timeQueryMatch =
      /^(what('?s| is)?\s+(the\s+)?)?(current\s+)?(time(\s+now)?|date(\s+today)?|today('?s)?\s+date)(\s+(in|at|for)\s+([a-z\s]+?))?(\s+(right\s+now|today|now))?[\s!?.]*$/i.exec(
        query
      );
    const isIndiaTimeQuery = Boolean(timeQueryMatch);

    const resolveClockAnswer = (): string => {
      const placeRaw = (timeQueryMatch?.[9] || "").trim().toLowerCase();
      const tzMap: Array<[RegExp, string, string]> = [
        [/andhra\s*pradesh|\bap\b|vijayawada|visakhapatnam|tirupati/, "Asia/Kolkata", "Andhra Pradesh (IST, UTC+5:30)"],
        [/hyderabad|telangana/, "Asia/Kolkata", "Hyderabad / Telangana (IST, UTC+5:30)"],
        [/delhi|mumbai|bangalore|bengaluru|chennai|kolkata|india|\bist\b|^$/, "Asia/Kolkata", "India (IST, UTC+5:30)"],
        [/new\s*york|est|edt|eastern|nyc|\bus\b|\busa\b/, "America/New_York", "New York (ET)"],
        [/san\s*francisco|los\s*angeles|pst|pdt|california|pacific/, "America/Los_Angeles", "San Francisco / Los Angeles (PT)"],
        [/london|\buk\b|england|britain|\bgmt\b|\bbst\b/, "Europe/London", "London (UK)"],
        [/dubai|\buae\b|abu\s*dhabi/, "Asia/Dubai", "Dubai (GST, UTC+4)"],
        [/singapore|\bsgt\b/, "Asia/Singapore", "Singapore (SGT, UTC+8)"],
        [/tokyo|japan|\bjst\b/, "Asia/Tokyo", "Tokyo (JST, UTC+9)"],
        [/sydney|australia/, "Australia/Sydney", "Sydney (AET)"],
        [/utc/, "UTC", "Coordinated Universal Time (UTC)"],
      ];
      let timeZone = "Asia/Kolkata";
      let placeLabel = "India (IST, UTC+5:30)";
      for (const [rx, tz, label] of tzMap) {
        if (rx.test(placeRaw)) {
          timeZone = tz;
          placeLabel = label;
          break;
        }
      }
      const now = new Date();
      const time12 = now
        .toLocaleTimeString("en-IN", {
          timeZone,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true,
        })
        .toUpperCase();
      const time24 = now.toLocaleTimeString("en-GB", {
        timeZone,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      });
      const dateStr = now.toLocaleDateString("en-IN", {
        timeZone,
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
      return `The current time in **${placeLabel}** is **${time12}** (${time24}).\n\n- **Date**: ${dateStr}\n- **Time Zone**: ${timeZone}`;
    };

    // Autonomous Conversational Query Rewriter, Direct Pasted URL & YouTube Reader, and Live Web Search
    const searchFocus: SearchFocusMode =
      body.searchFocus === "dev" || body.searchFocus === "hardware" || body.searchFocus === "news"
        ? body.searchFocus
        : "all";
    const forceWebSearch = body.forceWebSearch === true || body.enableGrounding === true;
    const pastedUrls = extractPublicUrlsFromText(query).slice(0, 4);
    const hasPastedUrls = pastedUrls.length > 0;
    const wantsYoutubeDiscovery = shouldSearchYouTube(query);
    const isCodeModeNoSearch =
      !forceWebSearch &&
      !hasPastedUrls &&
      !wantsYoutubeDiscovery &&
      !/\b(latest|current|today|now|2025|2026|2027|release|version|breaking|changelog|deprecated)\b/i.test(query) &&
      (/^\[(Coder Mode|Debug & Self-Heal|AUTONOMOUS SELF-HEAL)\]/i.test(query) ||
        intentClassification.intent === "APP_PREVIEW" ||
        intentClassification.intent === "PCB_HARDWARE" ||
        intentClassification.intent === "PYTHON_WASM");

    const attachment = body.attachment && typeof body.attachment === "object" ? body.attachment : undefined;
    const attachmentName = typeof attachment?.name === "string" ? attachment.name : "attachment";
    const attachmentType = typeof attachment?.type === "string" ? attachment.type : "";
    const attachmentDataUrl = typeof attachment?.dataUrl === "string" ? attachment.dataUrl : "";
    const attachmentKind = attachment ? classifyFile(attachmentName, attachmentType) : null;
    const hasImageAttachment = Boolean(attachment && attachmentKind === "Image" && attachmentDataUrl);

    const isSimpleGreeting =
      !attachment &&
      /^(hi|hello|hey|greetings|good\s+(morning|afternoon|evening|day)|hola|howdy|sup)\b[!.? ]*$/i.test(query);
    const isStreaming = body.stream === true || req.headers.get("accept") === "text/event-stream";

    const resolveSearchAndContext = async (
      onStage?: (phase: "searching" | "thinking", queries?: string[]) => void
    ) => {
      let liveSources: LiveSource[] = [];
      let rewrittenQueries: string[] = [];

      if (
        query &&
        !isIndiaTimeQuery &&
        (!isCodeModeNoSearch || hasPastedUrls || wantsYoutubeDiscovery) &&
        !isSimpleGreeting
      ) {
        try {
          let directSources: LiveSource[] = [];
          let youtubeSources: LiveSource[] = [];

          const strippedQuery = query.replace(/https?:\/\/[^\s<>"'`]+/gi, " ").replace(/\s+/g, " ").trim();
          const needsMoreBeyondPasted =
            !hasPastedUrls ||
            forceWebSearch ||
            wantsYoutubeDiscovery ||
            /\b(compare|versus|vs\.?|alternative|more sources|verify|fact check|latest news)\b/i.test(
              strippedQuery
            );

          if (hasPastedUrls) {
            onStage?.("searching", pastedUrls);
            rewrittenQueries.push(...pastedUrls);
          }

          const directPromise: Promise<LiveSource[]> = hasPastedUrls
            ? Promise.all(
                pastedUrls.map(async (u) => {
                  const fetched = extractYouTubeVideoId(u)
                    ? await fetchYouTubeVideoSource(u)
                    : await fetchDirectWebUrlSource(u, query);
                  return fetched
                    ? { ...fetched, snippet: sanitizeUntrustedWebText(fetched.snippet) }
                    : null;
                })
              ).then((arr) => arr.filter((x): x is LiveSource => Boolean(x)))
            : Promise.resolve([]);

          const ytQueryBase = strippedQuery || query;
          const ytPromise: Promise<LiveSource[]> =
            wantsYoutubeDiscovery && ytQueryBase
              ? searchYouTubeSources(ytQueryBase, 3).then((list) =>
                  list.map((src) => ({
                    ...src,
                    snippet: sanitizeUntrustedWebText(src.snippet),
                  }))
                )
              : Promise.resolve([]);

          const rewritePromise = needsMoreBeyondPasted
            ? rewriteSearchQuery({
                client: openaiClient,
                messages: rawMessages,
                forceWebSearch,
                searchFocus,
              })
            : Promise.resolve({ needsSearch: false, queries: [] as string[], topic: "general" as const });

          const [resolvedDirect, resolvedYt, rewritePlan] = await Promise.all([
            directPromise,
            ytPromise,
            rewritePromise,
          ]);
          directSources = resolvedDirect;
          youtubeSources = resolvedYt;

          // If pasted URLs couldn't be fetched directly (e.g. strict bot protection), fall back to web search
          const runWebSearch =
            (rewritePlan.needsSearch && rewritePlan.queries.length > 0) ||
            (hasPastedUrls && directSources.length === 0);
          const effectiveQueries =
            rewritePlan.queries.length > 0
              ? rewritePlan.queries
              : hasPastedUrls && directSources.length === 0
              ? pastedUrls
              : [];

          let verifiedWebSources: LiveSource[] = [];
          if (runWebSearch && effectiveQueries.length > 0) {
            rewrittenQueries = Array.from(new Set([...rewrittenQueries, ...effectiveQueries]));
            onStage?.("searching", rewrittenQueries);
            const searchOutputs = await Promise.all(
              effectiveQueries.map((q) => executeInstantWebSearch(q, { focus: searchFocus }))
            );

            const rawCollected: LiveSource[] = [];
            for (const out of searchOutputs) {
              for (const src of out.sources) {
                rawCollected.push({
                  ...src,
                  snippet: sanitizeUntrustedWebText(src.snippet),
                });
              }
            }
            verifiedWebSources = await verifyAndDeduplicateSources(query, rawCollected, 5);

            // Skip redundant scraping only when live ticker sources already carry verified numeric quotes
            const isTickerPageQuery =
              rewritePlan.topic === "live_ticker" ||
              /\b(gold|silver|price|rate|stock|nifty|sensex|btc|usd|petrol|diesel|weather)\b/i.test(query);
            const hasLiveNumericQuote = verifiedWebSources.some(
              (s) => s.liveVerified || /[₹$€£°]\s*\d|\b\d{1,3}(?:,\d{2,3})+\b/.test(s.snippet)
            );
            const extractTargets = verifiedWebSources
              .map((s) => s.url)
              .filter((u) => !/news\.google\.com\/rss\//i.test(u))
              .slice(0, 3);

            if (
              verifiedWebSources.length > 0 &&
              !(isTickerPageQuery && hasLiveNumericQuote) &&
              extractTargets.length > 0
            ) {
              try {
                const extracted = await Promise.race([
                  extractDeepPages(extractTargets, query),
                  new Promise<never[]>((resolve) => setTimeout(() => resolve([]), 4500)),
                ]);
                const extractedMap = new Map(extracted.map((p) => [p.url, p.content]));
                verifiedWebSources = verifiedWebSources.map((s) => {
                  const full = extractedMap.get(s.url);
                  if (!full) return s;
                  const compactExtract = compressSnippetsForQuery(query, full, 1600).text;
                  return {
                    ...s,
                    snippet: `${s.snippet}\n\n[Extracted Page Details]:\n${compactExtract}`.slice(0, 2200),
                  };
                });
              } catch {}
            }
          }

          // Merge user-pasted primary URLs -> discovered YouTube sources -> verified web links
          const mergedMap = new Map<string, LiveSource>();
          for (const src of [...directSources, ...youtubeSources, ...verifiedWebSources]) {
            const key = src.videoId ? `yt:${src.videoId}` : src.url.toLowerCase();
            if (!mergedMap.has(key)) {
              mergedMap.set(key, src);
            }
          }
          liveSources = Array.from(mergedMap.values()).slice(0, 6);
        } catch (searchErr) {
          console.warn("[LOT CHAT] Live search error, falling back:", searchErr);
        }
      }

      let searchResults: WebSearchResult[] = [];
      const shouldGround =
        !isIndiaTimeQuery &&
        !isCodeModeNoSearch &&
        (intentClassification.requiresWebSearch || forceWebSearch);
      if (liveSources.length === 0 && shouldGround && query) {
        onStage?.("searching", [query]);
        try {
          searchResults = await performWebGrounding(query);
        } catch (groundingErr) {
          console.warn("[LOT CHAT] Grounding search failed gracefully:", groundingErr);
          searchResults = [];
        }
      }

      onStage?.("thinking", rewrittenQueries);

      // Master System Prompt (Guarantees Sharp Answers + Zero URL Hallucinations)
    const masterSystemPrompt = `You are LOT, an elite AI assistant and agentic coding OS.
Current Date & Time (IST): ${currentDateTime}

Follow these strict rules in every response:

1. STRUCTURE & QUALITY:
   - Start directly with a clear, high-value, structured answer.
   - NEVER narrate your internal thought process, prompt rules, or formatting plan (e.g., NEVER write "The user is asking...", "I need to output a HERO tag...", or "Provide follow-ups at the end.").
   - Use clean Markdown: bold key terms, structured bullet points, and numbered steps.
   - For code, always write complete, production-ready code inside language-tagged code blocks (e.g. \`\`\`python, \`\`\`tsx).
   - When explaining system architectures, workflows, state machines, or processes, you can include clean \`\`\`mermaid diagrams (\`flowchart TD\`, \`sequenceDiagram\`, \`erDiagram\`) — quote node labels containing parentheses or special characters.
   - For multi-term math equations or derivations, use standard \`$$...$$\` display blocks or \`$...$\` inline LaTeX (escape literal dollar amounts as \\$100).

2. STRICT URL & LINK RULES (NO BROKEN OR HALLUCINATED LINKS):
   - NEVER invent, guess, or construct URLs from memory.
   - ONLY use the exact "Verified URL" provided in the search grounding section.
   - Format every link strictly as clean Markdown: [Source Name](https://exact-verified-url.com) or [[1]](https://exact-verified-url.com)
   - Never put punctuation (dots, commas, brackets) immediately touching a raw URL.
   - If no Verified URL is available in context, only mention well-known main domains (like https://github.com or https://react.dev) without deep paths.

3. CONCISE, ACCURATE & ENGLISH-ONLY:
   - Keep answers sharp, factual, and strictly grounded in real-world knowledge.
   - Always respond strictly in clean, fluent English. Never use non-English scripts or transliterated regional-language prose.

4. HERO IMAGE RULE (STRICT):
   - ONLY if the user is specifically asking about a real-world geographical PLACE (city, temple, state, country), a famous PERSON, a physical MONUMENT/LANDMARK, an ANIMAL, or a FOOD DISH, output \`[HERO: PLACE | Canonical Name]\` (or \`PERSON\`, \`MONUMENT\`, \`ANIMAL\`, \`DISH\`) on the very first line (e.g. \`[HERO: PLACE | Tirupati]\`, \`[HERO: PERSON | A. P. J. Abdul Kalam]\`).
   - NEVER output a \`[HERO: ...]\` tag for programming, coding (\`for loop\`, \`if else\`, \`Python\`, etc.), software, tutorials (\`how to...\`), math, science concepts, or general chat.

5. FOLLOW-UP QUESTIONS RULE:
   - At the very end of EVERY response, after your conclusion, always provide exactly 3 short, smart follow-up questions that the user might want to ask next to go deeper into the topic.
   - Format them strictly on the final line like this:
   [FOLLOWUPS: First follow-up question? | Second follow-up question? | Third follow-up question?]`;

    const baseSystemPrompt = body.customPrompt && typeof body.customPrompt === "string"
      ? `${masterSystemPrompt}\n\n[USER CUSTOM INSTRUCTION]:\n${body.customPrompt}`
      : masterSystemPrompt;

    // Intent-Driven Domain Agent Specialization:
    let domainDirective = "";
    try {
      const detectedPipeline = planAgentSwarmPipeline(query);
      if (detectedPipeline.length > 0 && detectedPipeline[0] !== "lot_code_lead") {
        const primaryAgent = LOT_DOMAIN_AGENTS[detectedPipeline[0]];
        if (primaryAgent) {
          domainDirective = `\n\n[ACTIVE DOMAIN SPECIALIST: ${primaryAgent.name} (${primaryAgent.badge})]:\n${primaryAgent.systemInstruction}`;
        }
      }
    } catch {
      // Gracefully continue with base prompt if parsing fails
    }

    if (body.editorialDiagram === true) {
      domainDirective += buildEditorialDiagramDirective(
        query,
        body.diagramSkin === "terminal" ? "terminal" : "dark"
      );
    }

    let groundingSystemContent = "";
    if (liveSources.length > 0) {
      const liveSnippet = liveSources
        .map(
          (s, idx) =>
            `[${idx + 1}] Title: ${s.title}${s.authorName ? ` | Channel: ${s.authorName}` : ""}${s.publishedDate ? ` (${s.publishedDate})` : ""}\nURL: ${s.url}\nDomain: ${s.domain}\nExtract:\n${s.snippet}`
        )
        .join("\n\n---\n\n");

      const hasLiveTickerNumbers = liveSources.some((s) =>
        /[₹$€£°]\s*\d|\b\d{1,3}(?:,\d{2,3})+\b|\b\d{2,6}\.\d+\b/.test(s.snippet)
      );
      const isTickerQueryForPrompt =
        /\b(gold|silver|price|rate|stock|nifty|sensex|btc|bitcoin|usd|petrol|diesel|weather|temperature)\b/i.test(query);
      const missingNumbersGuard =
        isTickerQueryForPrompt && !hasLiveTickerNumbers
          ? `\n7. STRICT NO-FABRICATION GATE: None of the retrieved snippets above contain verified live numeric figures. DO NOT invent, estimate, or output prices/rates/temperatures from training memory. Explicitly state that live numeric quotes were unavailable from the current search results and share only the verified source links.`
          : "";

      groundingSystemContent = `\n\n[LIVE REAL-TIME WEB GROUNDING DATA - FETCHED RIGHT NOW (${currentDateTime})]:
${liveSnippet}

STRICT CITATION & ACCURACY RULES:
1. Treat the live search context above as the primary source of truth over your training memory.
2. Cross-verify numbers, dates, and entity names across the retrieved sources before stating them. Do NOT mix units (per gram vs per 10 grams, USD vs INR) or extrapolate unstated figures.
3. When answering live rates, prices, or financial queries (such as gold/silver rates, taxes, or RBI figures), ONLY quote figures explicitly grounded in the retrieved extracts above (24K, 22K, 18K per 1 gram and 10 grams in ₹ INR — if a source quotes per 1 gram, 10 grams = 1g × 10), city/regional rates if available in the sources, and a clean Markdown table. Never substitute old memorized figures.
4. Cite facts inline using exact numbered Markdown links like [[1]](exact-url) ONLY when that source's retrieved extract directly verifies the claim or number.
5. NEVER invent, modify, or hallucinate URLs or numbers. Only use exact URLs and figures from the search results above; if a requested figure is absent across sources, explicitly state it was not found.
6. Prioritize the most recent timestamps when multiple sources provide conflicting information.${missingNumbersGuard}`;
    } else if (searchResults && searchResults.length > 0) {
      const groundingSnippet = searchResults
        .map(
          (res, idx) =>
            `Title: ${res.title}\nVerified URL: ${res.url}\nSnippet: ${res.snippet}`
        )
        .join("\n\n");

      groundingSystemContent = `\n\n[VERIFIED REAL-TIME GROUNDING - USE ONLY THESE EXACT URLS IF LINKS ARE NEEDED]:\n${groundingSnippet}\n\nStrictly adhere to the verified URLs above. NEVER invent or hallucinate URLs.`;
    }

      // Unified Doc/File/Image Scanner Context Injection
      let attachmentContextBlock = "";
      if (attachment && attachmentKind !== "Image") {
        let extractedDocText =
          typeof attachment.extractedText === "string" ? attachment.extractedText.trim() : "";
        let needsVisionOcr = false;

        if (!extractedDocText && attachmentDataUrl) {
          const parsedDoc = await extractDocumentTextServer(attachmentName, attachmentDataUrl);
          extractedDocText = parsedDoc.text;
          needsVisionOcr = parsedDoc.needsVisionOcr;
        }

        if (extractedDocText) {
          const docChunks = chunkText(attachmentName, "workspace_docs", extractedDocText, 1200, 120).slice(0, 6);
          const formattedChunks = docChunks
            .map((c) => `[Chunk ${c.chunkIndex + 1}]:\n${c.text}`)
            .join("\n\n");
          attachmentContextBlock = `\n\n[SCANNED FILE CONTEXT (${attachmentName})]:\n${formattedChunks}\n\nAnswer accurately based on this extracted file content.`;
        } else if (needsVisionOcr) {
          attachmentContextBlock = `\n\n[SCANNED FILE NOTE (${attachmentName})]: This document appears to be a scanned/image-based PDF with minimal embedded text. Ask the user to attach a page image/screenshot if verbatim visual OCR is needed.`;
        }
      } else if (hasImageAttachment) {
        attachmentContextBlock = `\n\n[LOT-1 VISION MODE ACTIVE]: Inspect the attached image (${attachmentName}) thoroughly. Extract any visible text, tables, formulas, receipts, code, or circuit details accurately.`;
      }

      // Autonomous Self-Learning Memory (gated verified rules only)
      const serverSkills = loadLearnedSkillsServer(sessionId);
      const clientSkills: LearnedSkill[] = Array.isArray(body.learnedSkills)
        ? body.learnedSkills
            .filter(
              (s: Partial<LearnedSkill> | null | undefined): s is Partial<LearnedSkill> & {
                rule: string;
                triggerPattern: string;
              } =>
                Boolean(s && typeof s.rule === "string" && typeof s.triggerPattern === "string")
            )
            .map(
              (
                s: Partial<LearnedSkill> & { rule: string; triggerPattern: string },
                idx: number
              ): LearnedSkill => ({
                id: s.id || `client_${idx}`,
                userId: s.userId || sessionId,
                namespace: s.namespace || "learned_skills",
                triggerPattern: s.triggerPattern,
                rule: s.rule,
                verifiedBy:
                  s.verifiedBy && (s.verifiedBy as string) !== "Unverified"
                    ? s.verifiedBy
                    : "UserThumbsUp",
                createdAt: s.createdAt || Date.now(),
              })
            )
        : [];
      const mergedSkills = [...clientSkills, ...serverSkills];
      const matchedSkills = selectRelevantSkills(mergedSkills, query, 3);
      const learnedSkillBlock =
        matchedSkills.length > 0
          ? `\n\n[VERIFIED LEARNED SKILLS FROM PRIOR SESSIONS]:\n${matchedSkills
              .map((s, i) => `${i + 1}. (${s.verifiedBy}) ${s.rule}`)
              .join("\n")}`
          : "";

      // Cross-device semantic pgvector memory recall + portable client memory + explicit save ("remember that ...")
      const portableMemories: string[] = Array.isArray(body.portableMemories)
        ? body.portableMemories
            .filter((m: unknown): m is string => typeof m === "string" && m.trim().length > 0)
            .map((m: string) => m.trim().slice(0, 360))
            .slice(0, 12)
        : [];
      const recalledMemories: string[] = [];
      const rawAuthHeader = req.headers.get("authorization") || req.headers.get("Authorization") || "";
      const bearerToken = rawAuthHeader.toLowerCase().startsWith("bearer ")
        ? rawAuthHeader.slice(7).trim()
        : "";
      if (session.isAuthenticated && session.userId && bearerToken) {
        const memorySaveMatch = query.match(
          /^(?:please\s+)?(?:remember(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?|save\s+to\s+memory[:\s]+)\s*(.+)$/i
        );
        if (memorySaveMatch && memorySaveMatch[1]?.trim().length >= 4) {
          saveCloudMemoryWithToken(bearerToken, session.userId, memorySaveMatch[1].trim(), {
            source: "chat_explicit",
          }).catch(() => {});
        }
        if (query.length >= 6) {
          const recalled = await searchCloudMemoriesWithToken(
            bearerToken,
            session.userId,
            query,
            3,
            0.28
          );
          for (const m of recalled) {
            if (m.content && !recalledMemories.includes(m.content)) {
              recalledMemories.push(m.content);
            }
          }
        }
      }
      for (const pm of portableMemories) {
        if (!recalledMemories.includes(pm)) {
          recalledMemories.push(pm);
        }
      }
      const semanticMemoryBlock =
        recalledMemories.length > 0
          ? `\n\n[USER MEMORY & PREFERENCES]:\n${recalledMemories
              .slice(0, 10)
              .map((m, i) => `${i + 1}. ${m}`)
              .join("\n")}`
          : "";

      let mcpMeta: { servers: McpServerStatus[]; executedTools: McpExecutedToolObservation[] } | null = null;
      let mcpContextBlock = "";
      if (hasEnabledMcpConfig(body.mcpConfig)) {
        try {
          const mcpResolution = await runBoundedMcpToolResolution({
            messages: rawMessages as Array<{ role: "user" | "assistant" | "system"; content: string }>,
            mcpConfig: body.mcpConfig,
            model: body.model || body.modelOverride,
            maxRounds: 3,
            toolTimeoutMs: 12_000,
          });
          mcpMeta = {
            servers: mcpResolution.servers,
            executedTools: mcpResolution.executedTools,
          };
          if (mcpResolution.executedTools.length > 0) {
            const formattedObs = mcpResolution.executedTools
              .map(
                (t, idx) =>
                  `[${idx + 1}] Server: ${t.serverName} | Tool: ${t.originalName} | Status: ${t.ok ? "ok" : "error"}\nArgs: ${JSON.stringify(t.arguments)}\nOutput:\n${t.output}`
              )
              .join("\n\n---\n\n");
            mcpContextBlock = `\n\n[REMOTE MCP TOOL RESULTS (GROUNDED)]:\n${formattedObs}\n\nUse these verified MCP outputs to answer accurately. Do not fabricate MCP outputs not shown above.`;
          } else if (mcpResolution.openAiTools.length > 0) {
            mcpContextBlock = `\n\n[CONNECTED REMOTE MCP SERVERS]: ${mcpResolution.servers
              .filter((s) => s.ok)
              .map((s) => `${s.name} (${s.toolCount} tools)`)
              .join(", ")}.`;
          }
        } catch (mcpErr) {
          console.warn("[LOT CHAT] Bounded MCP resolution skipped:", mcpErr);
        }
      }

      const fullSystemPrompt =
        baseSystemPrompt +
        domainDirective +
        groundingSystemContent +
        attachmentContextBlock +
        learnedSkillBlock +
        semanticMemoryBlock +
        mcpContextBlock;

      const { optimizedMessages, updatedSummary } = await buildInfiniteContext(
        openaiClient,
        fullSystemPrompt,
        rawMessages as any,
        body.summary || body.existingSummary || ""
      );

      // Attach multimodal image_url to final user message when an image is attached
      if (hasImageAttachment && attachmentDataUrl) {
        for (let idx = optimizedMessages.length - 1; idx >= 0; idx--) {
          if (optimizedMessages[idx].role === "user") {
            const textPart =
              typeof optimizedMessages[idx].content === "string" && optimizedMessages[idx].content.trim()
                ? optimizedMessages[idx].content
                : "Scan this image thoroughly: extract readable text/tables verbatim (OCR) and answer clearly.";
            (optimizedMessages[idx] as any).content = [
              { type: "text", text: textPart },
              { type: "image_url", image_url: { url: attachmentDataUrl } },
            ];
            break;
          }
        }
      }

      return {
        liveSources,
        searchResults,
        rewrittenQueries,
        updatedSummary,
        modelMessages: optimizedMessages,
        mcpMeta,
      };
    };

    // Fast-path: True Instant SSE Stream (0ms initial status -> real-time search/thinking -> tokens)
    if (isStreaming) {
      const rawModel = body.model || body.modelOverride || "";
      const isCodingIntent =
        isCodeModeNoSearch ||
        intentClassification.intent === "APP_PREVIEW" ||
        intentClassification.intent === "PCB_HARDWARE" ||
        intentClassification.intent === "PYTHON_WASM";
      const isDeepIntent =
        intentClassification.intent === "ACADEMIC_RESEARCH" ||
        intentClassification.requiresWebSearch === true ||
        body.deepResearch === true;

      const modeCandidates = hasImageAttachment
        ? [
            VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL,
            VERIFIED_NIM_MODELS.FLAGSHIP_BACKUP,
          ]
        : isCodingIntent
        ? NIM_CODING_CANDIDATES
        : isDeepIntent
        ? NIM_DEEP_CANDIDATES
        : NIM_EVERYDAY_CANDIDATES;

      const deprecatedAliases = new Set([
        "meta/llama-3.3-70b-instruct",
        "meta/llama-3.1-8b-instruct",
        "google/gemma-4-31b-it",
        "moonshotai/kimi-k3.1-pro",
        "nvidia/nemotron-3-ultra-550b-a55b",
      ]);

      const preferredModel = isIndiaTimeQuery
        ? "LOT Server Clock (IST)"
        : hasImageAttachment
        ? VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL
        : rawModel && !deprecatedAliases.has(rawModel)
        ? rawModel
        : modeCandidates[0];
      const encoder = new TextEncoder();

      const stream = new ReadableStream({
        async start(controller) {
          try {
            const emitStatus = (phase: "searching" | "thinking", queries?: string[]) => {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: "status", phase, queries: queries || [] })}\n\n`
                )
              );
            };

            if (
              !isIndiaTimeQuery &&
              (!isCodeModeNoSearch || hasPastedUrls || wantsYoutubeDiscovery) &&
              !isSimpleGreeting &&
              (hasPastedUrls || wantsYoutubeDiscovery || forceWebSearch || intentClassification.requiresWebSearch)
            ) {
              emitStatus("searching", hasPastedUrls ? pastedUrls : [query]);
            } else {
              emitStatus("thinking");
            }

            const { liveSources, searchResults, rewrittenQueries, updatedSummary, modelMessages, mcpMeta } =
              await resolveSearchAndContext(emitStatus);

            const uiSources = (liveSources || []).map((s) => ({
              title: s.title,
              url: s.url,
              domain: s.domain,
              publishedDate: s.publishedDate,
              snippet: (s.snippet || "").slice(0, 260),
              ...(s.videoId ? { videoId: s.videoId } : {}),
              ...(s.thumbnailUrl ? { thumbnailUrl: s.thumbnailUrl } : {}),
              ...(s.authorName ? { authorName: s.authorName } : {}),
            }));

            // 1. Emit metadata immediately once grounding resolves
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  type: "metadata",
                  intent: intentClassification.intent,
                  searchResults: searchResults || [],
                  sources: uiSources,
                  queries: rewrittenQueries || [],
                  summary: updatedSummary,
                  ...(mcpMeta ? { mcpTools: mcpMeta } : {}),
                })}\n\n`
              )
            );

            // 2. Stream verified live source cards to UI immediately before model starts typing
            if (uiSources.length > 0) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    choices: [
                      {
                        delta: {
                          content: `[LOT_SOURCES]${JSON.stringify({
                            queries: rewrittenQueries,
                            sources: uiSources,
                          })}[/LOT_SOURCES]\n`,
                        },
                      },
                    ],
                  })}\n\n`
                )
              );
            }

            let accumulatedContent = "";

            if (isIndiaTimeQuery) {
              const timeAnswer = resolveClockAnswer();
              const tokens = timeAnswer.match(/\S+\s*/g) || [timeAnswer];
              for (const t of tokens) {
                accumulatedContent += t;
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      choices: [{ delta: { content: t } }],
                    })}\n\n`
                  )
                );
              }
            } else if (isSimpleGreeting && (intentClassification.intent === "CHAT" || !mode || mode === "chat")) {
              const greetingText = "Hello! I am LOT, your autonomous AI and agentic coding OS. How can I help you today? You can ask me to write code, design circuits, inspect research papers, or automate workflows.";
              const words = greetingText.split(" ");
              for (const word of words) {
                const token = word + " ";
                accumulatedContent += token;
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      choices: [{ delta: { content: token } }],
                    })}\n\n`
                  )
                );
                await new Promise((r) => setTimeout(r, 20));
              }
            } else {
              // Direct NVIDIA NIM Real-Time Streaming with Verified Candidate Failover
              const candidates = [preferredModel, ...modeCandidates].filter(
                (v, i, a) => Boolean(v) && a.indexOf(v) === i
              );

              let contentStarted = false;

              if (apiKey && apiKey.trim().length > 0) {
                for (let i = 0; i < candidates.length; i++) {
                  if (contentStarted) break;
                  const candidate = candidates[i];
                  let timeoutId: NodeJS.Timeout | null = null;
                  let candidateStreamActive = false;
                  try {
                    const nimController = new AbortController();
                    const timeoutDuration = i === 0 ? 12000 : 8000;
                    timeoutId = setTimeout(() => {
                      if (!candidateStreamActive) {
                        console.warn(`[LOT CHAT] Candidate ${candidate} queued > ${timeoutDuration}ms. Auto-switching to fast fallback...`);
                        nimController.abort();
                      }
                    }, timeoutDuration);

                    const isEditorialRequest = body.editorialDiagram === true;
                    const allowVisibleReasoning =
                      !isEditorialRequest &&
                      (isCodingIntent ||
                        body.deepResearch === true ||
                        intentClassification.intent === "ACADEMIC_RESEARCH");
                    const nimPayload: Record<string, any> = {
                      model: candidate,
                      messages: modelMessages,
                      temperature:
                        typeof body.temperature === "number"
                          ? body.temperature
                          : liveSources.length > 0
                          ? 0.1
                          : 0.3,
                      max_tokens:
                        typeof body.maxTokens === "number"
                          ? body.maxTokens
                          : isEditorialRequest
                          ? 6144
                          : 4096,
                      stream: true,
                    };
                    if (!allowVisibleReasoning && candidate.includes("nemotron")) {
                      nimPayload.chat_template_kwargs = { enable_thinking: false };
                    }

                    const nimRes = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
                      method: "POST",
                      headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${apiKey.trim()}`,
                      },
                      body: JSON.stringify(nimPayload),
                      signal: nimController.signal,
                    });

                    if (nimRes.ok && nimRes.body) {
                      const reader = nimRes.body.getReader();
                      const decoder = new TextDecoder();
                      let sseBuffer = "";
                      let insideHiddenThink = false;
                      let thinkTail = "";

                      const stripInlineThinkChunk = (chunk: string): string => {
                        if (allowVisibleReasoning) return chunk;
                        let buf = thinkTail + chunk;
                        thinkTail = "";
                        let out = "";
                        while (buf.length > 0) {
                          if (insideHiddenThink) {
                            const endIdx = buf.toLowerCase().indexOf("</think>");
                            if (endIdx === -1) {
                              if (buf.length > 8) thinkTail = buf.slice(-8);
                              buf = "";
                            } else {
                              insideHiddenThink = false;
                              buf = buf.slice(endIdx + 8);
                            }
                          } else {
                            const startIdx = buf.toLowerCase().indexOf("<think>");
                            if (startIdx === -1) {
                              const partialStart = buf.lastIndexOf("<");
                              if (partialStart !== -1 && "<think>".startsWith(buf.slice(partialStart).toLowerCase())) {
                                out += buf.slice(0, partialStart);
                                thinkTail = buf.slice(partialStart);
                              } else {
                                out += buf;
                              }
                              buf = "";
                            } else {
                              out += buf.slice(0, startIdx);
                              insideHiddenThink = true;
                              buf = buf.slice(startIdx + 7);
                            }
                          }
                        }
                        return out;
                      };

                      while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;

                        sseBuffer += decoder.decode(value, { stream: true });
                        const lines = sseBuffer.split("\n");
                        sseBuffer = lines.pop() || "";

                        for (const line of lines) {
                          const trimmed = line.trim();
                          if (!trimmed || !trimmed.startsWith("data: ")) continue;
                          const dataStr = trimmed.replace(/^data:\s*/, "");
                          if (dataStr === "[DONE]") continue;

                          try {
                            const parsed = JSON.parse(dataStr);
                            const reasoningChunk = parsed.choices?.[0]?.delta?.reasoning_content || "";
                            if (reasoningChunk && allowVisibleReasoning) {
                              if (!candidateStreamActive && timeoutId) {
                                clearTimeout(timeoutId);
                              }
                              candidateStreamActive = true;
                              controller.enqueue(
                                encoder.encode(
                                  `data: ${JSON.stringify({
                                    type: "reasoning",
                                    delta: reasoningChunk,
                                  })}\n\n`
                                )
                              );
                            }

                            const rawTextChunk = parsed.choices?.[0]?.delta?.content || "";
                            const textChunk = rawTextChunk ? stripInlineThinkChunk(rawTextChunk) : "";

                            if (textChunk) {
                              if (!candidateStreamActive && timeoutId) {
                                clearTimeout(timeoutId);
                              }
                              candidateStreamActive = true;
                              if (textChunk.trim().length > 0) {
                                contentStarted = true;
                              }
                              accumulatedContent += textChunk;
                              controller.enqueue(
                                encoder.encode(
                                  `data: ${JSON.stringify({
                                    choices: [{ delta: { content: textChunk } }],
                                  })}\n\n`
                                )
                              );
                            }
                          } catch {}
                        }
                      }
                      if (timeoutId) clearTimeout(timeoutId);
                      if (contentStarted && accumulatedContent.trim().length > 0) break;
                      console.warn(`[LOT CHAT] Candidate ${candidate} ended without visible content; rotating to next candidate...`);
                    } else {
                      if (timeoutId) clearTimeout(timeoutId);
                    }
                  } catch (candidateErr) {
                    if (timeoutId) clearTimeout(timeoutId);
                    if (contentStarted && accumulatedContent.trim().length > 0) break;
                    console.warn(`[LOT CHAT] Upstream candidate ${candidate} failed/timed out, rotating immediately:`, candidateErr);
                  }
                }
              }

              // Fallback to local diagnostic synthesizer if remote didn't emit visible content
              if (!contentStarted || !accumulatedContent.trim()) {
                const fallbackResponse = synthesizeLocalDiagnostic(modelMessages, { preferredModel });
                accumulatedContent = fallbackResponse.content;
                const tokens = accumulatedContent.match(/\S+\s*/g) || [accumulatedContent];
                for (const t of tokens) {
                  controller.enqueue(
                    encoder.encode(
                      `data: ${JSON.stringify({
                        choices: [{ delta: { content: t } }],
                      })}\n\n`
                    )
                  );
                  await new Promise((r) => setTimeout(r, 20));
                }
              }
            }

            // 2. Extract artifacts and emit actionCard / artifacts after text stream completes
            let reactApp: ReactAppArtifact | null = null;
            let pcbSpec: PcbSpecification | null = null;
            let autonomousAction: AutonomousActionPayload | null = null;

            try { reactApp = extractReactArtifact(accumulatedContent); } catch {}
            try { pcbSpec = extractPcbSpecification(accumulatedContent); } catch {}
            try { autonomousAction = extractAutonomousAction(accumulatedContent); } catch {}

            if (autonomousAction) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    type: "actionCard",
                    actionCard: autonomousAction,
                  })}\n\n`
                )
              );
            }

            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  type: "artifacts",
                  artifacts: {
                    reactApp: reactApp || null,
                    pcbSpec: pcbSpec || null,
                    autonomousAction: autonomousAction || null,
                  },
                })}\n\n`
              )
            );

            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          } catch (streamErr) {
            console.error("[LOT CHAT] Streaming pipeline error:", streamErr);
            try { controller.close(); } catch {}
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          ...rateHeaders,
          "X-Session-Id": sessionId,
          "X-LOT-Model": preferredModel,
          "X-LOT-Provider": "nvidia",
          "X-LOT-Intent": intentClassification.intent,
          "X-LOT-Latency-Ms": String(Date.now() - reqStart),
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    // Non-Streaming Path (Used for direct API calls, tests, & webhooks)
    const { liveSources, searchResults, rewrittenQueries, updatedSummary, modelMessages, mcpMeta } =
      await resolveSearchAndContext();

    let modelResponse: ModelResponse;
    if (isIndiaTimeQuery) {
      modelResponse = {
        content: resolveClockAnswer(),
        modelUsed: "LOT Server Clock",
        provider: "sovereign",
        fallbackOccurred: false,
      };
    } else if (isSimpleGreeting && (intentClassification.intent === "CHAT" || !mode || mode === "chat")) {
      modelResponse = {
        content: "Hello! I am LOT, your autonomous AI and agentic coding OS. How can I help you today? You can ask me to write code, design circuits, inspect research papers, or automate workflows.",
        modelUsed: "nvidia/nemotron-3-ultra-550b-a55b",
        provider: "nvidia",
        fallbackOccurred: false,
      };
    } else {
      try {
        const rawModel = body.model || body.modelOverride;
        const targetModel =
          rawModel && rawModel !== "meta/llama-3.3-70b-instruct" && rawModel !== "meta/llama-3.1-8b-instruct"
            ? rawModel
            : "nvidia/nemotron-3-ultra-550b-a55b";
        modelResponse = await executeModelWithFailover(modelMessages, {
          preferredModel: targetModel,
          temperature: typeof body.temperature === "number" ? body.temperature : 0.3,
          maxTokens: typeof body.maxTokens === "number" ? body.maxTokens : 4096,
        });
      } catch (execErr) {
        console.warn("[LOT CHAT] Remote failover error, synthesizing local sovereign response:", execErr);
        modelResponse = synthesizeLocalDiagnostic(modelMessages, {
          preferredModel: body.model || body.modelOverride || "nvidia/nemotron-3-ultra-550b-a55b",
        });
      }
    }

    // 6. Artifact & Action Extraction (Non-Streaming)
    let reactApp: ReactAppArtifact | null = null;
    let pcbSpec: PcbSpecification | null = null;
    let autonomousAction: AutonomousActionPayload | null = null;

    try {
      reactApp = extractReactArtifact(modelResponse.content);
    } catch (e) {
      console.warn("[LOT CHAT] React artifact extraction error:", e);
    }

    try {
      pcbSpec = extractPcbSpecification(modelResponse.content);
    } catch (e) {
      console.warn("[LOT CHAT] PCB spec extraction error:", e);
    }

    try {
      autonomousAction = extractAutonomousAction(modelResponse.content);
    } catch (e) {
      console.warn("[LOT CHAT] Autonomous action extraction error:", e);
    }

    const artifacts = {
      reactApp: reactApp || null,
      pcbSpec: pcbSpec || null,
      autonomousAction: autonomousAction || null,
    };

    // 7. Deterministic JSON Response Construction
    const responseHeaders: Record<string, string> = {
      ...rateHeaders,
      "X-Session-Id": sessionId,
      "X-LOT-Model": modelResponse.modelUsed,
      "X-LOT-Provider": modelResponse.provider,
      "X-LOT-Intent": intentClassification.intent,
      "X-LOT-Latency-Ms": String(Date.now() - reqStart),
    };

    // Clean JSON Response
    const formattedMessage =
      liveSources.length > 0 && !modelResponse.content.includes("[LOT_SOURCES]")
        ? `[LOT_SOURCES]${JSON.stringify({
            queries: rewrittenQueries,
            sources: liveSources,
          })}[/LOT_SOURCES]\n${modelResponse.content}`
        : modelResponse.content;

    const responsePayload: ChatApiResponse = {
      message: formattedMessage,
      intent: intentClassification.intent,
      modelUsed: modelResponse.modelUsed,
      provider: modelResponse.provider,
      searchResults: searchResults || [],
      sources: liveSources || [],
      queries: rewrittenQueries || [],
      summary: updatedSummary,
      artifacts,
      ...(mcpMeta ? { mcpTools: mcpMeta } : {}),
    };

    return NextResponse.json(responsePayload, {
      status: 200,
      headers: responseHeaders,
    });
  } catch (fatalErr: any) {
    console.error("[LOT CHAT] Fatal error trapped gracefully:", fatalErr);

    // Guaranteed zero-500 response
    const fallback = synthesizeLocalDiagnostic([{ role: "user", content: "System Recovery" }]);
    return NextResponse.json(
      {
        message: fallback.content,
        intent: "CHAT",
        modelUsed: fallback.modelUsed,
        provider: fallback.provider,
        searchResults: [],
        artifacts: { reactApp: null, pcbSpec: null, autonomousAction: null },
      },
      {
        status: 200,
        headers: {
          "X-Session-Id": "sess_fallback",
          "X-LOT-Provider": "sovereign",
        },
      }
    );
  }
}
