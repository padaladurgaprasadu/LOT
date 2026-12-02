/**
 * LOT Deterministic Citation & Claim Verification Helper
 * Resolves bare [n] references against verified sources and checks whether
 * cited numeric/factual tokens actually appear in retrieved source content.
 */

export interface GroundedSourceLike {
  title?: string;
  url: string;
  snippet?: string;
  domain?: string;
}

export interface CitationAuditSummary {
  citedIndices: number[];
  verifiedCount: number;
  unverifiedCount: number;
}

const NOISE_NUMBERS = new Set(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "2025", "2026"]);

/**
 * Normalizes bare `[1]` citation markers in markdown into clickable `[[1]](verifiedUrl)`
 * links without touching code blocks or existing markdown `[label](url)` links.
 */
export function linkifyInlineCitations(markdown: string, sourceUrls: string[]): string {
  if (!markdown || !sourceUrls || sourceUrls.length === 0) return markdown || "";

  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((segment, idx) => {
      // Odd segments are inline/fenced code blocks — never mutate code syntax (e.g. arr[1])
      if (idx % 2 === 1) return segment;

      // First convert bare `[[n]]` not already followed by `(url)` -> `[[n]](url)`
      let out = segment.replace(/\[\[(\d{1,2})\]\](?!\()/g, (match, numStr) => {
        const index = Number(numStr) - 1;
        const url = sourceUrls[index];
        return url ? `[[${numStr}]](${url})` : match;
      });

      // Then convert standalone `[n]` not preceded by `[` and not followed by `]` or `(` or `:`
      out = out.replace(/(^|[^\[])\[(\d{1,2})\](?![\]\(:])/g, (match, prefix, numStr) => {
        const index = Number(numStr) - 1;
        const url = sourceUrls[index];
        return url ? `${prefix}[[${numStr}]](${url})` : match;
      });

      return out;
    })
    .join("");
}

/**
 * Audits cited `[n]` sentences against retrieved source text so numeric claims
 * can be flagged or checked deterministically.
 */
export function auditCitationsAgainstSources(
  markdown: string,
  sources: GroundedSourceLike[]
): CitationAuditSummary {
  if (!markdown || !sources || sources.length === 0) {
    return { citedIndices: [], verifiedCount: 0, unverifiedCount: 0 };
  }

  const citedSet = new Set<number>();
  let verifiedCount = 0;
  let unverifiedCount = 0;

  const sentences = markdown.split(/(?<=[.!?])\s+|\n+/);
  for (const sentence of sentences) {
    const matches = Array.from(sentence.matchAll(/\[(\d{1,2})\](?:\([^)]+\))?/g));
    if (matches.length === 0) continue;

    const sentenceNums = (sentence.match(/\b\d[\d.,]{1,}\b/g) || []).filter(
      (n) => !NOISE_NUMBERS.has(n)
    );

    for (const m of matches) {
      const idx = Number(m[1]);
      if (idx < 1 || idx > sources.length) continue;
      citedSet.add(idx);

      const srcText = `${sources[idx - 1].title || ""} ${sources[idx - 1].snippet || ""}`.toLowerCase();
      if (sentenceNums.length === 0) {
        verifiedCount += 1;
      } else {
        const hasMatch = sentenceNums.some((n) => srcText.includes(n.replace(/,/g, "")) || srcText.includes(n));
        if (hasMatch) verifiedCount += 1;
        else unverifiedCount += 1;
      }
    }
  }

  return {
    citedIndices: Array.from(citedSet).sort((a, b) => a - b),
    verifiedCount,
    unverifiedCount,
  };
}
