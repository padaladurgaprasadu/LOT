"use client";

import React, { useEffect, useId, useState } from "react";
import { Check, Code2, Copy, GitFork, Shapes } from "lucide-react";

interface InlineMermaidBlockProps {
  code: string;
  isStreaming?: boolean;
  onUpgradeToEditorial?: (mermaidCode: string) => void;
}

/**
 * Auto-quotes unquoted Mermaid node labels containing special characters (parentheses, slashes, colons, literal \n)
 * so LLM-generated flowcharts render cleanly without Mermaid syntax errors.
 */
function sanitizeMermaidSyntax(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  // Only rewrite node bracket labels in flowchart/graph diagrams
  if (!/^(?:flowchart|graph)\b/im.test(trimmed)) {
    return trimmed;
  }

  return trimmed
    .split(/\r?\n/)
    .map((line) => {
      const classDefMatch = line.match(/^\s*classDef\s+([A-Za-z_][\w-]*)\s+(.+)$/i);
      if (classDefMatch) {
        // Normalize pastel/custom fills to dark monochrome with crisp readable text
        return `  classDef ${classDefMatch[1]} fill:#18181b,stroke:#52525b,color:#f4f4f5`;
      }
      const styleMatch = line.match(/^\s*style\s+([A-Za-z_][\w-]*)\s+(.+)$/i);
      if (styleMatch) {
        return `  style ${styleMatch[1]} fill:#18181b,stroke:#52525b,color:#f4f4f5`;
      }
      if (/^\s*(?:%%|subgraph\b|end\b|class\b|linkStyle\b)/i.test(line)) {
        return line;
      }
      // Quote unquoted square-bracket node labels AND pipe edge labels containing special characters
      return line
        .replace(
          /(\b[A-Za-z_][\w-]*)\[([^"\n\]]+)\]/g,
          (_m, id: string, label: string) => {
            const cleaned = label.replace(/\\n/g, "<br/>").replace(/"/g, "'").trim();
            if (/[()/:,&<>]/.test(cleaned)) {
              return `${id}["${cleaned}"]`;
            }
            return `${id}[${cleaned}]`;
          }
        )
        .replace(
          /(-->|-\.->|==>|---)\|([^"\n|]+)\|/g,
          (_m, arrow: string, edgeLabel: string) => {
            const cleaned = edgeLabel.replace(/\\n/g, "<br/>").replace(/"/g, "'").trim();
            if (/[()/:,&<>]/.test(cleaned)) {
              return `${arrow}|"${cleaned}"|`;
            }
            return `${arrow}|${cleaned}|`;
          }
        )
        .replace(/"([^"\n]*)"/g, (_m, inner: string) => `"${inner.replace(/\\n/g, "<br/>")}"`);
    })
    .join("\n");
}

export const InlineMermaidBlock: React.FC<InlineMermaidBlockProps> = ({
  code,
  isStreaming = false,
  onUpgradeToEditorial,
}) => {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [svgHtml, setSvgHtml] = useState<string>("");
  const [showCode, setShowCode] = useState<boolean>(false);
  const [renderFailed, setRenderFailed] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const sanitized = sanitizeMermaidSyntax(code);
    if (!sanitized) return;

    // Wait briefly until stream stabilizes before running Mermaid parser
    const timer = setTimeout(async () => {
      const renderId = `lot_mmd_${rawId}_${Date.now()}`;
      try {
        const mermaidMod = await import("mermaid");
        const mermaid = mermaidMod.default;
        mermaid.initialize({
          startOnLoad: false,
          theme: "dark",
          securityLevel: "strict",
          themeVariables: {
            background: "#0d0d10",
            primaryColor: "#18181b",
            primaryTextColor: "#f4f4f5",
            primaryBorderColor: "#52525b",
            lineColor: "#a1a1aa",
            secondaryColor: "#111114",
            tertiaryColor: "#141418",
            fontFamily: "ui-sans-serif, system-ui, sans-serif",
          },
        });
        // Validate syntax before render() so Mermaid never injects an error bomb SVG into the DOM
        await mermaid.parse(sanitized);
        const { svg } = await mermaid.render(renderId, sanitized);
        if (active && svg && !svg.includes("Syntax error in text")) {
          setSvgHtml(svg);
          setRenderFailed(false);
        } else if (active && !isStreaming) {
          setRenderFailed(true);
        }
      } catch {
        if (active && !isStreaming) {
          setRenderFailed(true);
        }
      } finally {
        if (typeof document !== "undefined") {
          document.getElementById(`d${renderId}`)?.remove();
          document.getElementById(renderId)?.remove();
        }
      }
    }, isStreaming ? 350 : 40);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [code, isStreaming, rawId]);

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="my-4 rounded-xl overflow-hidden border border-zinc-800 bg-[#0d0d10]">
      <div className="flex items-center justify-between px-3.5 py-2 bg-[#141418] border-b border-zinc-800/80 text-xs text-zinc-400">
        <div className="flex items-center gap-1.5 font-mono text-zinc-300">
          <GitFork className="w-3.5 h-3.5 text-zinc-400" />
          <span>mermaid</span>
        </div>
        <div className="flex items-center gap-1.5">
          {!isStreaming && onUpgradeToEditorial && (
            <button
              type="button"
              onClick={() => onUpgradeToEditorial(code)}
              className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition-colors"
              title="Redraw as crisp 4px-grid Editorial SVG"
            >
              <Shapes className="w-3.5 h-3.5" />
              <span>Editorial</span>
            </button>
          )}
          {svgHtml && !renderFailed && (
            <button
              type="button"
              onClick={() => setShowCode((v) => !v)}
              className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition-colors"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>{showCode ? "Diagram" : "Code"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition-colors"
            title="Copy Mermaid source"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-zinc-200" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>

      {!showCode && svgHtml && !renderFailed ? (
        <div
          className="p-4 overflow-x-auto flex justify-center [&_svg]:max-w-full [&_svg]:h-auto"
          dangerouslySetInnerHTML={{ __html: svgHtml }}
        />
      ) : (
        <pre className="p-4 text-xs font-mono overflow-x-auto text-zinc-300 leading-relaxed">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
};

export default InlineMermaidBlock;
