/**
 * lib/agent/browserUseEngine.ts
 * LOT AI Autonomous Browser-Use Agent Engine.
 * - Extracts live DOM / interactive elements from real target URLs via Jina Reader + direct HTTP fetch
 * - Plans multi-step browser actions using NVIDIA NIM (`VERIFIED_NIM_MODELS`)
 * - Enforces stateful 3-Tier Human-in-the-Loop (HITL) approval gates for sensitive/transactional actions
 * - Surfaces explicit degraded status when local Playwright Chromium FastAPI server is unavailable
 */

import crypto from "node:crypto";
import {
  NIM_BASE_URL,
  VERIFIED_NIM_MODELS,
  getNimApiKeyPool,
} from "@/lib/intelligence/nimCatalog";

export interface InteractiveElement {
  index: number;
  tagName: string;
  role: string;
  text: string;
  href?: string;
  selector: string;
  isClickable: boolean;
  isInput: boolean;
  placeholder?: string;
}

export interface BrowserActionStep {
  step: number;
  timestamp: number;
  thought: string;
  action: "NAVIGATE" | "CLICK" | "INPUT" | "SCROLL" | "EXTRACT" | "HITL_GATE" | "COMPLETE";
  targetElementIndex?: number;
  targetUrl?: string;
  inputValue?: string;
  status: "running" | "success" | "paused_hitl" | "failed";
  screenshotUrl?: string;
  detail: string;
}

export interface BrowserCheckoutCardData {
  id: string;
  service: string;
  title: string;
  items: Array<{ name: string; qty: number; price: string }>;
  subtotal: string;
  taxes_fees: string;
  total: string;
  delivery_address: string;
  status: "pending_review" | "authorized" | "rejected";
}

export interface BrowserUseSession {
  sessionId: string;
  task: string;
  currentUrl: string;
  status: "idle" | "navigating" | "acting" | "awaiting_hitl" | "completed" | "error";
  interactiveElements: InteractiveElement[];
  steps: BrowserActionStep[];
  checkoutCard?: BrowserCheckoutCardData;
  viewportScreenshot?: string;
  degraded?: boolean;
  mode?: "fastapi-playwright" | "jina-fetch-degraded";
  extractedMarkdown?: string;
  planSummary?: string;
  message?: string;
}

export interface BrowserHitlRecord {
  id: string;
  sessionId: string;
  userId: string;
  task: string;
  targetUrl: string;
  reason: string;
  status: "pending_review" | "authorized" | "rejected";
  createdAt: number;
  updatedAt: number;
}

const hitlRegistry = new Map<string, BrowserHitlRecord>();

export function createBrowserHitlChallenge(params: {
  sessionId: string;
  userId: string;
  task: string;
  targetUrl: string;
  reason: string;
}): BrowserHitlRecord {
  const id = `hitl_${crypto.randomBytes(8).toString("hex")}`;
  const now = Date.now();
  const record: BrowserHitlRecord = {
    id,
    sessionId: params.sessionId,
    userId: params.userId,
    task: params.task,
    targetUrl: params.targetUrl,
    reason: params.reason,
    status: "pending_review",
    createdAt: now,
    updatedAt: now,
  };
  if (hitlRegistry.size > 500) {
    const oldestKey = hitlRegistry.keys().next().value;
    if (oldestKey) hitlRegistry.delete(oldestKey);
  }
  hitlRegistry.set(id, record);
  return record;
}

export function getBrowserHitlRecord(cardId: string): BrowserHitlRecord | null {
  return hitlRegistry.get(cardId) || null;
}

export function authorizeBrowserHitl(
  cardId: string,
  userId: string,
  decision: "authorized" | "rejected"
): { ok: boolean; statusCode: number; record?: BrowserHitlRecord; error?: string } {
  const existing = hitlRegistry.get(cardId);
  if (!existing) {
    return { ok: false, statusCode: 404, error: "HITL challenge ID not found or expired." };
  }
  if (existing.userId !== userId) {
    return { ok: false, statusCode: 403, error: "Forbidden: HITL challenge belongs to another user." };
  }
  existing.status = decision;
  existing.updatedAt = Date.now();
  hitlRegistry.set(cardId, existing);
  return { ok: true, statusCode: 200, record: existing };
}

function isSafePublicUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "169.254.169.254" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses user prompt to determine initial seed URL and domain context
 */
export function inferTargetUrl(task: string): { url: string; service: string; isOrder: boolean } {
  const explicitUrlMatch = task.match(/https?:\/\/[^\s"'<>)]+/i);
  if (explicitUrlMatch) {
    const raw = explicitUrlMatch[0];
    try {
      const parsed = new URL(raw);
      return {
        url: parsed.toString(),
        service: parsed.hostname,
        isOrder: /\b(checkout|pay|purchase|buy|order|book|submit|delete)\b/i.test(task),
      };
    } catch {
      // Fall through to domain inference
    }
  }

  const p = task.toLowerCase();
  const isTransactional = /\b(checkout|pay|purchase|buy|order|book|submit)\b/i.test(p);

  if (p.includes("github") || p.includes("repo") || p.includes("pull request")) {
    return { url: "https://github.com", service: "GitHub", isOrder: isTransactional };
  }
  if (p.includes("amazon") || p.includes("shop") || p.includes("price")) {
    return { url: "https://www.amazon.com", service: "Amazon", isOrder: isTransactional };
  }
  if (p.includes("wikipedia") || p.includes("wiki")) {
    return { url: "https://en.wikipedia.org", service: "Wikipedia", isOrder: false };
  }
  if (p.includes("arxiv") || p.includes("paper")) {
    return { url: "https://arxiv.org", service: "ArXiv", isOrder: false };
  }

  return {
    url: `https://duckduckgo.com/?q=${encodeURIComponent(task)}`,
    service: "Web Search",
    isOrder: isTransactional,
  };
}

function decodeHtmlText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function parseElementsFromHtml(html: string, baseUrl: string): InteractiveElement[] {
  const elements: InteractiveElement[] = [];
  let idx = 1;

  const inputRegex = /<input\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = inputRegex.exec(html)) !== null && elements.length < 18) {
    const attrs = match[1];
    const typeMatch = attrs.match(/\btype=["']([^"']+)["']/i);
    if (typeMatch?.[1]?.toLowerCase() === "hidden") continue;
    const nameMatch = attrs.match(/\bname=["']([^"']+)["']/i);
    const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
    const placeholderMatch = attrs.match(/\bplaceholder=["']([^"']+)["']/i);
    const selector = idMatch
      ? `input#${idMatch[1]}`
      : nameMatch
        ? `input[name="${nameMatch[1]}"]`
        : `input[type="${typeMatch?.[1] || "text"}"]`;
    elements.push({
      index: idx++,
      tagName: "input",
      role: typeMatch?.[1]?.toLowerCase() === "search" ? "searchbox" : "textbox",
      text: placeholderMatch?.[1] || nameMatch?.[1] || "Input field",
      selector,
      isClickable: true,
      isInput: true,
      placeholder: placeholderMatch?.[1],
    });
  }

  const buttonRegex = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
  while ((match = buttonRegex.exec(html)) !== null && elements.length < 24) {
    const attrs = match[1];
    const text = decodeHtmlText(match[2]).slice(0, 80);
    if (!text) continue;
    const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
    const selector = idMatch ? `button#${idMatch[1]}` : `button:has-text("${text.slice(0, 32)}")`;
    elements.push({
      index: idx++,
      tagName: "button",
      role: "button",
      text,
      selector,
      isClickable: true,
      isInput: false,
    });
  }

  const linkRegex = /<a\b([^>]*href=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi;
  while ((match = linkRegex.exec(html)) !== null && elements.length < 30) {
    const rawHref = match[2].trim();
    const text = decodeHtmlText(match[3]).slice(0, 80);
    if (!text || !rawHref || rawHref.startsWith("javascript:")) continue;
    let resolvedHref = rawHref;
    try {
      resolvedHref = new URL(rawHref, baseUrl).toString();
    } catch {
      continue;
    }
    elements.push({
      index: idx++,
      tagName: "a",
      role: "link",
      text,
      href: resolvedHref,
      selector: `a[href="${rawHref.slice(0, 80)}"]`,
      isClickable: true,
      isInput: false,
    });
  }

  return elements;
}

function parseElementsFromMarkdown(markdown: string, baseUrl: string): InteractiveElement[] {
  const elements: InteractiveElement[] = [];
  const linkRegex = /\[([^\]]{2,80})\]\((https?:\/\/[^\s)]+)\)/g;
  let match: RegExpExecArray | null;
  let idx = 1;
  while ((match = linkRegex.exec(markdown)) !== null && elements.length < 25) {
    const text = match[1].trim();
    const href = match[2].trim();
    if (!text) continue;
    elements.push({
      index: idx++,
      tagName: "a",
      role: "link",
      text,
      href,
      selector: `a[href="${href.slice(0, 80)}"]`,
      isClickable: true,
      isInput: false,
    });
  }
  if (elements.length === 0 && markdown.trim().length > 0) {
    elements.push({
      index: 1,
      tagName: "main",
      role: "document",
      text: markdown.trim().slice(0, 80),
      href: baseUrl,
      selector: "main",
      isClickable: false,
      isInput: false,
    });
  }
  return elements;
}

/**
 * Extracts real interactive DOM elements from HTML/Markdown when supplied, without fabricating fake sites.
 */
export function generateInteractiveElementTree(
  url: string,
  _task: string,
  htmlOrMarkdown?: string
): InteractiveElement[] {
  if (!htmlOrMarkdown) return [];
  if (/<[a-z][\s\S]*>/i.test(htmlOrMarkdown)) {
    return parseElementsFromHtml(htmlOrMarkdown, url);
  }
  return parseElementsFromMarkdown(htmlOrMarkdown, url);
}

async function fetchLiveDomAndMarkdown(targetUrl: string): Promise<{
  ok: boolean;
  title: string;
  markdown: string;
  elements: InteractiveElement[];
  error?: string;
}> {
  if (!isSafePublicUrl(targetUrl)) {
    return {
      ok: false,
      title: targetUrl,
      markdown: "",
      elements: [],
      error: "Blocked private or non-HTTP(S) URL.",
    };
  }

  // 1. Direct HTML fetch for real DOM element extraction
  let htmlElements: InteractiveElement[] = [];
  let pageTitle = targetUrl;
  let directText = "";
  let directError = "";

  try {
    const res = await fetch(targetUrl, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; LOT-BrowserUse/1.0)",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const html = await res.text();
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (titleMatch) pageTitle = decodeHtmlText(titleMatch[1]) || targetUrl;
      htmlElements = parseElementsFromHtml(html, targetUrl);
      directText = decodeHtmlText(
        html
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
      ).slice(0, 6000);
    } else {
      directError = `HTTP ${res.status}`;
    }
  } catch (err: any) {
    directError = err?.message || "Direct HTTP fetch failed";
  }

  // 2. Jina Reader extraction for clean markdown
  let jinaMarkdown = "";
  let jinaError = "";
  try {
    const headers: Record<string, string> = {
      Accept: "text/plain",
      "X-Timeout": "5",
      "User-Agent": "LOT-OS-BrowserUse/1.0",
    };
    if (process.env.JINA_API_KEY) {
      headers.Authorization = `Bearer ${process.env.JINA_API_KEY}`;
    }
    const jinaRes = await fetch(`https://r.jina.ai/${targetUrl}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(6000),
    });
    if (jinaRes.ok) {
      jinaMarkdown = (await jinaRes.text()).replace(/\n{3,}/g, "\n\n").trim().slice(0, 8000);
    } else {
      jinaError = `Jina HTTP ${jinaRes.status}`;
    }
  } catch (err: any) {
    jinaError = err?.message || "Jina Reader unreachable";
  }

  const combinedMarkdown = jinaMarkdown || directText;
  const elements =
    htmlElements.length > 0
      ? htmlElements
      : jinaMarkdown
        ? parseElementsFromMarkdown(jinaMarkdown, targetUrl)
        : [];

  if (!combinedMarkdown && elements.length === 0) {
    return {
      ok: false,
      title: pageTitle,
      markdown: "",
      elements: [],
      error: [directError, jinaError].filter(Boolean).join("; ") || "Target page unreachable",
    };
  }

  return {
    ok: true,
    title: pageTitle,
    markdown: combinedMarkdown,
    elements,
  };
}

async function planActionsWithNim(
  task: string,
  targetUrl: string,
  pageTitle: string,
  markdown: string,
  elements: InteractiveElement[]
): Promise<{
  planSummary: string;
  plannedSteps: Array<{ thought: string; action: BrowserActionStep["action"]; targetElementIndex?: number; detail: string }>;
  requiresHitl: boolean;
  hitlReason?: string;
} | null> {
  const apiKey = getNimApiKeyPool()[0];
  if (!apiKey) return null;

  const elementSummary = elements
    .slice(0, 15)
    .map((e) => `[${e.index}] <${e.tagName}> ${e.text}${e.href ? ` (${e.href})` : ""}`)
    .join("\n");

  try {
    const res = await fetch(`${NIM_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: VERIFIED_NIM_MODELS.EVERYDAY_FAST,
        temperature: 0.1,
        max_tokens: 900,
        messages: [
          {
            role: "system",
            content:
              "You are a Browser-Use action planner. Based ONLY on the real extracted page content and element indices, output strict JSON: { \"planSummary\": string, \"requiresHitl\": boolean, \"hitlReason\": string, \"plannedSteps\": [{ \"thought\": string, \"action\": \"CLICK\"|\"INPUT\"|\"EXTRACT\"|\"COMPLETE\", \"targetElementIndex\": number|null, \"detail\": string }] }. Never fabricate prices or elements not in the list.",
          },
          {
            role: "user",
            content: `Task: ${task}\nURL: ${targetUrl}\nTitle: ${pageTitle}\n\nIndexed Elements:\n${elementSummary || "(none extracted)"}\n\nPage Excerpt:\n${markdown.slice(0, 3000)}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) return null;
    const data = await res.json();
    const raw = String(data?.choices?.[0]?.message?.content || "")
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/```$/i, "")
      .trim();
    const parsed = JSON.parse(raw);
    return {
      planSummary: String(parsed.planSummary || "").trim(),
      requiresHitl: Boolean(parsed.requiresHitl),
      hitlReason: parsed.hitlReason ? String(parsed.hitlReason) : undefined,
      plannedSteps: Array.isArray(parsed.plannedSteps) ? parsed.plannedSteps.slice(0, 4) : [],
    };
  } catch {
    return null;
  }
}

/**
 * Executes live Jina/HTTP DOM extraction + NIM action planning + stateful HITL gate
 * when Playwright Chromium server is unavailable.
 */
export async function runBrowserUseWorkflow(
  task: string,
  options?: { userId?: string }
): Promise<BrowserUseSession> {
  const { url, service, isOrder } = inferTargetUrl(task);
  const sessionId = `bus_${Date.now().toString(36)}`;
  const userId = options?.userId || "anonymous";
  const steps: BrowserActionStep[] = [];

  const live = await fetchLiveDomAndMarkdown(url);

  steps.push({
    step: 1,
    timestamp: Date.now(),
    thought: `Playwright Chromium server is not connected. Fetching live DOM and text directly from ${service} (${url}).`,
    action: "NAVIGATE",
    targetUrl: url,
    status: live.ok ? "success" : "failed",
    detail: live.ok
      ? `Fetched live document "${live.title}" (${live.elements.length} interactive elements indexed).`
      : `Degraded: Playwright server offline and HTTP/Jina fetch failed (${live.error}).`,
  });

  if (!live.ok) {
    return {
      sessionId,
      task,
      currentUrl: url,
      status: "error",
      interactiveElements: [],
      steps,
      degraded: true,
      mode: "jina-fetch-degraded",
      message: `Playwright Chromium server is offline and live fetch could not reach ${url}: ${live.error}`,
    };
  }

  steps.push({
    step: 2,
    timestamp: Date.now() + 50,
    thought: `Parsed real DOM/Markdown structure from ${url}.`,
    action: "EXTRACT",
    status: "success",
    detail: `Indexed ${live.elements.length} real elements and extracted ${live.markdown.length} characters of live text.`,
  });

  const nimPlan = await planActionsWithNim(task, url, live.title, live.markdown, live.elements);
  if (nimPlan?.plannedSteps?.length) {
    for (const s of nimPlan.plannedSteps) {
      steps.push({
        step: steps.length + 1,
        timestamp: Date.now() + steps.length * 50,
        thought: s.thought || "NIM planned browser action",
        action: s.action || "EXTRACT",
        targetElementIndex: typeof s.targetElementIndex === "number" ? s.targetElementIndex : undefined,
        status: "success",
        detail: `${s.detail} (Requires live Playwright runtime to click/type in real browser session.)`,
      });
    }
  }

  const needsHitl = isOrder || Boolean(nimPlan?.requiresHitl);
  if (needsHitl) {
    const reason =
      nimPlan?.hitlReason ||
      "Task involves external form submission, booking, or financial transaction; explicit user authorization is required before proceeding.";
    const challenge = createBrowserHitlChallenge({
      sessionId,
      userId,
      task,
      targetUrl: url,
      reason,
    });

    const checkoutCard: BrowserCheckoutCardData = {
      id: challenge.id,
      service,
      title: `${service} — HITL Action Approval`,
      items: [{ name: task.slice(0, 120), qty: 1, price: "Pending live Playwright execution" }],
      subtotal: "N/A (No Playwright session)",
      taxes_fees: "N/A",
      total: "Authorization Required",
      delivery_address: url,
      status: "pending_review",
    };

    steps.push({
      step: steps.length + 1,
      timestamp: Date.now() + steps.length * 50,
      thought: reason,
      action: "HITL_GATE",
      status: "paused_hitl",
      detail: `Paused at Tier-3 HITL Gate (${challenge.id}). Authorize to confirm intent before launching external execution.`,
    });

    return {
      sessionId,
      task,
      currentUrl: url,
      status: "awaiting_hitl",
      interactiveElements: live.elements,
      steps,
      checkoutCard,
      degraded: true,
      mode: "jina-fetch-degraded",
      extractedMarkdown: live.markdown,
      planSummary: nimPlan?.planSummary,
      message:
        "Live Playwright Chromium server is absent; extracted real page DOM via HTTP/Jina and paused at stateful HITL gate.",
    };
  }

  steps.push({
    step: steps.length + 1,
    timestamp: Date.now() + steps.length * 50,
    thought: "Completed live HTTP/Jina extraction and action planning.",
    action: "COMPLETE",
    status: "success",
    detail:
      "Playwright Chromium server is offline; interactive click/type replay requires connecting LOCAL_FASTAPI_URL.",
  });

  return {
    sessionId,
    task,
    currentUrl: url,
    status: "completed",
    interactiveElements: live.elements,
    steps,
    degraded: true,
    mode: "jina-fetch-degraded",
    extractedMarkdown: live.markdown,
    planSummary: nimPlan?.planSummary,
    message:
      "Live Playwright Chromium server is absent; returned real HTTP/Jina extraction and NIM action plan.",
  };
}
