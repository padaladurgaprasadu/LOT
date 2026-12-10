import { NextRequest, NextResponse } from "next/server";
import {
  globalSkillRegistry,
  loadSkillOverridesFromSupabase,
  saveSkillOverridesToSupabase,
} from "@/lib/skills/skillRegistry";
import { resolveAuthenticatedRequest, signJwt, verifyJwt } from "@/lib/platform/auth";
import { enforceStrictApiSecurity } from "@/lib/platform/security";

export const runtime = "nodejs";

const SKILL_COOKIE_NAME = "lot_skill_overrides";

function extractBearerToken(req: NextRequest): string | undefined {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim() || undefined;
  }
  return undefined;
}

function readSignedSkillOverridesCookie(req: NextRequest, userId: string): Record<string, boolean> {
  try {
    const rawCookie = req.cookies.get(SKILL_COOKIE_NAME)?.value;
    if (!rawCookie) return {};
    const verified = verifyJwt(rawCookie);
    if (!verified || verified.userId !== userId) return {};
    const parsed = JSON.parse(verified.name || "{}");
    if (!parsed || typeof parsed !== "object") return {};
    const clean: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "boolean") clean[k] = v;
    }
    return clean;
  } catch {
    return {};
  }
}

function signSkillOverridesCookie(userId: string, overrides: Record<string, boolean>): string {
  return signJwt(
    {
      userId,
      email: "skills@lot.local",
      name: JSON.stringify(overrides),
      role: "user",
    },
    30 * 24 * 3600
  );
}

export async function GET(req: NextRequest) {
  try {
    const session = await resolveAuthenticatedRequest(req);
    if (!session) {
      return NextResponse.json({ skills: globalSkillRegistry.listSkills(), persistedTo: ["defaults"] });
    }

    const cookieOverrides = readSignedSkillOverridesCookie(req, session.userId);
    const supabaseOverrides = await loadSkillOverridesFromSupabase(extractBearerToken(req));
    const merged = {
      ...cookieOverrides,
      ...(supabaseOverrides || {}),
    };
    globalSkillRegistry.hydrateUserOverrides(session.userId, merged);

    const skills = globalSkillRegistry.listSkills(session.userId, merged);
    const persistedTo = [
      ...(supabaseOverrides ? ["supabase"] : []),
      ...(Object.keys(cookieOverrides).length > 0 ? ["cookie"] : []),
      "memory",
    ];
    return NextResponse.json({ skills, persistedTo });
  } catch (error: any) {
    console.error("[LOT SKILLS] list failed:", error);
    return NextResponse.json({ error: "Failed to load skills" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "skills",
      requireAuth: true,
      authRpm: 30,
    });
    if (!security.ok) {
      return security.response;
    }

    const session = security.auth || (await resolveAuthenticatedRequest(req));
    if (!session) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    const skillId = body?.skillId;
    const enabled = body?.enabled;

    if (!skillId || typeof skillId !== "string" || typeof enabled !== "boolean") {
      return NextResponse.json(
        { error: "Invalid payload" },
        { status: 400, headers: security.rateHeaders }
      );
    }

    const bearer = extractBearerToken(req);
    const cookieOverrides = readSignedSkillOverridesCookie(req, session.userId);
    const supabaseOverrides = await loadSkillOverridesFromSupabase(bearer);
    const existing = { ...cookieOverrides, ...(supabaseOverrides || {}) };
    globalSkillRegistry.hydrateUserOverrides(session.userId, existing);

    const updated = globalSkillRegistry.toggleSkill(skillId, enabled, session.userId);
    if (!updated) {
      return NextResponse.json(
        { error: "Skill not found" },
        { status: 404, headers: security.rateHeaders }
      );
    }

    const nextOverrides = globalSkillRegistry.getUserOverrides(session.userId);
    const savedSupabase = await saveSkillOverridesToSupabase(bearer, nextOverrides);
    const signedCookie = signSkillOverridesCookie(session.userId, nextOverrides);

    const res = NextResponse.json(
      {
        success: true,
        skills: globalSkillRegistry.listSkills(session.userId, nextOverrides),
        persistedTo: savedSupabase ? ["supabase", "cookie", "memory"] : ["cookie", "memory"],
      },
      { headers: security.rateHeaders }
    );

    res.cookies.set(SKILL_COOKIE_NAME, signedCookie, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 30 * 24 * 3600,
    });

    return res;
  } catch (error: any) {
    console.error("[LOT SKILLS] toggle failed:", error);
    return NextResponse.json({ error: "Failed to update skill" }, { status: 500 });
  }
}
