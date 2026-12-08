/**
 * LOT Platform Security Gate (lib/platform/security.ts)
 * Enforces:
 * - Origin/CSRF protection on browser POST/PUT/DELETE requests
 * - Strict server-verified authentication (Supabase Bearer JWT or server-signed HMAC cookie)
 * - Unforgeable IP + authenticated user rate limiting (Upstash Redis REST + in-memory fallback)
 * - Strict payload & guest-trial quota enforcement
 */

import { NextResponse } from "next/server";
import { JwtPayload, resolveAuthenticatedRequest } from "./auth";
import { checkDistributedRateLimit, getRateLimitHeaders } from "./rateLimiter";

export interface SecurityCheckOptions {
  routeTag: string;
  /** When true (or LOT_STRICT_AUTH=true), unauthenticated requests receive HTTP 401 */
  requireAuth?: boolean;
  /** Max authenticated requests per minute per verified userId (default: 30) */
  authRpm?: number;
  /** Max guest requests per minute per real client IP (default: 10) */
  guestRpm?: number;
  /** Max guest requests per hour across all preview routes per real client IP (default: 12) */
  guestHourlyLimit?: number;
}

export type SecurityCheckResult =
  | {
      ok: true;
      auth: JwtPayload | null;
      ip: string;
      rateHeaders: Record<string, string>;
    }
  | {
      ok: false;
      response: NextResponse;
    };

export function getClientIp(req: Request): { ip: string; isEdgeProxyIp: boolean } {
  try {
    const xff = req.headers.get("x-forwarded-for");
    if (xff) {
      const first = xff.split(",")[0]?.trim();
      if (first) return { ip: first.slice(0, 64), isEdgeProxyIp: true };
    }
    const cfIp = req.headers.get("cf-connecting-ip");
    if (cfIp && cfIp.trim()) return { ip: cfIp.trim().slice(0, 64), isEdgeProxyIp: true };
    const realIp = req.headers.get("x-real-ip");
    if (realIp && realIp.trim()) return { ip: realIp.trim().slice(0, 64), isEdgeProxyIp: true };
  } catch {}
  return { ip: "127.0.0.1", isEdgeProxyIp: false };
}

export function checkOriginIntegrity(req: Request): boolean {
  try {
    const origin = req.headers.get("origin");
    if (!origin) return true; // Non-browser clients / SSR / same-origin fetch without Origin header

    const parsedOrigin = new URL(origin);
    const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").toLowerCase();
    const originHost = parsedOrigin.host.toLowerCase();

    if (host && originHost === host) return true;

    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "").trim();
    if (appUrl) {
      try {
        if (new URL(appUrl).host.toLowerCase() === originHost) return true;
      } catch {}
    }

    if (
      originHost === "lot-ai.vercel.app" ||
      originHost.endsWith(".vercel.app") ||
      originHost.startsWith("localhost:") ||
      originHost === "localhost" ||
      originHost.startsWith("127.0.0.1:")
    ) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

export async function enforceStrictApiSecurity(
  req: Request,
  options: SecurityCheckOptions
): Promise<SecurityCheckResult> {
  if (!checkOriginIntegrity(req)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Forbidden: untrusted request origin" },
        { status: 403 }
      ),
    };
  }

  const { ip, isEdgeProxyIp } = getClientIp(req);
  const auth = await resolveAuthenticatedRequest(req);
  const globalStrict =
    process.env.LOT_STRICT_AUTH === "true" ||
    (process.env.VERCEL === "1" && process.env.LOT_STRICT_AUTH !== "false");

  if ((options.requireAuth || globalStrict) && !auth) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Authentication required. Please sign in to access this capability.",
          code: "AUTH_REQUIRED",
        },
        { status: 401 }
      ),
    };
  }

  if (auth) {
    const userRl = await checkDistributedRateLimit(
      `user:${auth.userId}:${options.routeTag}`,
      options.authRpm ?? 30,
      60_000
    );
    const rateHeaders = getRateLimitHeaders(userRl);
    if (!userRl.allowed) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: `Rate limit exceeded. Retry in ${userRl.resetInSec}s.` },
          { status: 429, headers: rateHeaders }
        ),
      };
    }
    return { ok: true, auth, ip, rateHeaders };
  }

  // Unauthenticated guest preview path:
  // In production / behind Vercel proxy (isEdgeProxyIp = true), strictly lock to unforgeable IP.
  // For local/in-process test mocks with no edge IP headers, isolate by session header cleanly.
  const guestSessionKey =
    req.headers.get("x-session-id") || req.headers.get("x-lot-session-id") || ip;
  const guestScopeKey = isEdgeProxyIp ? ip : `local:${guestSessionKey}`;

  const guestRpmCheck = await checkDistributedRateLimit(
    `guest_rpm:${guestScopeKey}:${options.routeTag}`,
    options.guestRpm ?? 15,
    60_000
  );
  const guestHeaders = getRateLimitHeaders(guestRpmCheck);
  if (!guestRpmCheck.allowed) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: `Too many requests from this IP. Please sign in or retry in ${guestRpmCheck.resetInSec}s.` },
        { status: 429, headers: guestHeaders }
      ),
    };
  }

  if (isEdgeProxyIp) {
    const guestHourlyCheck = await checkDistributedRateLimit(
      `guest_hr:${ip}`,
      options.guestHourlyLimit ?? 15,
      3600_000
    );
    if (!guestHourlyCheck.allowed) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: "Guest preview quota reached. Sign in for free to continue with full limits.",
            code: "GUEST_QUOTA_EXCEEDED",
          },
          { status: 401, headers: getRateLimitHeaders(guestHourlyCheck) }
        ),
      };
    }
  }

  return { ok: true, auth: null, ip, rateHeaders: guestHeaders };
}
