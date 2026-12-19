import { NextResponse } from "next/server";
import { AGENCY_CATALOG } from "@/lib/intelligence/agencyCatalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    agents: AGENCY_CATALOG,
    total: AGENCY_CATALOG.length,
  });
}
