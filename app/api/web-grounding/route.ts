/**
 * LOT-OS Real-Time Web Grounding Route (app/api/web-grounding/route.ts)
 * Ingests live external intelligence via Jina Reader, Google News RSS, and ArXiv query API.
 */

import { NextRequest, NextResponse } from "next/server";
import { WebGroundingRequest, WebGroundingResponse } from "@/lib/lot-os/types";
import { executeWebGrounding } from "@/lib/lot-os/webGrounding";
import { enforceStrictApiSecurity } from "@/lib/platform/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "169.254.169.254" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "web-grounding",
      requireAuth: true,
      authRpm: 20,
    });
    if (!security.ok) {
      return security.response;
    }

    const body: WebGroundingRequest = await req.json().catch(() => ({}));
    const query = typeof body.query === "string" ? body.query.trim() : "";
    const url = typeof body.url === "string" ? body.url.trim() : "";

    if (!query && !url) {
      return NextResponse.json<WebGroundingResponse>(
        {
          success: false,
          markdown: "",
          sources: [],
          error: "A valid query or url is required for web grounding.",
        },
        { status: 400, headers: security.rateHeaders }
      );
    }

    const candidateUrl = url || (/^https?:\/\//i.test(query) ? query : "");
    if (candidateUrl && !isSafeExternalUrl(candidateUrl)) {
      return NextResponse.json<WebGroundingResponse>(
        {
          success: false,
          markdown: "",
          sources: [],
          error: "Blocked unsafe or private network URL.",
        },
        { status: 400, headers: security.rateHeaders }
      );
    }

    const result = await executeWebGrounding({ ...body, query, url });

    return NextResponse.json<WebGroundingResponse>(result, {
      status: result.success ? 200 : 502,
      headers: {
        ...security.rateHeaders,
        "X-LOT-Grounding": result.success ? "active" : "degraded",
      },
    });
  } catch (err: any) {
    console.error("[WebGrounding Route] Unexpected error:", err);

    return NextResponse.json<WebGroundingResponse>(
      {
        success: false,
        markdown: "### ⚠️ Grounding Unreachable\nUnable to ingest external ground sources.",
        sources: [],
        error: err?.message || "Grounding pipeline encountered an unexpected failure.",
      },
      { status: 500 }
    );
  }
}
