/**
 * Deterministic 4px-Grid Editorial SVG Layout Compiler
 * Converts compact structured graph specs from LOT into crisp, verified monochrome SVGs
 * without relying on error-prone LLM SVG pixel coordinate arithmetic.
 */

import type { EditorialDiagramSkin, EditorialDiagramType } from "./diagramCatalog";

export interface EditorialNodeSpec {
  id: string;
  label: string;
  sub?: string;
  col?: number;
  row?: number;
  accent?: boolean;
}

export interface EditorialEdgeSpec {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface EditorialZoneSpec {
  label: string;
  nodes: string[];
}

export interface EditorialDiagramSpec {
  type?: EditorialDiagramType;
  title?: string;
  subtitle?: string;
  skin?: EditorialDiagramSkin;
  zones?: EditorialZoneSpec[];
  nodes: EditorialNodeSpec[];
  edges?: EditorialEdgeSpec[];
}

interface Box {
  id: string;
  label: string;
  sub: string;
  x: number;
  y: number;
  w: number;
  h: number;
  col: number;
  row: number;
  accent: boolean;
}

const snap4 = (n: number): number => Math.round(n / 4) * 4;

function escapeXml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncateText(text: string, maxChars: number): string {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function isEditorialDiagramJson(raw: string): boolean {
  const s = (raw || "").trim();
  if (!s.startsWith("{")) return false;
  return /"nodes"\s*:\s*\[/.test(s) && /"label"\s*:/.test(s);
}

function parseEditorialSpec(raw: string): EditorialDiagramSpec | null {
  const cleaned = (raw || "")
    .trim()
    .replace(/^```(?:json|lot-svg|lot-diagram)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  if (!cleaned.startsWith("{")) return null;
  try {
    const obj = JSON.parse(cleaned);
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.nodes) || obj.nodes.length === 0) {
      return null;
    }
    return obj as EditorialDiagramSpec;
  } catch {
    return null;
  }
}

function resolveSkinPalette(skin: EditorialDiagramSkin = "dark") {
  return skin === "terminal"
    ? {
        bg: "#0a0a0a",
        node: "#141414",
        zone: "#101010",
        border: "#343434",
        text: "#f5f5f5",
        muted: "#9a9a9a",
        accent: "#ff5a36",
        edge: "#737373",
      }
    : {
        bg: "#0d0d10",
        node: "#18181b",
        zone: "#121216",
        border: "#52525b",
        text: "#f4f4f5",
        muted: "#a1a1aa",
        accent: "#f08a59",
        edge: "#71717a",
      };
}

/**
 * Assign missing (col, row) coordinates cleanly using topological levels.
 */
function assignGridSlots(nodes: EditorialNodeSpec[], edges: EditorialEdgeSpec[]): Array<EditorialNodeSpec & { col: number; row: number }> {
  const hasExplicit = nodes.every(
    (n) => typeof n.col === "number" && Number.isFinite(n.col) && typeof n.row === "number" && Number.isFinite(n.row)
  );
  if (hasExplicit) {
    const occupied = new Set<string>();
    return nodes.map((n) => {
      let col = Math.max(0, Math.round(n.col!));
      let row = Math.max(0, Math.round(n.row!));
      while (occupied.has(`${col}:${row}`)) {
        row += 1;
      }
      occupied.add(`${col}:${row}`);
      return { ...n, col, row };
    });
  }

  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (adj.has(e.from) && inDegree.has(e.to) && e.from !== e.to) {
      adj.get(e.from)!.push(e.to);
      inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
    }
  }

  const colMap = new Map<string, number>();
  const queue = nodes.filter((n) => (inDegree.get(n.id) || 0) === 0).map((n) => n.id);
  for (const id of queue) colMap.set(id, 0);

  let qi = 0;
  while (qi < queue.length) {
    const cur = queue[qi++];
    const curCol = colMap.get(cur) || 0;
    for (const next of adj.get(cur) || []) {
      const nextCol = Math.min(3, Math.max(colMap.get(next) || 0, curCol + 1));
      colMap.set(next, nextCol);
      inDegree.set(next, (inDegree.get(next) || 1) - 1);
      if ((inDegree.get(next) || 0) <= 0 && !queue.includes(next)) {
        queue.push(next);
      }
    }
  }

  // Fallback for cyclic nodes not visited
  nodes.forEach((n, idx) => {
    if (!colMap.has(n.id)) colMap.set(n.id, idx % 4);
  });

  const rowCounts = new Map<number, number>();
  return nodes.map((n) => {
    const col = typeof n.col === "number" ? Math.max(0, Math.round(n.col)) : colMap.get(n.id) || 0;
    const row = typeof n.row === "number" ? Math.max(0, Math.round(n.row)) : rowCounts.get(col) || 0;
    rowCounts.set(col, row + 1);
    return { ...n, col, row };
  });
}

function buildRoundedOrthogonalPath(pts: Array<{ x: number; y: number }>, r = 8): string {
  if (pts.length < 2) return "";
  if (pts.length === 2) {
    return `M ${snap4(pts[0].x)} ${snap4(pts[0].y)} L ${snap4(pts[1].x)} ${snap4(pts[1].y)}`;
  }

  const d: string[] = [`M ${snap4(pts[0].x)} ${snap4(pts[0].y)}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const dx1 = p1.x - p0.x;
    const dy1 = p1.y - p0.y;
    const dx2 = p2.x - p1.x;
    const dy2 = p2.y - p1.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 2 || len2 < 2) continue;
    const cornerR = Math.min(r, len1 / 2, len2 / 2);
    const sx = p1.x - (dx1 / len1) * cornerR;
    const sy = p1.y - (dy1 / len1) * cornerR;
    const ex = p1.x + (dx2 / len2) * cornerR;
    const ey = p1.y + (dy2 / len2) * cornerR;
    d.push(`L ${Math.round(sx)} ${Math.round(sy)} Q ${Math.round(p1.x)} ${Math.round(p1.y)} ${Math.round(ex)} ${Math.round(ey)}`);
  }
  const last = pts[pts.length - 1];
  d.push(`L ${snap4(last.x)} ${snap4(last.y)}`);
  return d.join(" ");
}

function renderSequenceSvg(
  spec: EditorialDiagramSpec,
  palette: ReturnType<typeof resolveSkinPalette>
): string {
  const nodes = spec.nodes.slice(0, 6);
  const edges = (spec.edges || []).slice(0, 10);
  const title = truncateText(spec.title || "Sequence Diagram", 52);
  const desc = truncateText(spec.subtitle || `${nodes.length} participants and ${edges.length} message flows`, 120);

  const width = 960;
  const colStep = snap4(Math.min(200, Math.max(132, (width - 96) / Math.max(1, nodes.length))));
  const boxW = Math.min(168, colStep - 24);
  const boxH = 52;
  const totalSpan = nodes.length * colStep - (colStep - boxW);
  const startX = snap4((width - totalSpan) / 2);
  const headerY = 92;
  const msgStartY = headerY + boxH + 40;
  const rowStep = 44;
  const height = snap4(Math.max(440, msgStartY + edges.length * rowStep + 56));
  const lifelineEndY = height - 32;

  const cxMap = new Map<string, number>();
  const actorSvg = nodes
    .map((n, idx) => {
      const x = snap4(startX + idx * colStep);
      const cx = snap4(x + boxW / 2);
      cxMap.set(n.id, cx);
      const stroke = n.accent ? palette.accent : palette.border;
      return `
  <line x1="${cx}" y1="${headerY + boxH}" x2="${cx}" y2="${lifelineEndY}" stroke="${palette.border}" stroke-width="1" stroke-dasharray="4 4"/>
  <rect x="${x}" y="${headerY}" width="${boxW}" height="${boxH}" rx="6" fill="${palette.node}" stroke="${stroke}" stroke-width="1"/>
  <text x="${cx}" y="${headerY + 24}" fill="${palette.text}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600" text-anchor="middle">${escapeXml(truncateText(n.label, 20))}</text>
  ${n.sub ? `<text x="${cx}" y="${headerY + 40}" fill="${palette.muted}" font-family="ui-monospace, monospace" font-size="10" text-anchor="middle">${escapeXml(truncateText(n.sub, 22))}</text>` : ""}`;
    })
    .join("");

  const msgSvg = edges
    .map((e, idx) => {
      const x1 = cxMap.get(e.from);
      const x2 = cxMap.get(e.to);
      if (x1 === undefined || x2 === undefined || x1 === x2) return "";
      const y = snap4(msgStartY + idx * rowStep);
      const dir = x2 > x1 ? 1 : -1;
      const midX = snap4((x1 + x2) / 2);
      const dash = e.dashed ? ` stroke-dasharray="4 4"` : "";
      const lbl = e.label ? truncateText(e.label.toUpperCase(), 22) : "";
      const maskW = lbl ? snap4(Math.min(180, lbl.length * 6.5 + 16)) : 0;
      return `
  <path d="M ${x1} ${y} L ${x2 - dir * 4} ${y}" fill="none" stroke="${palette.edge}" stroke-width="1.5"${dash} marker-end="url(#arrow)"/>
  ${
    lbl
      ? `<rect x="${snap4(midX - maskW / 2)}" y="${y - 16}" width="${maskW}" height="16" rx="3" fill="${palette.bg}"/>
  <text x="${midX}" y="${y - 5}" fill="${palette.muted}" font-family="ui-monospace, monospace" font-size="10" text-anchor="middle">${escapeXml(lbl)}</text>`
      : ""
  }`;
    })
    .join("");

  return `<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" preserveAspectRatio="xMidYMid meet" aria-labelledby="lot-diag-title lot-diag-desc">
  <title id="lot-diag-title">${escapeXml(title)}</title>
  <desc id="lot-diag-desc">${escapeXml(desc)}</desc>
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M 0 1 L 9 5 L 0 9 z" fill="${palette.edge}"/>
    </marker>
  </defs>
  <rect x="0" y="0" width="${width}" height="${height}" fill="${palette.bg}"/>
  <text x="48" y="38" fill="${palette.text}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="16" font-weight="600">${escapeXml(title)}</text>
  ${spec.subtitle ? `<text x="48" y="58" fill="${palette.muted}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12">${escapeXml(truncateText(spec.subtitle, 90))}</text>` : ""}
  ${actorSvg}
  ${msgSvg}
</svg>`;
}

export function compileEditorialJsonToSvg(
  rawOrObj: string | EditorialDiagramSpec,
  defaultSkin: EditorialDiagramSkin = "dark"
): string {
  const spec = typeof rawOrObj === "string" ? parseEditorialSpec(rawOrObj) : rawOrObj;
  if (!spec || !Array.isArray(spec.nodes) || spec.nodes.length === 0) return "";

  const skin: EditorialDiagramSkin = spec.skin === "terminal" ? "terminal" : defaultSkin;
  const palette = resolveSkinPalette(skin);

  if (spec.type === "sequence") {
    return renderSequenceSvg(spec, palette);
  }

  const rawNodes = spec.nodes.slice(0, 9);
  const rawEdges = (spec.edges || []).slice(0, 12);
  const slotted = assignGridSlots(rawNodes, rawEdges);

  const maxCol = Math.max(0, ...slotted.map((n) => n.col));
  const maxRow = Math.max(0, ...slotted.map((n) => n.row));
  const numCols = maxCol + 1;
  const numRows = maxRow + 1;

  const width = 960;
  const marginX = numCols >= 4 ? 32 : 48;
  const usableW = width - marginX * 2;
  const colGap = numCols >= 4 ? 72 : 84;
  const boxW = snap4(Math.min(208, Math.max(148, (usableW - colGap * Math.max(0, numCols - 1)) / numCols)));
  const boxH = 72;
  const rowGap = numRows >= 3 ? 68 : 84;
  const gridTotalW = numCols * boxW + Math.max(0, numCols - 1) * colGap;
  const originX = snap4((width - gridTotalW) / 2);

  const hasZones = Array.isArray(spec.zones) && spec.zones.length > 0;
  const headerBottom = hasZones ? 148 : 124;
  const gridTotalH = numRows * boxH + Math.max(0, numRows - 1) * rowGap;
  const height = snap4(Math.max(380, headerBottom + gridTotalH + 64));
  const originY = snap4(headerBottom + Math.max(0, (height - headerBottom - 44 - gridTotalH) / 2));

  const boxMap = new Map<string, Box>();
  const boxes: Box[] = slotted.map((n) => {
    const x = snap4(originX + n.col * (boxW + colGap));
    const y = snap4(originY + n.row * (boxH + rowGap));
    const box: Box = {
      id: n.id,
      label: truncateText(n.label, 22),
      sub: n.sub ? truncateText(n.sub, 26) : "",
      x,
      y,
      w: boxW,
      h: boxH,
      col: n.col,
      row: n.row,
      accent: Boolean(n.accent),
    };
    boxMap.set(n.id, box);
    return box;
  });

  // Outer Zone Boundaries (dashed rects wrapping member boxes with generous padding)
  const zoneSvg = (spec.zones || [])
    .map((z) => {
      const members = (z.nodes || []).map((id) => boxMap.get(id)).filter((b): b is Box => Boolean(b));
      if (members.length === 0) return "";
      const minX = Math.min(...members.map((b) => b.x)) - 16;
      const minY = Math.min(...members.map((b) => b.y)) - 34;
      const maxX = Math.max(...members.map((b) => b.x + b.w)) + 16;
      const maxY = Math.max(...members.map((b) => b.y + b.h)) + 16;
      return `
  <rect x="${snap4(minX)}" y="${snap4(minY)}" width="${snap4(maxX - minX)}" height="${snap4(maxY - minY)}" rx="8" fill="${palette.zone}" stroke="${palette.border}" stroke-width="1" stroke-dasharray="4 4"/>
  <text x="${snap4(minX + 12)}" y="${snap4(minY + 18)}" fill="${palette.muted}" font-family="ui-monospace, monospace" font-size="10" font-weight="600" letter-spacing="0.06em">${escapeXml(truncateText(z.label.toUpperCase(), 24))}</text>`;
    })
    .join("");

  // Orthogonal Edges (paths rendered behind nodes, labels rendered above nodes so nothing clips)
  const edgePaths: string[] = [];
  const edgeLabels: string[] = [];
  rawEdges.forEach((e, edgeIdx) => {
    const src = boxMap.get(e.from);
    const dst = boxMap.get(e.to);
    if (!src || !dst || src.id === dst.id) return;

    let pts: Array<{ x: number; y: number }>;
    let labelPos: { x: number; y: number };

    if (src.row === dst.row && Math.abs(dst.col - src.col) === 1) {
      // Adjacent columns on same row
      const forward = dst.x > src.x;
      const sx = forward ? src.x + src.w : src.x;
      const ex = forward ? dst.x : dst.x + dst.w;
      const y = src.y + src.h / 2;
      pts = [
        { x: sx, y },
        { x: ex, y },
      ];
      labelPos = { x: (sx + ex) / 2, y: y - 14 };
    } else if (src.col === dst.col && Math.abs(dst.row - src.row) === 1) {
      // Adjacent rows in same column
      const down = dst.y > src.y;
      const x = src.x + src.w / 2;
      const sy = down ? src.y + src.h : src.y;
      const ey = down ? dst.y : dst.y + dst.h;
      pts = [
        { x, y: sy },
        { x, y: ey },
      ];
      labelPos = { x, y: (sy + ey) / 2 };
    } else if (src.row === dst.row) {
      // Long horizontal jump over intermediate nodes -> route cleanly above zone headers
      const laneOffset = (hasZones ? 54 : 28) + (edgeIdx % 3) * 16;
      const above = src.row === 0;
      const laneY = above ? src.y - laneOffset : src.y + src.h + laneOffset;
      const sx = src.x + src.w * 0.72;
      const ex = dst.x + dst.w * 0.68;
      const sy = above ? src.y : src.y + src.h;
      const ey = above ? dst.y : dst.y + dst.h;
      pts = [
        { x: sx, y: sy },
        { x: sx, y: laneY },
        { x: ex, y: laneY },
        { x: ex, y: ey },
      ];
      labelPos = { x: (sx + ex) / 2, y: laneY };
    } else {
      // Cross-row & cross-column orthogonal Z/L elbow through open inter-column gap
      const forward = dst.col > src.col;
      const sx = forward ? src.x + src.w : src.x;
      const sy = src.y + src.h / 2;
      const ex = forward ? dst.x : dst.x + dst.w;
      const ey = dst.y + dst.h / 2;
      const gapOffset = ((edgeIdx % 3) - 1) * 8;
      const midX = snap4((sx + ex) / 2 + gapOffset);
      pts = [
        { x: sx, y: sy },
        { x: midX, y: sy },
        { x: midX, y: ey },
        { x: ex, y: ey },
      ];
      labelPos = { x: midX, y: (sy + ey) / 2 };
    }

    const d = buildRoundedOrthogonalPath(pts, 8);
    const dash = e.dashed ? ` stroke-dasharray="4 4"` : "";
    const lbl = e.label ? truncateText(e.label.toUpperCase(), 14) : "";
    const maskW = lbl ? snap4(Math.min(128, Math.max(40, lbl.length * 6.5 + 14))) : 0;

    edgePaths.push(
      `  <path d="${d}" fill="none" stroke="${palette.edge}" stroke-width="1.5"${dash} marker-end="url(#arrow)"/>`
    );
    if (lbl) {
      edgeLabels.push(
        `  <rect x="${snap4(labelPos.x - maskW / 2)}" y="${snap4(labelPos.y - 9)}" width="${maskW}" height="18" rx="3" fill="${palette.bg}"/>\n  <text x="${snap4(labelPos.x)}" y="${snap4(labelPos.y + 3)}" fill="${palette.muted}" font-family="ui-monospace, monospace" font-size="9.5" font-weight="500" text-anchor="middle">${escapeXml(lbl)}</text>`
      );
    }
  });
  const edgePathSvg = edgePaths.join("\n");
  const edgeLabelSvg = edgeLabels.join("\n");

  // Node Cards (rendered strictly after zones & arrow paths, text strictly after card rect)
  const nodeSvg = boxes
    .map((b) => {
      const stroke = b.accent ? palette.accent : palette.border;
      const cx = snap4(b.x + b.w / 2);
      const titleY = b.sub ? b.y + 32 : b.y + 41;
      const subY = b.y + 50;
      return `
  <rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="6" fill="${palette.node}" stroke="${stroke}" stroke-width="${b.accent ? "1.5" : "1"}"/>
  <text x="${cx}" y="${titleY}" fill="${palette.text}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13.5" font-weight="600" text-anchor="middle">${escapeXml(b.label)}</text>
  ${b.sub ? `<text x="${cx}" y="${subY}" fill="${palette.muted}" font-family="ui-monospace, monospace" font-size="10.5" text-anchor="middle">${escapeXml(b.sub)}</text>` : ""}`;
    })
    .join("");

  const title = truncateText(spec.title || "System Architecture", 56);
  const subtitle = spec.subtitle
    ? truncateText(spec.subtitle, 96)
    : `${boxes.length} components, ${rawEdges.length} connections`;

  return `<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" preserveAspectRatio="xMidYMid meet" aria-labelledby="lot-diag-title lot-diag-desc">
  <title id="lot-diag-title">${escapeXml(title)}</title>
  <desc id="lot-diag-desc">${escapeXml(subtitle)}</desc>
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M 0 1 L 9 5 L 0 9 z" fill="${palette.edge}"/>
    </marker>
  </defs>
  <rect x="0" y="0" width="${width}" height="${height}" fill="${palette.bg}"/>
  <text x="48" y="38" fill="${palette.text}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="16" font-weight="600">${escapeXml(title)}</text>
  <text x="48" y="58" fill="${palette.muted}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12">${escapeXml(subtitle)}</text>
  ${zoneSvg}
  ${edgePathSvg}
  ${nodeSvg}
  ${edgeLabelSvg}
</svg>`;
}
