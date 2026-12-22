import { NextRequest, NextResponse } from "next/server";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import { extractDocumentTextServer } from "@/lib/scannerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MiB
const MAX_DOC_BYTES = 15 * 1024 * 1024; // 15 MiB

const IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".csv", ".json", ".xml", ".html", ".htm",
  ".js", ".ts", ".tsx", ".jsx", ".py", ".rs", ".go", ".java",
  ".c", ".cpp", ".h", ".sql", ".yaml", ".yml", ".toml", ".log",
]);

const BINARY_DOC_EXTENSIONS = new Set([
  ".pdf", ".docx", ".xlsx", ".pptx", ".rtf", ".epub",
]);

function getExt(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot).toLowerCase() : "";
}

/**
 * Authenticated upload handler for LOT AI.
 * - Images: converted to base64 data URLs for LOT-1 Vision multimodal inference.
 * - Text/code files: read directly as UTF-8.
 * - Binary docs (PDF/DOCX/XLSX/PPTX/RTF/EPUB): parsed via MarkItDown worker (/convert-document)
 *   when configured, falling back to local server extraction when running serverless.
 */
export async function POST(req: NextRequest) {
  const security = await enforceStrictApiSecurity(req, {
    routeTag: "upload",
    requireAuth: true,
    authRpm: 20,
  });
  if (!security.ok) {
    return security.response;
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid multipart form data" }, { status: 400 });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Missing file field" }, { status: 400 });
  }

  const name = file.name || "attachment";
  const ext = getExt(name);
  const mime = (file.type || "").toLowerCase();

  if (IMAGE_MIMES.has(mime) || [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) {
    if (file.size > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: "Image exceeds 8 MB limit" }, { status: 413 });
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const resolvedMime = IMAGE_MIMES.has(mime)
      ? mime
      : ext === ".png"
      ? "image/png"
      : ext === ".webp"
      ? "image/webp"
      : ext === ".gif"
      ? "image/gif"
      : "image/jpeg";
    const dataUrl = `data:${resolvedMime};base64,${buf.toString("base64")}`;
    return NextResponse.json({
      kind: "image",
      name,
      mimeType: resolvedMime,
      dataUrl,
    });
  }

  if (file.size > MAX_DOC_BYTES) {
    return NextResponse.json({ error: "Document exceeds 15 MB limit" }, { status: 413 });
  }

  if (TEXT_EXTENSIONS.has(ext) || mime.startsWith("text/")) {
    const text = (await file.text()).slice(0, 28000);
    return NextResponse.json({
      kind: "document",
      name,
      mimeType: mime || "text/plain",
      extractedText: text,
    });
  }

  if (BINARY_DOC_EXTENSIONS.has(ext)) {
    const workerUrl = process.env.CRAWL4AI_URL?.trim().replace(/\/$/, "");
    if (workerUrl) {
      try {
        const forwardForm = new FormData();
        forwardForm.append("file", file, name);
        const resp = await fetch(`${workerUrl}/convert-document?max_chars=28000`, {
          method: "POST",
          body: forwardForm,
          signal: AbortSignal.timeout(10000),
        });
        if (resp.ok) {
          const data = await resp.json();
          return NextResponse.json({
            kind: "document",
            name,
            mimeType: mime || "application/octet-stream",
            extractedText: String(data.markdown || ""),
          });
        }
      } catch {
        // Fall back cleanly to serverless document extraction
      }
    }

    const buf = Buffer.from(await file.arrayBuffer());
    const dataUrl = `data:${mime || "application/octet-stream"};base64,${buf.toString("base64")}`;
    const extracted = await extractDocumentTextServer(name, dataUrl);
    return NextResponse.json({
      kind: "document",
      name,
      mimeType: mime || "application/octet-stream",
      extractedText: (extracted.text || "").slice(0, 28000),
    });
  }

  return NextResponse.json(
    { error: `Unsupported file type: ${ext || mime || "unknown"}` },
    { status: 400 }
  );
}
