"use client";

import React, { useMemo, useState } from "react";
import { Check, Code2, Copy, Download, Image as ImageIcon, Shapes, ShieldCheck } from "lucide-react";
import { sanitizeEditorialSvg, verifyEditorialSvgGeometry } from "@/lib/diagrams/diagramVerifier";
import { compileEditorialJsonToSvg } from "@/lib/diagrams/diagramRenderer";

interface EditorialDiagramBlockProps {
  code: string;
  isStreaming?: boolean;
}

export const EditorialDiagramBlock: React.FC<EditorialDiagramBlockProps> = ({
  code,
  isStreaming = false,
}) => {
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [exportingPng, setExportingPng] = useState(false);

  const safeSvg = useMemo(() => {
    const trimmed = (code || "").trim();
    if (trimmed.startsWith("{")) {
      const compiled = compileEditorialJsonToSvg(trimmed);
      return compiled ? sanitizeEditorialSvg(compiled) : "";
    }
    return sanitizeEditorialSvg(trimmed);
  }, [code]);
  const report = useMemo(
    () => (safeSvg ? verifyEditorialSvgGeometry(safeSvg) : null),
    [safeSvg]
  );

  const handleCopy = () => {
    navigator.clipboard.writeText(safeSvg || code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadSvg = () => {
    if (!safeSvg) return;
    const blob = new Blob([safeSvg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `lot-diagram-${Date.now()}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPng = async () => {
    if (!safeSvg || exportingPng) return;
    setExportingPng(true);
    try {
      const vbMatch = safeSvg.match(/\bviewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)/i);
      const width = vbMatch ? Math.min(2400, Math.max(400, Number(vbMatch[1]))) : 960;
      const height = vbMatch ? Math.min(1800, Math.max(240, Number(vbMatch[2]))) : 520;
      const scale = 2;

      const svgWithSize = /\bwidth\s*=/i.test(safeSvg)
        ? safeSvg
        : safeSvg.replace(/<svg\b/i, `<svg width="${width}" height="${height}"`);

      const blob = new Blob([svgWithSize], { type: "image/svg+xml;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);

      await new Promise<void>((resolve, reject) => {
        const img = new window.Image();
        img.onload = () => {
          try {
            const canvas = document.createElement("canvas");
            canvas.width = width * scale;
            canvas.height = height * scale;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              ctx.fillStyle = "#0d0d10";
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.scale(scale, scale);
              ctx.drawImage(img, 0, 0, width, height);
              canvas.toBlob((pngBlob) => {
                if (pngBlob) {
                  const pngUrl = URL.createObjectURL(pngBlob);
                  const a = document.createElement("a");
                  a.href = pngUrl;
                  a.download = `lot-diagram-${Date.now()}.png`;
                  a.click();
                  URL.revokeObjectURL(pngUrl);
                }
                resolve();
              }, "image/png");
            } else {
              resolve();
            }
          } catch (err) {
            reject(err);
          } finally {
            URL.revokeObjectURL(blobUrl);
          }
        };
        img.onerror = () => {
          URL.revokeObjectURL(blobUrl);
          reject(new Error("SVG rasterization failed"));
        };
        img.src = blobUrl;
      });
    } catch (err) {
      console.warn("PNG export fallback failed:", err);
    } finally {
      setExportingPng(false);
    }
  };

  return (
    <div className="my-4 rounded-xl overflow-hidden border border-zinc-800 bg-[#0d0d10]">
      <div className="flex items-center justify-between px-3.5 py-2 bg-[#141418] border-b border-zinc-800/80 text-xs text-zinc-400">
        <div className="flex items-center gap-2 font-mono text-zinc-300">
          <Shapes className="w-3.5 h-3.5 text-zinc-400" />
          <span>editorial svg</span>
          {report && !isStreaming && (
            <span
              className="hidden sm:inline-flex items-center gap-1 rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-zinc-400"
              title={
                report.valid
                  ? `4px grid geometry verified (${report.stats.nodes} nodes, ${report.stats.connectors} edges)`
                  : report.warnings.join(" • ")
              }
            >
              <ShieldCheck className="w-3 h-3 text-zinc-300" />
              <span>{report.valid ? "verified" : `${report.warnings.length} note`}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {safeSvg && (
            <>
              <button
                type="button"
                onClick={handleDownloadSvg}
                className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition-colors"
                title="Download standalone .svg"
              >
                <Download className="w-3.5 h-3.5" />
                <span>SVG</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadPng}
                disabled={exportingPng}
                className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition-colors disabled:opacity-50"
                title="Export crisp 2x PNG"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>{exportingPng ? "..." : "PNG"}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowCode((v) => !v)}
                className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition-colors"
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>{showCode ? "Diagram" : "Code"}</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition-colors"
            title="Copy SVG source"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-zinc-200" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>

      {!showCode && safeSvg ? (
        <div
          className="p-3 sm:p-4 overflow-x-auto flex justify-center [&_svg]:max-w-full [&_svg]:h-auto"
          dangerouslySetInnerHTML={{ __html: safeSvg }}
        />
      ) : !showCode && isStreaming ? (
        <div className="px-4 py-8 text-center text-xs font-mono text-zinc-400">
          Compiling 4px-grid editorial diagram...
        </div>
      ) : (
        <pre className="p-4 text-xs font-mono overflow-x-auto text-zinc-300 leading-relaxed">
          <code>{safeSvg || code}</code>
        </pre>
      )}
    </div>
  );
};

export default EditorialDiagramBlock;
