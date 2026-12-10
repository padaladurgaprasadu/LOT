import { NextRequest, NextResponse } from "next/server";
import { analyzeMeetingTranscriptWithNim } from "@/lib/meeting/meetilyEngine";
import { enforceStrictApiSecurity } from "@/lib/platform/security";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "meeting",
      requireAuth: true,
      authRpm: 20,
    });
    if (!security.ok) {
      return security.response;
    }

    const body = await req.json().catch(() => null);
    const transcript = body?.transcript;
    const title = body?.title;

    if (!transcript || typeof transcript !== "string" || !transcript.trim()) {
      return NextResponse.json(
        { error: "Valid transcript text is required." },
        { status: 400, headers: security.rateHeaders }
      );
    }

    const report = await analyzeMeetingTranscriptWithNim(
      transcript,
      typeof title === "string" && title.trim() ? title.trim() : "Executive Meeting Sync"
    );

    return NextResponse.json(report, { headers: security.rateHeaders });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Failed to process meeting intelligence report." },
      { status: 500 }
    );
  }
}
