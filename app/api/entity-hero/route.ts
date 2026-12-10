import { NextRequest, NextResponse } from "next/server";
import { resolveEntityHero } from "@/lib/entityHero";
import { enforceStrictApiSecurity } from "@/lib/platform/security";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const security = await enforceStrictApiSecurity(req, {
    routeTag: "entity-hero",
    requireAuth: false,
    authRpm: 60,
    guestRpm: 30,
    guestHourlyLimit: 60,
  });
  if (!security.ok) {
    return security.response;
  }

  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q");

  if (!q) {
    return NextResponse.json({ hero: null }, { headers: security.rateHeaders });
  }

  const hero = await resolveEntityHero(q);

  return NextResponse.json(
    { hero },
    {
      headers: {
        ...security.rateHeaders,
        "Cache-Control": "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
      },
    }
  );
}

export async function POST(req: NextRequest) {
  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "entity-hero",
      requireAuth: false,
      authRpm: 60,
      guestRpm: 30,
      guestHourlyLimit: 60,
    });
    if (!security.ok) {
      return security.response;
    }

    const body = await req.json().catch(() => ({}));
    const query = body.query || body.q;

    if (!query || typeof query !== "string") {
      return NextResponse.json({ hero: null }, { headers: security.rateHeaders });
    }

    const hero = await resolveEntityHero(query.trim());
    return NextResponse.json(
      { hero },
      {
        headers: {
          ...security.rateHeaders,
          "Cache-Control": "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
        },
      }
    );
  } catch (error) {
    return NextResponse.json({ hero: null }, { status: 200 });
  }
}

