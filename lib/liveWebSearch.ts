// lib/liveWebSearch.ts
/**
 * LOT Sovereign Tiered Live Web Search Engine
 * Replaces fragile single-source scraping with a resilient 3-tier real-time search router:
 * - Tier 1: Tavily AI Search (pre-ranked, clean AI chunks, topic="news", max_age_hours=1 for tickers)
 * - Tier 2: Serper.dev Google Live Search & News (Google Answer Box, organic results, gl="in")
 * - Tier 3: Zero-Key Emergency Fallback (DuckDuckGo HTML parser)
 * 
 * Features:
 * - Sub-second latency execution
 * - 3-minute in-memory edge cache to prevent credit drain on repeated queries
 * - Autonomous intent detection: live ticker vs breaking news vs general info
 */

import {
  sanitizeUntrustedWebText,
  verifyAndDeduplicateSources,
} from './intelligence/policyGuard';
import { getDistributedJsonCache, setDistributedJsonCache } from './cache';
import { isBlockedAdultDomain } from './intelligence/safetyGuardrails';
import { compressSnippetsForQuery } from './intelligence/contextCompressor';
import { rerankPassages } from './intelligence/reranker';

export interface LiveSource {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
  domain: string;
  liveVerified?: boolean;
  videoId?: string;
  thumbnailUrl?: string;
  authorName?: string;
}

function decodeHtmlAndXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#8377;|&#x20b9;/gi, "₹")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface SearchOutput {
  sources: LiveSource[];
  contextPrompt: string;
  provider: 'tavily' | 'serper' | 'duckduckgo' | 'cache' | 'none';
}

// 1. Intent Classifiers
const NEEDS_SEARCH_REGEX =
  /\b(today|now|live|latest|current|recent|breaking|news|price|rate|weather|score|match|stock|ipo|release|update|version|2025|2026|2027|who is|who won|when is|schedule|official|link|url|website|github|docs|announced|launched|train|trains|irctc|bus|buses|redbus|flight|flights|hotel|hotels|stay|stays|itinerary)\b|https?:\/\//i;

const BREAKING_NEWS_REGEX =
  /\b(news|breaking|headline|headlines|yesterday|election|war|match|score|cricket|ipl|won|happened)\b/i;

const TECH_DOCS_OR_RELEASE_REGEX =
  /\b(nextjs|next\.js|react|typescript|javascript|python|rust|golang|docs|documentation|tutorial|highlights|features|changelog|release\s+notes|github|npm|api|sdk)\b/i;

const LIVE_TICKER_REGEX =
  /\b(price|rate|weather|score|stock|share|gold|silver|xau|xag|usd|inr|bitcoin|btc|ethereum|eth|solana|sol|dogecoin|doge|crypto|temperature|forecast|live|nasdaq|nyse|nifty|sensex|aapl|nvda|msft|tsla|googl|amzn|reliance|tcs|infy)\b/i;

// 2. Short-TTL Edge Cache (3 minutes) to save API credits on repeated lookups
const searchCache = new Map<string, { expires: number; data: SearchOutput }>();

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'web';
  }
}

export function shouldTriggerLiveSearch(query: string, forceSearch = false): boolean {
  if (forceSearch) return true;
  return NEEDS_SEARCH_REGEX.test(query);
}

export interface SearchOptions {
  focus?: 'all' | 'dev' | 'hardware' | 'news';
}

// TIER 1: Tavily Ultra-Fast / Fast AI Search (Best for instant LLM grounding)
async function searchTavily(query: string, focus: SearchOptions['focus'] = 'all'): Promise<LiveSource[]> {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return [];

  const isLiveTicker = LIVE_TICKER_REGEX.test(query);
  const isNews =
    focus === 'news' ||
    (!isLiveTicker && !TECH_DOCS_OR_RELEASE_REGEX.test(query) && BREAKING_NEWS_REGEX.test(query));

  const focusedQuery =
    focus === 'dev' && !/\b(github|docs|api|sdk)\b/i.test(query)
      ? `${query} official docs github`
      : focus === 'hardware' && !/\b(datasheet|specs|pinout)\b/i.test(query)
      ? `${query} datasheet specs`
      : query;

  const payload: Record<string, any> = {
    query: focusedQuery.slice(0, 400),
    search_depth: isLiveTicker ? 'basic' : 'fast',
    topic: isNews ? 'news' : 'general',
    max_results: 5,
    include_published_date: true,
    include_answer: isLiveTicker,
  };

  // Enforce strict freshness so stale months-old articles are excluded on live rate queries
  if (isLiveTicker) {
    payload.time_range = 'day';
  } else if (isNews) {
    payload.time_range = 'week';
  }

  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(4000),
  });

  if (!res.ok) return [];
  const data = await res.json();

  const mapped: LiveSource[] = (data.results || []).map((item: any) => ({
    title: item.title || 'Source',
    url: item.url,
    snippet: sanitizeUntrustedWebText((item.content || '').slice(0, 1400)),
    publishedDate: item.published_date || undefined,
    domain: extractDomain(item.url),
  }));

  if (data.answer && mapped.length > 0) {
    mapped[0] = {
      ...mapped[0],
      snippet: `Live Summary: ${sanitizeUntrustedWebText(String(data.answer))}\n\n${mapped[0].snippet}`.slice(0, 1600),
    };
  }
  return mapped;
}

// TIER 2: Serper.dev Google Live Search & News (Best for Answer Boxes & Instant News)
async function searchSerper(query: string, focus: SearchOptions['focus'] = 'all'): Promise<LiveSource[]> {
  const apiKey = process.env.SERPER_API_KEY;
  if (!apiKey) return [];

  const isLiveTicker = LIVE_TICKER_REGEX.test(query);
  const isNews =
    focus === 'news' ||
    (BREAKING_NEWS_REGEX.test(query) && !isLiveTicker && !TECH_DOCS_OR_RELEASE_REGEX.test(query));
  const endpoint = isNews
    ? 'https://google.serper.dev/news'
    : 'https://google.serper.dev/search';

  const focusedQuery =
    focus === 'dev' && !/\b(github|docs|api|sdk)\b/i.test(query)
      ? `${query} documentation github`
      : focus === 'hardware' && !/\b(datasheet|specs|pinout)\b/i.test(query)
      ? `${query} datasheet specs`
      : query;

  const isIndiaQuery = /\b(india|indian|inr|rupee|hyderabad|vijayawada|andhra|delhi|mumbai|bengaluru|chennai|nifty|sensex|upi|gst)\b/i.test(query);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': apiKey,
    },
    body: JSON.stringify({
      q: focusedQuery.slice(0, 300),
      ...(isIndiaQuery ? { gl: 'in' } : {}),
      num: 6,
      ...(isLiveTicker ? { tbs: 'qdr:d' } : isNews ? { tbs: 'qdr:w' } : {}),
    }),
    signal: AbortSignal.timeout(3500),
  });

  if (!res.ok) return [];
  const data = await res.json();
  const sources: LiveSource[] = [];

  // Capture Google's instant Answer Box / Knowledge Graph if present
  if (data.answerBox?.answer || data.answerBox?.snippet) {
    sources.push({
      title: data.answerBox.title || 'Instant Answer',
      url: data.answerBox.link || 'https://www.google.com',
      snippet: data.answerBox.answer || data.answerBox.snippet,
      publishedDate: 'Live',
      domain: extractDomain(data.answerBox.link || 'https://www.google.com'),
    });
  }

  const list = isNews ? data.news || [] : data.organic || [];
  for (const item of list.slice(0, 5)) {
    if (!item.link) continue;
    sources.push({
      title: item.title || 'Result',
      url: item.link,
      snippet: item.snippet || '',
      publishedDate: item.date || undefined,
      domain: extractDomain(item.link),
    });
  }

  return sources;
}

const SEARCH_STOP_WORDS = new Set([
  'the', 'and', 'for', 'from', 'with', 'near', 'nearby', 'that', 'this', 'what', 'which',
  'when', 'where', 'how', 'are', 'was', 'were', 'best', 'top', 'live', 'today', 'now', 'into',
]);

function isRelevantSearchResult(query: string, title: string, snippet: string, url: string): boolean {
  const qWords = query
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length >= 3 && !SEARCH_STOP_WORDS.has(w));
  if (qWords.length === 0) return true;
  const hay = `${title} ${snippet} ${url}`.toLowerCase();
  return qWords.some((w) => hay.includes(w));
}

// TIER 3: Zero-Key Emergency Fallback (DuckDuckGo HTML + Bing IN RSS + Google News IN RSS + Wikipedia)
async function searchDuckDuckGoFallback(query: string): Promise<LiveSource[]> {
  const sources: LiveSource[] = [];
  try {
    const res = await fetch(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(4000),
      }
    );
    const html = await res.text();
    const regex =
      /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;

    let m: RegExpExecArray | null;
    while ((m = regex.exec(html)) !== null && sources.length < 6) {
      let url = m[1];
      const uddg = url.match(/uddg=([^&]+)/);
      if (uddg) url = decodeURIComponent(uddg[1]);
      if (!url.startsWith('http')) continue;

      const title = m[2].replace(/<[^>]+>/g, '').trim();
      const snippet = sanitizeUntrustedWebText(m[3].replace(/<[^>]+>/g, '').trim());
      if (!isRelevantSearchResult(query, title, snippet, url)) continue;

      sources.push({
        title,
        url,
        snippet,
        domain: extractDomain(url),
      });
    }
  } catch {}

  if (sources.length >= 2) return sources;

  // Query Bing IN RSS + Google News IN RSS + Wikipedia in parallel when DDG HTML returns too few relevant hits
  const [bingList, gnewsList, wikiList] = await Promise.all([
    (async (): Promise<LiveSource[]> => {
      const out: LiveSource[] = [];
      try {
        const bingRes = await fetch(
          `https://www.bing.com/search?q=${encodeURIComponent(query)}&mkt=en-IN&cc=IN&setlang=en&format=rss`,
          {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
              Accept: 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8',
            },
            signal: AbortSignal.timeout(2800),
          }
        );
        if (!bingRes.ok) return out;
        const xml = await bingRes.text();
        const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
        let bm: RegExpExecArray | null;
        while ((bm = itemRegex.exec(xml)) !== null && out.length < 5) {
          const block = bm[1];
          const title = decodeHtmlAndXmlEntities(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || 'Web Result');
          const link = decodeHtmlAndXmlEntities(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '');
          const desc = decodeHtmlAndXmlEntities(block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || title);
          if (!link.startsWith('http') || /bing\.com\/ck\/a/i.test(link)) continue;
          if (!isRelevantSearchResult(query, title, desc, link)) continue;
          out.push({
            title,
            url: link,
            snippet: sanitizeUntrustedWebText((desc || title).slice(0, 500)),
            domain: extractDomain(link),
          });
        }
      } catch {}
      return out;
    })(),
    (async (): Promise<LiveSource[]> => {
      const out: LiveSource[] = [];
      try {
        const rssRes = await fetch(
          `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`,
          { signal: AbortSignal.timeout(2500) }
        );
        if (!rssRes.ok) return out;
        const xml = await rssRes.text();
        const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
        let m: RegExpExecArray | null;
        while ((m = itemRegex.exec(xml)) !== null && out.length < 5) {
          const block = m[1];
          const title = decodeHtmlAndXmlEntities(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || 'News Source');
          const link = (block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '').trim();
          const pubDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '').trim();
          const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || title;
          const desc = decodeHtmlAndXmlEntities(rawDesc);
          if (!link.startsWith('http')) continue;
          if (!isRelevantSearchResult(query, title, desc, link)) continue;
          out.push({
            title,
            url: link,
            snippet: sanitizeUntrustedWebText((desc || title).slice(0, 400)),
            publishedDate: pubDate || undefined,
            domain: extractDomain(link),
          });
        }
      } catch {}
      return out;
    })(),
    (async (): Promise<LiveSource[]> => {
      const out: LiveSource[] = [];
      try {
        const wikiRes = await fetch(
          `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&utf8=1&srlimit=4`,
          { headers: { 'User-Agent': 'LOT-WebSearch/1.0' }, signal: AbortSignal.timeout(2500) }
        );
        if (!wikiRes.ok) return out;
        const wikiJson = await wikiRes.json();
        for (const item of (wikiJson?.query?.search || []).slice(0, 4)) {
          const title = String(item.title || 'Wikipedia');
          const snippet = sanitizeUntrustedWebText(decodeHtmlAndXmlEntities(item.snippet || ''));
          const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
          if (!isRelevantSearchResult(query, title, snippet, pageUrl)) continue;
          out.push({
            title,
            url: pageUrl,
            snippet,
            domain: 'en.wikipedia.org',
          });
        }
      } catch {}
      return out;
    })(),
  ]);

  const isFreshOrNewsQuery =
    LIVE_TICKER_REGEX.test(query) ||
    BREAKING_NEWS_REGEX.test(query) ||
    /\b(today|now|live|latest|current|recent|2025|2026|2027|update|announced|launched|release)\b/i.test(query);

  const orderedFallback = isFreshOrNewsQuery
    ? [...gnewsList, ...bingList, ...wikiList]
    : [...bingList, ...wikiList, ...gnewsList];

  const seenUrls = new Set(sources.map((s) => s.url));
  for (const item of orderedFallback) {
    if (!seenUrls.has(item.url)) {
      seenUrls.add(item.url);
      sources.push(item);
    }
    if (sources.length >= 6) break;
  }

  return sources;
}

/** Parses structured HTML table rows cleanly without external HTML dependencies. */
function extractHtmlTableRows(html: string): string[] {
  const rows: string[] = [];
  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let m: RegExpExecArray | null;
  while ((m = trRegex.exec(html)) !== null) {
    const cleanRow = m[1]
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&#8377;|&#x20b9;/gi, '₹')
      .replace(/<t[dh]\b[^>]*>/gi, ' | ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^\s*\|\s*/, '')
      .trim();
    if (cleanRow) rows.push(cleanRow);
  }
  return rows;
}

/** Direct Zero-Key Live Feed Fetcher for Indian Gold/Silver/Fuel/Indices, Weather & Crypto tickers. */
async function fetchDirectLiveTickerSources(query: string): Promise<LiveSource[]> {
  const tasks: Promise<LiveSource | null>[] = [];
  const isGlobalNonIndiaAsset = /\b(aapl|msft|nvda|tsla|googl|amzn|meta|spy|qqq|comex|lbma)\b/i.test(query) &&
    !/\b(india|inr|mumbai|delhi|chennai|hyderabad|kolkata|bangalore|vijayawada|andhra)\b/i.test(query);

  // 1. Live Indian Bullion / Gold / Silver / Fuel / Sensex / Nifty / USD-INR rates
  if (!isGlobalNonIndiaAsset && /\b(gold|silver|bullion|24k|22k|18k|petrol|diesel|sensex|nifty)\b/i.test(query)) {
    // 1a. Goodreturns via Jina Reader (city-wise 24K/22K/18K + ticker strip)
    tasks.push(
      (async (): Promise<LiveSource | null> => {
        try {
          const target = /\bsilver\b/i.test(query) && !/\bgold\b/i.test(query)
            ? 'https://www.goodreturns.in/silver-rates/'
            : 'https://www.goodreturns.in/gold-rates/';
          const res = await fetch(`https://r.jina.ai/${target}`, {
            headers: { Accept: 'text/plain', 'X-Timeout': '4' },
            signal: AbortSignal.timeout(4500),
          });
          if (!res.ok) return null;
          const md = await res.text();
          const blocks: string[] = [];

          const tickerLine = md.split(/\r?\n/).find((l) => /22k Gold|Silver₹|Sensex|Nifty/i.test(l));
          if (tickerLine) blocks.push(tickerLine.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim());

          const cityIdx = md.indexOf('Indian Major Cities Gold Rates Today');
          if (cityIdx !== -1) {
            blocks.push(md.slice(cityIdx, cityIdx + 900).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim());
          }
          const tenDayIdx = md.indexOf('Gold Rate in India for Last 10 Days');
          if (tenDayIdx !== -1) {
            blocks.push(md.slice(tenDayIdx, tenDayIdx + 450).trim());
          }
          if (/\bsilver\b/i.test(query) && blocks.length === 0) {
            const lines = md
              .split(/\r?\n/)
              .filter((l) => /₹|\d{2},\d{3}|silver|1 gram|1 kg/i.test(l) && !/!\[Image/i.test(l))
              .slice(0, 15);
            if (lines.length > 0) blocks.push(lines.join('\n'));
          }

          const extract = sanitizeUntrustedWebText(blocks.join('\n\n')).slice(0, 1800);
          if (!/\d{3,}/.test(extract)) return null;

          return {
            title: 'Goodreturns Live Gold & Market Rates Today (India)',
            url: target,
            snippet: extract,
            publishedDate: new Date().toUTCString(),
            domain: 'goodreturns.in',
            liveVerified: true,
          };
        } catch {
          return null;
        }
      })()
    );

    // 1b. Direct Bullions.co.in HTML extraction (per 1g, 10g, 100g, 1kg + Silver + Live MCX IST)
    tasks.push(
      (async (): Promise<LiveSource | null> => {
        try {
          const res = await fetch('https://bullions.co.in/', {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            },
            signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) return null;
          const html = await res.text();
          const rows = extractHtmlTableRows(html)
            .filter((r) => /Gold 24 Karat|Gold 22 Karat|Gold 18 Karat|Silver 999|Live exchange rates/i.test(r))
            .slice(0, 8)
            .map((r) => r.slice(0, 260));
          const extract = sanitizeUntrustedWebText(
            `Units in Bullions table: 1 gram | 10 grams | 100 grams | 1 kg | 1 oz | 1 tola\n${rows.join('\n')}`
          ).slice(0, 1800);
          if (!/\d{3,}/.test(extract)) return null;

          return {
            title: 'Bullions.co.in — Live India Gold (24K/22K/18K) & Silver Rates',
            url: 'https://bullions.co.in/',
            snippet: extract,
            publishedDate: new Date().toUTCString(),
            domain: 'bullions.co.in',
            liveVerified: true,
          };
        } catch {
          return null;
        }
      })()
    );
  }

  // 2. Live Weather via Open-Meteo (zero-key global forecast)
  if (/\b(weather|temperature|forecast|humidity|rain)\b/i.test(query)) {
    tasks.push(
      (async (): Promise<LiveSource | null> => {
        try {
          const cleanedPlace = query
            .replace(/\b(what|is|the|today|todays|current|live|now|weather|temperature|forecast|humidity|rain|in|at|for|of|update|updates|check)\b/gi, ' ')
            .replace(/[^\p{L}\s-]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          const place = cleanedPlace || 'Hyderabad';
          const geoRes = await fetch(
            `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1`,
            { signal: AbortSignal.timeout(2500) }
          );
          if (!geoRes.ok) return null;
          const geo = await geoRes.json();
          const hit = geo?.results?.[0];
          if (!hit) return null;

          const wxRes = await fetch(
            `https://api.open-meteo.com/v1/forecast?latitude=${hit.latitude}&longitude=${hit.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m&timezone=auto`,
            { signal: AbortSignal.timeout(2500) }
          );
          if (!wxRes.ok) return null;
          const wx = await wxRes.json();
          const c = wx?.current;
          if (!c || typeof c.temperature_2m !== 'number') return null;

          return {
            title: `Open-Meteo Live Weather — ${hit.name}, ${hit.country || ''}`.trim(),
            url: 'https://open-meteo.com/',
            snippet: `Observed at ${c.time} (${wx.timezone}): Temperature ${c.temperature_2m}°C, Feels Like ${c.apparent_temperature}°C, Humidity ${c.relative_humidity_2m}%, Wind ${c.wind_speed_10m} km/h.`,
            publishedDate: new Date().toUTCString(),
            domain: 'open-meteo.com',
            liveVerified: true,
          };
        } catch {
          return null;
        }
      })()
    );
  }

  // 3. Live Crypto spot prices via resilient multi-source endpoints (CoinGecko + Coinbase + Binance + Kraken)
  if (/\b(bitcoin|btc|ethereum|eth|solana|sol|dogecoin|doge|crypto)\b/i.test(query)) {
    tasks.push(
      (async (): Promise<LiveSource | null> => {
        const CRYPTO_TIMEOUT_MS = 4500;
        const coinAssets: Array<{
          match: RegExp;
          symbol: 'BTC' | 'ETH' | 'SOL' | 'DOGE';
          name: string;
          cgId: string;
          binancePair: string;
          krakenPair: string;
        }> = [
          {
            match: /\b(bitcoin|btc)\b/i,
            symbol: 'BTC',
            name: 'BITCOIN',
            cgId: 'bitcoin',
            binancePair: 'BTCUSDT',
            krakenPair: 'XBTUSD',
          },
          {
            match: /\b(ethereum|eth)\b/i,
            symbol: 'ETH',
            name: 'ETHEREUM',
            cgId: 'ethereum',
            binancePair: 'ETHUSDT',
            krakenPair: 'ETHUSD',
          },
          {
            match: /\b(solana|sol)\b/i,
            symbol: 'SOL',
            name: 'SOLANA',
            cgId: 'solana',
            binancePair: 'SOLUSDT',
            krakenPair: 'SOLUSD',
          },
          {
            match: /\b(dogecoin|doge)\b/i,
            symbol: 'DOGE',
            name: 'DOGECOIN',
            cgId: 'dogecoin',
            binancePair: 'DOGEUSDT',
            krakenPair: 'DOGEUSD',
          },
        ];

        const matchedCoins = coinAssets.filter((c) => c.match.test(query));
        const activeCoins = matchedCoins.length > 0 ? matchedCoins : [coinAssets[0], coinAssets[1], coinAssets[2]];

        const [cgSource, coinbaseSource, binanceSource, krakenSource] = await Promise.all([
          (async (): Promise<LiveSource | null> => {
            try {
              const res = await fetch(
                'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana,dogecoin&vs_currencies=usd,inr&include_24hr_change=true',
                { signal: AbortSignal.timeout(CRYPTO_TIMEOUT_MS) }
              );
              if (!res.ok) return null;
              const data = await res.json();
              const lines = Object.entries(data)
                .map(([coin, vals]: [string, any]) => {
                  const usd = Number(vals?.usd);
                  const inr = Number(vals?.inr);
                  if (!Number.isFinite(usd) || usd <= 0) return null;
                  const inrText = Number.isFinite(inr) && inr > 0 ? ` | ₹${inr.toLocaleString('en-IN')} INR` : '';
                  return `${coin.toUpperCase()}: $${usd.toLocaleString('en-US', { maximumFractionDigits: 2 })} USD${inrText} (24h: ${Number(vals?.usd_24h_change || 0).toFixed(2)}%)`;
                })
                .filter((l): l is string => Boolean(l));
              if (lines.length === 0) return null;
              return {
                title: 'CoinGecko Live Crypto Spot Prices (USD & INR)',
                url: 'https://www.coingecko.com/',
                snippet: lines.join('\n'),
                publishedDate: new Date().toUTCString(),
                domain: 'coingecko.com',
                liveVerified: true,
              };
            } catch {
              return null;
            }
          })(),
          (async (): Promise<LiveSource | null> => {
            try {
              const quoteResults = await Promise.all(
                activeCoins.map(async (coin) => {
                  const [usdRes, inrRes] = await Promise.all([
                    fetch(`https://api.coinbase.com/v2/prices/${coin.symbol}-USD/spot`, {
                      signal: AbortSignal.timeout(CRYPTO_TIMEOUT_MS),
                    }),
                    fetch(`https://api.coinbase.com/v2/prices/${coin.symbol}-INR/spot`, {
                      signal: AbortSignal.timeout(CRYPTO_TIMEOUT_MS),
                    }).catch(() => null),
                  ]);
                  if (!usdRes.ok) return null;
                  const usdJson = await usdRes.json();
                  const usd = Number(usdJson?.data?.amount);
                  if (!Number.isFinite(usd) || usd <= 0) return null;
                  let inrText = '';
                  if (inrRes && inrRes.ok) {
                    const inrJson = await inrRes.json().catch(() => null);
                    const inr = Number(inrJson?.data?.amount);
                    if (Number.isFinite(inr) && inr > 0) {
                      inrText = ` | ₹${inr.toLocaleString('en-IN', { maximumFractionDigits: 2 })} INR`;
                    }
                  }
                  return `${coin.name} (${coin.symbol}): $${usd.toLocaleString('en-US', { maximumFractionDigits: 2 })} USD${inrText}`;
                })
              );
              const lines = quoteResults.filter((l): l is string => Boolean(l));
              if (lines.length === 0) return null;
              return {
                title: 'Coinbase Live Crypto Spot Price (USD & INR)',
                url: `https://www.coinbase.com/price/${activeCoins[0].cgId}`,
                snippet: lines.join('\n'),
                publishedDate: new Date().toUTCString(),
                domain: 'coinbase.com',
                liveVerified: true,
              };
            } catch {
              return null;
            }
          })(),
          (async (): Promise<LiveSource | null> => {
            try {
              const quoteResults = await Promise.all(
                activeCoins.map(async (coin) => {
                  const res = await fetch(
                    `https://api.binance.com/api/v3/ticker/24hr?symbol=${coin.binancePair}`,
                    { signal: AbortSignal.timeout(CRYPTO_TIMEOUT_MS) }
                  );
                  if (!res.ok) return null;
                  const data = await res.json();
                  const price = Number(data?.lastPrice);
                  if (!Number.isFinite(price) || price <= 0) return null;
                  const pct = Number(data?.priceChangePercent || 0);
                  return `${coin.name} (${coin.symbol}): $${price.toLocaleString('en-US', { maximumFractionDigits: 2 })} USD (24h: ${pct.toFixed(2)}%)`;
                })
              );
              const lines = quoteResults.filter((l): l is string => Boolean(l));
              if (lines.length === 0) return null;
              return {
                title: 'Binance Live Crypto Spot Ticker (USD)',
                url: `https://www.binance.com/en/price/${activeCoins[0].cgId}`,
                snippet: lines.join('\n'),
                publishedDate: new Date().toUTCString(),
                domain: 'binance.com',
                liveVerified: true,
              };
            } catch {
              return null;
            }
          })(),
          (async (): Promise<LiveSource | null> => {
            try {
              const pairQuery = activeCoins.map((c) => c.krakenPair).join(',');
              const res = await fetch(
                `https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(pairQuery)}`,
                { signal: AbortSignal.timeout(CRYPTO_TIMEOUT_MS) }
              );
              if (!res.ok) return null;
              const json = await res.json();
              const resultObj = json?.result && typeof json.result === 'object' ? json.result : null;
              if (!resultObj) return null;
              const lines: string[] = [];
              for (const [pairKey, ticker] of Object.entries<any>(resultObj)) {
                const last = Number(ticker?.c?.[0]);
                if (!Number.isFinite(last) || last <= 0) continue;
                const matched = activeCoins.find(
                  (c) =>
                    pairKey.toUpperCase().includes(c.symbol) ||
                    pairKey.toUpperCase().includes(c.krakenPair)
                );
                const label = matched ? `${matched.name} (${matched.symbol})` : pairKey;
                lines.push(`${label}: $${last.toLocaleString('en-US', { maximumFractionDigits: 2 })} USD`);
              }
              if (lines.length === 0) return null;
              return {
                title: 'Kraken Live Crypto Spot Ticker (USD)',
                url: `https://www.kraken.com/prices/${activeCoins[0].cgId}`,
                snippet: lines.join('\n'),
                publishedDate: new Date().toUTCString(),
                domain: 'kraken.com',
                liveVerified: true,
              };
            } catch {
              return null;
            }
          })(),
        ]);

        const available = [cgSource, coinbaseSource, binanceSource, krakenSource].filter(
          (s): s is LiveSource => Boolean(s)
        );
        if (available.length === 0) return null;

        // Combine all responding live exchange feeds into one authoritative multi-source spot summary
        // so CoinGecko, Coinbase, Binance, or Kraken outages fail over seamlessly.
        const primary = available[0];
        if (available.length === 1) return primary;
        const combinedSnippet = available
          .map((src) => `[${src.domain}]: ${src.snippet}`)
          .join('\n\n')
          .slice(0, 1800);
        return {
          ...primary,
          title: `Live Crypto Spot Prices (${available.map((s) => s.domain).join(', ')})`,
          snippet: combinedSnippet,
          publishedDate: new Date().toUTCString(),
          liveVerified: true,
        };
      })()
    );
  }

  if (tasks.length === 0) return [];
  // 4. Global Gold (gold-api XAU + frankfurter FX 24K/22K per 10g INR + Coinbase PAXG) when gold/xau/bullion asked
  if (/\b(gold|xau|bullion|24k|22k)\b/i.test(query)) {
    tasks.push(
      (async (): Promise<LiveSource | null> => {
        try {
          const [goldRes, fxRes] = await Promise.all([
            fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(3000) }),
            fetch('https://api.frankfurter.app/latest?from=USD&to=INR', {
              signal: AbortSignal.timeout(3000),
            }),
          ]);
          const goldJson = goldRes.ok ? await goldRes.json() : null;
          const fxJson = fxRes.ok ? await fxRes.json() : null;
          const xauUsdOz = Number(goldJson?.price);
          const usdInr = Number(fxJson?.rates?.INR || 85.0);
          if (Number.isFinite(xauUsdOz) && xauUsdOz > 0) {
            const inr10g24k = (xauUsdOz * usdInr / 31.1034768) * 10.0;
            const inr10g22k = inr10g24k * (22.0 / 24.0);
            return {
              title: 'Live Spot Gold (XAU/USD & Indicative 24K/22K 10g INR)',
              url: 'https://www.gold-api.com/',
              snippet: `Live Spot Gold (XAU): $${xauUsdOz.toFixed(2)}/oz | FX: 1 USD = ₹${usdInr.toFixed(2)} | Indicative Spot 24K (10g): ₹${Math.round(inr10g24k).toLocaleString('en-IN')} | Indicative Spot 22K (10g): ₹${Math.round(inr10g22k).toLocaleString('en-IN')}.`,
              publishedDate: new Date().toUTCString(),
              domain: 'gold-api.com',
              liveVerified: true,
            };
          }
        } catch {
          // Fall through to Coinbase PAXG spot below
        }
        try {
          const [usdRes, inrRes] = await Promise.all([
            fetch('https://api.coinbase.com/v2/prices/PAXG-USD/spot', {
              signal: AbortSignal.timeout(3000),
            }),
            fetch('https://api.coinbase.com/v2/prices/PAXG-INR/spot', {
              signal: AbortSignal.timeout(3000),
            }),
          ]);
          const usdData = usdRes.ok ? await usdRes.json() : null;
          const inrData = inrRes.ok ? await inrRes.json() : null;
          const usdVal = Number(usdData?.data?.amount);
          const inrVal = Number(inrData?.data?.amount);
          if (!Number.isFinite(usdVal) || usdVal <= 0) return null;
          const inrText =
            Number.isFinite(inrVal) && inrVal > 0
              ? ` | ₹${inrVal.toLocaleString('en-IN', { maximumFractionDigits: 0 })} INR / troy oz`
              : '';
          return {
            title: 'Coinbase Live Gold Spot (XAU/PAXG 1 Troy Oz)',
            url: 'https://www.coinbase.com/price/pax-gold',
            snippet: `Gold Spot (1 troy oz / ~31.1035g): $${usdVal.toLocaleString('en-US', { maximumFractionDigits: 2 })} USD${inrText}.`,
            publishedDate: new Date().toUTCString(),
            domain: 'coinbase.com',
            liveVerified: true,
          };
        } catch {
          return null;
        }
      })()
    );
  }

  // 4b. Live Tech News via Hacker News Algolia (zero-key)
  if (/\b(tech|ai|llm|nvidia|openai|rust|next\.js|software|developer)\s+(?:news|updates?|latest|trends?)\b/i.test(query)) {
    tasks.push(
      (async (): Promise<LiveSource | null> => {
        try {
          const res = await fetch(
            `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&hitsPerPage=5`,
            { signal: AbortSignal.timeout(3000) }
          );
          if (!res.ok) return null;
          const json = await res.json();
          const hits = Array.isArray(json?.hits) ? json.hits : [];
          const lines = hits
            .filter((h: any) => h?.title && h?.url)
            .slice(0, 5)
            .map((h: any) => `- ${h.title} (${h.url})`);
          if (lines.length === 0) return null;
          return {
            title: 'Hacker News Live Tech Updates',
            url: 'https://news.ycombinator.com/',
            snippet: lines.join('\n'),
            publishedDate: new Date().toUTCString(),
            domain: 'news.ycombinator.com',
            liveVerified: true,
          };
        } catch {
          return null;
        }
      })()
    );
  }

  // 5. Live Equity / Stock / Index Quotes via Yahoo Finance chart API
  if (
    /\b(stock|share|shares|equity|ticker|nasdaq|nyse|nifty|sensex|aapl|nvda|msft|tsla|googl|amzn|meta|reliance|tcs|infy)\b/i.test(
      query
    )
  ) {
    tasks.push(
      (async (): Promise<LiveSource | null> => {
        try {
          const tickerMatch = query
            .toUpperCase()
            .match(/\b(AAPL|NVDA|MSFT|TSLA|GOOGL|AMZN|META|NFLX|AMD|RELIANCE\.NS|TCS\.NS|INFY\.NS)\b/);
          let symbol = tickerMatch?.[1] || '';
          if (!symbol) {
            if (/\breliance\b/i.test(query)) symbol = 'RELIANCE.NS';
            else if (/\btcs\b/i.test(query)) symbol = 'TCS.NS';
            else if (/\binfy|infosys\b/i.test(query)) symbol = 'INFY.NS';
            else if (/\bnifty\b/i.test(query)) symbol = '^NSEI';
            else if (/\bsensex\b/i.test(query)) symbol = '^BSESN';
            else if (/\bnasdaq\b/i.test(query)) symbol = '^IXIC';
            else symbol = 'NVDA';
          }
          const res = await fetch(
            `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`,
            {
              headers: { 'User-Agent': 'Mozilla/5.0' },
              signal: AbortSignal.timeout(3500),
            }
          );
          if (!res.ok) return null;
          const json = await res.json();
          const meta = json?.chart?.result?.[0]?.meta;
          const price = Number(meta?.regularMarketPrice);
          const prevClose = Number(meta?.chartPreviousClose || meta?.previousClose);
          if (!Number.isFinite(price) || price <= 0) return null;
          const currency = meta?.currency || 'USD';
          const changePct =
            Number.isFinite(prevClose) && prevClose > 0
              ? (((price - prevClose) / prevClose) * 100).toFixed(2)
              : '0.00';
          return {
            title: `Yahoo Finance Live Quote — ${symbol}`,
            url: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`,
            snippet: `${symbol}: ${price.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${currency} (${Number(changePct) >= 0 ? '+' : ''}${changePct}% vs prev close).`,
            publishedDate: new Date().toUTCString(),
            domain: 'finance.yahoo.com',
            liveVerified: true,
          };
        } catch {
          return null;
        }
      })()
    );
  }

  const settled = await Promise.allSettled(tasks);
  return settled
    .filter((r): r is PromiseFulfilledResult<LiveSource | null> => r.status === 'fulfilled')
    .map((r) => r.value)
    .filter((s): s is LiveSource => Boolean(s));
}

// Main Orchestrator with Automatic Failover, Live URL Verification & Deduplication
export async function executeInstantWebSearch(
  query: string,
  options: SearchOptions = {}
): Promise<SearchOutput> {
  if (isBlockedAdultDomain(query)) {
    return {
      sources: [],
      contextPrompt: '',
      provider: 'none',
    };
  }
  const focus = options.focus || 'all';
  const cacheKey = `lot:web:${focus}:${query.trim().toLowerCase()}`;
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    return { ...cached.data, provider: 'cache' };
  }

  const distributedCached = await getDistributedJsonCache<SearchOutput>(cacheKey);
  if (distributedCached && Array.isArray(distributedCached.sources) && distributedCached.sources.length > 0) {
    searchCache.set(cacheKey, {
      expires: Date.now() + 3 * 60 * 1000,
      data: distributedCached,
    });
    return { ...distributedCached, provider: 'cache' };
  }

  let rawSources: LiveSource[] = [];
  let provider: SearchOutput['provider'] = 'none';
  const isTickerQuery = LIVE_TICKER_REGEX.test(query);

  // Combine Direct Live Ticker Sources + Tavily/Serper in parallel when relevant
  const hasTavily = Boolean(process.env.TAVILY_API_KEY);
  const hasSerper = Boolean(process.env.SERPER_API_KEY);

  const directTickerPromise = isTickerQuery ? fetchDirectLiveTickerSources(query) : Promise.resolve([]);

  if (hasTavily && hasSerper) {
    const [directRes, tavilyRes, serperRes] = await Promise.allSettled([
      directTickerPromise,
      searchTavily(query, focus),
      searchSerper(query, focus),
    ]);
    if (directRes.status === 'fulfilled' && directRes.value.length > 0) {
      rawSources.push(...directRes.value);
      provider = 'cache';
    }
    if (serperRes.status === 'fulfilled' && serperRes.value.length > 0) {
      rawSources.push(...serperRes.value);
      provider = 'serper';
    }
    if (tavilyRes.status === 'fulfilled' && tavilyRes.value.length > 0) {
      rawSources.push(...tavilyRes.value);
      provider = provider === 'none' ? 'tavily' : provider;
    }
  } else if (hasTavily) {
    const [directRes, tavilyRes] = await Promise.allSettled([
      directTickerPromise,
      searchTavily(query, focus),
    ]);
    if (directRes.status === 'fulfilled' && directRes.value.length > 0) {
      rawSources.push(...directRes.value);
      provider = 'cache';
    }
    if (tavilyRes.status === 'fulfilled' && tavilyRes.value.length > 0) {
      rawSources.push(...tavilyRes.value);
      provider = 'tavily';
    }
  } else if (hasSerper) {
    const [directRes, serperRes] = await Promise.allSettled([
      directTickerPromise,
      searchSerper(query, focus),
    ]);
    if (directRes.status === 'fulfilled' && directRes.value.length > 0) {
      rawSources.push(...directRes.value);
      provider = 'cache';
    }
    if (serperRes.status === 'fulfilled' && serperRes.value.length > 0) {
      rawSources.push(...serperRes.value);
      provider = 'serper';
    }
  } else {
    const directRes = await directTickerPromise.catch(() => [] as LiveSource[]);
    if (directRes.length > 0) {
      rawSources.push(...directRes);
      provider = 'duckduckgo';
    }
  }

  if (rawSources.length === 0) {
    try {
      rawSources = await searchDuckDuckGoFallback(query);
      if (rawSources.length > 0) provider = 'duckduckgo';
    } catch {}
  }

  // Strictly probe & deduplicate URLs so broken 404/dead links never reach the LLM or UI
  const dedupedSources = await verifyAndDeduplicateSources(query, rawSources, 6);
  const reranked = await rerankPassages(
    query,
    dedupedSources,
    (s) => `${s.title} ${s.snippet}`,
    { topK: 5, timeoutMs: 1200 }
  );
  const sources = reranked.items;

  const contextPrompt =
    sources.length > 0
      ? sources
          .map((s, i) => {
            const compressed = compressSnippetsForQuery(query, s.snippet, 420);
            return `[${i + 1}] ${s.title}${s.publishedDate ? ` (${s.publishedDate})` : ''}\nURL: ${s.url}\nExtract: ${compressed.text}`;
          })
          .join('\n\n')
      : '';

  const result: SearchOutput = { sources, contextPrompt, provider };

  if (sources.length > 0) {
    searchCache.set(cacheKey, {
      expires: Date.now() + 3 * 60 * 1000, // 3-minute freshness cache
      data: result,
    });
    void setDistributedJsonCache(cacheKey, result, isTickerQuery ? 90 : 300);
  }

  return result;
}
