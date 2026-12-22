// components/LotBrowserAgent.tsx
"use client";

import React, { useState } from "react";
import { Globe, Lock, X, Play, RotateCw, ExternalLink, Sparkles, CheckCircle2, ArrowLeft, ArrowRight, ShieldCheck, AlertTriangle } from "lucide-react";
import { getAuthHeaders } from "@/lib/authClient";

interface BrowserStep {
  step: number;
  url: string;
  action: string;
  screenshot?: string | null;
}

interface LotBrowserAgentProps {
  backendUrl?: string;
  initialTask?: string;
  onFinalResult?: (answer: string) => void;
  onClose?: () => void;
}

export function LotBrowserAgent({
  backendUrl = process.env.NEXT_PUBLIC_BROWSER_AGENT_URL || "http://localhost:8000",
  initialTask = "",
  onFinalResult,
  onClose,
}: LotBrowserAgentProps) {
  const [taskInput, setTaskInput] = useState(initialTask);
  const [steps, setSteps] = useState<BrowserStep[]>([]);
  const [currentScreenshot, setCurrentScreenshot] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string>("about:blank");
  const [urlInput, setUrlInput] = useState<string>("about:blank");
  const [history, setHistory] = useState<string[]>(["about:blank"]);
  const [historyIndex, setHistoryIndex] = useState<number>(0);
  const [isRunning, setIsRunning] = useState(false);
  const [finalResult, setFinalResult] = useState<string | null>(null);
  const [extractedContent, setExtractedContent] = useState<string | null>(null);
  const [pendingHitl, setPendingHitl] = useState<{
    id: string;
    title: string;
    merchant?: string;
    amount_usd?: number;
    amount_inr?: number;
    details?: string;
    status?: string;
  } | null>(null);
  const [hitlBusy, setHitlBusy] = useState(false);

  const navigateToUrl = (newUrl: string) => {
    let target = newUrl.trim();
    if (!target) return;
    if (!target.startsWith("http://") && !target.startsWith("https://") && target !== "about:blank") {
      target = `https://${target}`;
    }
    setCurrentUrl(target);
    setUrlInput(target);
    setHistory((prev) => [...prev.slice(0, historyIndex + 1), target]);
    setHistoryIndex((prev) => prev + 1);
    const nextTask = `Navigate to ${target} and inspect the page content.`;
    setTaskInput(nextTask);
    if (target !== "about:blank") {
      void startBrowserTask(undefined, nextTask);
    }
  };

  const handleBack = () => {
    if (historyIndex > 0) {
      const prevUrl = history[historyIndex - 1];
      setHistoryIndex((prev) => prev - 1);
      setCurrentUrl(prevUrl);
      setUrlInput(prevUrl);
    }
  };

  const handleForward = () => {
    if (historyIndex < history.length - 1) {
      const nextUrl = history[historyIndex + 1];
      setHistoryIndex((prev) => prev + 1);
      setCurrentUrl(nextUrl);
      setUrlInput(nextUrl);
    }
  };

  const handleReload = () => {
    if (currentUrl && currentUrl !== "about:blank") {
      const nextTask = `Refresh and inspect ${currentUrl}`;
      setTaskInput(nextTask);
      void startBrowserTask(undefined, nextTask);
    }
  };

  const handleHitlDecision = async (decision: "authorize" | "reject") => {
    if (!pendingHitl?.id || hitlBusy) return;
    setHitlBusy(true);
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch("/api/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({
          action: decision,
          cardId: pendingHitl.id,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setFinalResult(data.result?.step_description || `Action ${decision}d cleanly.`);
        setPendingHitl(null);
      } else {
        setFinalResult(`⚠️ ${data?.error || `Failed to ${decision} browser action.`}`);
      }
    } catch (err: any) {
      setFinalResult(`⚠️ ${err?.message || "Failed to send browser authorization."}`);
    } finally {
      setHitlBusy(false);
    }
  };

  const startBrowserTask = async (e?: React.FormEvent, overrideTask?: string) => {
    if (e) e.preventDefault();
    const activeTask = (overrideTask ?? taskInput).trim();
    if (!activeTask || isRunning) return;

    setIsRunning(true);
    setSteps([]);
    setFinalResult(null);
    setExtractedContent(null);
    setPendingHitl(null);

    const isHttps = typeof window !== "undefined" && window.location.protocol === "https:";
    const endpointsToTry = isHttps
      ? ["/api/browser"]
      : [`${backendUrl}/api/browser-agent`, "/api/browser"];

    let success = false;
    let lastError = "";
    const authHeaders = await getAuthHeaders();

    for (const endpoint of endpointsToTry) {
      if (success) break;
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders },
          body: JSON.stringify({ task: activeTask }),
        });

        if (!res.ok) {
          const errBody = await res.json().catch(() => null);
          lastError = errBody?.error || `HTTP ${res.status} from ${endpoint}`;
          continue;
        }

        // 1. Handle Server-Sent Events stream from agent_server.py
        if (res.headers.get("content-type")?.includes("text/event-stream") && res.body) {
          success = true;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const events = buffer.split("\n\n");
            buffer = events.pop() || "";

            for (const evt of events) {
              if (!evt.startsWith("data: ")) continue;
              let data: any;
              try {
                data = JSON.parse(evt.replace(/^data:\s*/, ""));
              } catch {
                continue;
              }

              if (data.type === "step") {
                const targetUrl = data.url || "https://...";
                setCurrentUrl(targetUrl);
                setUrlInput(targetUrl);
                if (data.screenshot) {
                  setCurrentScreenshot(`data:image/jpeg;base64,${data.screenshot}`);
                }
                setSteps((prev) => [
                  ...prev,
                  {
                    step: data.step,
                    url: data.url,
                    action: data.action,
                    screenshot: data.screenshot,
                  },
                ]);
              } else if (data.type === "done") {
                setFinalResult(data.result);
                onFinalResult?.(data.result);
              } else if (data.type === "error") {
                setFinalResult(`⚠️ Browser Agent Error: ${data.message}`);
              }
            }
          }
          break;
        }

        // 2. Handle JSON response from internal /api/browser route
        const jsonData = await res.json().catch(() => null);
        if (jsonData?.session) {
          success = true;
          const sess = jsonData.session;
          const targetUrl = sess.currentUrl || currentUrl || "about:blank";
          setCurrentUrl(targetUrl);
          setUrlInput(targetUrl);
          const mappedSteps: BrowserStep[] = (sess.steps || []).map((s: any) => ({
            step: s.step,
            url: sess.currentUrl,
            action: `${s.action}: ${s.thought || s.detail}`,
            screenshot: s.screenshotUrl || null,
          }));
          setSteps(mappedSteps);
          if (sess.checkoutCard) {
            setPendingHitl(sess.checkoutCard);
          }
          if (sess.extractedMarkdown) {
            setExtractedContent(String(sess.extractedMarkdown));
          }
          const extractedSnippet = sess.extractedMarkdown
            ? `Extracted from ${targetUrl}:\n\n${String(sess.extractedMarkdown).slice(0, 1200)}`
            : "";
          const resultText =
            sess.summary ||
            (sess.planSummary && extractedSnippet
              ? `${sess.planSummary}\n\n${extractedSnippet}`
              : sess.planSummary || extractedSnippet) ||
            sess.message ||
            jsonData.warning ||
            `Task executed: ${sess.task}. Inspection complete at ${targetUrl}.`;
          setFinalResult(resultText);
          onFinalResult?.(resultText);
          break;
        }
      } catch (err: any) {
        lastError = err?.message || "Connection error";
      }
    }

    if (!success) {
      setFinalResult(
        lastError
          ? `⚠️ Browser Agent unavailable: ${lastError}`
          : "⚠️ Unable to reach LOT Browser Agent (sign in or verify network connectivity)."
      );
    }

    setIsRunning(false);
  };

  return (
    <div className="w-full max-w-4xl mx-auto rounded-2xl border border-neutral-800 bg-neutral-950 overflow-hidden text-neutral-100 my-4 animate-in fade-in duration-200">
      {/* Top Browser Address Bar & Navigation Controls */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-black border-b border-neutral-800">
        <div className="flex items-center gap-2">
          {/* Monochrome Window Dots */}
          <div className="flex items-center gap-1.5 mr-1">
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-700" />
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-600" />
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-500" />
          </div>

          {/* Back, Forward, Reload Navigation Buttons */}
          <button
            type="button"
            onClick={handleBack}
            disabled={historyIndex <= 0 || isRunning}
            className="p-1 rounded text-neutral-400 hover:text-white disabled:opacity-30 transition"
            title="Back"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleForward}
            disabled={historyIndex >= history.length - 1 || isRunning}
            className="p-1 rounded text-neutral-400 hover:text-white disabled:opacity-30 transition"
            title="Forward"
          >
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleReload}
            disabled={isRunning}
            className={`p-1 rounded text-neutral-400 hover:text-white disabled:opacity-30 transition ${
              isRunning ? "animate-spin text-emerald-400" : ""
            }`}
            title="Reload page"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Interactive Address Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigateToUrl(urlInput);
          }}
          className="flex-1 max-w-xl mx-2 flex items-center gap-2 rounded-lg bg-neutral-900 px-3 py-1 font-mono text-[11px] text-neutral-200 border border-neutral-800 focus-within:border-neutral-600"
        >
          <Lock className="w-3 h-3 text-emerald-400 shrink-0" />
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Enter URL to browse (e.g. https://github.com)..."
            className="w-full bg-transparent outline-none text-white text-[11px] font-mono placeholder-neutral-500 truncate"
          />
        </form>

        <div className="flex items-center gap-2">
          {isRunning && (
            <span className="text-xs text-emerald-400 font-medium flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              Browsing Live...
            </span>
          )}

          {currentUrl && currentUrl !== "about:blank" && (
            <a
              href={currentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="p-1 rounded text-neutral-400 hover:text-white transition"
              title="Open current URL in new tab"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded text-neutral-400 hover:text-white transition"
              title="Close Browser View"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Task Prompt Bar */}
      <form
        onSubmit={startBrowserTask}
        className="flex gap-2 p-3 border-b border-neutral-800 bg-neutral-900/40"
      >
        <input
          type="text"
          value={taskInput}
          onChange={(e) => setTaskInput(e.target.value)}
          placeholder="Tell LOT Browser Agent what to do (e.g. Find sleeper buses on redBus from Chennai to Bhimavaram)..."
          className="flex-1 rounded-xl bg-black border border-neutral-800 px-3.5 py-2 text-xs text-white placeholder-neutral-500 outline-none focus:border-neutral-600"
        />
        <button
          type="submit"
          disabled={isRunning || !taskInput.trim()}
          className="rounded-xl bg-white px-4 py-2 text-xs font-semibold text-black hover:bg-neutral-200 disabled:opacity-40 transition flex items-center gap-1.5"
        >
          <Globe className="w-3.5 h-3.5 text-zinc-900" />
          <span>{isRunning ? "Running..." : "Launch Browser"}</span>
        </button>
      </form>

      {/* Live Browser Screen + Step Log */}
      <div className="grid grid-cols-1 md:grid-cols-3">
        <div className="md:col-span-2 bg-black h-80 flex items-center justify-center border-b md:border-b-0 md:border-r border-neutral-800 overflow-hidden relative">
          {currentScreenshot ? (
            <img
              src={currentScreenshot}
              alt="Live Browser Stream"
              className="w-full h-full object-contain"
            />
          ) : extractedContent ? (
            <div className="w-full h-full overflow-y-auto p-4 text-left font-mono text-xs text-zinc-300 leading-relaxed whitespace-pre-wrap lot-no-scrollbar">
              <div className="mb-2 pb-1.5 border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-400">
                Extracted Live DOM Preview · {currentUrl}
              </div>
              {extractedContent}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center p-6 text-center text-neutral-500">
              <Globe className="w-10 h-10 text-neutral-700 mb-2" />
              <p className="text-xs">
                {isRunning
                  ? "Opening Playwright Chromium CDP session..."
                  : "Live browser viewport & screenshots will render here"}
              </p>
              <span className="text-[10px] text-neutral-600 font-mono mt-1">
                Zero Broken URLs · Real Chromium Control · Vision Guided
              </span>
            </div>
          )}
        </div>

        {/* Autonomous Action Log */}
        <div className="p-3 h-80 overflow-y-auto space-y-2 bg-neutral-950 font-mono text-[11px] custom-scrollbar">
          <p className="text-[10px] uppercase tracking-wider text-neutral-500 font-sans font-semibold">
            DOM Actions ({steps.length})
          </p>
          {steps.map((s) => (
            <div
              key={s.step}
              className="rounded-lg bg-neutral-900/80 p-2 border border-neutral-800/80 space-y-0.5"
            >
              <div className="text-zinc-200 font-semibold text-[10px]">
                Step {s.step}
              </div>
              <div className="text-neutral-300 break-words leading-relaxed">
                {s.action}
              </div>
            </div>
          ))}

          {pendingHitl && (
            <div className="rounded-lg bg-amber-950/40 border border-amber-800/80 p-2.5 text-amber-100 font-sans text-xs space-y-2">
              <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Approval Required: {pendingHitl.title}</span>
              </div>
              {pendingHitl.details && (
                <p className="text-[11px] text-amber-200/90 leading-relaxed">{pendingHitl.details}</p>
              )}
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={hitlBusy}
                  onClick={() => handleHitlDecision("authorize")}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-50"
                >
                  <ShieldCheck className="w-3 h-3" />
                  <span>{hitlBusy ? "Processing..." : "Authorize"}</span>
                </button>
                <button
                  type="button"
                  disabled={hitlBusy}
                  onClick={() => handleHitlDecision("reject")}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-200 disabled:opacity-50"
                >
                  <span>Reject</span>
                </button>
              </div>
            </div>
          )}

          {finalResult && (
            <div className="rounded-lg bg-emerald-950/40 border border-emerald-800/80 p-2.5 text-emerald-200 font-sans text-xs">
              <div className="flex items-center gap-1 font-semibold text-emerald-300 mb-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Final Result</span>
              </div>
              <p className="text-[11px] leading-relaxed">{finalResult}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default LotBrowserAgent;
