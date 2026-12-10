import { NextRequest, NextResponse } from "next/server";
import { resolveAuthenticatedRequest } from "@/lib/platform/auth";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import { NIM_BASE_URL, getNimApiKeyPool } from "@/lib/intelligence/nimCatalog";
import {
  buildEvolverPrompt,
  distillVerifiedSkill,
  ExecutionEpisode,
  selectRelevantSkills,
} from "@/lib/scannerEngine";
import {
  loadLearnedSkillsServerAsync,
  saveLearnedSkillServerAsync,
  upsertChunksToQdrant,
} from "@/lib/scannerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function extractBearerToken(req: NextRequest): string | undefined {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim() || undefined;
  }
  return undefined;
}

export async function GET(req: NextRequest) {
  const security = await enforceStrictApiSecurity(req, {
    routeTag: "learn-read",
    requireAuth: true,
    authRpm: 60,
  });
  if (!security.ok) {
    return security.response;
  }

  const session = security.auth || (await resolveAuthenticatedRequest(req));
  if (!session?.userId) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const query = searchParams.get("q") || "";
  const all = await loadLearnedSkillsServerAsync(session.userId, extractBearerToken(req));
  const skills = query ? selectRelevantSkills(all, query, 5) : all.slice(0, 10);
  return NextResponse.json({ ok: true, skills }, { headers: security.rateHeaders });
}

export async function POST(req: NextRequest) {
  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "learn-write",
      requireAuth: true,
      authRpm: 30,
    });
    if (!security.ok) {
      return security.response;
    }

    const session = security.auth || (await resolveAuthenticatedRequest(req));
    if (!session?.userId) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Invalid episode JSON" },
        { status: 400, headers: security.rateHeaders }
      );
    }

    // Bind userId strictly to the verified session user (prevents IDOR across users)
    const episode: ExecutionEpisode = {
      userId: session.userId,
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
        { status: 400, headers: security.rateHeaders }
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

    const persistence = await saveLearnedSkillServerAsync(skill, extractBearerToken(req));
    await upsertChunksToQdrant(skill.userId, [
      {
        sourceName: skill.triggerPattern,
        chunkIndex: 0,
        namespace: "learned_skills",
        text: skill.rule,
      },
    ]);

    return NextResponse.json(
      { accepted: true, skill, persistedTo: persistence.persistedTo },
      { headers: security.rateHeaders }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Learning error" }, { status: 500 });
  }
}
