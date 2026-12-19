import { NextResponse } from "next/server";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import { buildLearningRecord, FeedbackSignal } from "@/lib/intelligence/selfLearning";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_SIGNALS = new Set<FeedbackSignal>(["up", "down", "edit", "copy"]);

export async function POST(req: Request) {
  const security = await enforceStrictApiSecurity(req, {
    routeTag: "feedback",
    requireAuth: true,
    authRpm: 60,
    guestRpm: 10,
  });
  if (!security.ok) return security.response;

  try {
    const body = await req.json();
    const signal = body?.signal as FeedbackSignal;
    const prompt = typeof body?.prompt === "string" ? body.prompt : "";
    const response = typeof body?.response === "string" ? body.response : "";

    if (!VALID_SIGNALS.has(signal) || !prompt.trim()) {
      return NextResponse.json(
        { error: "Invalid feedback payload: valid signal and prompt are required." },
        { status: 400 }
      );
    }

    const record = buildLearningRecord({
      userId: security.auth?.userId || "anon",
      prompt,
      response,
      signal,
      modelTier: typeof body?.model_tier === "string" ? body.model_tier : "",
      predictedIntent: typeof body?.predicted_intent === "string" ? body.predicted_intent : "",
      correctedIntent:
        typeof body?.corrected_intent === "string" ? body.corrected_intent : undefined,
      isSystem2: Boolean(body?.is_system2),
    });

    const rustUrl = process.env.LOT_RUST_CORE_URL?.trim();
    if (rustUrl) {
      fetch(`${rustUrl.replace(/\/+$/, "")}/v1/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(1500),
      }).catch(() => {});
    }

    return NextResponse.json({
      status: "recorded",
      queuedForRouterCv: true,
      reflexionDistillationSpawned: signal === "up" && Boolean(record.isSystem2),
      record,
    });
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }
}
