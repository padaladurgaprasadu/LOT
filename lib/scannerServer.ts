/**
 * Server-only document extraction, Docling sidecar bridge, Qdrant upsert & file-backed skill memory.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { LearnedSkill, ScannedChunk } from "@/lib/scannerEngine";
import { generateDeterministicEmbedding } from "@/lib/vectorMemory";
import {
  listCloudMemoriesWithToken,
  saveCloudMemoryWithToken,
} from "@/lib/intelligence/cloudMemoryServer";

const SKILLS_FILE_PATH = path.join(process.cwd(), "data", "learned_skills.json");
const inMemorySkillStore = new Map<string, LearnedSkill[]>();

function xmlToReadableText(xml: string): string {
  return xml
    .replace(/<\/(w:p|a:p|w:tr|p:sp|text:p)>/gi, "\n")
    .replace(/<w:tab[^>]*\/>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractZipXmlEntries(buffer: Buffer, pathMatcher: (name: string) => boolean): string[] {
  const outputs: string[] = [];
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    const sig = buffer.readUInt32LE(offset);
    if (sig !== 0x04034b50) {
      offset += 1;
      continue;
    }
    const flags = buffer.readUInt16LE(offset + 6);
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + fileNameLen + extraLen;
    if (dataStart > buffer.length) break;

    const entryName = buffer.subarray(nameStart, nameStart + fileNameLen).toString("utf8");
    let dataEnd = dataStart + compressedSize;

    if (compressedSize === 0 && (flags & 0x0008) !== 0) {
      const nextHeader = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), dataStart);
      const centralDir = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), dataStart);
      const candidateEnd = [nextHeader, centralDir].filter((n) => n > dataStart).sort((a, b) => a - b)[0];
      if (!candidateEnd) break;
      dataEnd = candidateEnd;
    }

    if (dataEnd <= buffer.length && pathMatcher(entryName)) {
      const slice = buffer.subarray(dataStart, dataEnd);
      try {
        const raw = method === 8 ? zlib.inflateRawSync(slice) : method === 0 ? slice : null;
        if (raw) {
          const text = xmlToReadableText(raw.toString("utf8"));
          if (text) outputs.push(text);
        }
      } catch {
        // Ignore streaming ZIP entry parse failures gracefully
      }
    }
    offset = Math.max(dataEnd, offset + 1);
  }
  return outputs;
}

function extractPdfReadableText(buffer: Buffer): string {
  const parts: string[] = [];
  const rawAscii = buffer.toString("latin1");

  const decodePdfChunk = (src: string) => {
    const matches = src.match(/\((?:\\.|[^\\()]){2,240}\)\s*(?:Tj|'|")/g) || [];
    for (const m of matches) {
      const inner = m
        .replace(/^\(/, "")
        .replace(/\)\s*(?:Tj|'|")$/, "")
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, " ")
        .replace(/\\t/g, " ")
        .replace(/\\([()\\])/g, "$1")
        .trim();
      if (inner && /[A-Za-z0-9]/.test(inner)) parts.push(inner);
    }
    const arrayMatches = src.match(/\[(?:[^\]]{3,400})\]\s*TJ/g) || [];
    for (const am of arrayMatches) {
      const segs = am.match(/\((?:\\.|[^\\()])+\)/g) || [];
      const line = segs
        .map((s) => s.slice(1, -1).replace(/\\([()\\])/g, "$1"))
        .join("")
        .trim();
      if (line && /[A-Za-z0-9]/.test(line)) parts.push(line);
    }
  };

  let idx = 0;
  while (idx < rawAscii.length) {
    const streamPos = rawAscii.indexOf("stream", idx);
    if (streamPos === -1) break;
    const endPos = rawAscii.indexOf("endstream", streamPos + 6);
    if (endPos === -1) break;

    let start = streamPos + 6;
    if (rawAscii[start] === "\r") start += 1;
    if (rawAscii[start] === "\n") start += 1;

    const streamBuf = buffer.subarray(start, endPos);
    try {
      const inflated = zlib.inflateSync(streamBuf).toString("latin1");
      decodePdfChunk(inflated);
    } catch {
      decodePdfChunk(rawAscii.slice(start, endPos));
    }
    idx = endPos + 9;
  }

  if (parts.length === 0) decodePdfChunk(rawAscii);
  return parts.join(" ").replace(/\s{2,}/g, " ").trim().slice(0, 48000);
}

/** Tries optional Docling sidecar first, falling back to pure-Node PDF/DOCX/PPTX extraction. */
export async function extractDocumentTextServer(
  filename: string,
  base64OrDataUrl: string
): Promise<{ text: string; usedDocling: boolean; needsVisionOcr: boolean }> {
  const doclingUrl = (process.env.DOCLING_URL || "").trim().replace(/\/+$/, "");
  const b64 = base64OrDataUrl.includes(",") ? base64OrDataUrl.split(",")[1] || "" : base64OrDataUrl;

  if (doclingUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(`${doclingUrl}/v1/convert/source`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sources: [{ kind: "file", base64_string: b64, filename }],
          options: { to_formats: ["md"] },
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const json = await res.json();
        const md = json?.document?.md_content || json?.md_content || "";
        if (typeof md === "string" && md.trim().length > 20) {
          return { text: md.trim().slice(0, 48000), usedDocling: true, needsVisionOcr: false };
        }
      }
    } catch {
      // Fall through silently to built-in pure-Node document parser
    }
  }

  const buf = Buffer.from(b64, "base64");
  const lower = filename.toLowerCase();

  if (lower.endsWith(".docx")) {
    const sections = extractZipXmlEntries(
      buf,
      (name) => name === "word/document.xml" || /^word\/(header|footer)\d+\.xml$/i.test(name)
    );
    const text = sections.join("\n\n").slice(0, 48000);
    return { text, usedDocling: false, needsVisionOcr: text.length < 40 };
  }

  if (lower.endsWith(".pptx")) {
    const slides = extractZipXmlEntries(buf, (name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name));
    const text = slides.map((s, i) => `Slide ${i + 1}:\n${s}`).join("\n\n").slice(0, 48000);
    return { text, usedDocling: false, needsVisionOcr: text.length < 40 };
  }

  if (lower.endsWith(".pdf")) {
    const text = extractPdfReadableText(buf);
    return { text, usedDocling: false, needsVisionOcr: text.length < 60 };
  }

  return { text: buf.toString("utf8").slice(0, 48000), usedDocling: false, needsVisionOcr: false };
}

/** Optional Qdrant upsert matching rust-core/src/rag.rs payload format. */
export async function upsertChunksToQdrant(userId: string, chunks: ScannedChunk[]): Promise<boolean> {
  const qdrantUrl = (process.env.QDRANT_URL || "").trim().replace(/\/+$/, "");
  if (!qdrantUrl || chunks.length === 0) return false;
  const collection = (process.env.QDRANT_COLLECTION || "lot_docs").trim();
  const points = chunks.slice(0, 24).map((c) => ({
    id: `${Date.now()}_${c.chunkIndex}_${Math.floor(Math.random() * 100000)}`,
    vector: generateDeterministicEmbedding(c.text, 384),
    payload: {
      user_id: userId || "guest",
      namespace: c.namespace,
      source: c.sourceName,
      text: c.text,
    },
  }));

  try {
    const res = await fetch(`${qdrantUrl}/collections/${collection}/points?wait=false`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ points }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function saveLearnedSkillServer(skill: LearnedSkill): void {
  const list = inMemorySkillStore.get(skill.userId) || [];
  const next = [skill, ...list.filter((s) => s.rule !== skill.rule)].slice(0, 100);
  inMemorySkillStore.set(skill.userId, next);

  // Best-effort local disk persistence in writable environments
  try {
    const dir = path.dirname(SKILLS_FILE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    let disk: Record<string, LearnedSkill[]> = {};
    if (fs.existsSync(SKILLS_FILE_PATH)) {
      disk = JSON.parse(fs.readFileSync(SKILLS_FILE_PATH, "utf8") || "{}");
    }
    disk[skill.userId] = next;
    fs.writeFileSync(SKILLS_FILE_PATH, JSON.stringify(disk, null, 2), "utf8");
  } catch {
    // Serverless read-only filesystem: Supabase/in-memory remain active
  }
}

export async function saveLearnedSkillServerAsync(
  skill: LearnedSkill,
  bearerToken?: string
): Promise<{ persistedTo: Array<"memory" | "disk" | "supabase"> }> {
  const persistedTo: Array<"memory" | "disk" | "supabase"> = ["memory"];
  const list = inMemorySkillStore.get(skill.userId) || [];
  const next = [skill, ...list.filter((s) => s.rule !== skill.rule)].slice(0, 100);
  inMemorySkillStore.set(skill.userId, next);

  try {
    const dir = path.dirname(SKILLS_FILE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    let disk: Record<string, LearnedSkill[]> = {};
    if (fs.existsSync(SKILLS_FILE_PATH)) {
      disk = JSON.parse(fs.readFileSync(SKILLS_FILE_PATH, "utf8") || "{}");
    }
    disk[skill.userId] = next;
    fs.writeFileSync(SKILLS_FILE_PATH, JSON.stringify(disk, null, 2), "utf8");
    persistedTo.push("disk");
  } catch {
    // Serverless read-only filesystem: continue to Supabase cloud persistence
  }

  if (bearerToken) {
    const saved = await saveCloudMemoryWithToken(bearerToken, skill.userId, skill.rule, {
      type: "learned_skill",
      title: skill.triggerPattern,
      skillId: skill.id,
      namespace: skill.namespace,
      triggerPattern: skill.triggerPattern,
      verifiedBy: skill.verifiedBy,
      createdAt: skill.createdAt,
    });
    if (saved) {
      persistedTo.push("supabase");
    }
  }

  return { persistedTo };
}

export function loadLearnedSkillsServer(userId: string): LearnedSkill[] {
  const cached = inMemorySkillStore.get(userId);
  if (cached && cached.length > 0) return cached;
  try {
    if (fs.existsSync(SKILLS_FILE_PATH)) {
      const disk = JSON.parse(fs.readFileSync(SKILLS_FILE_PATH, "utf8") || "{}");
      const items = Array.isArray(disk[userId]) ? (disk[userId] as LearnedSkill[]) : [];
      if (items.length > 0) inMemorySkillStore.set(userId, items);
      return items;
    }
  } catch {
    // Ignore disk read failures gracefully
  }
  return [];
}

export async function loadLearnedSkillsServerAsync(
  userId: string,
  bearerToken?: string
): Promise<LearnedSkill[]> {
  const localSkills = loadLearnedSkillsServer(userId);
  if (!bearerToken) return localSkills;

  const cloudRows = await listCloudMemoriesWithToken(bearerToken, userId, 50);
  const cloudSkills: LearnedSkill[] = [];
  for (const row of cloudRows) {
    if (row.metadata?.type !== "learned_skill") continue;
    cloudSkills.push({
      id: String(row.metadata?.skillId || row.id),
      userId,
      namespace:
        row.metadata?.namespace === "visual_episodes" ? "visual_episodes" : "learned_skills",
      triggerPattern: String(row.metadata?.triggerPattern || row.title || "learned"),
      rule: row.content,
      verifiedBy: row.metadata?.verifiedBy || "TestsPassed",
      createdAt:
        typeof row.metadata?.createdAt === "number"
          ? row.metadata.createdAt
          : row.createdAt
            ? Date.parse(row.createdAt) || Date.now()
            : Date.now(),
    });
  }

  if (cloudSkills.length === 0) return localSkills;

  const seenRules = new Set<string>();
  const merged: LearnedSkill[] = [];
  for (const s of [...cloudSkills, ...localSkills]) {
    if (!seenRules.has(s.rule)) {
      seenRules.add(s.rule);
      merged.push(s);
    }
  }
  const bounded = merged.slice(0, 100);
  inMemorySkillStore.set(userId, bounded);
  return bounded;
}
