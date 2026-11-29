import { NextRequest, NextResponse } from "next/server";
import { verifySession } from "@/lib/platform/auth";
import { NIM_BASE_URL, getNimApiKeyPool } from "@/lib/intelligence/nimCatalog";
import {
  buildEvolverPrompt,
  distillVerifiedSkill,
  ExecutionEpisode,
  selectRelevantSkills,
} from "@/lib/scannerEngine";
import {
  loadLearnedSkillsServer,
  saveLearnedSkillServer,
  upsertChunksToQdrant,
} from "@/lib/scannerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await verifySession(req);
  const { searchParams } = new URL(req.url);
  const userId = searchParams.get("userId") || session.sessionId;
  const query = searchParams.get("q") || "";
  const all = loadLearnedSkillsServer(userId);
  const skills = query ? selectRelevantSkills(all, query, 5) : all.slice(0, 10);
  return NextResponse.json({ ok: true, skills });
}

export async function POST(req: NextRequest) {
  try {
    const session = await verifySession(req);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid episode JSON" }, { status: 400 });
    }

    const episode: ExecutionEpisode = {
      userId: typeof body.userId === "string" && body.userId ? body.userId : session.sessionId,
      taskSummary: String(body.taskSummary || ""),
      initialError: typeof body.initialError === "string" ? body.initialError : undefined,
      verifiedSolution: String(body.verifiedSolution || ""),
      signal: body.signal || "Unverified",
    };

    const skill = distillVerifiedSkill(episode);
    if (!skill) {
      return NextResponse.json(
        {
          accepted: false,
          reason: "Unverified signals or empty episodes are never committed to learned_skills.",
        },
        { status: 400 }
      );
    }

    // Optional Evolver condensation via fast NIM model when transcript is supplied
    const apiKey = getNimApiKeyPool()[0];
    if (apiKey && typeof body.transcript === "string" && body.transcript.trim().length > 60) {
      try {
        const nimRes = await fetch(`${NIM_BASE_URL}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(buildEvolverPrompt(body.transcript)),
        });
        if (nimRes.ok) {
          const json = await nimRes.json();
          const distilled = json?.choices?.[0]?.message?.content;
          if (typeof distilled === "string" && distilled.trim().length > 15) {
            skill.rule = distilled.trim().slice(0, 500);
          }
        }
      } catch {
        // Keep deterministic distilled rule on network timeout
      }
    }

    saveLearnedSkillServer(skill);
    await upsertChunksToQdrant(skill.userId, [
      {
        sourceName: skill.triggerPattern,
        chunkIndex: 0,
        namespace: "learned_skills",
        text: skill.rule,
      },
    ]);

    return NextResponse.json({ accepted: true, skill });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Learning error" }, { status: 500 });
  }
}
