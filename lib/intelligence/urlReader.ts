/**
 * LOT Direct Pasted URL & YouTube Context Reader
 * Detects safe public http(s) links directly inside user prompts, fetches clean Markdown
 * content via `extractDeepPages` / oEmbed / Jina Reader, and produces verified `LiveSource` items
 * so LOT reads links directly rather than treating pasted URLs as mere search keywords.
 */

import { extractDeepPages } from "@/lib/deepExtractor";
import { LiveSource } from "@/lib/liveWebSearch";
import {
  canonicalizeUrl,
  isSafePublicUrl,
  sanitizeUntrustedWebText,
} from "./policyGuard";

const URL_IN_TEXT_REGEX = /https?:\/\/[^\s<>"'`]+/gi;

/**
 * Extracts unique, SSRF-safe public http(s) URLs from a user message.
 */
export function extractPublicUrls(text: string, maxUrls = 3): string[] {
  if (!text) return [];
  const matches = text.match(URL_IN_TEXT_REGEX) || [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of matches) {
    const trimmed = raw.replace(/[.,;:!?)\]}]+$/, "");
    if (!isSafePublicUrl(trimmed)) continue;
    const canon = canonicalizeUrl(trimmed);
    if (seen.has(canon)) continue;
    seen.add(canon);
    out.push(canon);
    if (out.length >= maxUrls) break;
  }
  return out;
}

function getYouTubeVideoId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtu.be") {
      return u.pathname.split("/").filter(Boolean)[0] || null;
    }
    if (host === "youtube.com" || host === "m.youtube.com") {
      if (u.pathname.startsWith("/shorts/")) {
        return u.pathname.split("/")[2] || null;
      }
      return u.searchParams.get("v");
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchYouTubeContext(rawUrl: string): Promise<LiveSource | null> {
  if (!isSafePublicUrl(rawUrl)) return null;
  const videoId = getYouTubeVideoId(rawUrl);
  if (!videoId) return null;

  let title = "YouTube Video";
  let author = "";

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const oRes = await fetch(oembedUrl, { signal: AbortSignal.timeout(3000) });
    if (oRes.ok) {
      const meta = await oRes.json();
      if (meta?.title) title = String(meta.title);
      if (meta?.author_name) author = String(meta.author_name);
    }
  } catch {}

  let pageExtract = "";
  try {
    const jinaRes = await fetch(`https://r.jina.ai/${rawUrl}`, {
      headers: { Accept: "text/plain", "X-Timeout": "4" },
      signal: AbortSignal.timeout(4500),
    });
    if (jinaRes.ok) {
      pageExtract = sanitizeUntrustedWebText(await jinaRes.text()).slice(0, 2200);
    }
  } catch {}

  const summaryParts = [
    author ? `Channel: ${author}` : "",
    `Video URL: https://www.youtube.com/watch?v=${videoId}`,
    pageExtract ? `Page Extract:\n${pageExtract}` : "",
  ].filter(Boolean);

  return {
    title,
    url: rawUrl,
    domain: "youtube.com",
    snippet: summaryParts.join("\n\n").slice(0, 2600),
    liveVerified: true,
  };
}

/**
 * Directly extracts readable content for URLs pasted in the user prompt.
 */
export async function readPastedUrls(
  urls: string[],
  query: string
): Promise<LiveSource[]> {
  if (!urls || urls.length === 0) return [];

  const ytUrls = urls.filter((u) => getYouTubeVideoId(u) !== null);
  const webUrls = urls.filter((u) => getYouTubeVideoId(u) === null);

  const [ytResults, webPages] = await Promise.all([
    Promise.all(ytUrls.map((u) => fetchYouTubeContext(u))),
    webUrls.length > 0
      ? Promise.race([
          extractDeepPages(webUrls, query),
          new Promise<never[]>((resolve) => setTimeout(() => resolve([]), 5500)),
        ])
      : Promise.resolve([]),
  ]);

  const sources: LiveSource[] = [];
  for (const yt of ytResults) {
    if (yt) sources.push(yt);
  }

  for (const page of webPages) {
    let domain = "web";
    try {
      domain = new URL(page.url).hostname.replace(/^www\./, "");
    } catch {}
    sources.push({
      title: `Page Content (${domain})`,
      url: page.url,
      domain,
      snippet: sanitizeUntrustedWebText(page.content).slice(0, 2600),
      liveVerified: true,
    });
  }

  return sources;
}
