"use client";

import React, { useEffect, useState } from "react";
import {
  X,
  Film,
  Camera,
  Aperture,
  Clapperboard,
  Sparkles,
  Download,
  Send,
  RefreshCw,
  KeyRound,
  AlertCircle,
  Loader2,
  Play,
} from "lucide-react";
import { getAuthHeaders } from "@/lib/authClient";

export interface CinemaStudioModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSendStoryboardToChat?: (prompt: string) => void;
}

interface StoryboardShotCard {
  shotNumber: number;
  title: string;
  durationSec: number;
  cameraBody: string;
  lens: string;
  focalLength: string;
  aperture: string;
  motionPreset: string;
  lighting: string;
  continuityLock: string;
  visualPrompt: string;
  audioCue: string;
  svgPreview: string;
  svgDataUrl: string;
  renderedMediaUrl?: string;
  renderedProvider?: string;
  isFallbackPreview?: boolean;
}

interface StoryboardPlanResult {
  prompt: string;
  shotsCount: number;
  continuityLock: string;
  plannerMode: "nvidia_nim" | "deterministic_fallback";
  modelUsed: string;
  shots: StoryboardShotCard[];
}

interface CinemaJobResult {
  jobId: string;
  status: "queued" | "processing" | "completed" | "failed";
  progress: number;
  mode: "live_media" | "storyboard_svg";
  provider: string;
  isFallbackPreview: boolean;
  mediaType: string;
  mediaUrl?: string;
  previewDataUrl: string;
  svgMarkup: string;
  message: string;
  providerError?: string;
}

const CAMERA_BODIES = ["70mm Film", "Full-Frame Cine", "S35 Digital", "16mm Film"] as const;
const LENS_PRESETS = ["Anamorphic", "Extreme Macro", "70s Cinema Prime", "Compact Tilt"] as const;
const FOCAL_LENGTHS = ["14mm", "24mm", "35mm", "50mm", "85mm"] as const;
const APERTURES = ["f/1.4", "f/2.0", "f/2.8", "f/4.0", "f/5.6", "f/8.0", "f/11"] as const;
const MOTION_PRESETS = ["Crash Zoom", "Tracking Shot", "FPV Drone Sweep", "Crane", "Snorricam"] as const;
const ASPECT_RATIOS = ["2.39:1", "16:9", "9:16", "4:3", "1:1"] as const;
const PROVIDERS = [
  { id: "auto", label: "Auto (BYOK / SVG Preview)" },
  { id: "storyboard_svg", label: "Storyboard SVG Preview (Zero-Key)" },
  { id: "huggingface", label: "Hugging Face Inference" },
  { id: "fal", label: "Fal.ai" },
  { id: "replicate", label: "Replicate" },
  { id: "nvidia", label: "NVIDIA NIM GenAI" },
] as const;

export const CinemaStudioModal: React.FC<CinemaStudioModalProps> = ({
  isOpen,
  onClose,
  onSendStoryboardToChat,
}) => {
  const [prompt, setPrompt] = useState("");
  const [referenceNotes, setReferenceNotes] = useState("");
  const [cameraBody, setCameraBody] = useState<string>("Full-Frame Cine");
  const [lens, setLens] = useState<string>("Anamorphic");
  const [focalLength, setFocalLength] = useState<string>("35mm");
  const [aperture, setAperture] = useState<string>("f/2.0");
  const [motionPreset, setMotionPreset] = useState<string>("Tracking Shot");
  const [aspectRatio, setAspectRatio] = useState<string>("2.39:1");
  const [shotsCount, setShotsCount] = useState<number>(4);

  const [showByok, setShowByok] = useState(false);
  const [provider, setProvider] = useState<string>("auto");
  const [apiKey, setApiKey] = useState<string>("");

  const [isPlanning, setIsPlanning] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [renderingShotNum, setRenderingShotNum] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [plan, setPlan] = useState<StoryboardPlanResult | null>(null);
  const [activeJob, setActiveJob] = useState<CinemaJobResult | null>(null);

  useEffect(() => {
    if (!isOpen || typeof window === "undefined") return;
    try {
      const savedProvider = localStorage.getItem("lot_cinema_provider");
      const savedKey = localStorage.getItem("lot_cinema_api_key");
      if (savedProvider) setProvider(savedProvider);
      if (savedKey) setApiKey(savedKey);
    } catch {
      // Ignore storage access errors
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const persistByok = (nextProvider: string, nextKey: string) => {
    if (typeof window === "undefined") return;
    try {
      localStorage.setItem("lot_cinema_provider", nextProvider);
      if (nextKey.trim()) {
        localStorage.setItem("lot_cinema_api_key", nextKey.trim());
      } else {
        localStorage.removeItem("lot_cinema_api_key");
      }
    } catch {
      // Ignore storage quota errors
    }
  };

  const handlePlanStoryboard = async () => {
    if (!prompt.trim()) {
      setErrorMsg("Enter a scene or sequence prompt first.");
      return;
    }
    setErrorMsg(null);
    setIsPlanning(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/cinema", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          action: "plan",
          prompt: prompt.trim(),
          cameraBody,
          lens,
          focalLength,
          aperture,
          motionPreset,
          aspectRatio,
          shotsCount,
          referenceNotes: referenceNotes.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data?.error || `Storyboard planning failed (${res.status}).`);
        return;
      }
      if (data?.plan) {
        setPlan(data.plan);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to plan storyboard.");
    } finally {
      setIsPlanning(false);
    }
  };

  const handleGenerateFrame = async (overridePrompt?: string, shotIndex?: number) => {
    const targetPrompt = (overridePrompt ?? prompt).trim();
    if (!targetPrompt) {
      setErrorMsg("Enter a scene prompt before rendering.");
      return;
    }
    setErrorMsg(null);
    if (typeof shotIndex === "number") {
      setRenderingShotNum(shotIndex);
    } else {
      setIsGenerating(true);
    }

    try {
      persistByok(provider, apiKey);
      const headers = await getAuthHeaders();
      const targetShot = typeof shotIndex === "number" ? plan?.shots.find((s) => s.shotNumber === shotIndex) : undefined;
      const res = await fetch("/api/cinema", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          action: "generate",
          prompt: targetPrompt,
          cameraBody: targetShot?.cameraBody || cameraBody,
          lens: targetShot?.lens || lens,
          focalLength: targetShot?.focalLength || focalLength,
          aperture: targetShot?.aperture || aperture,
          motionPreset: targetShot?.motionPreset || motionPreset,
          aspectRatio,
          referenceNotes: referenceNotes.trim() || undefined,
          provider,
          apiKey: apiKey.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data?.error || `Render failed (${res.status}).`);
        return;
      }
      const job = data?.job as CinemaJobResult | undefined;
      if (job) {
        setActiveJob(job);
        if (typeof shotIndex === "number" && plan) {
          setPlan({
            ...plan,
            shots: plan.shots.map((s) =>
              s.shotNumber === shotIndex
                ? {
                    ...s,
                    renderedMediaUrl: job.mediaUrl || job.previewDataUrl,
                    renderedProvider: job.provider,
                    isFallbackPreview: job.isFallbackPreview,
                  }
                : s
            ),
          });
        }
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Cinema generation failed.");
    } finally {
      setIsGenerating(false);
      setRenderingShotNum(null);
    }
  };

  const handlePollStatus = async () => {
    if (!activeJob?.jobId) return;
    setErrorMsg(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/cinema", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          action: "status",
          jobId: activeJob.jobId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data?.error || `Status check failed (${res.status}).`);
        return;
      }
      setActiveJob(data as CinemaJobResult);
    } catch (err: any) {
      setErrorMsg(err?.message || "Status polling failed.");
    }
  };

  const handleDownloadSvg = (svgMarkup: string, filename: string) => {
    const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSendToChat = () => {
    if (!onSendStoryboardToChat) return;
    if (plan) {
      const shotLines = plan.shots
        .map(
          (s) =>
            `### Shot ${s.shotNumber}: ${s.title} (${s.durationSec}s)\n` +
            `- **Rig**: ${s.cameraBody} | ${s.lens} | ${s.focalLength} ${s.aperture} | ${s.motionPreset}\n` +
            `- **Lighting**: ${s.lighting}\n` +
            `- **Visual Prompt**: ${s.visualPrompt}\n` +
            `- **Audio Cue**: ${s.audioCue}`
        )
        .join("\n\n");
      const formatted =
        `[Open-Higgsfield Cinema Storyboard — ${aspectRatio} | ${cameraBody} | ${lens}]\n` +
        `**Concept**: ${plan.prompt}\n` +
        `**Continuity Lock**: ${plan.continuityLock}\n\n` +
        shotLines;
      onSendStoryboardToChat(formatted);
      onClose();
      return;
    }

    if (prompt.trim()) {
      const formatted =
        `[Open-Higgsfield Cinema Shot Spec]\n` +
        `Prompt: ${prompt.trim()}\n` +
        `Camera Rig: ${cameraBody}, ${lens}, ${focalLength}, ${aperture}, Motion: ${motionPreset}, Aspect: ${aspectRatio}` +
        (referenceNotes.trim() ? `\nContinuity Notes: ${referenceNotes.trim()}` : "");
      onSendStoryboardToChat(formatted);
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-2xl border border-zinc-800 bg-[#0d0d10] text-zinc-100 overflow-hidden shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-800/80">
          <div className="flex items-center gap-2.5">
            <Clapperboard className="w-4 h-4 text-zinc-200" />
            <h2 className="text-sm font-semibold tracking-tight text-white">
              Open-Higgsfield Cinema Studio
            </h2>
            <span className="text-[11px] font-mono text-zinc-500">
              Virtual Camera Rig &amp; Multi-Shot Storyboard
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowByok((prev) => !prev)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-mono transition-colors ${
                showByok
                  ? "border-zinc-500 bg-zinc-900 text-white"
                  : "border-zinc-800 bg-[#121215] text-zinc-400 hover:text-white hover:border-zinc-700"
              }`}
            >
              <KeyRound className="w-3 h-3" />
              <span>Render Engine (BYOK)</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800/70 transition-colors"
              title="Close Cinema Studio"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 custom-scrollbar">
          {/* Optional BYOK Bar */}
          {showByok && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl border border-zinc-800 bg-[#121215]">
              <div className="space-y-1">
                <label className="text-[11px] font-mono uppercase tracking-wider text-zinc-400">
                  Synthesis Provider
                </label>
                <select
                  value={provider}
                  onChange={(e) => {
                    setProvider(e.target.value);
                    persistByok(e.target.value, apiKey);
                  }}
                  className="w-full rounded-lg border border-zinc-800 bg-[#0d0d10] px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                >
                  {PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-mono uppercase tracking-wider text-zinc-400">
                  BYOK API Key (optional — stored locally)
                </label>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    persistByok(provider, e.target.value);
                  }}
                  placeholder="hf_... / fal key / r8_... / nvapi-..."
                  className="w-full rounded-lg border border-zinc-800 bg-[#0d0d10] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
                />
              </div>
            </div>
          )}

          {/* Prompt & Continuity Notes */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <div className="lg:col-span-2 space-y-1.5">
              <label className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
                Scene / Narrative Prompt
              </label>
              <textarea
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="e.g., A lone courier steps out onto a rain-slicked brutalist overpass at dusk, neon sodium reflections flickering across wet concrete..."
                className="w-full rounded-xl border border-zinc-800 bg-[#121215] px-3.5 py-2.5 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500 resize-none"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
                Reference Continuity Lock
              </label>
              <textarea
                rows={3}
                value={referenceNotes}
                onChange={(e) => setReferenceNotes(e.target.value)}
                placeholder="Character wardrobe, face consistency, color temperature, key light direction..."
                className="w-full rounded-xl border border-zinc-800 bg-[#121215] px-3.5 py-2.5 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500 resize-none"
              />
            </div>
          </div>

          {/* Virtual Cinematography Rig Selectors */}
          <section className="space-y-2">
            <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-zinc-500">
              <Camera className="w-3.5 h-3.5" />
              <span>Virtual Cinematography Rig</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2.5">
              <div className="space-y-1">
                <label className="text-[10px] font-mono text-zinc-500">Camera Body</label>
                <select
                  value={cameraBody}
                  onChange={(e) => setCameraBody(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                >
                  {CAMERA_BODIES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-mono text-zinc-500">Optics / Lens</label>
                <select
                  value={lens}
                  onChange={(e) => setLens(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                >
                  {LENS_PRESETS.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-mono text-zinc-500">Focal Length</label>
                <select
                  value={focalLength}
                  onChange={(e) => setFocalLength(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                >
                  {FOCAL_LENGTHS.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-mono text-zinc-500 flex items-center gap-1">
                  <Aperture className="w-3 h-3" /> Aperture
                </label>
                <select
                  value={aperture}
                  onChange={(e) => setAperture(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                >
                  {APERTURES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-mono text-zinc-500">Motion Preset</label>
                <select
                  value={motionPreset}
                  onChange={(e) => setMotionPreset(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                >
                  {MOTION_PRESETS.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-mono text-zinc-500">Aspect Ratio</label>
                <select
                  value={aspectRatio}
                  onChange={(e) => setAspectRatio(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                >
                  {ASPECT_RATIOS.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-mono text-zinc-500">Scenes (1–6)</label>
                <select
                  value={shotsCount}
                  onChange={(e) => setShotsCount(Number(e.target.value))}
                  className="w-full rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                >
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? "Scene" : "Scenes"}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={isPlanning}
              onClick={handlePlanStoryboard}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-100 text-zinc-950 hover:bg-white text-xs font-semibold transition-colors disabled:opacity-50"
            >
              {isPlanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>{isPlanning ? "Planning Storyboard..." : `Plan ${shotsCount}-Shot Storyboard`}</span>
            </button>

            <button
              type="button"
              disabled={isGenerating}
              onClick={() => handleGenerateFrame()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-zinc-700 bg-[#121215] hover:border-zinc-500 text-xs font-medium text-zinc-100 transition-colors disabled:opacity-50"
            >
              {isGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Film className="w-3.5 h-3.5" />}
              <span>{isGenerating ? "Rendering Keyframe..." : "Render Keyframe"}</span>
            </button>

            {onSendStoryboardToChat && (plan || prompt.trim()) && (
              <button
                type="button"
                onClick={handleSendToChat}
                className="ml-auto inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-white transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send to Chat</span>
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900/90 px-3.5 py-2.5 text-xs text-zinc-200">
              <AlertCircle className="w-4 h-4 text-zinc-400 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Active Single Keyframe Render Result */}
          {activeJob && (
            <section className="rounded-xl border border-zinc-800 bg-[#121215] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-white">Keyframe Output</span>
                  <span className="px-2 py-0.5 rounded-md border border-zinc-700 bg-[#0d0d10] text-[10px] font-mono text-zinc-300">
                    {activeJob.mode === "storyboard_svg" ? "storyboard_svg preview" : activeJob.provider}
                  </span>
                  <span className="text-[11px] font-mono text-zinc-500">{activeJob.status}</span>
                </div>
                <div className="flex items-center gap-2">
                  {(activeJob.status === "queued" || activeJob.status === "processing") && (
                    <button
                      type="button"
                      onClick={handlePollStatus}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-700 text-[11px] text-zinc-200 hover:bg-zinc-800"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Poll Status</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDownloadSvg(activeJob.svgMarkup, `${activeJob.jobId}.svg`)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-700 text-[11px] text-zinc-200 hover:bg-zinc-800"
                  >
                    <Download className="w-3 h-3" />
                    <span>Export SVG</span>
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-lg border border-zinc-800 bg-[#09090b]">
                {activeJob.mediaType === "video/mp4" && activeJob.mediaUrl ? (
                  <video src={activeJob.mediaUrl} controls className="w-full max-h-72 object-contain mx-auto" />
                ) : (
                  <img
                    src={activeJob.mediaUrl || activeJob.previewDataUrl}
                    alt="Cinema Keyframe"
                    className="w-full max-h-72 object-contain mx-auto"
                  />
                )}
              </div>
              <p className="text-[11px] font-mono text-zinc-400">
                {activeJob.message}
                {activeJob.providerError ? ` (${activeJob.providerError})` : ""}
              </p>
            </section>
          )}

          {/* Storyboard Cards */}
          {plan && (
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-white">
                    Multi-Shot Storyboard ({plan.shots.length} Scenes)
                  </h3>
                  <p className="text-[11px] font-mono text-zinc-500">
                    Lock: {plan.continuityLock}
                  </p>
                </div>
                <span className="px-2 py-0.5 rounded-md border border-zinc-800 bg-[#121215] text-[10px] font-mono text-zinc-400">
                  {plan.plannerMode === "nvidia_nim" ? `NIM · ${plan.modelUsed}` : "Deterministic Cinema Planner"}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {plan.shots.map((shot) => (
                  <div
                    key={shot.shotNumber}
                    className="rounded-xl border border-zinc-800 bg-[#121215] overflow-hidden flex flex-col"
                  >
                    <div className="relative bg-[#09090b] border-b border-zinc-800/80">
                      <img
                        src={shot.renderedMediaUrl || shot.svgDataUrl}
                        alt={`Shot ${shot.shotNumber}: ${shot.title}`}
                        className="w-full h-44 object-cover"
                      />
                      <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/80 border border-zinc-700 text-[10px] font-mono text-zinc-200">
                        SHOT 0{shot.shotNumber} · {shot.durationSec}s
                      </span>
                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/80 border border-zinc-700 text-[10px] font-mono text-zinc-400">
                        {shot.renderedProvider ? shot.renderedProvider : "storyboard_svg"}
                      </span>
                    </div>

                    <div className="p-3.5 space-y-2 flex-1 flex flex-col justify-between">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-xs font-semibold text-white truncate">{shot.title}</h4>
                          <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                            {shot.focalLength} · {shot.aperture} · {shot.motionPreset}
                          </span>
                        </div>
                        <p className="text-[11px] text-zinc-300 leading-relaxed line-clamp-3">
                          {shot.visualPrompt}
                        </p>
                        <div className="text-[10px] font-mono text-zinc-500">
                          Lighting: {shot.lighting}
                        </div>
                        <div className="text-[10px] font-mono text-zinc-500">
                          Audio: {shot.audioCue}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800/70">
                        <button
                          type="button"
                          disabled={renderingShotNum === shot.shotNumber}
                          onClick={() => handleGenerateFrame(shot.visualPrompt, shot.shotNumber)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-700 hover:border-zinc-500 text-[11px] text-zinc-200 transition-colors disabled:opacity-50"
                        >
                          {renderingShotNum === shot.shotNumber ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Play className="w-3 h-3" />
                          )}
                          <span>Render Frame</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadSvg(shot.svgPreview, `shot-0${shot.shotNumber}.svg`)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-800 hover:border-zinc-600 text-[11px] text-zinc-400 hover:text-white transition-colors"
                        >
                          <Download className="w-3 h-3" />
                          <span>SVG</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};

export default CinemaStudioModal;
