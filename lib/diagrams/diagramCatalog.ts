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

  return `

[EDITORIAL DIAGRAM SPECIFICATION — TYPE: ${diagType.toUpperCase()}]:
Output a SINGLE valid JSON diagram specification inside a fenced \`\`\`lot-svg code block (LOT's 4px-grid renderer compiles it directly into an accessible monochrome SVG; do NOT emit raw SVG XML or Mermaid).
Pattern guidance (${diagType}): ${typeRule}

Required JSON Schema inside \`\`\`lot-svg:
{
  "type": "${diagType}",
  "title": "Short Diagram Title (<= 48 chars)",
  "subtitle": "Concise 1-line architecture summary (<= 80 chars)",
  "skin": "${skin}",
  "zones": [{ "label": "Zone Name", "nodes": ["id1", "id2"] }],
  "nodes": [
    { "id": "id1", "label": "Primary Name", "sub": "Protocol / Role", "col": 0, "row": 0 },
    { "id": "id2", "label": "Focal Service", "sub": "Core Engine", "col": 1, "row": 0, "accent": true }
  ],
  "edges": [
    { "from": "id1", "to": "id2", "label": "SHORT ACTION" }
  ]
}

Strict Constraints:
1. Keep total \`nodes\` <= 9 and \`edges\` <= 12. Highlight 1–2 focal nodes with \`"accent": true\`.
2. Assign logical grid columns \`col\` (0..3) and rows \`row\` (0..2) so flows read cleanly left-to-right or top-to-bottom with ZERO duplicate \`(col, row)\` slots (for sequence diagrams, list actors in left-to-right \`nodes\` order and sequential steps in \`edges\`, optionally \`"dashed": true\` for responses).
3. Keep node \`label\` <= 20 chars, \`sub\` <= 24 chars, edge \`label\` <= 14 UPPERCASE chars. Keep JSON strictly valid (no trailing commas, no comments).
Follow the \`\`\`lot-svg block with a concise 3–5 bullet architectural explanation.`;
}
