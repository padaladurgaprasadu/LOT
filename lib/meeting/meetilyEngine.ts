/**
 * Meetily Sovereign AI Meeting Assistant Engine
 * Structured meeting transcription analysis, executive summaries, and action item extraction
 * powered by NVIDIA NIM (`VERIFIED_NIM_MODELS`), with explicit degraded regex fallback when unconfigured.
 */

import {
  NIM_BASE_URL,
  VERIFIED_NIM_MODELS,
  getNimApiKeyPool,
} from "@/lib/intelligence/nimCatalog";

export interface ActionItem {
  id: string;
  task: string;
  assignee: string;
  priority: "HIGH" | "MEDIUM" | "LOW";
  status: "pending" | "completed";
}

export interface MeetingIntelligenceReport {
  title: string;
  date: string;
  duration?: string;
  executiveSummary: string;
  keyDecisions: string[];
  actionItems: ActionItem[];
  discussionTopics: Array<{
    topic: string;
    details: string;
  }>;
  sourceMode?: "nvidia-nim" | "regex-fallback";
  fallbackUsed?: boolean;
  modelUsed?: string;
  fallbackReason?: string;
}

function estimateTranscriptDuration(transcript: string): string {
  const words = transcript.trim().split(/\s+/).filter(Boolean).length;
  const mins = Math.max(1, Math.round(words / 130));
  return `~${mins} min (${words} words)`;
}

export function parseMeetingTranscript(
  transcript: string,
  meetingTitle = "Team Sync",
  fallbackReason = "NIM API key not configured; using deterministic local transcript parser."
): MeetingIntelligenceReport {
  const lines = transcript
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const actionItems: ActionItem[] = [];
  const decisions: string[] = [];

  lines.forEach((line, idx) => {
    const lower = line.toLowerCase();
    if (/\b(will do|will |action item|assigned to|responsible for|follow up on|todo|task|need to)\b/i.test(lower)) {
      const matchAssignee = line.match(/\b([A-Z][a-z]+)\s+(?:will|is assigned|to handle|to do|needs to)/);
      actionItems.push({
        id: `act_${idx}`,
        task: line.replace(/^[-*•\d.]+\s*/, "").trim(),
        assignee: matchAssignee ? matchAssignee[1] : "Unassigned",
        priority: lower.includes("urgent") || lower.includes("asap") || lower.includes("critical") ? "HIGH" : "MEDIUM",
        status: "pending",
      });
    }

    if (/\b(agreed|decided|concluded|approved|consensus|resolved)\b/i.test(lower)) {
      decisions.push(line.replace(/^[-*•\d.]+\s*/, "").trim());
    }
  });

  const excerpt = lines.slice(0, 3).join(" ").slice(0, 320);

  return {
    title: meetingTitle,
    date: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    duration: estimateTranscriptDuration(transcript),
    executiveSummary: `[Degraded Fallback — ${fallbackReason}] ${
      excerpt ? `Transcript summary excerpt: ${excerpt}` : "No transcript content available to summarize."
    }`,
    keyDecisions:
      decisions.length > 0
        ? decisions
        : ["No explicit decision statements detected in fallback regex pass."],
    actionItems,
    discussionTopics: lines.slice(0, 3).map((line, i) => ({
      topic: `Segment ${i + 1}`,
      details: line.slice(0, 180),
    })),
    sourceMode: "regex-fallback",
    fallbackUsed: true,
    modelUsed: "regex-fallback",
    fallbackReason,
  };
}

export async function analyzeMeetingTranscriptWithNim(
  transcript: string,
  meetingTitle = "Team Sync"
): Promise<MeetingIntelligenceReport> {
  const cleanTranscript = transcript.trim();
  if (!cleanTranscript) {
    return parseMeetingTranscript("", meetingTitle, "Empty transcript provided.");
  }

  const keyPool = getNimApiKeyPool();
  if (keyPool.length === 0) {
    return parseMeetingTranscript(
      cleanTranscript,
      meetingTitle,
      "NVIDIA_API_KEY is not configured; using degraded regex fallback."
    );
  }

  const candidates = [
    VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL,
    VERIFIED_NIM_MODELS.EVERYDAY_FAST,
    VERIFIED_NIM_MODELS.DEEP_ULTRA,
  ];

  const systemPrompt = `You are a precision meeting intelligence analyst. Analyze the user's meeting transcript strictly based on what is actually said — never invent speakers, decisions, or tasks that are not supported by the transcript.
Return ONLY valid JSON with this exact schema:
{
  "title": string,
  "duration": string,
  "executiveSummary": string,
  "keyDecisions": string[],
  "actionItems": [{ "id": string, "task": string, "assignee": string, "priority": "HIGH" | "MEDIUM" | "LOW", "status": "pending" }],
  "discussionTopics": [{ "topic": string, "details": string }]
}`;

  let lastReason = "NIM analysis request failed.";

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const apiKey = keyPool[i % keyPool.length];
    try {
      const res = await fetch(`${NIM_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 2048,
          messages: [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: `Meeting Title: ${meetingTitle}\n\nTranscript:\n${cleanTranscript.slice(0, 24000)}`,
            },
          ],
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (!res.ok) {
        lastReason = `NIM HTTP ${res.status} on ${model}`;
        continue;
      }

      const data = await res.json();
      const rawContent = String(data?.choices?.[0]?.message?.content || "").trim();
      const jsonText = rawContent
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```$/i, "")
        .trim();

      const parsed = JSON.parse(jsonText);
      const actionItems: ActionItem[] = Array.isArray(parsed.actionItems)
        ? parsed.actionItems.map((item: any, idx: number) => ({
            id: String(item?.id || `act_${idx + 1}`),
            task: String(item?.task || "").trim(),
            assignee: String(item?.assignee || "Unassigned").trim(),
            priority:
              item?.priority === "HIGH" || item?.priority === "LOW" ? item.priority : "MEDIUM",
            status: item?.status === "completed" ? "completed" : "pending",
          })).filter((a: ActionItem) => a.task.length > 0)
        : [];

      const keyDecisions: string[] = Array.isArray(parsed.keyDecisions)
        ? parsed.keyDecisions.map((d: any) => String(d).trim()).filter(Boolean)
        : [];

      const discussionTopics = Array.isArray(parsed.discussionTopics)
        ? parsed.discussionTopics
            .map((t: any) => ({
              topic: String(t?.topic || "Discussion").trim(),
              details: String(t?.details || "").trim(),
            }))
            .filter((t: { topic: string; details: string }) => t.details.length > 0)
        : [];

      return {
        title: String(parsed.title || meetingTitle),
        date: new Date().toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        }),
        duration: String(parsed.duration || estimateTranscriptDuration(cleanTranscript)),
        executiveSummary: String(parsed.executiveSummary || "").trim() || "Transcript analyzed.",
        keyDecisions,
        actionItems,
        discussionTopics,
        sourceMode: "nvidia-nim",
        fallbackUsed: false,
        modelUsed: model,
      };
    } catch (err: any) {
      lastReason = err?.message || `Failed parsing NIM response from ${model}`;
    }
  }

  return parseMeetingTranscript(cleanTranscript, meetingTitle, lastReason);
}
