/**
 * In-Memory AST Repository Map Engine
 * Builds a directed symbol reference graph connecting callers/callees and imports,
 * computes in-memory Google PageRank (d=0.85, 50 iterations, ε=1e-5),
 * and formats top definitions within a strict token budget for LLM context injection.
 */

import { createHash } from "crypto";
import {
  AstSymbol,
  FileImport,
  FileParseResult,
  RepoMapCacheEntry,
  RepoMapCacheStats,
  RepoMapOptions,
  RepoMapResult,
  TopSymbolSummary
} from "./types";
import { parseTypeScriptFile } from "./tsAstParser";
import { parsePythonFile } from "./pythonAstParser";

export * from "./types";
export { parseTypeScriptAst, parseTypeScriptFile } from "./tsAstParser";
export { parsePythonAst, parsePythonFile } from "./pythonAstParser";

const defaultParseCache = new Map<string, RepoMapCacheEntry>();
let cumulativeCacheHits = 0;
let cumulativeCacheMisses = 0;

export function estimateRepoMapTokens(text: string): number {
  return Math.ceil((text || "").length / 4);
}

export function getRepoMapCacheStats(): RepoMapCacheStats {
  return {
    hits: cumulativeCacheHits,
    misses: cumulativeCacheMisses,
    size: defaultParseCache.size,
  };
}

export function clearRepoMapCache(): void {
  defaultParseCache.clear();
  cumulativeCacheHits = 0;
  cumulativeCacheMisses = 0;
}

function hashContent(content: string): string {
  if (typeof createHash === "function") {
    return createHash("sha256").update(content, "utf8").digest("hex");
  }
  // Browser-bundle safe deterministic fallback when webpack aliases crypto: false
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < content.length; i++) {
    const ch = content.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

function cloneFileParseResult(res: FileParseResult): FileParseResult {
  return {
    filePath: res.filePath,
    symbols: res.symbols.map((s) => ({
      ...s,
      outgoingRefs: Array.isArray(s.outgoingRefs) ? [...s.outgoingRefs] : new Set(s.outgoingRefs),
      incomingRefs: undefined,
      pageRank: undefined,
    })),
    imports: res.imports.map((imp) => ({
      ...imp,
      specifiers: imp.specifiers.map((sp) => ({ ...sp })),
    })),
    exports: [...res.exports],
  };
}

interface ResolvedGraphNode {
  symbol: AstSymbol;
  outgoingTargets: Set<string>; // symbol IDs this symbol references
  incomingSources: Set<string>; // symbol IDs referencing this symbol
}

/**
 * Resolve relative or module path to candidate workspace file path
 */
function resolveImportPath(currentFile: string, importSource: string, indexedFiles: Set<string>): string | null {
  // Direct match
  if (indexedFiles.has(importSource)) return importSource;

  // Handle alias "@/..." or "~/"
  if (importSource.startsWith("@/") || importSource.startsWith("~/")) {
    const withoutAlias = importSource.replace(/^[@~]\//, "");
    for (const ext of ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js"]) {
      const candidate = withoutAlias + ext;
      if (indexedFiles.has(candidate)) return candidate;
    }
  }

  // Handle relative imports: "./foo", "../foo"
  if (importSource.startsWith(".")) {
    const currentDirParts = currentFile.split("/").slice(0, -1);
    const importParts = importSource.split("/");
    const resolvedParts = [...currentDirParts];

    for (const part of importParts) {
      if (part === ".") continue;
      if (part === "..") {
        resolvedParts.pop();
      } else {
        resolvedParts.push(part);
      }
    }

    const basePath = resolvedParts.join("/");
    for (const ext of ["", ".ts", ".tsx", ".js", ".jsx", ".py", "/index.ts", "/index.tsx", "/index.js"]) {
      const candidate = basePath + ext;
      if (indexedFiles.has(candidate)) return candidate;
    }
  }

  // Handle Python relative imports: ".module", "..module"
  if (importSource.startsWith(".")) {
    const currentDirParts = currentFile.split("/").slice(0, -1);
    const modClean = importSource.replace(/^\.+/, "");
    const candidate = [...currentDirParts, modClean].join("/") + ".py";
    if (indexedFiles.has(candidate)) return candidate;
  }

  return null;
}

/**
 * Builds the directed symbol reference graph and connects caller/callee edges
 */
function buildReferenceGraph(
  parseResults: Map<string, FileParseResult>
): Map<string, ResolvedGraphNode> {
  const graph = new Map<string, ResolvedGraphNode>();
  const nameToSymbols = new Map<string, AstSymbol[]>();
  const indexedFiles = new Set(parseResults.keys());

  // 1. Index all symbols into graph nodes and name index
  for (const [filePath, result] of parseResults.entries()) {
    for (const sym of result.symbols) {
      graph.set(sym.id, {
        symbol: sym,
        outgoingTargets: new Set<string>(),
        incomingSources: new Set<string>()
      });

      // Index by short name (e.g. "fetchData" or "User")
      const shortName = sym.name.includes(".") ? sym.name.split(".").pop()! : sym.name;
      if (!nameToSymbols.has(shortName)) {
        nameToSymbols.set(shortName, []);
      }
      nameToSymbols.get(shortName)!.push(sym);

      // Also index by qualified name
      if (sym.name !== shortName) {
        if (!nameToSymbols.has(sym.name)) {
          nameToSymbols.set(sym.name, []);
        }
        nameToSymbols.get(sym.name)!.push(sym);
      }
    }
  }

  // 2. Resolve references across symbols
  for (const [filePath, fileResult] of parseResults.entries()) {
    const fileImports = fileResult.imports;
    const sameFileSymbols = fileResult.symbols;

    for (const sym of sameFileSymbols) {
      const node = graph.get(sym.id);
      if (!node) continue;

      const rawRefs = Array.isArray(sym.outgoingRefs)
        ? sym.outgoingRefs
        : Array.from(sym.outgoingRefs);

      for (const refName of rawRefs) {
        let resolvedTargetId: string | null = null;

        // A. Check if ref is in the same file
        const sameFileTarget = sameFileSymbols.find(s => s.name === refName || s.name.endsWith("." + refName));
        if (sameFileTarget && sameFileTarget.id !== sym.id) {
          resolvedTargetId = sameFileTarget.id;
        }

        // B. Check explicit imports
        if (!resolvedTargetId) {
          for (const imp of fileImports) {
            const matchedSpec = imp.specifiers.find(s => (s.alias || s.name) === refName);
            if (matchedSpec) {
              const targetPath = resolveImportPath(filePath, imp.source, indexedFiles);
              if (targetPath) {
                const targetSym = graph.get(`${targetPath}#${matchedSpec.name}`) ||
                                  graph.get(`${targetPath}#${refName}`);
                if (targetSym) {
                  resolvedTargetId = targetSym.symbol.id;
                  break;
                }
              }
            } else if (imp.isDefault && imp.defaultName === refName) {
              const targetPath = resolveImportPath(filePath, imp.source, indexedFiles);
              if (targetPath) {
                // Find first exported symbol or symbol matching default
                const candidates = nameToSymbols.get(refName) || [];
                const targetSym = candidates.find(c => c.filePath === targetPath);
                if (targetSym) {
                  resolvedTargetId = targetSym.id;
                  break;
                }
              }
            }
          }
        }

        // C. Global lookup if not found yet
        if (!resolvedTargetId) {
          const candidates = nameToSymbols.get(refName);
          if (candidates && candidates.length > 0) {
            // If multiple, prioritize one with closest directory path
            let bestCandidate = candidates[0];
            let bestScore = -1;
            const currentDir = filePath.split("/").slice(0, -1).join("/");

            for (const cand of candidates) {
              if (cand.id === sym.id) continue;
              const candDir = cand.filePath.split("/").slice(0, -1).join("/");
              let score = 0;
              if (candDir === currentDir) score += 10;
              if (cand.filePath.includes("core") || cand.filePath.includes("types") || cand.filePath.includes("model")) score += 2;
              if (score > bestScore) {
                bestScore = score;
                bestCandidate = cand;
              }
            }

            if (bestCandidate && bestCandidate.id !== sym.id) {
              resolvedTargetId = bestCandidate.id;
            }
          }
        }

        // Connect directed edge: sym (caller) -> target (callee)
        if (resolvedTargetId && resolvedTargetId !== sym.id) {
          node.outgoingTargets.add(resolvedTargetId);
          const targetNode = graph.get(resolvedTargetId);
          if (targetNode) {
            targetNode.incomingSources.add(sym.id);
          }
        }
      }

      // Convert Sets to array/set on symbol for downstream usage
      sym.outgoingRefs = node.outgoingTargets;
    }
  }

  // Update incomingRefs on all symbols
  for (const node of graph.values()) {
    node.symbol.incomingRefs = node.incomingSources;
  }

  return graph;
}

/**
 * Computes in-memory PageRank over the directed reference graph
 * Formulation:
 * PR(u) = (1 - d)/N + d * (S_dangling / N) + d * sum_{v in In(u)} (PR(v) / Out(v))
 * Parameters: d = 0.85, maxIterations = 50, epsilon = 1e-5
 */
export function computePageRank(
  graph: Map<string, ResolvedGraphNode>,
  d = 0.85,
  maxIterations = 50,
  epsilon = 1e-5
): Map<string, number> {
  const nodeIds = Array.from(graph.keys());
  const N = nodeIds.length;
  const ranks = new Map<string, number>();

  if (N === 0) return ranks;
  if (N === 1) {
    ranks.set(nodeIds[0], 1.0);
    graph.get(nodeIds[0])!.symbol.pageRank = 1.0;
    return ranks;
  }

  // Initialize rank distribution uniformly: PR_0(u) = 1 / N
  const initialRank = 1.0 / N;
  for (const id of nodeIds) {
    ranks.set(id, initialRank);
  }

  for (let iter = 0; iter < maxIterations; iter++) {
    // 1. Calculate mass of dangling nodes (nodes with 0 outgoing links)
    let danglingSum = 0;
    for (const id of nodeIds) {
      const node = graph.get(id)!;
      if (node.outgoingTargets.size === 0) {
        danglingSum += ranks.get(id)!;
      }
    }

    const nextRanks = new Map<string, number>();
    const baseScore = (1.0 - d) / N + (d * danglingSum) / N;

    // 2. Distribute ranks from incoming callers
    for (const id of nodeIds) {
      const node = graph.get(id)!;
      let incomingSum = 0;

      for (const callerId of node.incomingSources) {
        const callerNode = graph.get(callerId)!;
        const callerOutDegree = callerNode.outgoingTargets.size;
        if (callerOutDegree > 0) {
          incomingSum += ranks.get(callerId)! / callerOutDegree;
        }
      }

      nextRanks.set(id, baseScore + d * incomingSum);
    }

    // 3. Convergence test: check total delta |PR_next - PR_current|
    let delta = 0;
    for (const id of nodeIds) {
      delta += Math.abs(nextRanks.get(id)! - ranks.get(id)!);
    }

    for (const id of nodeIds) {
      ranks.set(id, nextRanks.get(id)!);
    }

    if (delta < epsilon) {
      break;
    }
  }

  // Assign calculated PageRank scores back to AstSymbol objects
  for (const id of nodeIds) {
    const score = ranks.get(id)!;
    graph.get(id)!.symbol.pageRank = score;
  }

  return ranks;
}

function renderMapForSymbolCount(
  sortedSymbols: AstSymbol[],
  count: number,
  totalFileCount: number,
  maxTokens: number
): string {
  const selected = sortedSymbols.slice(0, count);
  const fileGroups = new Map<string, AstSymbol[]>();
  for (const sym of selected) {
    if (!fileGroups.has(sym.filePath)) {
      fileGroups.set(sym.filePath, []);
    }
    fileGroups.get(sym.filePath)!.push(sym);
  }

  const sortedFiles = Array.from(fileGroups.entries()).sort((a, b) => {
    const topA = a[1][0]?.pageRank || 0;
    const topB = b[1][0]?.pageRank || 0;
    if (topB !== topA) return topB - topA;
    return a[0].localeCompare(b[0]);
  });

  let output = "### LOT WORKSPACE REPOSITORY TOPOLOGY MAP\n";
  output += `Total indexed symbols: ${sortedSymbols.length} across ${totalFileCount} files (PageRank d=0.85)\n\n`;

  for (const [filePath, fileSyms] of sortedFiles) {
    const fileRank = (fileSyms[0]?.pageRank || 0).toFixed(4);
    output += `📁 **${filePath}** (Top Rank: ${fileRank})\n`;
    for (const sym of fileSyms) {
      const docStr = sym.docstring ? `\n    // ${sym.docstring}` : "";
      output += `  ├── [${sym.kind}] ${sym.signature}${docStr} (line ${sym.line})\n`;
    }
  }

  if (count < sortedSymbols.length) {
    output += `\n... (+${sortedSymbols.length - count} more symbols omitted to fit ${maxTokens} token budget)\n`;
  }

  return output.trim();
}

/**
 * Format repository map within configurable token budget (~1,500 tokens default)
 * Uses O(log N) binary search over PageRank-sorted symbols to maximize definitions within maxTokens.
 */
export function formatRepoMap(
  symbols: AstSymbol[],
  maxTokens = 1500
): { formattedMap: string; tokenEstimate: number; topSymbols: TopSymbolSummary[] } {
  if (symbols.length === 0) {
    const emptyMap = "### LOT REPOSITORY TOPOLOGY MAP\n(No symbols detected)";
    return {
      formattedMap: emptyMap,
      tokenEstimate: estimateRepoMapTokens(emptyMap),
      topSymbols: []
    };
  }

  // Deterministic sort: PageRank descending, then filePath, line, name
  const sortedSymbols = [...symbols].sort((a, b) => {
    const rankDiff = (b.pageRank || 0) - (a.pageRank || 0);
    if (rankDiff !== 0) return rankDiff;
    const fileCmp = a.filePath.localeCompare(b.filePath);
    if (fileCmp !== 0) return fileCmp;
    if (a.line !== b.line) return a.line - b.line;
    return a.name.localeCompare(b.name);
  });

  // Build top symbols summary list (all indexed symbols preserved for callers)
  const topSymbols: TopSymbolSummary[] = sortedSymbols.map(s => ({
    id: s.id,
    name: s.name,
    filePath: s.filePath,
    kind: s.kind,
    signature: s.signature,
    pageRank: Number((s.pageRank || 0).toFixed(6))
  }));

  if (maxTokens <= 0) {
    const zeroBudgetMap = "### LOT WORKSPACE REPOSITORY TOPOLOGY MAP\n(0 symbols included; 0 token budget)";
    return {
      formattedMap: zeroBudgetMap,
      tokenEstimate: estimateRepoMapTokens(zeroBudgetMap),
      topSymbols
    };
  }

  const distinctFiles = new Set(sortedSymbols.map((s) => s.filePath));
  const totalFileCount = distinctFiles.size;

  // Fast path: full map fits inside budget
  const fullMap = renderMapForSymbolCount(sortedSymbols, sortedSymbols.length, totalFileCount, maxTokens);
  if (estimateRepoMapTokens(fullMap) <= maxTokens) {
    return {
      formattedMap: fullMap,
      tokenEstimate: estimateRepoMapTokens(fullMap),
      topSymbols
    };
  }

  // O(log N) binary search for maximal symbol count fitting within maxTokens
  let lo = 0;
  let hi = sortedSymbols.length - 1;
  let bestCount = 0;
  let bestText = renderMapForSymbolCount(sortedSymbols, 0, totalFileCount, maxTokens);

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = renderMapForSymbolCount(sortedSymbols, mid, totalFileCount, maxTokens);
    if (estimateRepoMapTokens(candidate) <= maxTokens) {
      bestCount = mid;
      bestText = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // Tiny-budget guard: if even 0 symbols (header + omission footer) exceeds maxTokens
  if (bestCount === 0 && estimateRepoMapTokens(bestText) > maxTokens) {
    const maxChars = Math.max(0, Math.floor(maxTokens * 4));
    bestText = bestText.slice(0, maxChars).trimEnd();
  }

  return {
    formattedMap: bestText,
    tokenEstimate: estimateRepoMapTokens(bestText),
    topSymbols
  };
}

/**
 * Main Entrypoint: Generate Repo Map from workspace files
 */
export function generateRepoMap(
  files: Record<string, { path: string; content: string }>,
  maxTokensOrOptions: number | RepoMapOptions = 1500
): RepoMapResult {
  const options: RepoMapOptions =
    typeof maxTokensOrOptions === "number"
      ? { maxTokens: maxTokensOrOptions }
      : maxTokensOrOptions || {};

  const maxTokens = options.maxTokens ?? 1500;
  const useCache = options.useCache !== false;
  const activeCache = options.cache ?? defaultParseCache;
  const usingDefaultCache = !options.cache;

  let runHits = 0;
  let runMisses = 0;

  const parseResults = new Map<string, FileParseResult>();

  // 1. Parse all workspace files based on language extension (with SHA-256 content-hash cache)
  for (const [rawPath, file] of Object.entries(files)) {
    const cleanPath = (file.path || rawPath).replace(/\\/g, "/");
    const content = file.content || "";
    const isTsLike = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(cleanPath);
    const isPy = /\.py$/i.test(cleanPath);

    if (!isTsLike && !isPy) {
      continue;
    }

    const contentHash = hashContent(content);
    const cached = useCache ? activeCache.get(cleanPath) : undefined;

    if (cached && cached.hash === contentHash) {
      runHits++;
      if (usingDefaultCache) cumulativeCacheHits++;
      parseResults.set(cleanPath, cloneFileParseResult(cached.result));
      continue;
    }

    runMisses++;
    if (usingDefaultCache) cumulativeCacheMisses++;

    const parsed = isTsLike
      ? parseTypeScriptFile(cleanPath, content)
      : parsePythonFile(cleanPath, content);

    if (useCache) {
      activeCache.set(cleanPath, {
        hash: contentHash,
        result: cloneFileParseResult(parsed),
      });
    }

    parseResults.set(cleanPath, parsed);
  }

  // 2. Build symbol reference graph
  const graph = buildReferenceGraph(parseResults);

  // 3. Compute PageRank
  computePageRank(graph);

  // 4. Flatten all parsed symbols with updated PageRank
  const allSymbols: AstSymbol[] = [];
  for (const node of graph.values()) {
    allSymbols.push(node.symbol);
  }

  // 5. Format definition map within token budget
  const { formattedMap, tokenEstimate, topSymbols } = formatRepoMap(allSymbols, maxTokens);

  return {
    formattedMap,
    tokenEstimate,
    symbolCount: allSymbols.length,
    topSymbols,
    cacheStats: {
      hits: runHits,
      misses: runMisses,
      size: activeCache.size,
    },
  };
}

export interface SymbolGraphQueryOptions {
  target: string;
  direction?: "both" | "callers" | "dependencies";
  maxResults?: number;
}

export interface SymbolGraphQueryResult {
  focalNodes: Array<{ id: string; filePath: string; name: string; kind: string; signature: string }>;
  callers: Array<{ id: string; filePath: string; name: string; kind: string }>;
  dependencies: Array<{ id: string; filePath: string; name: string; kind: string }>;
  formattedSummary: string;
}

/**
 * Stage-2 Graph Context Traversal (`LSP / AST / Repo Graph`):
 * Queries incoming callers and outgoing imports/dependencies around any symbol or file path.
 */
export function querySymbolGraph(
  files: Record<string, { path: string; content: string }>,
  options: SymbolGraphQueryOptions
): SymbolGraphQueryResult {
  const targetClean = (options.target || "").trim().toLowerCase();
  const direction = options.direction ?? "both";
  const maxResults = Math.max(1, Math.min(options.maxResults ?? 16, 40));

  const parseResults = new Map<string, FileParseResult>();
  for (const [rawPath, file] of Object.entries(files || {})) {
    const cleanPath = (file.path || rawPath).replace(/\\/g, "/");
    const content = file.content || "";
    const isTsLike = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(cleanPath);
    const isPy = /\.py$/i.test(cleanPath);
    if (!isTsLike && !isPy) continue;

    const contentHash = hashContent(content);
    const cached = defaultParseCache.get(cleanPath);
    if (cached && cached.hash === contentHash) {
      parseResults.set(cleanPath, cloneFileParseResult(cached.result));
      continue;
    }

    const parsed = isTsLike
      ? parseTypeScriptFile(cleanPath, content)
      : parsePythonFile(cleanPath, content);
    defaultParseCache.set(cleanPath, { hash: contentHash, result: cloneFileParseResult(parsed) });
    parseResults.set(cleanPath, parsed);
  }

  const graph = buildReferenceGraph(parseResults);
  computePageRank(graph);

  const focalNodesRaw: ResolvedGraphNode[] = [];
  for (const node of graph.values()) {
    const symName = node.symbol.name.toLowerCase();
    const symPath = node.symbol.filePath.toLowerCase();
    if (!targetClean || symName.includes(targetClean) || symPath.includes(targetClean)) {
      focalNodesRaw.push(node);
    }
  }

  focalNodesRaw.sort((a, b) => (b.symbol.pageRank || 0) - (a.symbol.pageRank || 0));
  const selectedFocals = focalNodesRaw.slice(0, maxResults);

  const callerMap = new Map<string, { id: string; filePath: string; name: string; kind: string }>();
  const depMap = new Map<string, { id: string; filePath: string; name: string; kind: string }>();

  for (const node of selectedFocals) {
    if (direction === "both" || direction === "callers") {
      for (const callerId of node.incomingSources) {
        const callerNode = graph.get(callerId);
        if (callerNode && !callerMap.has(callerId)) {
          callerMap.set(callerId, {
            id: callerId,
            filePath: callerNode.symbol.filePath,
            name: callerNode.symbol.name,
            kind: callerNode.symbol.kind,
          });
        }
      }
    }
    if (direction === "both" || direction === "dependencies") {
      for (const depId of node.outgoingTargets) {
        const depNode = graph.get(depId);
        if (depNode && !depMap.has(depId)) {
          depMap.set(depId, {
            id: depId,
            filePath: depNode.symbol.filePath,
            name: depNode.symbol.name,
            kind: depNode.symbol.kind,
          });
        }
      }
    }
  }

  const focalNodes = selectedFocals.map((n) => ({
    id: n.symbol.id,
    filePath: n.symbol.filePath,
    name: n.symbol.name,
    kind: n.symbol.kind,
    signature: n.symbol.signature,
  }));
  const callers = Array.from(callerMap.values()).slice(0, maxResults);
  const dependencies = Array.from(depMap.values()).slice(0, maxResults);

  const lines: string[] = [];
  if (focalNodes.length === 0) {
    lines.push(`No AST symbols matched "${options.target}".`);
  } else {
    lines.push(`Graph Context for "${options.target}" (${focalNodes.length} focal symbol(s)):`);
    for (const f of focalNodes.slice(0, 6)) {
      lines.push(`- [focal] ${f.filePath}#${f.name} (${f.kind}): ${f.signature}`);
    }
    if (callers.length > 0) {
      lines.push(`Incoming callers (${callers.length}):`);
      for (const c of callers.slice(0, 8)) {
        lines.push(`  <- ${c.filePath}#${c.name} (${c.kind})`);
      }
    }
    if (dependencies.length > 0) {
      lines.push(`Outgoing dependencies (${dependencies.length}):`);
      for (const d of dependencies.slice(0, 8)) {
        lines.push(`  -> ${d.filePath}#${d.name} (${d.kind})`);
      }
    }
  }

  return {
    focalNodes,
    callers,
    dependencies,
    formattedSummary: lines.join("\n"),
  };
}
