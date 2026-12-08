import { NextRequest, NextResponse } from "next/server";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import {
  NIM_BASE_URL,
  VERIFIED_NIM_MODELS,
  getNimApiKeyPool,
} from "@/lib/intelligence/nimCatalog";
import {
  buildVisionScanPayload,
  chunkText,
  classifyFile,
  ScanResult,
} from "@/lib/scannerEngine";
import { extractDocumentTextServer, upsertChunksToQdrant } from "@/lib/scannerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "scan",
      requireAuth: true,
      authRpm: 20,
    });
    if (!security.ok) {
      return security.response;
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || typeof body.filename !== "string") {
      return NextResponse.json(
        { error: "Invalid scan payload: filename is required" },
        { status: 400 }
      );
    }

    const filename: string = body.filename;
    const mimeType: string = typeof body.mimeType === "string" ? body.mimeType : "";
    const userId: string = security.auth?.userId || "authenticated_user";
    const prompt: string =
      typeof body.prompt === "string" && body.prompt.trim()
        ? body.prompt.trim()
        : "Scan this file thoroughly, extract all readable text/tables verbatim, and summarize key content.";
    const chunkSize = typeof body.chunkSize === "number" ? body.chunkSize : 800;
    const overlap = typeof body.overlap === "number" ? body.overlap : 120;

    const kind = classifyFile(filename, mimeType);
    const apiKey = getNimApiKeyPool()[0];

    // 1. Image -> Direct LOT-1 Vision OCR & scene/diagram analysis via NVIDIA NIM
    if (kind === "Image") {
      const dataUrl: string =
        typeof body.dataUrl === "string"
          ? body.dataUrl
          : typeof body.base64Data === "string"
          ? body.base64Data
          : "";

      if (!dataUrl) {
        return NextResponse.json(
          { error: "Image scan requires dataUrl or base64Data" },
          { status: 400 }
        );
      }

      let extractedText = "";
      if (apiKey) {
        const visionModels = [
          VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL,
          VERIFIED_NIM_MODELS.FLAGSHIP_BACKUP,
        ];
        for (const model of visionModels) {
          try {
            const payload = buildVisionScanPayload(mimeType || "image/png", dataUrl, prompt, model);
            const nimRes = await fetch(`${NIM_BASE_URL}/chat/completions`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
              },
              body: JSON.stringify(payload),
            });
            if (nimRes.ok) {
              const json = await nimRes.json();
              const text = json?.choices?.[0]?.message?.content;
              if (typeof text === "string" && text.trim()) {
                extractedText = text.trim();
                break;
              }
            }
          } catch {
            // Try next vision candidate cleanly
          }
        }
      }

      const chunks = extractedText
        ? chunkText(filename, "visual_episodes", extractedText, chunkSize, overlap)
        : [];
      await upsertChunksToQdrant(userId, chunks);

      const result: ScanResult = {
        kind,
        route: "lot-1-vision",
        summary: extractedText
          ? `LOT-1 Vision scanned ${filename} (${chunks.length} visual episode chunk${chunks.length === 1 ? "" : "s"})`
          : `Image ${filename} attached for LOT-1 Vision multimodal analysis`,
        extractedText,
        chunks,
      };
      return NextResponse.json({ ok: true, result });
    }

    // 2. Document (PDF, DOCX, PPTX) -> Docling sidecar or pure-Node ZIP/PDF parser
    if (kind === "Document") {
      const dataUrl: string =
        typeof body.dataUrl === "string"
          ? body.dataUrl
          : typeof body.base64Data === "string"
          ? body.base64Data
          : "";

      let extractedText = typeof body.content === "string" ? body.content.trim() : "";
      let usedDocling = false;
      let needsVisionOcr = false;

      if (!extractedText && dataUrl) {
        const docOut = await extractDocumentTextServer(filename, dataUrl);
        extractedText = docOut.text;
        usedDocling = docOut.usedDocling;
        needsVisionOcr = docOut.needsVisionOcr;
      }

      const chunks = extractedText
        ? chunkText(filename, "workspace_docs", extractedText, chunkSize, overlap)
        : [];
      await upsertChunksToQdrant(userId, chunks);

      const result: ScanResult = {
        kind,
        route: usedDocling ? "docling-sidecar" : "native-doc-extractor",
        summary:
          chunks.length > 0
            ? `Scanned ${filename} (${chunks.length} indexed chunks)`
            : needsVisionOcr
            ? `Scanned PDF detected in ${filename} with minimal embedded text — upload page image/screenshot for LOT-1 Vision OCR`
            : `Attached document ${filename}`,
        extractedText,
        chunks,
        needsVisionOcr,
      };
      return NextResponse.json({ ok: true, result });
    }

    // 3. Plain / Code files -> Zero-latency UTF-8 sliding-window chunker
    const rawContent =
      typeof body.content === "string"
        ? body.content
        : typeof body.dataUrl === "string"
        ? Buffer.from(
            body.dataUrl.includes(",") ? body.dataUrl.split(",")[1] || "" : body.dataUrl,
            "base64"
          ).toString("utf8")
        : "";

    const chunks = chunkText(filename, "workspace_docs", rawContent, chunkSize, overlap);
    await upsertChunksToQdrant(userId, chunks);

    const result: ScanResult = {
      kind,
      route: "utf8-rag-chunker",
      summary: `Chunked ${filename} into ${chunks.length} workspace_docs chunks`,
      extractedText: rawContent.slice(0, 48000),
      chunks,
    };
    return NextResponse.json({ ok: true, result });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Scanner failure" },
      { status: 500 }
    );
  }
}
