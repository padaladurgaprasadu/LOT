/**
 * LOT AI — Unified Doc/File/Image Scanner, Reader & Autonomous Self-Learning Engine (TypeScript mirror of rust-core/src/scanner.rs)
 *
 * Zero LiteLLM, zero Ollama, zero prior fine-tuning required.
 * - Routes Images (PNG/JPEG/WebP) directly to white-labeled LOT-1 Vision (NVIDIA NIM multimodal)
 * - Routes PDFs, DOCX, PPTX through optional Docling sidecar or pure-Node ZIP/PDF extraction (+ Vision OCR signal)
 * - Chunks Code/Text files directly with overlapping windows for RAG memory
 * - Runs an Actor -> Verifier -> Evolver test-time self-learning loop gated strictly by deterministic VerificationSignal
 */

import { VERIFIED_NIM_MODELS } from "@/lib/intelligence/nimCatalog";

export const INTERNAL_VISION_MODEL = VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL;
export const INTERNAL_EVOLVER_MODEL = VERIFIED_NIM_MODELS.CODING_FLASH;

export type ScanInputKind = "Image" | "Document" | "PlainOrCode";

export interface ScannedChunk {
  sourceName: string;
  chunkIndex: number;
  namespace: "workspace_docs" | "visual_episodes" | "learned_skills";
  text: string;
}

export interface ScanResult {
  kind: ScanInputKind;
  route: "lot-1-vision" | "docling-sidecar" | "native-doc-extractor" | "utf8-rag-chunker";
  summary: string;
  extractedText: string;
  chunks: ScannedChunk[];
  needsVisionOcr?: boolean;
}

export type VerificationSignal =
  | "TestsPassed"
  | "QuoteHashVerified"
  | "UserThumbsUp"
  | "UserCorrection"
  | "Unverified";

export interface ExecutionEpisode {
  userId: string;
  taskSummary: string;
  initialError?: string;
  verifiedSolution: string;
  signal: VerificationSignal;
}

export interface LearnedSkill {
  id: string;
  userId: string;
  namespace: "learned_skills" | "visual_episodes";
  triggerPattern: string;
  rule: string;
  verifiedBy: Exclude<VerificationSignal, "Unverified">;
  createdAt: number;
}

/** Detects input type cleanly from filename extension and optional MIME type. */
export function classifyFile(filename: string, mimeType = ""): ScanInputKind {
  const lower = filename.toLowerCase();
  const mime = mimeType.toLowerCase();
  if (
    mime.startsWith("image/") ||
    lower.endsWith(".png") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".webp")
  ) {
    return "Image";
  }
  if (
    mime === "application/pdf" ||
    mime.includes("officedocument") ||
    lower.endsWith(".pdf") ||
    lower.endsWith(".docx") ||
    lower.endsWith(".pptx")
  ) {
    return "Document";
  }
  return "PlainOrCode";
}

/** Structure-aware sliding-window chunker using Unicode code points (matches rust-core/src/scanner.rs). */
export function chunkText(
  sourceName: string,
  namespace: ScannedChunk["namespace"],
  text: string,
  chunkSize = 800,
  overlap = 120
): ScannedChunk[] {
  const chars = Array.from(text || "");
  if (chars.length === 0 || chunkSize <= 0) return [];
  const step = Math.max(1, chunkSize - Math.max(0, overlap));
  const chunks: ScannedChunk[] = [];
  let start = 0;
  let idx = 0;

  while (start < chars.length) {
    const end = Math.min(chars.length, start + chunkSize);
    const trimmed = chars.slice(start, end).join("").trim();
    if (trimmed.length > 0) {
      chunks.push({
        sourceName,
        chunkIndex: idx,
        namespace,
        text: trimmed,
      });
      idx += 1;
    }
    if (end === chars.length) break;
    start += step;
  }
  return chunks;
}

/** Builds a direct OpenAI-compatible multimodal JSON payload for LOT-1 Vision (NVIDIA NIM). */
export function buildVisionScanPayload(
  mimeType: string,
  base64OrDataUrl: string,
  userPrompt: string,
  model: string = INTERNAL_VISION_MODEL
) {
  const imageUrl = base64OrDataUrl.startsWith("data:")
    ? base64OrDataUrl
    : `data:${mimeType || "image/png"};base64,${base64OrDataUrl}`;

  return {
    model,
    temperature: 0.2,
    max_tokens: 2048,
    messages: [
      {
        role: "system",
        content:
          "You are LOT-1 Vision. Scan the image thoroughly: extract all readable text/tables verbatim (OCR), identify key objects/components, and answer the user accurately in clean English.",
      },
      {
        role: "user",
        content: [
          { type: "text", text: userPrompt || "Scan and extract all content from this image." },
          { type: "image_url", image_url: { url: imageUrl } },
        ],
      },
    ],
  };
}

/** Deterministic Test-Time Evolver (EvoTest / Memento pattern — zero weight updates). */
export function distillVerifiedSkill(episode: ExecutionEpisode): LearnedSkill | null {
  if (!episode || episode.signal === "Unverified") {
    return null;
  }
  const solution = (episode.verifiedSolution || "").trim();
  const task = (episode.taskSummary || "").trim();
  if (!solution || !task) return null;

  const initialErr = (episode.initialError || "").trim();
  const rule = initialErr
    ? `When encountering '${initialErr.slice(0, 180)}', apply verified fix: ${solution.slice(0, 500)}`
    : `Verified pattern for '${task.slice(0, 180)}': ${solution.slice(0, 500)}`;

  return {
    id: `skill_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    userId: episode.userId || "guest",
    namespace: "learned_skills",
    triggerPattern: task.slice(0, 220),
    rule,
    verifiedBy: episode.signal,
    createdAt: Date.now(),
  };
}

/** Builds the background Evolver prompt (direct NVIDIA NIM, zero LiteLLM) to compress a verified session into a 2-sentence rule. */
export function buildEvolverPrompt(transcript: string) {
  return {
    model: INTERNAL_EVOLVER_MODEL,
    temperature: 0.1,
    max_tokens: 220,
    messages: [
      {
        role: "system",
        content:
          "Extract one concise, reusable 'When X happens -> do Y' engineering or visual-recognition rule from this verified session. Max 2 sentences. No filler.",
      },
      {
        role: "user",
        content: transcript.slice(0, 3500),
      },
    ],
  };
}

/** Browser-safe helper to match stored LearnedSkill rules against the active user prompt. */
export function selectRelevantSkills(skills: LearnedSkill[], query: string, limit = 3): LearnedSkill[] {
  if (!Array.isArray(skills) || skills.length === 0) return [];
  const terms = query
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length >= 3);
  if (terms.length === 0) return skills.slice(-limit);

  return skills
    .map((s) => {
      const hay = `${s.triggerPattern} ${s.rule}`.toLowerCase();
      const hits = terms.reduce((acc, t) => (hay.includes(t) ? acc + 1 : acc), 0);
      return { skill: s, score: hits + (s.verifiedBy === "UserCorrection" ? 0.5 : 0) };
    })
    .filter((item) => item.score > 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.skill);
}
