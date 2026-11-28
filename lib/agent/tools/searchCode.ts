import { generateRepoMap, TopSymbolSummary } from "../../ast/repoMapEngine";
import { SearchHit } from "../../workspace/types";
import { toAgentWorkspace, ToolContext, ToolSchema } from "./types";

export interface SearchCodeInput {
  query: string;
  path?: string;
  maxResults?: number;
  includeRepoMap?: boolean;
  isRegex?: boolean;
  caseSensitive?: boolean;
}

export interface SearchCodeOutput {
  matches: SearchHit[];
  repoMapSymbols?: TopSymbolSummary[];
  total_count: number;
  truncated: boolean;
  error?: string;
}

export const SEARCH_CODE_TOOL_SCHEMA: ToolSchema = {
  name: "search_code",
  description:
    "Search workspace files by literal text or regex (using ripgrep when available with Node fallback), returning total_count, truncation status, and optional AST RepoMap symbol ranking.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Text or regex pattern to search for." },
      path: { type: "string", description: "Optional directory or file path filter." },
      maxResults: { type: "number", description: "Maximum number of matches to return (default 50)." },
      includeRepoMap: { type: "boolean", description: "Include ranked AST RepoMap symbols and boost matches by PageRank." },
      isRegex: { type: "boolean", description: "Interpret query as a regular expression." },
      caseSensitive: { type: "boolean", description: "Match case-sensitively." },
    },
    required: ["query"],
  },
};

export async function searchCode(input: SearchCodeInput, ctx: ToolContext): Promise<SearchCodeOutput> {
  if (!input || typeof input.query !== "string" || !input.query.trim()) {
    return {
      matches: [],
      total_count: 0,
      truncated: false,
    };
  }

  const isRegex = Boolean(input.isRegex);
  const caseSensitive = Boolean(input.caseSensitive);

  if (isRegex) {
    try {
      new RegExp(input.query, caseSensitive ? "" : "i");
    } catch (err: any) {
      return {
        matches: [],
        total_count: 0,
        truncated: false,
        error: `Invalid regex pattern: ${err?.message || "SyntaxError"}`,
      };
    }
  }

  const ws = toAgentWorkspace(ctx.workspace);
  const limit =
    typeof input.maxResults === "number" && Number.isFinite(input.maxResults) && input.maxResults > 0
      ? Math.floor(input.maxResults)
      : 50;

  // Overscan beyond `limit` so total_count and truncated reflect true workspace hit counts
  const scanLimit = Math.max(limit + 1, 10000);
  const allHits = await ws.searchFiles(input.query, {
    path: input.path,
    isRegex,
    caseSensitive,
    maxResults: scanLimit,
  });

  const total_count = allHits.length;
  const truncated = total_count > limit;

  let repoMapSymbols: TopSymbolSummary[] | undefined;
  let orderedHits = allHits;

  if (input.includeRepoMap) {
    const wsFiles = await ws.getWorkspaceFiles();
    const structured: Record<string, { path: string; content: string }> = {};
    for (const [p, content] of Object.entries(wsFiles)) {
      structured[p] = { path: p, content };
    }
    const repoMap = generateRepoMap(structured, { maxTokens: 1500 });
    repoMapSymbols = repoMap.topSymbols;

    // Boost hits in higher-PageRank files while preserving relative line order within the same file
    const fileRank = new Map<string, number>();
    for (const sym of repoMapSymbols) {
      const prev = fileRank.get(sym.filePath) ?? 0;
      if (sym.pageRank > prev) {
        fileRank.set(sym.filePath, sym.pageRank);
      }
    }

    orderedHits = allHits
      .map((hit, idx) => ({ hit, idx, rank: fileRank.get(hit.path) ?? 0 }))
      .sort((a, b) => (b.rank !== a.rank ? b.rank - a.rank : a.idx - b.idx))
      .map((entry) => entry.hit);
  }

  return {
    matches: orderedHits.slice(0, limit),
    ...(repoMapSymbols ? { repoMapSymbols } : {}),
    total_count,
    truncated,
  };
}

export const search_code = searchCode;
