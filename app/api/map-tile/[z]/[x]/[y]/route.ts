import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  context: { params: { z: string; x: string; y: string } | Promise<{ z: string; x: string; y: string }> }
) {
  const { z, x, y } = await Promise.resolve(context.params);
  const zi = Number(z);
  const xi = Number(x);
  const yi = Number(y);

  if (
    !Number.isInteger(zi) ||
    !Number.isInteger(xi) ||
    !Number.isInteger(yi) ||
    zi < 0 ||
    zi > 19 ||
    xi < 0 ||
    yi < 0
  ) {
    return new NextResponse("Invalid tile coordinates", { status: 400 });
  }

  const sub = ["a", "b", "c", "d"][(xi + yi) & 3];
  const providers = [
    {
      name: "carto-dark",
      url: `https://${sub}.basemaps.cartocdn.com/dark_all/${zi}/${xi}/${yi}@2x.png`,
    },
    {
      name: "esri-dark-gray",
      url: `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${zi}/${yi}/${xi}`,
    },
    {
      name: "osm-standard",
      url: `https://tile.openstreetmap.org/${zi}/${xi}/${yi}.png`,
    },
  ];

  for (const p of providers) {
    try {
      const res = await fetch(p.url, {
        headers: {
          "User-Agent": "LOT-AI/1.0 (+https://lotai.in)",
          Accept: "image/png,image/*;q=0.9,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const buf = await res.arrayBuffer();
        return new NextResponse(buf, {
          status: 200,
          headers: {
            "Content-Type": res.headers.get("content-type") || "image/png",
            "Cache-Control": "public, max-age=86400, s-maxage=86400",
            "X-Lot-Tile-Source": p.name,
          },
        });
      }
    } catch {
      // Try next tile provider
    }
  }

  return new NextResponse("Tile unavailable", { status: 502 });
}
