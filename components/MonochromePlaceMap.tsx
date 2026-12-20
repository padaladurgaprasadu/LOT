"use client";

import React, { useState, useRef } from "react";

export interface PlaceMapData {
  name: string;
  lat: number;
  lon: number;
  directions_url: string;
}

const TILE_SIZE = 256;
const MIN_ZOOM = 9;
const MAX_ZOOM = 17;

function latLonToTileFloat(lat: number, lon: number, zoom: number) {
  const n = Math.pow(2, zoom);
  const xFloat = ((lon + 180) / 360) * n;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const yFloat =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { xFloat, yFloat, n };
}

function getTileUrl(provider: number, z: number, x: number, y: number): string {
  const sub = ["a", "b", "c", "d"][(x + y) & 3];
  if (provider === 0) {
    // CARTO Dark Matter — native dark monochrome raster tiles, zero API key, no iframe
    return `https://${sub}.basemaps.cartocdn.com/dark_all/${z}/${x}/${y}@2x.png`;
  }
  // OpenStreetMap standard raster tiles fallback (styled monochrome via CSS)
  return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
}

export function MonochromePlaceMap({ place }: { place: PlaceMapData }) {
  const [zoom, setZoom] = useState(13);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [provider, setProvider] = useState(0);
  const [offlineFallback, setOfflineFallback] = useState(false);
  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const { xFloat, yFloat, n } = latLonToTileFloat(place.lat, place.lon, zoom);
  const centerTileX = Math.floor(xFloat);
  const centerTileY = Math.floor(yFloat);
  const offsetX = (xFloat - centerTileX) * TILE_SIZE;
  const offsetY = (yFloat - centerTileY) * TILE_SIZE;

  const tiles: { key: string; dx: number; dy: number; x: number; y: number }[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    const ty = centerTileY + dy;
    if (ty < 0 || ty >= n) continue;
    for (let dx = -2; dx <= 2; dx++) {
      const tx = (((centerTileX + dx) % n) + n) % n;
      tiles.push({ key: `${provider}-${zoom}-${tx}-${ty}`, dx, dy, x: tx, y: ty });
    }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = Math.max(-240, Math.min(240, dragRef.current.origX + (e.clientX - dragRef.current.startX)));
    const dy = Math.max(-160, Math.min(160, dragRef.current.origY + (e.clientY - dragRef.current.startY)));
    setPan({ x: dx, y: dy });
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  const handleTileError = () => {
    if (provider === 0) {
      setProvider(1);
    } else {
      setOfflineFallback(true);
    }
  };

  const osmUrl = `https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lon}#map=${zoom}/${place.lat}/${place.lon}`;
  const googleDirUrl =
    place.directions_url ||
    `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lon}`;

  return (
    <div className="mb-5 w-full max-w-2xl rounded-2xl border border-zinc-800 bg-[#111113] overflow-hidden select-none">
      <div
        className="relative w-full h-52 sm:h-60 bg-[#09090B] overflow-hidden cursor-grab active:cursor-grabbing touch-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        aria-label={`Interactive map of ${place.name}`}
      >
        {!offlineFallback ? (
          <div className="absolute inset-0 pointer-events-none">
            {tiles.map((t) => (
              <img
                key={t.key}
                src={getTileUrl(provider, zoom, t.x, t.y)}
                alt=""
                draggable={false}
                referrerPolicy="no-referrer"
                onError={handleTileError}
                style={{
                  position: "absolute",
                  width: `${TILE_SIZE}px`,
                  height: `${TILE_SIZE}px`,
                  left: `calc(50% - ${offsetX}px + ${t.dx * TILE_SIZE + pan.x}px)`,
                  top: `calc(50% - ${offsetY}px + ${t.dy * TILE_SIZE + pan.y}px)`,
                }}
                className={
                  provider === 0
                    ? "grayscale contrast-110"
                    : "grayscale invert-[0.92] contrast-90"
                }
              />
            ))}
          </div>
        ) : (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center text-xs font-mono text-zinc-500"
            style={{
              backgroundImage:
                "linear-gradient(to right, #18181B 1px, transparent 1px), linear-gradient(to bottom, #18181B 1px, transparent 1px)",
              backgroundSize: "24px 24px",
            }}
          >
            <span>Map tiles unavailable offline</span>
            <span className="mt-1 text-zinc-400">
              {place.lat.toFixed(4)}, {place.lon.toFixed(4)}
            </span>
          </div>
        )}

        {/* Monochrome Center Pin */}
        <div
          className="absolute pointer-events-none"
          style={{
            left: `calc(50% + ${pan.x}px)`,
            top: `calc(50% + ${pan.y}px)`,
            transform: "translate(-50%, -100%)",
          }}
        >
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="#FAFAFA"
            stroke="#09090B"
            strokeWidth="1.75"
          >
            <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" />
            <circle cx="12" cy="9" r="2.5" fill="#09090B" stroke="none" />
          </svg>
        </div>

        {/* Monochrome Zoom & Recenter Controls */}
        <div className="absolute top-2.5 right-2.5 flex flex-col gap-1 z-10">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + 1))}
            aria-label="Zoom in"
            className="w-8 h-8 rounded-md border border-zinc-700 bg-[#09090B]/90 hover:bg-zinc-900 text-zinc-100 text-sm font-mono flex items-center justify-center"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - 1))}
            aria-label="Zoom out"
            className="w-8 h-8 rounded-md border border-zinc-700 bg-[#09090B]/90 hover:bg-zinc-900 text-zinc-100 text-sm font-mono flex items-center justify-center"
          >
            −
          </button>
          {(pan.x !== 0 || pan.y !== 0) && (
            <button
              type="button"
              onClick={() => setPan({ x: 0, y: 0 })}
              aria-label="Recenter map"
              className="w-8 h-8 rounded-md border border-zinc-700 bg-[#09090B]/90 hover:bg-zinc-900 text-zinc-100 text-xs font-mono flex items-center justify-center"
            >
              ⌖
            </button>
          )}
        </div>

        {/* Attribution */}
        <div className="absolute bottom-1 left-2 text-[10px] font-mono text-zinc-400/80 bg-[#09090B]/70 px-1.5 py-0.5 rounded pointer-events-none">
          © OpenStreetMap · CARTO
        </div>
      </div>

      <div className="px-3 py-2 flex items-center justify-between gap-2 text-xs border-t border-zinc-800">
        <span className="truncate font-mono text-zinc-400">
          {place.name} ({place.lat.toFixed(4)}, {place.lon.toFixed(4)})
        </span>
        <div className="flex items-center gap-3 shrink-0">
          <a
            href={osmUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-zinc-400 hover:text-zinc-100 underline underline-offset-2"
          >
            OSM ↗
          </a>
          <a
            href={googleDirUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-zinc-100 underline underline-offset-2"
          >
            Directions ↗
          </a>
        </div>
      </div>
    </div>
  );
}
export default MonochromePlaceMap;
