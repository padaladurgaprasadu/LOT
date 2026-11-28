import { NextRequest } from "next/server";
import { POST as whisperPost } from "../whisper/route";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  return whisperPost(req);
}
