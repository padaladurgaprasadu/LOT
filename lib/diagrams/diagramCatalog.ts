/**
 * LOT Editorial Diagram Catalog & Progressive Prompt Directives
 * Modeled on cathrynlavery/diagram-design (MIT License):
 * - Injects ONLY the matched diagram type layout & editorial constraints (~1.5 KB)
 * - Enforces 4px grid, max 9 nodes / 12 arrows, zero shadows, and orthogonal r=8 elbows
 */

export type EditorialDiagramType =
  | "architecture"
  | "sequence"
  | "data-flow"
  | "er"
  | "state"
  | "timeline"
  | "quadrant"
  | "layers"
  | "steps"
  | "flowchart";

export type EditorialDiagramSkin = "dark" | "terminal";

const TYPE_LAYOUT_GUIDES: Record<EditorialDiagramType, string> = {
  architecture:
    "Left-to-right or 2-zone system architecture. Group boundaries in a subtle dashed/solid zone rect (rx=8), max 3 tiers, orthogonal connectors with directional arrowheads.",
  sequence:
    "Horizontal actor/service headers along top (y=48), vertical dashed lifelines, horizontal request/response arrows with masked uppercase message labels and return dashed strokes.",
  "data-flow":
    "Strictly left-to-right pipeline (Ingest -> Transform -> Store -> Serve). Distinct stage columns on 4px grid with throughput/protocol sublabels in 10px monospace.",
  er:
    "Entity tables with separated header strip (table name) and clean field rows (PK/FK badges in monospace). Max 5 entities, orthogonal cardinality paths.",
  state:
    "Focused state nodes (rx=8) with clear initial state indicator and single transition label per curved/orthogonal path. Keep states <= 7.",
  timeline:
    "Horizontal spine line (y=260) with alternating top/bottom milestone stems and crisp date/phase eyebrow markers.",
  quadrant:
    "2x2 orthogonal axis cross at canvas center with muted quadrant headers and plotted pill nodes (no overlapping labels).",
  layers:
    "Horizontal stacked architecture bands (max 5 layers, bottom infrastructure to top UI/API) with aligned vertical dependency arrows along margins.",
  steps:
    "3 to 5 numbered step cards horizontally aligned on a 4px grid with short action sublabels and sequential right-pointing connectors.",
  flowchart:
    "Top-down or left-right decision flow with clear Start/Process/Outcome shapes, max 9 nodes, and masked YES/NO orthogonal branch labels.",
};

export function detectEditorialDiagramType(query: string): EditorialDiagramType {
  const q = (query || "").toLowerCase();
  if (/\b(sequence|handshake|oauth|webhook|request.*response|lifecycle call)\b/.test(q)) {
    return "sequence";
  }
  if (/\b(er\b|entity.?relationship|database schema|tables|foreign key|postgres schema)\b/.test(q)) {
    return "er";
  }
  if (/\b(data.?flow|etl|pipeline|ingest|kafka|stream|medallion)\b/.test(q)) {
    return "data-flow";
  }
  if (/\b(state\s*machine|state diagram|fsm|status transitions)\b/.test(q)) {
    return "state";
  }
  if (/\b(timeline|roadmap|milestones|history|quarters)\b/.test(q)) {
    return "timeline";
  }
  if (/\b(quadrant|matrix|2x2|effort.*impact|priority)\b/.test(q)) {
    return "quadrant";
  }
  if (/\b(layer|layers|osi|stack|tier)\b/.test(q)) {
    return "layers";
  }
  if (/\b(step|steps|onboarding|workflow stages)\b/.test(q)) {
    return "steps";
  }
  if (/\b(flow\s*chart|decision|branch)\b/.test(q)) {
    return "flowchart";
  }
  return "architecture";
}

export function buildEditorialDiagramDirective(
  query: string,
  skin: EditorialDiagramSkin = "dark"
): string {
  const diagType = detectEditorialDiagramType(query);
  const typeRule = TYPE_LAYOUT_GUIDES[diagType];

  const palette =
    skin === "terminal"
      ? {
          bg: "#0a0a0a",
          node: "#141414",
          zone: "#111111",
          border: "#2b2b2b",
          text: "#f5f5f5",
          muted: "#9a9a9a",
          accent: "#ff5a36",
        }
      : {
          bg: "#0d0d10",
          node: "#18181b",
          zone: "#121216",
          border: "#52525b",
          text: "#f4f4f5",
          muted: "#a1a1aa",
          accent: "#f08a59",
        };

  return `

[EDITORIAL DIAGRAM SPECIFICATION — TYPE: ${diagType.toUpperCase()}]:
Render the diagram as a SINGLE self-contained accessible SVG inside a fenced \`\`\`lot-svg code block (NOT Mermaid).
Layout pattern (${diagType}): ${typeRule}

Strict SVG Construction Rules:
1. Root tag: \`<svg viewBox="0 0 960 520" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="lot-diag-title lot-diag-desc">\`
2. First children MUST be \`<title id="lot-diag-title">...</title>\` and \`<desc id="lot-diag-desc">...</desc>\`, followed by:
   \`<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 9 5 L 0 9 z" fill="#71717a"/></marker></defs>\`
3. Paint order: Canvas background \`<rect x="0" y="0" width="960" height="520" fill="${palette.bg}"/>\` -> optional outer zone frames (\`fill="${palette.zone}" stroke="${palette.border}" stroke-dasharray="4 4" rx="8"\`, enclosing member cards cleanly with >=24px inner padding) -> orthogonal \`<path marker-end="url(#arrow)" fill="none" stroke="#71717a" stroke-width="1.5"/>\` connectors -> opaque label mask \`<rect fill="${palette.bg}" .../>\` + uppercase connector text (<=14 chars, 10px monospace) -> node \`<rect>\` cards + node labels.
4. 4px Structural Grid & Non-Overlapping Coordinates: Use exact multiples of 4 (node width 168–200, height 68–80; >=48px gap between sibling nodes, e.g. columns x=48, 280, 512, 728 and rows y=96, 232, 368). Use \`rx="6"\` and \`stroke-width="1"\` (\`stroke="${palette.border}"\`, \`fill="${palette.node}"\`). ZERO box-shadows or drop-shadow filters.
5. Complexity Budget: Keep total leaf nodes <= 9 and total arrows <= 12. Highlight at most 1–2 focal nodes with \`stroke="${palette.accent}"\`. Text colors: title/primary \`fill="${palette.text}"\`, sublabels \`fill="${palette.muted}"\`.
6. Orthogonal Connectors ONLY: Connect exact edge midpoints (\`M x2 yMid H midX V nextYMid H nextX\` or \`M xMid y2 V nextY\`) using right angles or smooth \`Q\` elbows (` + "`r=8`" + `). Arrows must NEVER pass behind non-endpoint nodes or detach from card borders.
7. Security: Emit ONLY inside \`\`\`lot-svg (NEVER \`\`\`lot or \`\`\`mermaid). Pure static SVG geometry/typography ONLY — no \`<script>\`, no \`<foreignObject>\`, no external URLs, no \`on*\` attributes.
Follow the diagram with a concise 3–5 bullet architectural explanation.`;
}
