/**
 * LOT Context Compressor (inspired by context-mode & progressive-disclosure memory)
 *
 * Compacts verbose scraped web articles and tool observations into dense,
 * query-relevant slices so LLM prompts use fewer input tokens while keeping
 * exact facts, figures, URLs, file:line references, and error traces intact.
 */

export interface CompressionResult {
  text: string;
  originalBytes: number;
  compressedBytes: number;
  savedBytes: number;
  ratio: number;
}

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "he",
  "in", "is", "it", "its", "of", "on", "that", "the", "to", "was", "were",
  "will", "with", "what", "when", "where", "which", "who", "why", "how",
  "this", "these", "those", "your", "our", "their", "about", "into", "or",
]);

function extractTerms(text: string): string[] {
  return (text || "")
    .toLowerCase()
    .split(/[^a-z0-9_\u0900-\u0d7f]+/i)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}

function scoreSlice(slice: string, queryTerms: string[], idx: number): number {
  const lower = slice.toLowerCase();
  let overlap = 0;
  for (const term of queryTerms) {
    if (lower.includes(term)) overlap += 1;
  }
  const termScore = queryTerms.length > 0 ? (overlap / queryTerms.length) * 4.0 : 0;
  // Reward concrete numbers/versions/errors/code symbols over generic filler prose
  const hasNumbersOrMetrics = /\d+(?:\.\d+)?%?|\$\d+|₹\s*\d+|http:\/\/|https:\/\//i.test(slice) ? 0.6 : 0;
  const hasErrorOrStack = /\b(error|exception|failed|warning|typeerror|syntaxerror|line \d+)\b/i.test(slice)
    ? 0.9
    : 0;
  const earlyBonus = Math.max(0, 0.4 - idx * 0.03);
  return termScore + hasNumbersOrMetrics + hasErrorOrStack + earlyBonus;
}

/**
 * Compresses raw retrieved web/document text into the highest-signal query-relevant slices.
 */
export function compressSnippetsForQuery(
  query: string,
  rawText: string,
  maxChars = 1400
): CompressionResult {
  const original = (rawText || "").trim();
  const originalBytes = original.length;
  if (!original || original.length <= maxChars) {
    return {
      text: original,
      originalBytes,
      compressedBytes: originalBytes,
      savedBytes: 0,
      ratio: 1,
    };
  }

  const queryTerms = Array.from(new Set(extractTerms(query)));
  const rawParagraphs = original
    .split(/\n{2,}|(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p.length >= 16);

  if (rawParagraphs.length === 0) {
    const truncated = `${original.slice(0, Math.max(0, maxChars - 3)).trim()}...`;
    return {
      text: truncated,
      originalBytes,
      compressedBytes: truncated.length,
      savedBytes: Math.max(0, originalBytes - truncated.length),
      ratio: truncated.length / Math.max(1, originalBytes),
    };
  }

  // Deduplicate near-identical slices cleanly
  const seenSignatures = new Set<string>();
  const scored: Array<{ idx: number; text: string; score: number }> = [];

  for (let i = 0; i < rawParagraphs.length; i++) {
    const p = rawParagraphs[i];
    const sig = p.toLowerCase().slice(0, 80);
    if (seenSignatures.has(sig)) continue;
    seenSignatures.add(sig);
    scored.push({
      idx: i,
      text: p,
      score: scoreSlice(p, queryTerms, i),
    });
  }

  // Select top-scoring slices while fitting budget, then restore logical reading order
  const byRank = [...scored].sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
  const selected: typeof scored = [];
  let usedChars = 0;

  for (const item of byRank) {
    const needed = item.text.length + (selected.length > 0 ? 2 : 0);
    if (usedChars + needed > maxChars) {
      if (selected.length === 0) {
        selected.push({
          ...item,
          text: `${item.text.slice(0, Math.max(0, maxChars - 3)).trim()}...`,
        });
      }
      continue;
    }
    selected.push(item);
    usedChars += needed;
    if (usedChars >= maxChars * 0.95) break;
  }

  selected.sort((a, b) => a.idx - b.idx);
  const text = selected.map((s) => s.text).join("\n\n");
  const compressedBytes = text.length;
  return {
    text,
    originalBytes,
    compressedBytes,
    savedBytes: Math.max(0, originalBytes - compressedBytes),
    ratio: compressedBytes / Math.max(1, originalBytes),
  };
}

/**
 * Compresses verbose coding-agent tool output (search_code, run_bash, read_file slices)
 * while keeping head context, error lines, matching lines, and tail exit status.
 */
export function compressToolObservation(
  observation: string,
  query = "",
  maxChars = 3200
): CompressionResult {
  const raw = (observation || "").trim();
  const originalBytes = raw.length;
  if (!raw || raw.length <= maxChars) {
    return {
      text: raw,
      originalBytes,
      compressedBytes: originalBytes,
      savedBytes: 0,
      ratio: 1,
    };
  }

  const lines = raw.split(/\r?\n/);
  if (lines.length <= 16) {
    const headLen = Math.floor(maxChars * 0.65);
    const tailLen = Math.max(0, maxChars - headLen - 28);
    const text = `${raw.slice(0, headLen)}\n...[compressed output]...\n${raw.slice(-tailLen)}`;
    return {
      text,
      originalBytes,
      compressedBytes: text.length,
      savedBytes: Math.max(0, originalBytes - text.length),
      ratio: text.length / Math.max(1, originalBytes),
    };
  }

  const terms = Array.from(new Set(extractTerms(query)));
  const keepIndices = new Set<number>();

  // Always preserve first 6 lines and last 6 lines
  for (let i = 0; i < Math.min(6, lines.length); i++) keepIndices.add(i);
  for (let i = Math.max(0, lines.length - 6); i < lines.length; i++) keepIndices.add(i);

  // Rank middle lines by error markers or query term hits
  const middleRanked = lines
    .map((line, idx) => {
      if (keepIndices.has(idx) || !line.trim()) return { idx, score: -1 };
      const lower = line.toLowerCase();
      let score = 0;
      if (/\b(error|failed|exception|warn|export\s+|function\s+|class\s+)\b/i.test(line)) {
        score += 3;
      }
      for (const term of terms) {
        if (lower.includes(term)) score += 2;
      }
      return { idx, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  for (const m of middleRanked) {
    if (keepIndices.size >= 45) break;
    keepIndices.add(m.idx);
  }

  const sortedIndices = Array.from(keepIndices).sort((a, b) => a - b);
  const outLines: string[] = [];
  let lastIdx = -1;
  let charBudget = 0;

  for (const idx of sortedIndices) {
    if (lastIdx !== -1 && idx > lastIdx + 1) {
      outLines.push(`... (${idx - lastIdx - 1} omitted lines) ...`);
    }
    const line = lines[idx];
    if (charBudget + line.length + 1 > maxChars) break;
    outLines.push(line);
    charBudget += line.length + 1;
    lastIdx = idx;
  }

  const text = outLines.join("\n");
  return {
    text,
    originalBytes,
    compressedBytes: text.length,
    savedBytes: Math.max(0, originalBytes - text.length),
    ratio: text.length / Math.max(1, originalBytes),
  };
}
