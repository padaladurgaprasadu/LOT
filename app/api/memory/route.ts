import { NextRequest, NextResponse } from "next/server";
import { resolveAuthenticatedRequest } from "@/lib/auth";
import {
  deleteCloudMemoryWithToken,
  listCloudMemoriesWithToken,
  saveCloudMemoryWithToken,
  searchCloudMemoriesWithToken,
} from "@/lib/intelligence/cloudMemoryServer";
import { localVectorStore } from "@/lib/vectorMemory";

export const runtime = "nodejs";

function extractBearer(req: NextRequest): string | null {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return null;
}

export async function GET(req: NextRequest) {
  const session = await resolveAuthenticatedRequest(req);
  if (!session) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const query = (req.nextUrl.searchParams.get("q") || "").trim();
  const token = extractBearer(req);

  if (token) {
    const memories = query
      ? await searchCloudMemoriesWithToken(token, session.userId, query, 6)
      : await listCloudMemoriesWithToken(token, session.userId, 30);
    return NextResponse.json({ memories, scope: "cloud_pgvector" });
  }

  const memories = query
    ? localVectorStore.search(query, 6)
    : localVectorStore.getAll().slice(0, 30);
  return NextResponse.json({ memories, scope: "local" });
}

export async function POST(req: NextRequest) {
  const session = await resolveAuthenticatedRequest(req);
  if (!session) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const content = typeof body.content === "string" ? body.content.trim() : "";
  if (!content) {
    return NextResponse.json({ error: "Memory content is required" }, { status: 400 });
  }

  const metadata = body.metadata && typeof body.metadata === "object" ? body.metadata : {};
  const token = extractBearer(req);

  if (token) {
    const saved = await saveCloudMemoryWithToken(token, session.userId, content, metadata);
    if (!saved) {
      return NextResponse.json({ error: "Failed to persist cloud memory" }, { status: 500 });
    }
    return NextResponse.json({ memory: saved, scope: "cloud_pgvector" }, { status: 201 });
  }

  const localSaved = localVectorStore.add(content, metadata);
  return NextResponse.json({ memory: localSaved, scope: "local" }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const session = await resolveAuthenticatedRequest(req);
  if (!session) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const id = (req.nextUrl.searchParams.get("id") || "").trim();
  if (!id) {
    return NextResponse.json({ error: "Memory id is required" }, { status: 400 });
  }

  const token = extractBearer(req);
  if (token) {
    const deleted = await deleteCloudMemoryWithToken(token, session.userId, id);
    return NextResponse.json({ success: deleted });
  }

  return NextResponse.json({ success: false, error: "Cloud token required to delete cloud memory" }, { status: 400 });
}
