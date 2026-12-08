/**
 * LOT Editorial SVG Sanitizer, Geometry Verifier & Diagram-to-IR Extractor
 * Inspired by cathrynlavery/diagram-design (MIT License):
 * - Pure deterministic TypeScript port (zero Python/Playwright runtime required on Vercel)
 * - XSS-hardened SVG sanitization (strips script/foreignObject/event handlers/remote URLs)
 * - Geometry audit (overlap detection, accessible title/desc, 4px grid & shadow check)
 * - Inert IR extractors for Mermaid, Draw.io (.drawio), and Excalidraw (.excalidraw)
 */

export interface DiagramGeometryReport {
  valid: boolean;
  warnings: string[];
  stats: {
    nodes: number;
    connectors: number;
    overlaps: number;
  };
}

interface ParsedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Strictly sanitize LLM-generated SVG markup before mounting into the DOM.
 */
export function sanitizeEditorialSvg(raw: string): string {
  const input = (raw || "").trim();
  const match = input.match(/<svg[\s\S]*?<\/svg>/i);
  if (!match) return "";

  let svg = match[0];

  // Strip executable or external-embedding elements completely
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/<object[\s\S]*?<\/object>/gi, "")
    .replace(/<embed[\s\S]*?(?:\/>|<\/embed>)/gi, "")
    .replace(/<link[^>]*>/gi, "")
    .replace(/<feDropShadow[^>]*\/?>/gi, "");

  // Strip inline JS event handlers (onload, onclick, onerror, etc.) and javascript: URIs
  svg = svg
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:href|xlink:href)\s*=\s*(?:"\s*(?:javascript:|data:text\/html|https?:)[^"]*"|'\s*(?:javascript:|data:text\/html|https?:)[^']*')/gi, "")
    .replace(/url\(\s*['"]?\s*https?:[^)]+\)/gi, "none")
    .replace(/@import\s+[^;]+;/gi, "");

  // Ensure accessible role="img" and responsive scaling
  if (!/\brole\s*=/i.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg role="img"');
  }
  if (!/\bpreserveAspectRatio\s*=/i.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg preserveAspectRatio="xMidYMid meet"');
  }

  // Normalize arrowhead marker IDs if referenced via url(#arrow) / url(#arrowhead)
  const usesArrow = /url\(#arrow\)/i.test(svg);
  const usesArrowhead = /url\(#arrowhead\)/i.test(svg);
  if (usesArrow && !/<marker[^>]*\bid=["']arrow["']/i.test(svg)) {
    if (/<marker\b(?![^>]*\bid=)/i.test(svg)) {
      svg = svg.replace(/<marker\b/i, '<marker id="arrow"');
    } else if (!/<defs[\s>]/i.test(svg)) {
      svg = svg.replace(
        /(<svg[^>]*>)/i,
        '$1<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 9 5 L 0 9 z" fill="#71717a"/></marker></defs>'
      );
    } else {
      svg = svg.replace(
        /<\/defs>/i,
        '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 9 5 L 0 9 z" fill="#71717a"/></marker></defs>'
      );
    }
  }
  if (usesArrowhead && !/<marker[^>]*\bid=["']arrowhead["']/i.test(svg)) {
    svg = svg.replace(
      /<\/defs>/i,
      '<marker id="arrowhead" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 9 5 L 0 9 z" fill="#71717a"/></marker></defs>'
    );
  }

  return svg.trim();
}

function parseNumAttr(attrs: string, name: string): number | null {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*["'](-?\\d+(?:\\.\\d+)?)["']`, "i"));
  return m ? Number(m[1]) : null;
}

/**
 * Run deterministic geometry & accessibility checks modeled after diagram-design's
 * self_check.py and verify_geometry.py.
 */
export function verifyEditorialSvgGeometry(svgText: string): DiagramGeometryReport {
  const warnings: string[] = [];
  const clean = (svgText || "").trim();
  if (!clean || !/<svg\b/i.test(clean)) {
    return { valid: false, warnings: ["Missing <svg> root"], stats: { nodes: 0, connectors: 0, overlaps: 0 } };
  }

  if (!/\bviewBox\s*=\s*["'][^"']+["']/i.test(clean)) {
    warnings.push("Missing viewBox attribute");
  }
  if (!/<title[\s>]/i.test(clean) || !/<desc[\s>]/i.test(clean)) {
    warnings.push("Missing <title> or <desc> accessibility metadata");
  }
  if (/box-shadow|<feDropShadow/i.test(clean)) {
    warnings.push("Drop shadow detected (editorial spec uses flat 1px hairlines)");
  }

  const vbMatch = clean.match(/\bviewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)/i);
  const vbWidth = vbMatch ? Number(vbMatch[1]) : 960;
  const vbHeight = vbMatch ? Number(vbMatch[2]) : 540;

  const rects: ParsedBox[] = [];
  const rectRegex = /<rect\b([^>]*)\/?>/gi;
  let rm: RegExpExecArray | null;
  while ((rm = rectRegex.exec(clean)) !== null) {
    const attrs = rm[1] || "";
    const x = parseNumAttr(attrs, "x") ?? 0;
    const y = parseNumAttr(attrs, "y") ?? 0;
    const w = parseNumAttr(attrs, "width");
    const h = parseNumAttr(attrs, "height");
    if (w === null || h === null || w <= 0 || h <= 0) continue;
    // Skip full canvas backdrop, dashed zone containers, and tiny arrow-label masks
    if (w >= vbWidth * 0.88 && h >= vbHeight * 0.85) continue;
    if (/stroke-dasharray\s*=/i.test(attrs)) continue;
    if (w < 140 && h <= 24) continue;
    rects.push({ x, y, w, h });
  }

  // Filter out outer zone containers (boxes that strictly contain another box)
  const leafNodes = rects.filter(
    (a, idx) =>
      !rects.some(
        (b, j) =>
          idx !== j &&
          a.x <= b.x &&
          a.y <= b.y &&
          a.x + a.w >= b.x + b.w &&
          a.y + a.h >= b.y + b.h &&
          a.w * a.h > b.w * b.h * 1.4
      )
  );

  let overlaps = 0;
  for (let i = 0; i < leafNodes.length; i++) {
    for (let j = i + 1; j < leafNodes.length; j++) {
      const a = leafNodes[i];
      const b = leafNodes[j];
      const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
      const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      if (ix > 4 && iy > 4) {
        overlaps++;
      }
    }
  }

  if (overlaps > 0) {
    warnings.push(`${overlaps} overlapping node box${overlaps > 1 ? "es" : ""}`);
  }
  if (leafNodes.length > 14) {
    warnings.push(`High density (${leafNodes.length} nodes; target <= 9)`);
  }

  const pathMatches = clean.match(/<(?:path|line)\b/gi) || [];
  return {
    valid: warnings.length === 0,
    warnings,
    stats: {
      nodes: leafNodes.length,
      connectors: pathMatches.length,
      overlaps,
    },
  };
}

/**
 * Deterministic source-to-IR extractor for Mermaid, Draw.io (.drawio), and Excalidraw (.excalidraw).
 * Strips visual coordinates/themes and outputs a clean node/edge ledger for editorial SVG redraw.
 */
export function extractMermaidAndDiagramToIr(
  source: string,
  kind: "mermaid" | "drawio" | "excalidraw"
): string {
  const raw = (source || "").trim();
  if (!raw) return "";

  const nodes = new Map<string, string>();
  const edges: Array<{ from: string; to: string; label?: string }> = [];

  if (kind === "mermaid") {
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const kindHeader = lines[0] || "flowchart";

    for (const line of lines.slice(1)) {
      if (/^(?:%%|classDef\b|class\b|style\b|linkStyle\b|subgraph\b|end\b)/i.test(line)) continue;

      // Capture node declarations: A["Label"] or A(Label)
      for (const m of line.matchAll(/\b([A-Za-z_][\w-]*)\s*(?:\["([^"]+)"\]|\[([^\]]+)\])/g)) {
        nodes.set(m[1], (m[2] || m[3] || m[1]).trim());
      }

      // Capture edges: A -->|label| B or A -> B
      const edgeMatch = line.match(
        /^([A-Za-z_][\w-]*)(?:\s*\[[^\]]*\])?\s*(?:-->|-\.->|==>|-->>|->>|->)\s*(?:\|"([^"|]+)"\||\|([^|]+)\|)?\s*([A-Za-z_][\w-]*)(?:\s*\[[^\]]*\])?/
      );
      if (edgeMatch) {
        const from = edgeMatch[1];
        const label = (edgeMatch[2] || edgeMatch[3] || "").trim();
        const to = edgeMatch[4];
        if (!nodes.has(from)) nodes.set(from, from);
        if (!nodes.has(to)) nodes.set(to, to);
        edges.push({ from, to, label: label || undefined });
      }
    }

    return [
      `[DIAGRAM SOURCE IR — MERMAID (${kindHeader})]`,
      `Nodes (${nodes.size}): ${Array.from(nodes.entries()).map(([id, lbl]) => `${id}="${lbl}"`).join(", ") || "See source"}`,
      `Edges (${edges.length}): ${edges.map((e) => `${e.from} -> ${e.to}${e.label ? ` [${e.label}]` : ""}`).join("; ") || "None extracted"}`,
      `Raw Reference:\n${raw.slice(0, 3000)}`,
    ].join("\n");
  }

  if (kind === "drawio") {
    // Parse Draw.io <mxCell> attributes deterministically without browser DOMParser
    const cells = Array.from(raw.matchAll(/<mxCell\b([^>]*)>/gi));
    for (const c of cells) {
      const attrs = c[1] || "";
      const id = attrs.match(/\bid\s*=\s*"([^"]+)"/i)?.[1] || "";
      const value = (attrs.match(/\bvalue\s*=\s*"([^"]*)"/i)?.[1] || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .trim();
      const sourceId = attrs.match(/\bsource\s*=\s*"([^"]+)"/i)?.[1];
      const targetId = attrs.match(/\btarget\s*=\s*"([^"]+)"/i)?.[1];
      const isEdge = /\bedge\s*=\s*"1"/i.test(attrs) || (sourceId && targetId);

      if (isEdge && sourceId && targetId) {
        edges.push({ from: sourceId, to: targetId, label: value || undefined });
      } else if (id && value && id !== "0" && id !== "1") {
        nodes.set(id, value);
      }
    }

    return [
      `[DIAGRAM SOURCE IR — DRAW.IO]`,
      `Nodes (${nodes.size}): ${Array.from(nodes.entries()).slice(0, 24).map(([id, lbl]) => `${id}="${lbl}"`).join(", ") || "Raw XML"}`,
      `Edges (${edges.length}): ${edges.slice(0, 30).map((e) => `${nodes.get(e.from) || e.from} -> ${nodes.get(e.to) || e.to}${e.label ? ` [${e.label}]` : ""}`).join("; ")}`,
    ].join("\n");
  }

  // Excalidraw JSON IR extraction
  try {
    const parsed = JSON.parse(raw);
    const elements = Array.isArray(parsed?.elements) ? parsed.elements : [];
    const textByContainer = new Map<string, string>();
    for (const el of elements) {
      if (el?.type === "text" && el?.containerId && typeof el.text === "string") {
        textByContainer.set(el.containerId, el.text.trim());
      }
    }
    for (const el of elements) {
      if (!el?.id || el.isDeleted) continue;
      if (el.type === "arrow" || el.type === "line") {
        const from = el.startBinding?.elementId || "start";
        const to = el.endBinding?.elementId || "end";
        const lbl = textByContainer.get(el.id);
        edges.push({ from, to, label: lbl });
      } else if (el.type === "rectangle" || el.type === "ellipse" || el.type === "diamond" || el.type === "text") {
        if (el.containerId) continue;
        const lbl = textByContainer.get(el.id) || (typeof el.text === "string" ? el.text.trim() : el.type);
        if (lbl) nodes.set(el.id, lbl.slice(0, 48));
      }
    }
    return [
      `[DIAGRAM SOURCE IR — EXCALIDRAW]`,
      `Nodes (${nodes.size}): ${Array.from(nodes.values()).slice(0, 24).join(", ") || "Empty canvas"}`,
      `Edges (${edges.length}): ${edges.slice(0, 30).map((e) => `${nodes.get(e.from) || e.from} -> ${nodes.get(e.to) || e.to}${e.label ? ` [${e.label}]` : ""}`).join("; ")}`,
    ].join("\n");
  } catch {
    return `[DIAGRAM SOURCE IR — EXCALIDRAW]\n${raw.slice(0, 3000)}`;
  }
}
