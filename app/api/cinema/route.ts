/**
 * Open-Higgsfield Cinema Studio API Route (app/api/cinema/route.ts)
 *
 * Authenticated POST / GET endpoints supporting:
 * - action: "plan"     -> Multi-shot Storyboard Planner (1–6 scenes)
 * - action: "generate" -> BYOK media synthesis or honest `storyboard_svg` preview
 * - action: "status"   -> Async cinema generation job status polling
 */

import { NextResponse } from "next/server";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import {
  CINEMA_PRESETS,
  generateCinemaMedia,
  getCinemaJobStatus,
  planCinemaStoryboard,
} from "@/lib/cinema/higgsfieldStudio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const security = await enforceStrictApiSecurity(req, {
    routeTag: "cinema",
    requireAuth: true,
    authRpm: 30,
  });
  if (!security.ok) {
    return security.response;
  }

  const url = new URL(req.url);
  const jobId = (url.searchParams.get("jobId") || "").trim();
  if (jobId) {
    const job = await getCinemaJobStatus(jobId);
    if (!job) {
      return NextResponse.json(
        { error: `Cinema job "${jobId}" not found` },
        { status: 404, headers: security.rateHeaders }
      );
    }
    return NextResponse.json(job, { status: 200, headers: security.rateHeaders });
  }

  return NextResponse.json(
    {
      presets: CINEMA_PRESETS,
      providers: ["storyboard_svg", "huggingface", "fal", "replicate", "nvidia"],
    },
    { status: 200, headers: security.rateHeaders }
  );
}

export async function POST(req: Request): Promise<Response> {
  const security = await enforceStrictApiSecurity(req, {
    routeTag: "cinema",
    requireAuth: true,
    authRpm: 25,
  });
  if (!security.ok) {
    return security.response;
  }

  let body: any;
  try {
    const raw = await req.text();
    if (!raw || !raw.trim()) {
      return NextResponse.json(
        { error: "Invalid JSON payload" },
        { status: 400, headers: security.rateHeaders }
      );
    }
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload" },
      { status: 400, headers: security.rateHeaders }
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Request body must be a JSON object" },
      { status: 400, headers: security.rateHeaders }
    );
  }

  const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
  if (action !== "plan" && action !== "generate" && action !== "status") {
    return NextResponse.json(
      { error: 'Invalid or missing "action". Expected "plan", "generate", or "status".' },
      { status: 400, headers: security.rateHeaders }
    );
  }

  if (action === "status") {
    const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    if (!jobId) {
      return NextResponse.json(
        { error: 'Missing required "jobId" for status action' },
        { status: 400, headers: security.rateHeaders }
      );
    }
    const job = await getCinemaJobStatus(jobId);
    if (!job) {
      return NextResponse.json(
        { error: `Cinema job "${jobId}" not found` },
        { status: 404, headers: security.rateHeaders }
      );
    }
    return NextResponse.json(job, { status: 200, headers: security.rateHeaders });
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) {
    return NextResponse.json(
      { error: 'Missing required "prompt" string' },
      { status: 400, headers: security.rateHeaders }
    );
  }
  if (prompt.length > 4000) {
    return NextResponse.json(
      { error: "Prompt exceeds 4000 character limit" },
      { status: 400, headers: security.rateHeaders }
    );
  }

  if (action === "plan") {
    const plan = await planCinemaStoryboard({
      prompt,
      cameraBody: typeof body.cameraBody === "string" ? body.cameraBody : undefined,
      lens: typeof body.lens === "string" ? body.lens : undefined,
      focalLength: typeof body.focalLength === "string" ? body.focalLength : undefined,
      aperture: typeof body.aperture === "string" ? body.aperture : undefined,
      motionPreset: typeof body.motionPreset === "string" ? body.motionPreset : undefined,
      aspectRatio: typeof body.aspectRatio === "string" ? body.aspectRatio : undefined,
      shotsCount: typeof body.shotsCount === "number" ? body.shotsCount : undefined,
      referenceNotes: typeof body.referenceNotes === "string" ? body.referenceNotes : undefined,
    });
    return NextResponse.json(
      { ok: true, action: "plan", plan },
      { status: 200, headers: security.rateHeaders }
    );
  }

  const job = await generateCinemaMedia({
    prompt,
    cameraBody: typeof body.cameraBody === "string" ? body.cameraBody : undefined,
    lens: typeof body.lens === "string" ? body.lens : undefined,
    focalLength: typeof body.focalLength === "string" ? body.focalLength : undefined,
    aperture: typeof body.aperture === "string" ? body.aperture : undefined,
    motionPreset: typeof body.motionPreset === "string" ? body.motionPreset : undefined,
    aspectRatio: typeof body.aspectRatio === "string" ? body.aspectRatio : undefined,
    referenceNotes: typeof body.referenceNotes === "string" ? body.referenceNotes : undefined,
    provider: typeof body.provider === "string" ? body.provider : undefined,
    apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
    model: typeof body.model === "string" ? body.model : undefined,
  });

  return NextResponse.json(
    { ok: true, action: "generate", job },
    { status: 200, headers: security.rateHeaders }
  );
}
