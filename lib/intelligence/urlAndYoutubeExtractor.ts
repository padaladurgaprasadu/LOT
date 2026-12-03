/**
 * LOT Live URL & YouTube Source Extractor + Discovery Engine
 * - Extracts and safely fetches pasted live web URLs (`http(s)://...`) via Fit Markdown.
 * - Extracts YouTube video metadata (oEmbed + page info) and captions/transcripts.
 * - Discovers verified YouTube video sources via Serper Videos / Tavily / YouTube Search fallback.
 */

import {
  canonicalizeUrl,
  isSafePublicUrl,
  sanitizeUntrustedWebText,
} from "./policyGuard";
import { extractDeepPages, pruneToFitMarkdown } from "../deepExtractor";
import type { LiveSource } from "../liveWebSearch";

function decodeEntities(raw: string): string {
  return (raw || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "web";
  }
}

export function extractPublicUrlsFromText(text: string): string[] {
  if (!text) return [];
  const rawMatches = text.match(/https?:\/\/[^\s<>"'`\]\)]+/gi) || [];
  const seen = new Set<string>();
  const urls: string[] = [];

  for (const raw of rawMatches) {
    const trimmed = raw.replace(/[.,;:!?]+$/, "");
    if (!isSafePublicUrl(trimmed)) continue;
    const canon = canonicalizeUrl(trimmed);
    if (seen.has(canon)) continue;
    seen.add(canon);
    urls.push(canon);
  }
  return urls.slice(0, 5);
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");

    let candidate: string | null = null;
    if (host === "youtu.be") {
      candidate = parsed.pathname.split("/").filter(Boolean)[0] || null;
    } else if (
      host === "youtube.com" ||
      host === "m.youtube.com" ||
      host === "music.youtube.com"
    ) {
      if (parsed.pathname === "/watch") {
        candidate = parsed.searchParams.get("v");
      } else {
        const parts = parsed.pathname.split("/").filter(Boolean);
        if (
          parts.length >= 2 &&
          ["shorts", "live", "embed", "v"].includes(parts[0])
        ) {
          candidate = parts[1];
        }
      }
    }

    return candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export function shouldSearchYouTube(query: string): boolean {
  return /\b(youtube|yt|video|videos|tutorial|tutorials|lecture|course|podcast|talk|walkthrough|watch)\b/i.test(
    query || ""
  );
}

function unescapeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw
      .replace(/\\n/g, "\n")
      .replace(/\\u0026/g, "&")
      .replace(/\\"/g, '"');
  }
}

function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

async function fetchYouTubeCaptions(watchHtml: string): Promise<string> {
  const tracksMatch = watchHtml.match(/"captionTracks":(\[[\s\S]*?\])/);
  if (!tracksMatch) return "";

  let tracks: Array<{ baseUrl?: string; languageCode?: string; kind?: string }> = [];
  try {
    tracks = JSON.parse(tracksMatch[1]);
  } catch {
    return "";
  }
  if (!Array.isArray(tracks) || tracks.length === 0) return "";

  const chosen =
    tracks.find((t) => t.languageCode === "en" && t.kind !== "asr") ||
    tracks.find((t) => t.languageCode?.startsWith("en")) ||
    tracks[0];

  if (!chosen?.baseUrl) return "";
  const trackUrl = chosen.baseUrl.replace(/\\u0026/g, "&");
  if (!isSafePublicUrl(trackUrl)) return "";

  try {
    const res = await fetch(trackUrl, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return "";
    const xml = await res.text();
    const lines: string[] = [];
    const segRegex = /<text\b[^>]*start="([^"]+)"[^>]*>([\s\S]*?)<\/text>/gi;
    let m: RegExpExecArray | null;
    while ((m = segRegex.exec(xml)) !== null && lines.length < 180) {
      const startSec = Number(m[1]) || 0;
      const text = decodeEntities(m[2].replace(/<[^>]+>/g, " "));
      if (text) {
        lines.push(`[${formatTimestamp(startSec)}] ${text}`);
      }
    }
    return sanitizeUntrustedWebText(lines.join(" ")).slice(0, 3200);
  } catch {
    return "";
  }
}

export async function fetchYouTubeVideoSource(rawUrl: string): Promise<LiveSource | null> {
  const videoId = extractYouTubeVideoId(rawUrl);
  if (!videoId) return null;

  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const fallbackThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  const [oembedRes, watchHtml] = await Promise.all([
    fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`, {
      signal: AbortSignal.timeout(3500),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch(watchUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(4500),
    })
      .then((r) => (r.ok ? r.text() : ""))
      .catch(() => ""),
  ]);

  let title = oembedRes?.title ? String(oembedRes.title) : "";
  if (!title && watchHtml) {
    const titleMatch = watchHtml.match(/<title>([\s\S]*?)<\/title>/i);
    if (titleMatch) {
      title = decodeEntities(titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, ""));
    }
  }
  if (!title) {
    title = `YouTube Video (${videoId})`;
  }

  const authorName = oembedRes?.author_name ? String(oembedRes.author_name) : undefined;
  const thumbnailUrl = oembedRes?.thumbnail_url ? String(oembedRes.thumbnail_url) : fallbackThumb;

  let shortDescription = "";
  if (watchHtml) {
    const descMatch = watchHtml.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
    if (descMatch) {
      shortDescription = sanitizeUntrustedWebText(unescapeJsonString(descMatch[1])).slice(0, 800);
    }
  }

  const transcript = watchHtml ? await fetchYouTubeCaptions(watchHtml) : "";
  const parts: string[] = [];
  if (authorName) parts.push(`Channel: ${authorName}`);
  if (shortDescription) parts.push(`Description: ${shortDescription}`);
  if (transcript) {
    parts.push(`Transcript:\n${transcript}`);
  } else if (!shortDescription) {
    parts.push(`YouTube video metadata loaded (${watchUrl}).`);
  }

  return {
    title,
    url: watchUrl,
    snippet: parts.join("\n\n").slice(0, 3600),
    domain: "youtube.com",
    liveVerified: true,
    videoId,
    thumbnailUrl,
    authorName,
  };
}

async function fetchDirectHtmlFallback(url: string, query: string): Promise<{
  title: string;
  content: string;
} | null> {
  if (!isSafePublicUrl(url)) return null;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    if (res.url && !isSafePublicUrl(res.url)) return null;

    const ctype = (res.headers.get("content-type") || "").toLowerCase();
    if (!ctype.includes("text/") && !ctype.includes("application/json") && !ctype.includes("xml")) {
      return null;
    }

    const raw = await res.text();
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? decodeEntities(titleMatch[1]) : extractDomain(url);

    const stripped = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article)>/gi, "\n\n")
      .replace(/<[^>]+>/g, " ");

    const content = pruneToFitMarkdown(decodeEntities(stripped), query, 3200);
    if (!content) return null;
    return { title: title || extractDomain(url), content };
  } catch {
    return null;
  }
}

export async function fetchDirectWebUrlSource(
  rawUrl: string,
  query: string
): Promise<LiveSource | null> {
  if (!isSafePublicUrl(rawUrl)) return null;

  const ytId = extractYouTubeVideoId(rawUrl);
  if (ytId) {
    return fetchYouTubeVideoSource(rawUrl);
  }

  const [deepPages, directHtml] = await Promise.all([
    extractDeepPages([rawUrl], query).catch(() => []),
    fetchDirectHtmlFallback(rawUrl, query),
  ]);

  const extractedContent = deepPages[0]?.content || directHtml?.content || "";
  if (!extractedContent) return null;

  const domain = extractDomain(rawUrl);
  return {
    title: directHtml?.title || domain,
    url: canonicalizeUrl(rawUrl),
    snippet: extractedContent.slice(0, 3200),
    domain,
    liveVerified: true,
  };
}

export async function searchYouTubeSources(
  query: string,
  maxResults = 3
): Promise<LiveSource[]> {
  const cleanQuery = (query || "").trim().slice(0, 200);
  if (!cleanQuery) return [];

  // 1. Serper Google Videos endpoint when SERPER_API_KEY is available
  const serperKey = process.env.SERPER_API_KEY;
  if (serperKey) {
    try {
      const res = await fetch("https://google.serper.dev/videos", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-KEY": serperKey,
        },
        body: JSON.stringify({ q: cleanQuery, num: maxResults + 2 }),
        signal: AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const data = await res.json();
        const videos = (data.videos || [])
          .filter((v: any) => v?.link && extractYouTubeVideoId(v.link))
          .slice(0, maxResults)
          .map((v: any): LiveSource => {
            const videoId = extractYouTubeVideoId(v.link)!;
            return {
              title: String(v.title || "YouTube Video"),
              url: `https://www.youtube.com/watch?v=${videoId}`,
              snippet: sanitizeUntrustedWebText(
                `${v.channel ? `Channel: ${v.channel}${v.duration ? ` • ${v.duration}` : ""}\n` : ""}${v.snippet || ""}`
              ).slice(0, 800),
              publishedDate: v.date || undefined,
              domain: "youtube.com",
              liveVerified: true,
              videoId,
              thumbnailUrl: v.imageUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
              authorName: v.channel || undefined,
            };
          });
        if (videos.length > 0) return videos;
      }
    } catch {}
  }

  // 2. Zero-key YouTube Search Results HTML (`ytInitialData` fallback)
  try {
    const res = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanQuery)}&hl=en`,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(7000),
      }
    );
    if (!res.ok) return [];
    const html = await res.text();
    const match =
      html.match(/var\s+ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/) ||
      html.match(/window\[["']ytInitialData["']\]\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
    if (!match) return [];

    const initialData = JSON.parse(match[1]);
    const sections =
      initialData?.contents?.twoColumnSearchResultsRenderer?.primaryContents
        ?.sectionListRenderer?.contents || [];

    const results: LiveSource[] = [];
    const seenIds = new Set<string>();

    for (const section of sections) {
      const items = section?.itemSectionRenderer?.contents || [];
      for (const item of items) {
        const vr = item?.videoRenderer;
        const lv = item?.lockupViewModel;
        const vid =
          vr?.videoId ||
          (lv?.contentType === "LOCKUP_CONTENT_TYPE_VIDEO" ? lv?.contentId : undefined);
        if (!vid || seenIds.has(vid) || !/^[A-Za-z0-9_-]{11}$/.test(vid)) continue;
        seenIds.add(vid);

        const title =
          vr?.title?.runs?.map((r: any) => r.text).join("") ||
          vr?.title?.simpleText ||
          lv?.metadata?.lockupMetadataViewModel?.title?.content ||
          `YouTube Video (${vid})`;
        const channel =
          vr?.ownerText?.runs?.map((r: any) => r.text).join("") ||
          lv?.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel
            ?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content ||
          undefined;
        const duration = vr?.lengthText?.simpleText || "";
        const publishedDate = vr?.publishedTimeText?.simpleText || undefined;
        const descSnip =
          vr?.detailedMetadataSnippets?.[0]?.snippetText?.runs
            ?.map((r: any) => r.text)
            .join("") || "";

        results.push({
          title,
          url: `https://www.youtube.com/watch?v=${vid}`,
          snippet: sanitizeUntrustedWebText(
            `${channel ? `Channel: ${channel}${duration ? ` • ${duration}` : ""}\n` : ""}${descSnip || title}`
          ).slice(0, 800),
          publishedDate,
          domain: "youtube.com",
          liveVerified: true,
          videoId: vid,
          thumbnailUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          authorName: channel,
        });

        if (results.length >= maxResults) return results;
      }
    }
    return results;
  } catch {
    return [];
  }
}
