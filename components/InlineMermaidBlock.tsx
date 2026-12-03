"use client";

import React, { useEffect, useId, useState } from "react";
import { Check, Code2, Copy, GitFork } from "lucide-react";

interface InlineMermaidBlockProps {
  code: string;
  isStreaming?: boolean;
}

export const InlineMermaidBlock: React.FC<InlineMermaidBlockProps> = ({
  code,
  isStreaming = false,
}) => {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [svgHtml, setSvgHtml] = useState<string>("");
  const [showCode, setShowCode] = useState<boolean>(false);
  const [renderFailed, setRenderFailed] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const trimmed = (code || "").trim();
    if (!trimmed) return;

    // Wait briefly until stream stabilizes before running Mermaid parser
    const timer = setTimeout(async () => {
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
        const renderId = `lot_mmd_${rawId}_${Date.now()}`;
        const { svg } = await mermaid.render(renderId, trimmed);
        if (active && svg) {
          setSvgHtml(svg);
          setRenderFailed(false);
        }
      } catch {
        if (active && !isStreaming) {
          setRenderFailed(true);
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
