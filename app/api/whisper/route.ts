import { NextRequest, NextResponse } from "next/server";
import { transcribeAudioWithWhisper } from "@/lib/whisper";
import { enforceStrictApiSecurity } from "@/lib/platform/security";

export const runtime = "nodejs";

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

export async function POST(req: NextRequest) {
  try {
    const security = await enforceStrictApiSecurity(req, {
      routeTag: "whisper",
      requireAuth: true,
      authRpm: 20,
    });
    if (!security.ok) {
      return security.response;
    }

    const contentType = req.headers.get("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("audio") as File | null;

      if (!file) {
        return NextResponse.json({ error: "No audio file provided" }, { status: 400 });
      }
      if (file.size > MAX_AUDIO_BYTES) {
        return NextResponse.json({ error: "Audio file exceeds 15MB limit" }, { status: 413 });
      }

      const bytes = await file.arrayBuffer();
      const buffer = Buffer.from(bytes);
      const result = await transcribeAudioWithWhisper(buffer, file.name, file.type);

      return NextResponse.json(result);
    }

    if (contentType.includes("application/json")) {
      const body = await req.json();
      const { base64Audio, mimeType, fileName } = body;

      if (!base64Audio) {
        return NextResponse.json({ error: "No base64 audio provided" }, { status: 400 });
      }

      const cleanBase64 = base64Audio.replace(/^data:audio\/\w+;base64,/, "");
      const buffer = Buffer.from(cleanBase64, "base64");
      const result = await transcribeAudioWithWhisper(buffer, fileName || "recording.webm", mimeType || "audio/webm");

      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "Unsupported content type" }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json(
      { error: error.message || "Whisper transcription failed" },
      { status: 500 }
    );
  }
}
