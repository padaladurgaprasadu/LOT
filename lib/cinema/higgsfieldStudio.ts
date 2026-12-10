/**
 * Open-Higgsfield Cinema & Multi-Shot Storyboard Studio (lib/cinema/higgsfieldStudio.ts)
 *
 * Provides:
 * - Virtual Cinematography Rig Presets (Camera Bodies, Lenses, Focal Lengths, Apertures, Motions)
 * - Multi-shot Storyboard Planner (1–6 scenes) via NVIDIA NIM (TOOLS_MULTIMODAL / DEEP_ULTRA)
 *   with character/lighting continuity locks & deterministic fallback
 * - BYOK Media Generation Routing (Hugging Face Inference / Gradio MCP, Fal.ai, Replicate, NVIDIA NIM)
 * - Honest procedural `storyboard_svg` keyframe preview fallback when API keys are not provided
 */

import { NIM_BASE_URL, VERIFIED_NIM_MODELS, getNimApiKeyPool } from "@/lib/intelligence/nimCatalog";

export const CAMERA_BODIES = [
  "70mm Film",
  "Full-Frame Cine",
  "S35 Digital",
  "16mm Film",
] as const;

export const LENS_PRESETS = [
  "Anamorphic",
  "Extreme Macro",
  "70s Cinema Prime",
  "Compact Tilt",
] as const;

export const FOCAL_LENGTHS = ["14mm", "24mm", "35mm", "50mm", "85mm"] as const;

export const APERTURES = ["f/1.4", "f/2.0", "f/2.8", "f/4.0", "f/5.6", "f/8.0", "f/11"] as const;

export const MOTION_PRESETS = [
  "Crash Zoom",
  "Tracking Shot",
  "FPV Drone Sweep",
  "Crane",
  "Snorricam",
] as const;

export const ASPECT_RATIOS = ["16:9", "2.39:1", "9:16", "4:3", "1:1"] as const;

export type CameraBody = (typeof CAMERA_BODIES)[number];
export type LensPreset = (typeof LENS_PRESETS)[number];
export type FocalLength = (typeof FOCAL_LENGTHS)[number];
export type AperturePreset = (typeof APERTURES)[number];
export type MotionPreset = (typeof MOTION_PRESETS)[number];
export type AspectRatio = (typeof ASPECT_RATIOS)[number];
export type CinemaProvider = "auto" | "huggingface" | "fal" | "replicate" | "nvidia" | "storyboard_svg";

export interface CinemaPresetDetail<T extends string> {
  id: T;
  label: string;
  lookNotes: string;
}

export const CAMERA_BODY_SPECS: CinemaPresetDetail<CameraBody>[] = [
  { id: "70mm Film", label: "70mm Film", lookNotes: "Large-format photochemical grain, immense dynamic range, monumental scale" },
  { id: "Full-Frame Cine", label: "Full-Frame Cine", lookNotes: "36x24mm digital cinema sensor, smooth highlight roll-off, shallow DoF" },
  { id: "S35 Digital", label: "S35 Digital", lookNotes: "Classic Super 35 Hollywood framing, crisp motion cadence, balanced compression" },
  { id: "16mm Film", label: "16mm Film", lookNotes: "Organic halation, tactile silver grain, intimate indie cinema texture" },
];

export const LENS_SPECS: CinemaPresetDetail<LensPreset>[] = [
  { id: "Anamorphic", label: "Anamorphic", lookNotes: "2x squeeze oval bokeh, subtle horizontal streak flares, edge barrel wrap" },
  { id: "Extreme Macro", label: "Extreme Macro", lookNotes: "Razor-thin focal plane, tactile micro-surface detail, dramatic foreground scale" },
  { id: "70s Cinema Prime", label: "70s Cinema Prime", lookNotes: "Vintage spherical glass, warm amber halation, gentle contrast falloff" },
  { id: "Compact Tilt", label: "Compact Tilt", lookNotes: "Selective Scheimpflug tilt-shift focus plane, architectural isolation" },
];

export const MOTION_SPECS: CinemaPresetDetail<MotionPreset>[] = [
  { id: "Crash Zoom", label: "Crash Zoom", lookNotes: "Rapid whip focal punch-in from wide master to intense facial/subject closeup" },
  { id: "Tracking Shot", label: "Tracking Shot", lookNotes: "Locked lateral dolly/Steadicam glide maintaining steady subject parallax" },
  { id: "FPV Drone Sweep", label: "FPV Drone Sweep", lookNotes: "High-speed banking aerial dive threading tight spatial architecture" },
  { id: "Crane", label: "Crane", lookNotes: "Sweeping vertical jib ascent revealing spatial geography and scale" },
  { id: "Snorricam", label: "Snorricam", lookNotes: "Body-mounted chest rig locking subject center-frame while world whips past" },
];

export const CINEMA_PRESETS = {
  cameraBodies: CAMERA_BODIES,
  lenses: LENS_PRESETS,
  focalLengths: FOCAL_LENGTHS,
  apertures: APERTURES,
  motionPresets: MOTION_PRESETS,
  aspectRatios: ASPECT_RATIOS,
  cameraBodySpecs: CAMERA_BODY_SPECS,
  lensSpecs: LENS_SPECS,
  motionSpecs: MOTION_SPECS,
} as const;

export interface CinemaRigConfig {
  cameraBody: CameraBody;
  lens: LensPreset;
  focalLength: FocalLength;
  aperture: AperturePreset;
  motionPreset: MotionPreset;
  aspectRatio: AspectRatio;
}

export interface StoryboardPlanInput {
  prompt: string;
  cameraBody?: string;
  lens?: string;
  focalLength?: string;
  aperture?: string;
  motionPreset?: string;
  aspectRatio?: string;
  shotsCount?: number;
  referenceNotes?: string;
}

export interface StoryboardShot {
  shotNumber: number;
  title: string;
  durationSec: number;
  cameraBody: CameraBody;
  lens: LensPreset;
  focalLength: FocalLength;
  aperture: AperturePreset;
  motionPreset: MotionPreset;
  lighting: string;
  continuityLock: string;
  visualPrompt: string;
  audioCue: string;
  svgPreview: string;
  svgDataUrl: string;
}

export interface StoryboardPlan {
  prompt: string;
  rig: CinemaRigConfig;
  shotsCount: number;
  continuityLock: string;
  referenceNotes: string;
  plannerMode: "nvidia_nim" | "deterministic_fallback";
  modelUsed: string;
  shots: StoryboardShot[];
  createdAt: string;
}

export interface CinemaGenerateInput {
  prompt: string;
  cameraBody?: string;
  lens?: string;
  focalLength?: string;
  aperture?: string;
  motionPreset?: string;
  aspectRatio?: string;
  referenceNotes?: string;
  provider?: CinemaProvider | string;
  apiKey?: string;
  model?: string;
}

export interface CinemaGenerationJob {
  jobId: string;
  status: "queued" | "processing" | "completed" | "failed";
  progress: number;
  mode: "live_media" | "storyboard_svg";
  provider: string;
  isFallbackPreview: boolean;
  prompt: string;
  enrichedPrompt: string;
  rig: CinemaRigConfig;
  mediaType: "image/png" | "image/jpeg" | "video/mp4" | "image/svg+xml";
  mediaUrl?: string;
  previewDataUrl: string;
  svgMarkup: string;
  message: string;
  providerError?: string;
  createdAt: string;
  updatedAt: string;
}

interface InternalCinemaJobRecord extends CinemaGenerationJob {
  remoteStatusUrl?: string;
  remoteAuthHeader?: string;
}

const MAX_CINEMA_JOBS = 200;
const cinemaJobStore = new Map<string, InternalCinemaJobRecord>();

function saveCinemaJob(record: InternalCinemaJobRecord): void {
  if (cinemaJobStore.size >= MAX_CINEMA_JOBS) {
    const oldestKey = cinemaJobStore.keys().next().value;
    if (oldestKey) cinemaJobStore.delete(oldestKey);
  }
  cinemaJobStore.set(record.jobId, record);
}

function toPublicJob(record: InternalCinemaJobRecord): CinemaGenerationJob {
  const { remoteStatusUrl: _u, remoteAuthHeader: _a, ...pub } = record;
  return pub;
}

function pickFromAllowlist<T extends string>(
  raw: string | undefined,
  allowlist: readonly T[],
  fallback: T
): T {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  const exact = allowlist.find((v) => v.toLowerCase() === trimmed.toLowerCase());
  return exact ?? fallback;
}

export function normalizeRigConfig(input: Partial<StoryboardPlanInput> = {}): CinemaRigConfig {
  return {
    cameraBody: pickFromAllowlist(input.cameraBody, CAMERA_BODIES, "Full-Frame Cine"),
    lens: pickFromAllowlist(input.lens, LENS_PRESETS, "Anamorphic"),
    focalLength: pickFromAllowlist(input.focalLength, FOCAL_LENGTHS, "35mm"),
    aperture: pickFromAllowlist(input.aperture, APERTURES, "f/2.0"),
    motionPreset: pickFromAllowlist(input.motionPreset, MOTION_PRESETS, "Tracking Shot"),
    aspectRatio: pickFromAllowlist(input.aspectRatio, ASPECT_RATIOS, "2.39:1"),
  };
}

function escapeXml(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function getMotionVectorOverlay(motion: MotionPreset): string {
  switch (motion) {
    case "Crash Zoom":
      return `
        <circle cx="320" cy="180" r="68" fill="none" stroke="#a1a1aa" stroke-width="1" stroke-dasharray="4 4" opacity="0.55"/>
        <line x1="210" y1="100" x2="282" y2="152" stroke="#f4f4f5" stroke-width="1.6"/>
        <line x1="430" y1="100" x2="358" y2="152" stroke="#f4f4f5" stroke-width="1.6"/>
        <line x1="210" y1="260" x2="282" y2="208" stroke="#f4f4f5" stroke-width="1.6"/>
        <line x1="430" y1="260" x2="358" y2="208" stroke="#f4f4f5" stroke-width="1.6"/>
        <circle cx="320" cy="180" r="14" fill="none" stroke="#ffffff" stroke-width="1.8"/>`;
    case "Tracking Shot":
      return `
        <line x1="160" y1="252" x2="480" y2="252" stroke="#d4d4d8" stroke-width="1.8" stroke-dasharray="6 4"/>
        <polygon points="480,252 468,246 468,258" fill="#ffffff"/>
        <polygon points="160,252 172,246 172,258" fill="#71717a"/>`;
    case "FPV Drone Sweep":
      return `
        <path d="M 110 245 Q 250 110 340 185 T 530 115" fill="none" stroke="#e4e4e7" stroke-width="1.8" stroke-dasharray="5 3"/>
        <polygon points="532,114 519,113 526,125" fill="#ffffff"/>`;
    case "Crane":
      return `
        <path d="M 320 262 Q 320 180 390 105" fill="none" stroke="#e4e4e7" stroke-width="1.8"/>
        <polygon points="392,102 380,107 389,116" fill="#ffffff"/>
        <circle cx="320" cy="262" r="4" fill="#a1a1aa"/>`;
    case "Snorricam":
      return `
        <rect x="262" y="114" width="116" height="132" rx="8" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="3 3"/>
        <line x1="262" y1="180" x2="220" y2="180" stroke="#71717a" stroke-width="1.2"/>
        <line x1="378" y1="180" x2="420" y2="180" stroke="#71717a" stroke-width="1.2"/>`;
  }
}

/**
 * Generates a clean procedural monochrome cinema viewfinder SVG keyframe card.
 */
export function generateStoryboardKeyframeSvg(
  shot: Pick<
    StoryboardShot,
    | "shotNumber"
    | "title"
    | "cameraBody"
    | "lens"
    | "focalLength"
    | "aperture"
    | "motionPreset"
    | "lighting"
    | "visualPrompt"
  >,
  aspectRatio: AspectRatio = "2.39:1"
): string {
  const letterboxHeight = aspectRatio === "2.39:1" ? 42 : aspectRatio === "16:9" ? 20 : 12;
  const titleText = escapeXml(shot.title.slice(0, 44));
  const lightingText = escapeXml(shot.lighting.slice(0, 52));
  const promptPreview = escapeXml(shot.visualPrompt.slice(0, 68));
  const hudLine = escapeXml(
    `SHOT 0${shot.shotNumber} | ${shot.cameraBody.toUpperCase()} | ${shot.lens.toUpperCase()} | ${shot.focalLength} ${shot.aperture} | ${aspectRatio}`
  );
  const motionLabel = escapeXml(`MOTION: ${shot.motionPreset.toUpperCase()}`);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
  <defs>
    <linearGradient id="bg_${shot.shotNumber}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0d0d10"/>
      <stop offset="55%" stop-color="#17171c"/>
      <stop offset="100%" stop-color="#09090b"/>
    </linearGradient>
    <radialGradient id="spot_${shot.shotNumber}" cx="50%" cy="48%" r="48%">
      <stop offset="0%" stop-color="#3f3f46" stop-opacity="0.42"/>
      <stop offset="100%" stop-color="#09090b" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="640" height="360" fill="url(#bg_${shot.shotNumber})"/>
  <rect width="640" height="360" fill="url(#spot_${shot.shotNumber})"/>

  <!-- Rule of thirds guides -->
  <g stroke="#27272a" stroke-width="0.8" opacity="0.8">
    <line x1="213" y1="${letterboxHeight}" x2="213" y2="${360 - letterboxHeight}"/>
    <line x1="427" y1="${letterboxHeight}" x2="427" y2="${360 - letterboxHeight}"/>
    <line x1="0" y1="120" x2="640" y2="120"/>
    <line x1="0" y1="240" x2="640" y2="240"/>
  </g>

  <!-- Silhouette horizon & subject blocking -->
  <path d="M 0 278 L 120 248 L 245 262 L 385 236 L 520 256 L 640 242 L 640 360 L 0 360 Z" fill="#18181b" opacity="0.85"/>
  <circle cx="320" cy="162" r="24" fill="#27272a" stroke="#52525b" stroke-width="1"/>
  <path d="M 284 238 C 284 202, 356 202, 356 238 Z" fill="#27272a" stroke="#52525b" stroke-width="1"/>

  <!-- Motion telemetry vector -->
  ${getMotionVectorOverlay(shot.motionPreset)}

  <!-- Letterbox bars -->
  <rect x="0" y="0" width="640" height="${letterboxHeight}" fill="#050507"/>
  <rect x="0" y="${360 - letterboxHeight}" width="640" height="${letterboxHeight}" fill="#050507"/>

  <!-- Viewfinder corner reticles -->
  <g stroke="#71717a" stroke-width="1.4" fill="none">
    <polyline points="20,${letterboxHeight + 22} 20,${letterboxHeight + 8} 34,${letterboxHeight + 8}"/>
    <polyline points="620,${letterboxHeight + 22} 620,${letterboxHeight + 8} 606,${letterboxHeight + 8}"/>
    <polyline points="20,${360 - letterboxHeight - 22} 20,${360 - letterboxHeight - 8} 34,${360 - letterboxHeight - 8}"/>
    <polyline points="620,${360 - letterboxHeight - 22} 620,${360 - letterboxHeight - 8} 606,${360 - letterboxHeight - 8}"/>
  </g>

  <!-- Top & bottom cinema HUD -->
  <text x="20" y="${Math.max(15, letterboxHeight - 10)}" fill="#d4d4d8" font-family="ui-monospace, SFMono-Regular, monospace" font-size="10" letter-spacing="0.8">${hudLine}</text>
  <text x="620" y="${Math.max(15, letterboxHeight - 10)}" text-anchor="end" fill="#a1a1aa" font-family="ui-monospace, SFMono-Regular, monospace" font-size="10">${motionLabel}</text>

  <text x="20" y="${360 - Math.max(18, letterboxHeight - 16)}" fill="#f4f4f5" font-family="system-ui, -apple-system, sans-serif" font-size="12" font-weight="600">${titleText}</text>
  <text x="20" y="${360 - Math.max(6, letterboxHeight - 28)}" fill="#a1a1aa" font-family="ui-monospace, SFMono-Regular, monospace" font-size="9.5">${lightingText} · ${promptPreview}</text>
</svg>`;
}

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function buildRigPromptSuffix(rig: CinemaRigConfig, continuityLock: string): string {
  return `Shot on ${rig.cameraBody}, ${rig.lens} lens at ${rig.focalLength}, ${rig.aperture}, ${rig.motionPreset} camera movement, ${rig.aspectRatio} framing. Continuity: ${continuityLock}`;
}

function buildDeterministicShots(
  prompt: string,
  rig: CinemaRigConfig,
  shotsCount: number,
  continuityLock: string
): StoryboardShot[] {
  const templates: Array<{
    title: string;
    durationSec: number;
    focalOverride?: FocalLength;
    motionOverride?: MotionPreset;
    lighting: string;
    framing: string;
    audioCue: string;
  }> = [
    {
      title: "Establishing Master Frame",
      durationSec: 4,
      focalOverride: "24mm",
      lighting: "High-contrast key light with subtle atmospheric haze",
      framing: "Wide establishing silhouette revealing environment scale and spatial depth",
      audioCue: "Low sub-bass room tone + ambient wind texture",
    },
    {
      title: "Kinetic Approach",
      durationSec: 3,
      focalOverride: rig.focalLength,
      motionOverride: rig.motionPreset,
      lighting: "Side rim separation with controlled specular highlights",
      framing: "Dynamic mid-shot following subject momentum across foreground layers",
      audioCue: "Rhythmic mechanical pulse building into transition",
    },
    {
      title: "Intimate Subject Beat",
      durationSec: 3,
      focalOverride: "85mm",
      lighting: "Soft motivated practical key with shallow bokeh falloff",
      framing: "Tight close-up isolating expression, eyes, and tactile wardrobe details",
      audioCue: "Close breath foley and muted harmonic swell",
    },
    {
      title: "Tactile Detail Insert",
      durationSec: 2,
      focalOverride: "50mm",
      lighting: "Hard directional edge light accentuating micro-textures",
      framing: "Focused insert on decisive object interaction and light refraction",
      audioCue: "Crisp metallic/tactile transient",
    },
    {
      title: "Climax Camera Sweep",
      durationSec: 4,
      focalOverride: "14mm",
      motionOverride: "FPV Drone Sweep",
      lighting: "Dramatic chiaroscuro backlight cutting through volumetric mist",
      framing: "Sweeping kinetic arc connecting subject and monumental backdrop",
      audioCue: "Rising orchestral/synth crescendo",
    },
    {
      title: "Final Resolution Hold",
      durationSec: 4,
      focalOverride: "35mm",
      motionOverride: "Crane",
      lighting: "Balanced twilight ambient fill with warm practical accent",
      framing: "Slow ascending release frame leaving negative space for final beat",
      audioCue: "Long reverb tail fading to silence",
    },
  ];

  const shots: StoryboardShot[] = [];
  for (let i = 0; i < shotsCount; i++) {
    const tpl = templates[i % templates.length];
    const shotFocal = tpl.focalOverride ?? rig.focalLength;
    const shotMotion = i === 1 ? rig.motionPreset : tpl.motionOverride ?? rig.motionPreset;
    const shotRig: CinemaRigConfig = {
      ...rig,
      focalLength: shotFocal,
      motionPreset: shotMotion,
    };
    const visualPrompt = `${prompt.trim()}. ${tpl.framing}. ${buildRigPromptSuffix(shotRig, continuityLock)}`;
    const baseShot = {
      shotNumber: i + 1,
      title: tpl.title,
      durationSec: tpl.durationSec,
      cameraBody: shotRig.cameraBody,
      lens: shotRig.lens,
      focalLength: shotRig.focalLength,
      aperture: shotRig.aperture,
      motionPreset: shotRig.motionPreset,
      lighting: tpl.lighting,
      continuityLock,
      visualPrompt,
      audioCue: tpl.audioCue,
    };
    const svgPreview = generateStoryboardKeyframeSvg(baseShot, rig.aspectRatio);
    shots.push({
      ...baseShot,
      svgPreview,
      svgDataUrl: svgToDataUrl(svgPreview),
    });
  }
  return shots;
}

/**
 * Multi-shot Storyboard Planner (1–6 scenes) powered by NVIDIA NIM (`TOOLS_MULTIMODAL` / `DEEP_ULTRA`)
 * with deterministic cinematography fallback when keys are unavailable.
 */
export async function planCinemaStoryboard(
  input: StoryboardPlanInput,
  fetchFn: typeof fetch = fetch
): Promise<StoryboardPlan> {
  const prompt = String(input.prompt || "").trim();
  if (!prompt) {
    throw new Error("A scene prompt is required to plan a storyboard.");
  }

  const rig = normalizeRigConfig(input);
  const rawCount = typeof input.shotsCount === "number" && Number.isFinite(input.shotsCount) ? input.shotsCount : 4;
  const shotsCount = Math.max(1, Math.min(6, Math.round(rawCount)));
  const referenceNotes = typeof input.referenceNotes === "string" ? input.referenceNotes.trim() : "";
  const continuityLock = referenceNotes
    ? `${referenceNotes} | Rig: ${rig.cameraBody}, ${rig.lens}, ${rig.aspectRatio}`
    : `Consistent protagonist wardrobe, color palette, and lighting across all ${shotsCount} shot(s) on ${rig.cameraBody} + ${rig.lens} (${rig.aspectRatio}).`;

  const nimKeys = getNimApiKeyPool();
  const candidates = [
    VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL,
    VERIFIED_NIM_MODELS.DEEP_ULTRA,
    VERIFIED_NIM_MODELS.EVERYDAY_FAST,
  ];

  if (nimKeys.length > 0) {
    const systemInstruction = `You are an elite Director of Photography and Storyboard Supervisor (Open-Higgsfield Cinema Studio).
Generate a cohesive ${shotsCount}-shot storyboard in strict JSON ONLY (no markdown prose outside JSON).
Respect this camera rig & continuity lock across all shots:
- Camera Body: ${rig.cameraBody}
- Lens: ${rig.lens}
- Default Focal Length: ${rig.focalLength} (allowed: ${FOCAL_LENGTHS.join(", ")})
- Default Aperture: ${rig.aperture} (allowed: ${APERTURES.join(", ")})
- Default Motion: ${rig.motionPreset} (allowed: ${MOTION_PRESETS.join(", ")})
- Aspect Ratio: ${rig.aspectRatio}
- Continuity Lock: ${continuityLock}

Return JSON matching:
{
  "shots": [
    {
      "shotNumber": 1,
      "title": "Short shot title",
      "durationSec": 3,
      "focalLength": "${rig.focalLength}",
      "aperture": "${rig.aperture}",
      "motionPreset": "${rig.motionPreset}",
      "lighting": "Specific lighting setup",
      "visualPrompt": "Rich camera-ready frame description preserving character/wardrobe continuity",
      "audioCue": "Sound design / score cue"
    }
  ]
}`;

    for (const model of candidates) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 16_000);
      try {
        const res = await fetchFn(`${NIM_BASE_URL}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${nimKeys[0]}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: systemInstruction },
              { role: "user", content: `Create a ${shotsCount}-shot cinematic storyboard for:\n${prompt}` },
            ],
            temperature: 0.35,
            max_tokens: 2200,
            stream: false,
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (!res.ok) continue;
        const json: any = await res.json();
        const rawText = String(json?.choices?.[0]?.message?.content || "").trim();
        if (!rawText) continue;

        const cleaned = rawText
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/```\s*$/i, "")
          .trim();
        const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
        if (!jsonMatch) continue;

        const parsed = JSON.parse(jsonMatch[0]);
        const rawShots = Array.isArray(parsed?.shots) ? parsed.shots.slice(0, shotsCount) : [];
        if (rawShots.length === 0) continue;

        const shots: StoryboardShot[] = rawShots.map((s: any, idx: number) => {
          const shotFocal = pickFromAllowlist(s?.focalLength, FOCAL_LENGTHS, rig.focalLength);
          const shotAperture = pickFromAllowlist(s?.aperture, APERTURES, rig.aperture);
          const shotMotion = pickFromAllowlist(s?.motionPreset, MOTION_PRESETS, rig.motionPreset);
          const baseShot = {
            shotNumber: idx + 1,
            title: typeof s?.title === "string" && s.title.trim() ? s.title.trim() : `Shot ${idx + 1}`,
            durationSec:
              typeof s?.durationSec === "number" && Number.isFinite(s.durationSec)
                ? Math.max(1, Math.min(12, Math.round(s.durationSec)))
                : 3,
            cameraBody: rig.cameraBody,
            lens: rig.lens,
            focalLength: shotFocal,
            aperture: shotAperture,
            motionPreset: shotMotion,
            lighting:
              typeof s?.lighting === "string" && s.lighting.trim()
                ? s.lighting.trim()
                : "Motivated cinematic key light",
            continuityLock,
            visualPrompt:
              typeof s?.visualPrompt === "string" && s.visualPrompt.trim()
                ? s.visualPrompt.trim()
                : `${prompt} — shot ${idx + 1}`,
            audioCue:
              typeof s?.audioCue === "string" && s.audioCue.trim()
                ? s.audioCue.trim()
                : "Atmospheric cinema score",
          };
          const svgPreview = generateStoryboardKeyframeSvg(baseShot, rig.aspectRatio);
          return {
            ...baseShot,
            svgPreview,
            svgDataUrl: svgToDataUrl(svgPreview),
          };
        });

        return {
          prompt,
          rig,
          shotsCount: shots.length,
          continuityLock,
          referenceNotes,
          plannerMode: "nvidia_nim",
          modelUsed: model,
          shots,
          createdAt: new Date().toISOString(),
        };
      } catch {
        clearTimeout(timer);
      }
    }
  }

  const fallbackShots = buildDeterministicShots(prompt, rig, shotsCount, continuityLock);
  return {
    prompt,
    rig,
    shotsCount: fallbackShots.length,
    continuityLock,
    referenceNotes,
    plannerMode: "deterministic_fallback",
    modelUsed: "deterministic-cinema-planner",
    shots: fallbackShots,
    createdAt: new Date().toISOString(),
  };
}

function resolveProviderAndKey(
  requestedProvider: string | undefined,
  byokKey: string | undefined
): { provider: CinemaProvider; key?: string } {
  const cleanKey = typeof byokKey === "string" ? byokKey.trim() : "";
  const normalizedProvider = (requestedProvider || "auto").trim().toLowerCase() as CinemaProvider;

  if (normalizedProvider === "storyboard_svg") {
    return { provider: "storyboard_svg" };
  }

  const envMap: Record<"huggingface" | "fal" | "replicate" | "nvidia", string | undefined> = {
    huggingface: (process.env.HF_TOKEN || process.env.HUGGINGFACE_API_KEY || "").trim() || undefined,
    fal: (process.env.FAL_KEY || "").trim() || undefined,
    replicate: (process.env.REPLICATE_API_TOKEN || "").trim() || undefined,
    nvidia: getNimApiKeyPool()[0],
  };

  if (
    normalizedProvider === "huggingface" ||
    normalizedProvider === "fal" ||
    normalizedProvider === "replicate" ||
    normalizedProvider === "nvidia"
  ) {
    const key = cleanKey || envMap[normalizedProvider];
    return { provider: normalizedProvider, key };
  }

  if (cleanKey) {
    if (cleanKey.startsWith("hf_")) return { provider: "huggingface", key: cleanKey };
    if (cleanKey.startsWith("r8_")) return { provider: "replicate", key: cleanKey };
    if (cleanKey.startsWith("nvapi-")) return { provider: "nvidia", key: cleanKey };
    return { provider: "fal", key: cleanKey };
  }

  for (const cand of ["huggingface", "fal", "replicate", "nvidia"] as const) {
    if (envMap[cand]) {
      return { provider: cand, key: envMap[cand] };
    }
  }

  return { provider: "storyboard_svg" };
}

/**
 * Generates a cinema keyframe/video via BYOK provider (Hugging Face Inference, Fal.ai,
 * Replicate, NVIDIA NIM) or returns an honest procedural `storyboard_svg` preview when no key is provided.
 */
export async function generateCinemaMedia(
  input: CinemaGenerateInput,
  fetchFn: typeof fetch = fetch
): Promise<CinemaGenerationJob> {
  const prompt = String(input.prompt || "").trim();
  if (!prompt) {
    throw new Error("A prompt is required to generate cinema media.");
  }

  const rig = normalizeRigConfig(input);
  const referenceNotes = typeof input.referenceNotes === "string" ? input.referenceNotes.trim() : "";
  const continuityLock = referenceNotes || `${rig.cameraBody}, ${rig.lens}, ${rig.aspectRatio}`;
  const enrichedPrompt = `${prompt}. ${buildRigPromptSuffix(rig, continuityLock)}`;
  const now = new Date().toISOString();
  const jobId = `cin_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const svgMarkup = generateStoryboardKeyframeSvg(
    {
      shotNumber: 1,
      title: prompt.slice(0, 40),
      cameraBody: rig.cameraBody,
      lens: rig.lens,
      focalLength: rig.focalLength,
      aperture: rig.aperture,
      motionPreset: rig.motionPreset,
      lighting: referenceNotes || "Cinematic contrast lighting",
      visualPrompt: enrichedPrompt,
    },
    rig.aspectRatio
  );
  const svgDataUrl = svgToDataUrl(svgMarkup);

  const resolved = resolveProviderAndKey(input.provider, input.apiKey);

  if (resolved.provider === "storyboard_svg" || !resolved.key) {
    const record: InternalCinemaJobRecord = {
      jobId,
      status: "completed",
      progress: 100,
      mode: "storyboard_svg",
      provider: "storyboard_svg",
      isFallbackPreview: true,
      prompt,
      enrichedPrompt,
      rig,
      mediaType: "image/svg+xml",
      previewDataUrl: svgDataUrl,
      svgMarkup,
      message:
        resolved.provider !== "storyboard_svg" && !resolved.key
          ? `No API key supplied for "${resolved.provider}". Generated procedural storyboard_svg preview.`
          : "Generated procedural storyboard_svg keyframe preview.",
      createdAt: now,
      updatedAt: now,
    };
    saveCinemaJob(record);
    return toPublicJob(record);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22_000);

  try {
    if (resolved.provider === "huggingface") {
      const modelId = (input.model || "black-forest-labs/FLUX.1-schnell").replace(/^\/+/, "");
      const res = await fetchFn(`https://router.huggingface.co/hf-inference/models/${modelId}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resolved.key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ inputs: enrichedPrompt }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`Hugging Face Inference HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }

      const contentType = res.headers.get("content-type") || "image/png";
      const buf = Buffer.from(await res.arrayBuffer());
      const dataUrl = `data:${contentType};base64,${buf.toString("base64")}`;

      const record: InternalCinemaJobRecord = {
        jobId,
        status: "completed",
        progress: 100,
        mode: "live_media",
        provider: "huggingface",
        isFallbackPreview: false,
        prompt,
        enrichedPrompt,
        rig,
        mediaType: contentType.includes("jpeg") ? "image/jpeg" : "image/png",
        mediaUrl: dataUrl,
        previewDataUrl: dataUrl,
        svgMarkup,
        message: `Rendered keyframe via Hugging Face Inference (${modelId}).`,
        createdAt: now,
        updatedAt: now,
      };
      saveCinemaJob(record);
      return toPublicJob(record);
    }

    if (resolved.provider === "fal") {
      const modelPath = (input.model || "fal-ai/flux/schnell").replace(/^\/+/, "");
      const res = await fetchFn(`https://queue.fal.run/${modelPath}`, {
        method: "POST",
        headers: {
          Authorization: `Key ${resolved.key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: enrichedPrompt }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`Fal.ai HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data: any = await res.json();
      const imageUrl = data?.images?.[0]?.url || data?.video?.url || undefined;
      const statusUrl = typeof data?.status_url === "string" ? data.status_url : undefined;

      const record: InternalCinemaJobRecord = {
        jobId,
        status: imageUrl ? "completed" : "queued",
        progress: imageUrl ? 100 : 25,
        mode: "live_media",
        provider: "fal",
        isFallbackPreview: false,
        prompt,
        enrichedPrompt,
        rig,
        mediaType: data?.video?.url ? "video/mp4" : "image/png",
        mediaUrl: imageUrl,
        previewDataUrl: imageUrl || svgDataUrl,
        svgMarkup,
        message: imageUrl ? `Rendered media via Fal.ai (${modelPath}).` : `Queued job on Fal.ai (${modelPath}).`,
        remoteStatusUrl: statusUrl,
        remoteAuthHeader: `Key ${resolved.key}`,
        createdAt: now,
        updatedAt: now,
      };
      saveCinemaJob(record);
      return toPublicJob(record);
    }

    if (resolved.provider === "replicate") {
      const res = await fetchFn("https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resolved.key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ input: { prompt: enrichedPrompt } }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`Replicate HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data: any = await res.json();
      const outputUrl = Array.isArray(data?.output) ? data.output[0] : typeof data?.output === "string" ? data.output : undefined;
      const statusUrl = typeof data?.urls?.get === "string" ? data.urls.get : undefined;

      const record: InternalCinemaJobRecord = {
        jobId,
        status: outputUrl ? "completed" : "queued",
        progress: outputUrl ? 100 : 20,
        mode: "live_media",
        provider: "replicate",
        isFallbackPreview: false,
        prompt,
        enrichedPrompt,
        rig,
        mediaType: "image/png",
        mediaUrl: outputUrl,
        previewDataUrl: outputUrl || svgDataUrl,
        svgMarkup,
        message: outputUrl ? "Rendered keyframe via Replicate." : "Queued prediction on Replicate.",
        remoteStatusUrl: statusUrl,
        remoteAuthHeader: `Bearer ${resolved.key}`,
        createdAt: now,
        updatedAt: now,
      };
      saveCinemaJob(record);
      return toPublicJob(record);
    }

    // NVIDIA NIM GenAI fallback
    const res = await fetchFn("https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resolved.key}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        prompt: enrichedPrompt,
        width: 1024,
        height: 576,
        steps: 4,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`NVIDIA GenAI HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data: any = await res.json();
    const b64 = data?.artifacts?.[0]?.base64 || data?.image || "";
    if (!b64) {
      throw new Error("NVIDIA GenAI returned no image artifact");
    }
    const dataUrl = b64.startsWith("data:") ? b64 : `data:image/jpeg;base64,${b64}`;

    const record: InternalCinemaJobRecord = {
      jobId,
      status: "completed",
      progress: 100,
      mode: "live_media",
      provider: "nvidia",
      isFallbackPreview: false,
      prompt,
      enrichedPrompt,
      rig,
      mediaType: "image/jpeg",
      mediaUrl: dataUrl,
      previewDataUrl: dataUrl,
      svgMarkup,
      message: "Rendered keyframe via NVIDIA NIM GenAI.",
      createdAt: now,
      updatedAt: now,
    };
    saveCinemaJob(record);
    return toPublicJob(record);
  } catch (err: any) {
    const providerError = err?.message || "Media provider request failed";
    const fallbackRecord: InternalCinemaJobRecord = {
      jobId,
      status: "completed",
      progress: 100,
      mode: "storyboard_svg",
      provider: "storyboard_svg",
      isFallbackPreview: true,
      prompt,
      enrichedPrompt,
      rig,
      mediaType: "image/svg+xml",
      previewDataUrl: svgDataUrl,
      svgMarkup,
      message: `Upstream provider (${resolved.provider}) failed; showing procedural storyboard_svg keyframe preview.`,
      providerError,
      createdAt: now,
      updatedAt: now,
    };
    saveCinemaJob(fallbackRecord);
    return toPublicJob(fallbackRecord);
  } finally {
    clearTimeout(timer);
  }
}

export async function getCinemaJobStatus(
  jobId: string,
  fetchFn: typeof fetch = fetch
): Promise<CinemaGenerationJob | null> {
  const cleanId = String(jobId || "").trim();
  if (!cleanId) return null;

  const existing = cinemaJobStore.get(cleanId);
  if (!existing) return null;

  if (existing.status === "completed" || existing.status === "failed" || !existing.remoteStatusUrl) {
    return toPublicJob(existing);
  }

  try {
    const headers: Record<string, string> = {};
    if (existing.remoteAuthHeader) {
      headers.Authorization = existing.remoteAuthHeader;
    }
    const res = await fetchFn(existing.remoteStatusUrl, { headers });
    if (res.ok) {
      const data: any = await res.json();
      const rawStatus = String(data?.status || "").toLowerCase();
      const outputUrl =
        data?.images?.[0]?.url ||
        data?.video?.url ||
        (Array.isArray(data?.output) ? data.output[0] : typeof data?.output === "string" ? data.output : undefined);

      if (rawStatus === "succeeded" || rawStatus === "completed" || outputUrl) {
        existing.status = "completed";
        existing.progress = 100;
        if (outputUrl) {
          existing.mediaUrl = outputUrl;
          existing.previewDataUrl = outputUrl;
        }
        existing.message = `Completed remote job via ${existing.provider}.`;
      } else if (rawStatus === "failed" || rawStatus === "canceled") {
        existing.status = "failed";
        existing.progress = 100;
        existing.providerError = String(data?.error || "Remote job failed");
        existing.message = existing.providerError;
      } else {
        existing.status = "processing";
        existing.progress = 55;
      }
      existing.updatedAt = new Date().toISOString();
    }
  } catch {
    // Keep last known state on transient poll error
  }

  return toPublicJob(existing);
}
