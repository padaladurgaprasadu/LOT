"use client";

import React, { useEffect, useState } from "react";

interface HeroImage {
  url: string;
  title: string;
}

interface PlaceMapInfo {
  name: string;
  lat: number;
  lon: number;
  osmEmbedUrl: string;
  directionsUrl: string;
}

// Reject Wikipedia pages whose description matches software, coding, or abstract concepts
const BLOCKED_WIKI_DESCRIPTIONS =
  /\b(programming|software|language|computer|algorithm|statement|data structure|library|framework|operating system|protocol|mathematics|concept|disambiguation|wikimedia|syntax|theorem|function)\b/i;

// Allow Wikipedia pages that have coordinates (places/landmarks) OR match visual entity descriptions
const ALLOWED_WIKI_DESCRIPTIONS =
  /\b(city|town|village|state|country|district|island|mountain|hill|river|lake|beach|temple|church|mosque|monument|palace|fort|building|park|politician|actor|actress|singer|musician|player|cricketer|footballer|scientist|author|entrepreneur|businessperson|billionaire|leader|emperor|king|queen|animal|bird|mammal|reptile|species|breed|dish|food|cuisine|dessert|beverage|planet|galaxy)\b/i;

function isValidRealPhotoUrl(url: string): boolean {
  if (!url) return false;
  let pathnameLower = url.toLowerCase();
  try {
    pathnameLower = new URL(url).pathname.toLowerCase();
  } catch {
    pathnameLower = url.split("?")[0].toLowerCase();
  }
  // Block SVGs, SVG thumbnails (.svg.png), GIFs, icons, logos, flags, and maps
  if (/\.svg(\.png|\.jpg)?$/i.test(pathnameLower)) return false;
  if (
    pathnameLower.endsWith(".gif") ||
    pathnameLower.endsWith(".tif") ||
    pathnameLower.endsWith(".webm")
  ) {
    return false;
  }
  if (
    /\b(logo|icon|symbol|flag_of|coat_of_arms|map_of|locator_map|diagram|flowchart|screenshot|signature|stub)\b/i.test(
      pathnameLower
    )
  ) {
    return false;
  }
  return true;
}

function toProxiedHeroUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  if (rawUrl.startsWith("/api/image-proxy")) return rawUrl;
  return `/api/image-proxy?url=${encodeURIComponent(rawUrl)}`;
}

export function HeroImageGallery({ entity }: { entity: string | null }) {
  const [images, setImages] = useState<HeroImage[]>([]);
  const [placeMap, setPlaceMap] = useState<PlaceMapInfo | null>(null);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);

  useEffect(() => {
    if (!entity || !entity.trim()) {
      setImages([]);
      setPlaceMap(null);
      return;
    }

    let isMounted = true;

    async function fetchVerifiedHeroImages(query: string) {
      try {
        // STEP 1: Resolve exact Wikipedia page and verify it is a real-world visual entity
        const searchRes = await fetch(
          `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
            query
          )}&srlimit=1&format=json&origin=*`,
          {
            headers: { "Api-User-Agent": "LOT-AIOS/1.0 (contact: github.com/padaladurgaprasadu/LOT)" },
          }
        ).then((r) => r.json());

        const bestTitle = searchRes?.query?.search?.[0]?.title;
        if (!bestTitle) {
          if (isMounted) setImages([]);
          return;
        }

        const summaryRes = await fetch(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
            bestTitle
          )}`,
          {
            headers: { "Api-User-Agent": "LOT-AIOS/1.0 (contact: github.com/padaladurgaprasadu/LOT)" },
          }
        ).then((r) => r.json());

        const description = `${summaryRes?.description || ""} ${
          summaryRes?.extract || ""
        }`;
        const hasCoordinates = Boolean(summaryRes?.coordinates);

        // Reject immediately if it's a coding/software/abstract topic
        if (BLOCKED_WIKI_DESCRIPTIONS.test(description)) {
          if (isMounted) setImages([]);
          return;
        }

        // Only allow if it has geographic coordinates (Place/Temple/Monument) OR matches Person/Place/Animal/Dish
        if (!hasCoordinates && !ALLOWED_WIKI_DESCRIPTIONS.test(description)) {
          if (isMounted) setImages([]);
          return;
        }

        const collected: HeroImage[] = [];
        const seenUrls = new Set<string>();

        // Add primary Wikipedia image if it's a real photo
        const leadImg =
          summaryRes?.originalimage?.source || summaryRes?.thumbnail?.source;
        if (leadImg && isValidRealPhotoUrl(leadImg)) {
          seenUrls.add(leadImg);
          collected.push({ url: toProxiedHeroUrl(leadImg), title: bestTitle });
        }

        // STEP 2: Fetch additional real photos strictly for this verified entity from Commons
        const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
          `"${bestTitle}"`
        )}%20filetype:bitmap%20-logo%20-map%20-icon&gsrnamespace=6&gsrlimit=10&prop=imageinfo&iiprop=url&iiurlwidth=800&format=json&origin=*`;

        const commonsRes = await fetch(commonsUrl, {
          headers: { "Api-User-Agent": "LOT-AIOS/1.0 (contact: github.com/padaladurgaprasadu/LOT)" },
        }).then((r) => r.json());
        const commonsPages = commonsRes?.query?.pages
          ? Object.values(commonsRes.query.pages)
          : [];

        for (const page of commonsPages as any[]) {
          const imgUrl =
            page?.imageinfo?.[0]?.thumburl || page?.imageinfo?.[0]?.url;
          if (
            imgUrl &&
            isValidRealPhotoUrl(imgUrl) &&
            !seenUrls.has(imgUrl)
          ) {
            seenUrls.add(imgUrl);
            collected.push({
              url: toProxiedHeroUrl(imgUrl),
              title: page.title.replace(/^File:/i, "").replace(/\.[^.]+$/, ""),
            });
          }
          if (collected.length >= 4) break;
        }

        if (isMounted) {
          setImages(collected.length >= 1 ? collected.slice(0, 4) : []);
          const lat = Number(summaryRes?.coordinates?.lat);
          const lon = Number(summaryRes?.coordinates?.lon);
          if (hasCoordinates && Number.isFinite(lat) && Number.isFinite(lon)) {
            const delta = 0.04;
            setPlaceMap({
              name: summaryRes?.title || bestTitle,
              lat,
              lon,
              osmEmbedUrl: `https://www.openstreetmap.org/export/embed.html?bbox=${(lon - delta).toFixed(5)}%2C${(lat - delta).toFixed(5)}%2C${(lon + delta).toFixed(5)}%2C${(lat + delta).toFixed(5)}&layer=mapnik&marker=${lat.toFixed(5)}%2C${lon.toFixed(5)}`,
              directionsUrl: `https://www.openstreetmap.org/?mlat=${lat.toFixed(5)}&mlon=${lon.toFixed(5)}#map=14/${lat.toFixed(5)}/${lon.toFixed(5)}`,
            });
          } else {
            setPlaceMap(null);
          }
        }
      } catch {
        if (isMounted) {
          setImages([]);
          setPlaceMap(null);
        }
      }
    }

    fetchVerifiedHeroImages(entity);
    return () => {
      isMounted = false;
    };
  }, [entity]);

  if (!images.length) return null;

  const removeFailedImage = (badUrl: string) => {
    setImages((prev) => prev.filter((item) => item.url !== badUrl));
  };

  return (
    <>
      {images.length === 1 ? (
        <div
          onClick={() => setSelectedImage(images[0].url)}
          className="mb-5 w-full max-w-md h-56 relative cursor-pointer rounded-2xl overflow-hidden group border border-neutral-800 bg-neutral-950"
        >
          <img
            src={images[0].url}
            alt={images[0].title}
            onError={() => removeFailedImage(images[0].url)}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
            loading="eager"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end p-3">
            <span className="text-xs text-white/90 font-medium truncate">{images[0].title}</span>
          </div>
        </div>
      ) : (
        <div className="mb-5 grid grid-cols-1 md:grid-cols-3 gap-2 rounded-2xl overflow-hidden w-full max-w-3xl border border-neutral-800 bg-neutral-900/40 shadow-xl">
          <div
            onClick={() => setSelectedImage(images[0].url)}
            className="md:col-span-2 h-56 md:h-64 relative cursor-pointer overflow-hidden group bg-neutral-950"
          >
            <img
              src={images[0].url}
              alt={images[0].title}
              onError={() => removeFailedImage(images[0].url)}
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
              loading="eager"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end p-3">
              <span className="text-xs text-white/90 font-medium truncate">{images[0].title}</span>
            </div>
          </div>

          <div className="grid grid-cols-3 md:grid-cols-1 gap-2 h-24 md:h-64">
            {images.slice(1, 4).map((img) => (
              <div
                key={img.url}
                onClick={() => setSelectedImage(img.url)}
                className="relative cursor-pointer overflow-hidden group h-full bg-neutral-950"
              >
                <img
                  src={img.url}
                  alt={img.title}
                  onError={() => removeFailedImage(img.url)}
                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                  loading="lazy"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end p-1.5">
                  <span className="text-[10px] text-white/90 truncate">{img.title}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {selectedImage && (
        <div
          onClick={() => setSelectedImage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4 cursor-zoom-out animate-in fade-in duration-200"
        >
          <img
            src={selectedImage}
            alt="Full view"
            className="max-h-[90vh] max-w-[90vw] rounded-xl object-contain border border-white/10"
          />
        </div>
      )}

      {/* Monochrome Interactive Places Map (OpenStreetMap — Zero API Billing) */}
      {placeMap && (
        <div className="mb-5 w-full max-w-2xl overflow-hidden rounded-2xl border border-zinc-800 bg-[#0d0d10]">
          <iframe
            title={`Map of ${placeMap.name}`}
            src={placeMap.osmEmbedUrl}
            loading="lazy"
            className="w-full h-48 sm:h-56 border-0 grayscale invert-[0.92] contrast-90"
          />
          <div className="flex items-center justify-between px-3 py-2 text-[11px] text-zinc-400 border-t border-zinc-800/80">
            <span className="truncate font-mono">
              {placeMap.name} ({placeMap.lat.toFixed(4)}, {placeMap.lon.toFixed(4)})
            </span>
            <a
              href={placeMap.directionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-zinc-200 hover:text-white underline underline-offset-2 shrink-0 ml-2"
            >
              Directions ↗
            </a>
          </div>
        </div>
      )}
    </>
  );
}

export default HeroImageGallery;
