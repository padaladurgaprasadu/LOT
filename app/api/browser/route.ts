// app/api/browser/route.ts
import { NextRequest, NextResponse } from "next/server";
import {
  authorizeBrowserHitl,
  getBrowserHitlRecord,
  runBrowserUseWorkflow,
} from "@/lib/agent/browserUseEngine";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import { isBlockedAdultDomain, extractSiteName } from "@/lib/intelligence/safetyGuardrails";

export const runtime = "nodejs";

const LOCAL_FASTAPI_URL = (process.env.LOCAL_FASTAPI_URL || "").trim().replace(/\/+$/, "");
const CRAWL4AI_URL = (process.env.CRAWL4AI_URL || "").trim().replace(/\/+$/, "");

export async function POST(req: NextRequest) {
  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "browser",
      requireAuth: true,
      authRpm: 15,
    });
    if (!security.ok) {
      return security.response;
    }

    const userId = security.auth?.userId || "anonymous";
    const body = await req.json().catch(() => ({}));
    const { task = "", action = "run", cardId, authToken, url, fields, autoSubmit } = body;

    if (isBlockedAdultDomain(String(task || url || ""))) {
      return NextResponse.json(
        { error: "Blocked: adult or pornographic websites are restricted in LOT AI." },
        { status: 403, headers: security.rateHeaders }
      );
    }

    if (action === "fill_form" && CRAWL4AI_URL && typeof url === "string" && fields && typeof fields === "object") {
      try {
        const fillRes = await fetch(`${CRAWL4AI_URL}/browser/fill-form`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url,
            fields,
            auto_submit: Boolean(autoSubmit ?? false),
          }),
          signal: AbortSignal.timeout(25000),
        });
        if (fillRes.ok) {
          const fillData = await fillRes.json();
          return NextResponse.json(
            {
              success: true,
              degraded: false,
              mode: "browser-use-chromium",
              site: extractSiteName(url),
              result: fillData,
            },
            { headers: security.rateHeaders }
          );
        }
      } catch {
        // Fall through to standard workflow
      }
    }

    // Handle stateful HITL authorization / rejection
    if (action === "authorize" || action === "reject") {
      if (!cardId || typeof cardId !== "string" || !cardId.trim()) {
        return NextResponse.json(
          { error: "cardId is required to resolve HITL authorization." },
          { status: 400, headers: security.rateHeaders }
        );
      }

      const decision = action === "reject" ? "rejected" : "authorized";

      if (LOCAL_FASTAPI_URL) {
        try {
          const authRes = await fetch(`${LOCAL_FASTAPI_URL}/api/v1/browser/authorize`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              card_id: cardId,
              auth_token: authToken || "hitl_verified",
              decision,
            }),
            signal: AbortSignal.timeout(2000),
          });
          if (authRes.ok) {
            const authData = await authRes.json();
            return NextResponse.json(
              { success: true, mode: "fastapi", result: authData },
              { headers: security.rateHeaders }
            );
          }
        } catch {
          // Fall through to stateful server HITL gate
        }
      }

      const existing = getBrowserHitlRecord(cardId);
      if (existing) {
        const hitlResult = authorizeBrowserHitl(cardId, userId, decision);
        if (!hitlResult.ok) {
          return NextResponse.json(
            { error: hitlResult.error },
            { status: hitlResult.statusCode, headers: security.rateHeaders }
          );
        }
        return NextResponse.json(
          {
            success: true,
            mode: "hitl-stateful-gate",
            result: {
              ...hitlResult.record,
              step_description:
                decision === "authorized"
                  ? "HITL action authorized by verified session user."
                  : "HITL action rejected by user.",
            },
          },
          { headers: security.rateHeaders }
        );
      }

      return NextResponse.json(
        {
          error:
            "HITL challenge ID not found or expired on this instance. Re-run the browser task to create a fresh HITL approval gate.",
        },
        { status: 404, headers: security.rateHeaders }
      );
    }

    if (typeof task !== "string" || !task.trim()) {
      return NextResponse.json(
        { error: "Task description is required" },
        { status: 400, headers: security.rateHeaders }
      );
    }

    // Attempt connection to local browser-use FastAPI Playwright server if configured
    if (LOCAL_FASTAPI_URL) {
      try {
        const fastApiRes = await fetch(
          `${LOCAL_FASTAPI_URL}/api/v1/browser/action?prompt=${encodeURIComponent(task)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(2500),
          }
        );

        if (fastApiRes.ok) {
          const fastApiData = await fastApiRes.json();
          return NextResponse.json(
            {
              success: true,
              degraded: false,
              mode: "fastapi-playwright",
              session: {
                sessionId: fastApiData.checkout_card?.id || `bus_${Date.now()}`,
                task,
                currentUrl: fastApiData.checkout_card?.affiliate_url || "",
                status: fastApiData.hitl_required ? "awaiting_hitl" : "completed",
                interactiveElements: [],
                steps: [
                  {
                    step: 1,
                    timestamp: Date.now(),
                    thought: `Executing browser-use task: ${task}`,
                    action: "NAVIGATE",
                    status: "success",
                    detail: fastApiData.step_description,
                  },
                ],
                checkoutCard: fastApiData.checkout_card,
                mode: "fastapi-playwright",
                degraded: false,
              },
            },
            { headers: security.rateHeaders }
          );
        }
      } catch {
        // Local FastAPI Playwright not running; try CRAWL4AI browser-use worker if configured
      }
    }

    if (CRAWL4AI_URL && typeof task === "string" && task.trim()) {
      try {
        const workerRes = await fetch(`${CRAWL4AI_URL}/browser/run`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ task }),
          signal: AbortSignal.timeout(25000),
        });
        if (workerRes.ok) {
          const workerData = await workerRes.json();
          const urlMatch = task.match(/https?:\/\/[^\s]+/i);
          return NextResponse.json(
            {
              success: true,
              degraded: false,
              mode: "browser-use-chromium",
              site: urlMatch ? extractSiteName(urlMatch[0]) : undefined,
              session: {
                task,
                status: "completed",
                steps: [
                  {
                    action: "NAVIGATE",
                    status: "success",
                    detail: String(workerData.result || ""),
                  },
                ],
                mode: "browser-use-chromium",
                degraded: false,
              },
            },
            { headers: security.rateHeaders }
          );
        }
      } catch {
        // Fall through to Jina/HTTP degraded mode
      }
    }

    // Degraded HTTP/Jina DOM extraction + NIM action planning + stateful HITL gate
    const session = await runBrowserUseWorkflow(task, { userId });
    return NextResponse.json(
      {
        success: session.status !== "error",
        degraded: true,
        mode: "jina-fetch-degraded",
        warning:
          "Live Playwright Chromium server is absent (LOCAL_FASTAPI_URL not connected). Executed real HTTP/Jina DOM extraction + NIM action planning.",
        session,
      },
      { headers: security.rateHeaders }
    );
  } catch (error: any) {
    console.error("[LOT Browser API Error]:", error);
    return NextResponse.json(
      { error: error?.message || "Browser automation task failed" },
      { status: 500 }
    );
  }
}
