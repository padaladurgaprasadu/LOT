// components/LotAgentIDE.tsx
"use client";

import React, { useState, useEffect, useMemo, useRef } from 'react';
import type { AgentFile, AgentStep } from '@/lib/lotSuperAgent';
import { buildFullstackPreviewHtml, runWorkspaceJsTests } from '@/lib/preview/fullstackBundler';
import { runPythonInBrowser } from '@/lib/sandbox/pyodideClient';
import {
  Play,
  Code2,
  GitCompare,
  Sparkles,
  X,
  AlertTriangle,
  Terminal,
  Trash2,
  Check,
  CheckCheck,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  CheckCircle2,
} from 'lucide-react';
import { GitHubWorkspaceBar } from './GitHubWorkspaceBar';

const DEFAULT_WEB_SANDBOX_HTML = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" />
<style>
  html, body { margin: 0; min-height: 100%; font-family: system-ui, sans-serif; background: #0B0E14; color: #F3F6FA; }
  .wrap { padding: 28px; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { font-size: 13px; color: #8490A3; margin: 0 0 20px; }
  .stats { display: flex; gap: 24px; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 16px; }
  .val { font-size: 24px; font-weight: 600; color: #F3F6FA; }
  .lbl { font-size: 11px; color: #8490A3; }
  button { margin-top: 20px; background: #F3F6FA; color: #0B0E14; border: none; padding: 8px 16px; border-radius: 6px; font-weight: 600; cursor: pointer; }
</style></head>
<body><div class="wrap">
  <h1>LOT Web Sandbox</h1>
  <p>Live sandboxed Web preview for generated HTML, CSS, JS, and React apps.</p>
  <div class="stats">
    <div><div class="val" id="clicks">0</div><div class="lbl">Interactions</div></div>
    <div><div class="val">0ms</div><div class="lbl">Cold Boot</div></div>
  </div>
  <button onclick="var el=document.getElementById('clicks');el.textContent=Number(el.textContent)+1;">Test Interaction</button>
</div></body></html>`;

const DEFAULT_ANDROID_SANDBOX_HTML = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" />
<style>
  html, body { margin: 0; min-height: 100%; font-family: system-ui, sans-serif; background: #0B0E14; color: #F3F6FA; }
  .phone { padding: 18px; }
  .bar { display: flex; justify-content: space-between; font-size: 11px; color: #8490A3; margin-bottom: 18px; }
  h2 { font-size: 18px; margin: 0 0 6px; }
  p { font-size: 12px; color: #8490A3; margin: 0 0 18px; line-height: 1.5; }
  .row { padding: 12px 0; border-top: 1px solid rgba(255,255,255,0.09); display: flex; justify-content: space-between; font-size: 13px; }
  .ok { color: #E4E4E7; font-family: monospace; }
  button { width: 100%; margin-top: 20px; padding: 10px; background: #F3F6FA; color: #0B0E14; border: none; border-radius: 8px; font-weight: 600; cursor: pointer; }
</style></head>
<body><div class="phone">
  <div class="bar"><span>9:41</span><span>Android Preview (360x640)</span></div>
  <h2>LOT Mobile Sandbox</h2>
  <p>Live mobile Android viewport inside sandboxed iframe.</p>
  <div class="row"><span>Runtime Status</span><span class="ok">READY</span></div>
  <div class="row"><span>Viewport Scale</span><span class="ok">360x640</span></div>
  <div class="row"><span>Tap Count</span><span class="ok" id="taps">0</span></div>
  <button onclick="var el=document.getElementById('taps');el.textContent=Number(el.textContent)+1;">Tap Mobile Action</button>
</div></body></html>`;

export interface VerificationReport {
  status: 'idle' | 'running' | 'passed' | 'failed';
  totalChecks: number;
  passedChecks: number;
  syntaxErrors: Array<{ file: string; line?: number; message: string }>;
  runtimeErrors: string[];
  timestamp: number;
}

export interface LotAgentIDEProps {
  files: Record<string, AgentFile>;
  diffs?: any[]; // FileDiffRecord[] or WorkspaceDiffRecord[]
  planSteps: AgentStep[];
  isStreaming: boolean;
  canRollback?: boolean;
  verificationReport?: VerificationReport | null;
  onUpdateFile?: (path: string, content: string) => void;
  onAcceptHunk?: (filePath: string, hunkId: string) => void;
  onRejectHunk?: (filePath: string, hunkId: string) => void;
  onAcceptAllDiffs?: () => void;
  onRejectAllDiffs?: () => void;
  onRollback?: (path?: string) => void;
  onRunVerification?: () => Promise<void> | void;
  onTriggerAutoHeal?: (errorPrompt: string) => void;
  onClose?: () => void;
}

export interface NormalizedDiffHunk {
  id: string;
  filePath: string;
  hunkIndex: number;
  removedLines: string[];
  addedLines: string[];
  status: 'pending' | 'accepted' | 'rejected';
}

export function LotAgentIDE({
  files,
  diffs = [],
  planSteps,
  isStreaming,
  canRollback = false,
  verificationReport = null,
  onUpdateFile,
  onAcceptHunk,
  onRejectHunk,
  onAcceptAllDiffs,
  onRejectAllDiffs,
  onRollback,
  onRunVerification,
  onTriggerAutoHeal,
  onClose,
}: LotAgentIDEProps) {
  const filePaths = Object.keys(files || {});
  const [activeFile, setActiveFile] = useState<string>(filePaths[0] || 'index.html');
  const [viewMode, setViewMode] = useState<'preview' | 'code' | 'diff'>('preview');
  const [previewTarget, setPreviewTarget] = useState<'web' | 'android'>('web');
  const [consoleLogs, setConsoleLogs] = useState<string[]>([]);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [autoHealEnabled, setAutoHealEnabled] = useState<boolean>(true);
  const [pyPlots, setPyPlots] = useState<string[]>([]);
  const [isRunningPy, setIsRunningPy] = useState<boolean>(false);
  const [jsTestSummary, setJsTestSummary] = useState<{ total: number; passed: number; failed: number } | null>(null);
  const autoHealCountRef = useRef<number>(0);

  // Local hunk accept/reject state tracker for instant UI response
  const [hunkStates, setHunkStates] = useState<Record<string, 'pending' | 'accepted' | 'rejected'>>({});

  useEffect(() => {
    if (filePaths.length > 0 && (!activeFile || !files[activeFile])) {
      setActiveFile(filePaths[0]);
    }
  }, [filePaths, activeFile, files]);

  // Reset runtime error & plots when files change
  useEffect(() => {
    setRuntimeError(null);
    setJsTestSummary(null);
  }, [files]);

  // Listen to sandbox console.log and runtime exceptions
  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      if (e.data?.type === 'LOT_RUNTIME_ERROR') {
        const errText = String(e.data.message || e.data.error || 'Unknown runtime error');
        setRuntimeError(errText);

        // Autonomous Self-Healing Loop
        if (autoHealEnabled && !isStreaming && autoHealCountRef.current < 2) {
          autoHealCountRef.current += 1;
          onTriggerAutoHeal?.(
            `[AUTONOMOUS SELF-HEAL]: The sandbox threw this runtime error:\n"${errText}"\nApply a surgical <lotDiff> patch to fix it immediately.`
          );
        }
      } else if (e.data?.type === 'LOT_CONSOLE_LOG' || e.data?.type === 'LOT_CONSOLE') {
        const msg = String(e.data.message || e.data.msg || '');
        if (msg) {
          setConsoleLogs((prev) => [...prev.slice(-40), msg]);
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [autoHealEnabled, isStreaming, onTriggerAutoHeal]);

  // Build full-stack multi-file (React/TSX + HTML + Mock API Router) 0ms Sandbox HTML
  const previewBundle = useMemo(() => {
    const hasFiles = Boolean(files && Object.keys(files).length > 0);
    if (!hasFiles) {
      return {
        html: previewTarget === 'android' ? DEFAULT_ANDROID_SANDBOX_HTML : DEFAULT_WEB_SANDBOX_HTML,
        mode: 'empty' as const,
        entryFile: undefined,
        apiRoutes: [] as string[],
      };
    }
    return buildFullstackPreviewHtml(files);
  }, [files, previewTarget]);

  const sandboxHtml = previewBundle.html;
  const hasPythonFile = filePaths.some((p) => p.toLowerCase().endsWith('.py'));
  const hasJsTestFile = filePaths.some((p) => /\.(?:test|spec)\.(?:js|ts)$/i.test(p));

  const handleRunPythonWorkspace = async () => {
    const targetPy =
      (activeFile && activeFile.toLowerCase().endsWith('.py') ? files[activeFile] : null) ||
      Object.values(files).find((f) => f.path.toLowerCase().endsWith('.py'));
    if (!targetPy) return;

    setIsRunningPy(true);
    setConsoleLogs((prev) => [...prev.slice(-30), `[Python WASM] Executing ${targetPy.path}...`]);
    const res = await runPythonInBrowser(targetPy.content);
    setIsRunningPy(false);

    if (res.success) {
      const lines = (res.stdout || '')
        .split(/\r?\n/)
        .filter(Boolean);
      if (res.result && res.result !== 'None') {
        lines.push(`Returned: ${res.result}`);
      }
      if (lines.length === 0) {
        lines.push(`Python finished in ${res.durationMs}ms (0 errors)`);
      }
      setConsoleLogs((prev) => [...prev.slice(-30), ...lines]);
      setPyPlots(res.plots || []);
    } else {
      const errMsg = res.error || 'Python execution failed';
      setRuntimeError(errMsg);
      setConsoleLogs((prev) => [...prev.slice(-30), `[Python Error] ${errMsg}`]);
    }
  };

  const handleRunAllVerification = async () => {
    if (hasJsTestFile) {
      const testRun = runWorkspaceJsTests(files);
      setJsTestSummary({ total: testRun.total, passed: testRun.passed, failed: testRun.failed });
      const summaryLines = testRun.results.map(
        (r) => `${r.passed ? 'PASS' : 'FAIL'} [${r.file}] ${r.name}${r.error ? `: ${r.error}` : ''}`
      );
      if (summaryLines.length > 0) {
        setConsoleLogs((prev) => [...prev.slice(-30), ...summaryLines]);
      }
      if (testRun.failed > 0) {
        const firstFail = testRun.results.find((r) => !r.passed);
        setRuntimeError(`Unit test failed (${testRun.failed}/${testRun.total}): ${firstFail?.name} — ${firstFail?.error}`);
      }
    }
    if (hasPythonFile) {
      await handleRunPythonWorkspace();
    }
    await onRunVerification?.();
  };

  // Normalize diffs into structured hunks for interactive review
  const normalizedHunks = useMemo<NormalizedDiffHunk[]>(() => {
    if (!diffs || !Array.isArray(diffs)) return [];
    const list: NormalizedDiffHunk[] = [];

    diffs.forEach((d: any, fileIdx: number) => {
      if (!d) return;
      const path = d.path || d.filePath || `file-${fileIdx}`;

      if (d.hunks && Array.isArray(d.hunks) && d.hunks.length > 0) {
        d.hunks.forEach((h: any, hIdx: number) => {
          const hunkId = h.id || `hunk-${path}-${hIdx}`;
          const removed = h.oldLines || (h.searchBlock ? h.searchBlock.split(/\r?\n/) : []);
          const added = h.newLines || (h.replaceBlock ? h.replaceBlock.split(/\r?\n/) : []);
          list.push({
            id: hunkId,
            filePath: h.filePath || path,
            hunkIndex: h.hunkIndex ?? hIdx,
            removedLines: Array.isArray(removed) ? removed : [],
            addedLines: Array.isArray(added) ? added : [],
            status: h.status || 'pending',
          });
        });
      } else if (d.searchBlock !== undefined || d.replaceBlock !== undefined) {
        const hunkId = d.id || `hunk-${path}-${fileIdx}`;
        const removed = d.oldLines || (d.searchBlock ? d.searchBlock.split(/\r?\n/) : []);
        const added = d.newLines || (d.replaceBlock ? d.replaceBlock.split(/\r?\n/) : []);
        list.push({
          id: hunkId,
          filePath: path,
          hunkIndex: d.hunkIndex ?? fileIdx,
          removedLines: Array.isArray(removed) ? removed : [],
          addedLines: Array.isArray(added) ? added : [],
          status: d.status || 'pending',
        });
      } else {
        const removed = Array.isArray(d.removedLines) ? d.removedLines : [];
        const added = Array.isArray(d.addedLines) ? d.addedLines : [];
        if (removed.length > 0 || added.length > 0) {
          list.push({
            id: `hunk-${path}-${fileIdx}`,
            filePath: path,
            hunkIndex: fileIdx,
            removedLines: removed,
            addedLines: added,
            status: 'pending',
          });
        }
      }
    });

    return list;
  }, [diffs]);

  // Hunk action handlers
  const handleAcceptHunk = (hunk: NormalizedDiffHunk) => {
    setHunkStates((prev) => ({ ...prev, [hunk.id]: 'accepted' }));
    onAcceptHunk?.(hunk.filePath, hunk.id);
  };

  const handleRejectHunk = (hunk: NormalizedDiffHunk) => {
    setHunkStates((prev) => ({ ...prev, [hunk.id]: 'rejected' }));
    onRejectHunk?.(hunk.filePath, hunk.id);
  };

  const handleAcceptAll = () => {
    const next: Record<string, 'accepted'> = {};
    normalizedHunks.forEach((h) => {
      next[h.id] = 'accepted';
    });
    setHunkStates(next);
    onAcceptAllDiffs?.();
  };

  const handleRejectAll = () => {
    const next: Record<string, 'rejected'> = {};
    normalizedHunks.forEach((h) => {
      next[h.id] = 'rejected';
    });
    setHunkStates(next);
    onRejectAllDiffs?.();
  };

  const currentFileObj = files[activeFile];

  return (
    <div className="w-full lg:w-[50%] xl:w-[52%] h-full pt-[60px] border-l border-neutral-800 bg-neutral-950 flex flex-col text-neutral-100 select-none overflow-hidden shrink-0">
      {/* Top Bar: Mode Switcher + Rollback + Verification + Self-Heal Toggle + Close */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-neutral-800 bg-black">
        <div className="flex items-center gap-1.5 bg-neutral-900/90 p-1 rounded-xl border border-neutral-800">
          <button
            type="button"
            onClick={() => setViewMode('code')}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition ${
              viewMode === 'code' ? 'bg-neutral-800 text-white border border-neutral-700' : 'text-neutral-400 hover:text-white border border-transparent'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Code ({filePaths.length})</span>
          </button>
          <span className="text-neutral-700 text-xs" aria-hidden="true">|</span>
          <button
            type="button"
            onClick={() => setViewMode('preview')}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition ${
              viewMode === 'preview' ? 'bg-white text-black font-semibold' : 'text-neutral-400 hover:text-white border border-transparent'
            }`}
          >
            <Play className="w-3 h-3 fill-current" />
            <span>Preview</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('diff')}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition ${
              viewMode === 'diff' ? 'bg-neutral-800 text-white border border-neutral-700' : 'text-neutral-400 hover:text-white border border-transparent'
            }`}
          >
            <GitCompare className="w-3.5 h-3.5" />
            <span>Diffs ({normalizedHunks.length})</span>
          </button>
        </div>

        {/* Verification Status Pill & Controls (Clean Flat Monochrome) */}
        <div className="flex flex-wrap items-center gap-2">
          {verificationReport?.status === 'running' || isRunningPy ? (
            <span
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-medium border border-white/15 bg-white/[0.04] text-zinc-200"
              title="Automated verification is checking syntax, tests, and runtime health"
            >
              <RotateCw className="w-3 h-3 animate-spin text-zinc-300" />
              <span>{isRunningPy ? 'Running Python...' : 'Verifying...'}</span>
            </span>
          ) : verificationReport?.status === 'passed' && (!jsTestSummary || jsTestSummary.failed === 0) ? (
            <span
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-medium border border-white/15 bg-white/[0.06] text-zinc-100"
              title={`Verification passed (${verificationReport.passedChecks}/${verificationReport.totalChecks} checks, 0 errors)`}
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-zinc-200" />
              <span>
                Verified{jsTestSummary ? ` (${jsTestSummary.passed}/${jsTestSummary.total} tests)` : ' (0 errors)'}
              </span>
            </span>
          ) : verificationReport?.status === 'failed' ? (
            <span
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-medium border border-white/25 bg-zinc-900 text-zinc-100"
              title={`Verification found ${verificationReport.syntaxErrors.length} syntax issues`}
            >
              <AlertTriangle className="w-3.5 h-3.5 text-zinc-200" />
              <span>Syntax Error ({verificationReport.syntaxErrors.length})</span>
            </span>
          ) : runtimeError ? (
            <span
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-medium border border-white/25 bg-zinc-900 text-zinc-100"
              title="Sandbox threw runtime error"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-zinc-200" />
              <span>Runtime Error</span>
            </span>
          ) : null}

          {/* Run Python Button when .py workspace files exist */}
          {hasPythonFile && (
            <button
              type="button"
              onClick={handleRunPythonWorkspace}
              disabled={isRunningPy}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-medium border border-white/15 bg-white/[0.05] text-zinc-200 hover:bg-white/[0.1] disabled:opacity-40 transition"
              title="Execute Python / Data Science pipeline in Pyodide WASM"
            >
              <Play className="w-3 h-3" />
              <span>Run Python</span>
            </button>
          )}

          {/* Run Verification & Tests Button */}
          {(onRunVerification || hasJsTestFile || hasPythonFile) && (
            <button
              type="button"
              onClick={() => handleRunAllVerification()}
              disabled={verificationReport?.status === 'running' || isRunningPy}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-medium border border-white/15 bg-white/[0.05] text-zinc-200 hover:bg-white/[0.1] disabled:opacity-40 transition"
              title="Run automated syntax checks, workspace unit tests, and verification"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-zinc-300" />
              <span>{hasJsTestFile ? 'Verify & Test' : 'Run Verification'}</span>
            </button>
          )}

          {/* 1-Click Rollback Controls: Revert Turn */}
          {onRollback && (
            <button
              type="button"
              onClick={() => onRollback()}
              disabled={!canRollback}
              className="flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-medium border border-neutral-700 bg-neutral-900 text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-40 transition"
              title="1-Click Rollback: revert all workspace changes made in the last turn"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Revert Turn</span>
            </button>
          )}

          {/* Hands-Free Self-Healing Toggle */}
          <button
            type="button"
            onClick={() => setAutoHealEnabled(!autoHealEnabled)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-medium border transition ${
              autoHealEnabled
                ? 'border-white/20 bg-white/[0.06] text-zinc-100'
                : 'border-neutral-800 bg-neutral-900 text-neutral-400'
            }`}
            title="Auto-detect runtime exceptions and synthesize surgical fix patches"
          >
            <span className={`h-2 w-2 rounded-full ${autoHealEnabled ? 'bg-white' : 'bg-neutral-600'}`} />
            <span>Auto-Heal {autoHealEnabled ? 'ON' : 'OFF'}</span>
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg text-neutral-400 hover:text-white hover:bg-neutral-800 transition"
              title="Close Workspace"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* GitHub 1-Click Repo Importer, Push & ZIP Exporter Bar */}
      <GitHubWorkspaceBar
        files={files}
        activeFilePath={activeFile}
        onRepoImported={(importedFiles, autoPrompt) => {
          Object.entries(importedFiles).forEach(([path, fileObj]) => {
            onUpdateFile?.(path, fileObj.content);
          });
          onTriggerAutoHeal?.(autoPrompt);
        }}
      />

      {/* Claude Code-Style Live Execution Plan Bar */}
      {planSteps.length > 0 && (
        <div className="px-4 py-2 bg-neutral-900/50 border-b border-neutral-800 flex flex-wrap gap-2.5 shrink-0">
          {planSteps.map((step) => (
            <div key={step.id} className="flex items-center gap-1.5 text-xs text-neutral-300">
              <span className={step.status === 'done' ? 'text-emerald-400' : 'text-blue-400 animate-spin'}>
                {step.status === 'done' ? '✓' : '⟳'}
              </span>
              <span>{step.label}</span>
            </div>
          ))}
        </div>
      )}

      {/* Verification Syntax Error Banner (Monochrome) */}
      {verificationReport?.status === 'failed' && verificationReport.syntaxErrors.length > 0 && (
        <div className="flex items-center justify-between px-4 py-2 bg-zinc-900 border-b border-white/15 text-xs text-zinc-200 shrink-0">
          <div className="flex items-center gap-2 truncate">
            <AlertTriangle className="w-4 h-4 text-zinc-300 shrink-0" />
            <span className="truncate">
              Syntax errors in {verificationReport.syntaxErrors.length} location(s):{' '}
              {verificationReport.syntaxErrors.map((e) => `${e.file}${e.line ? `:${e.line}` : ''}`).join(', ')}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              const prompt =
                `[AUTONOMOUS SELF-HEAL]: Automated verification detected syntax errors:\n` +
                verificationReport.syntaxErrors
                  .map((e) => `- ${e.file}${e.line ? `:${e.line}` : ''}: ${e.message}`)
                  .join('\n') +
                `\nApply a surgical <lotDiff> patch to fix these syntax errors immediately.`;
              onTriggerAutoHeal?.(prompt);
            }}
            className="ml-3 px-2.5 py-1 rounded-lg bg-white text-black font-semibold shrink-0 hover:bg-neutral-200 transition"
          >
            Auto-Heal Fix
          </button>
        </div>
      )}

      {/* Runtime Error Alert Banner (Monochrome) */}
      {runtimeError && (
        <div className="flex items-center justify-between px-4 py-2 bg-zinc-900 border-b border-white/15 text-xs text-zinc-200 shrink-0">
          <div className="flex items-center gap-2 truncate">
            <AlertTriangle className="w-4 h-4 text-zinc-300 shrink-0" />
            <span className="truncate">{runtimeError}</span>
          </div>
          <button
            type="button"
            onClick={() =>
              onTriggerAutoHeal?.(`Fix this error in ${activeFile} using <lotDiff>:\n${runtimeError}`)
            }
            className="ml-3 px-2.5 py-1 rounded-lg bg-white text-black font-semibold shrink-0 hover:bg-neutral-200 transition"
          >
            Patch Now
          </button>
        </div>
      )}

      {/* Main Workspace Area */}
      <div className="flex-1 flex overflow-hidden min-h-0">
        {/* File Tree Sidebar (Shown in Code mode) */}
        {viewMode === 'code' && (
          <div className="w-44 border-r border-neutral-800 bg-black/50 p-2 overflow-y-auto shrink-0">
            <div className="text-[10px] uppercase font-mono text-neutral-500 px-2 py-1 mb-1">
              Files ({filePaths.length})
            </div>
            {filePaths.map((path) => (
              <button
                key={path}
                type="button"
                onClick={() => setActiveFile(path)}
                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs truncate mb-1 transition ${
                  activeFile === path ? 'bg-neutral-800 text-white font-medium' : 'text-neutral-400 hover:bg-neutral-900'
                }`}
              >
                {path}
              </button>
            ))}
          </div>
        )}

        {/* Active Viewport */}
        <div className="flex-1 flex flex-col overflow-hidden min-h-0">
          {viewMode === 'preview' && sandboxHtml ? (
            <div className="flex-1 flex flex-col min-h-0 bg-neutral-950">
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-neutral-800 bg-neutral-900 text-[11px] font-mono text-neutral-400 shrink-0">
                <span className="truncate">
                  {previewBundle.mode === 'react-fullstack'
                    ? `Full-Stack React Runtime (${previewBundle.entryFile})`
                    : previewBundle.mode === 'vanilla'
                    ? `Web Sandbox (${previewBundle.entryFile})`
                    : 'Sandboxed Runtime Viewport'}
                  {previewBundle.apiRoutes.length > 0 && (
                    <span className="ml-2 text-zinc-500">• API Mock ({previewBundle.apiRoutes.length})</span>
                  )}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPreviewTarget('web')}
                    className={`px-2 py-0.5 rounded border ${
                      previewTarget === 'web'
                        ? 'bg-neutral-800 text-white border-neutral-700'
                        : 'border-transparent text-neutral-400 hover:text-white'
                    }`}
                  >
                    Web
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTarget('android')}
                    className={`px-2 py-0.5 rounded border ${
                      previewTarget === 'android'
                        ? 'bg-neutral-800 text-white border-neutral-700'
                        : 'border-transparent text-neutral-400 hover:text-white'
                    }`}
                  >
                    Android
                  </button>
                </div>
              </div>
              <div className={`flex-1 min-h-0 flex ${previewTarget === 'android' ? 'items-center justify-center p-4 bg-black' : ''}`}>
                <iframe
                  title="LOT 0ms Sandbox"
                  srcDoc={sandboxHtml}
                  sandbox="allow-scripts allow-forms allow-modals"
                  className={
                    previewTarget === 'android'
                      ? 'w-[360px] max-w-full h-[640px] max-h-full rounded-[24px] border border-neutral-700 bg-[#0B0E14]'
                      : 'flex-1 w-full h-full bg-[#0B0E14] border-0'
                  }
                />
              </div>
            </div>
          ) : filePaths.length === 0 && viewMode === 'code' ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-neutral-400">
              <Code2 className="w-10 h-10 text-neutral-600 mb-3" />
              <p className="text-sm font-medium text-neutral-200 mb-1">LOT Super-Agent Workspace</p>
              <p className="text-xs text-neutral-500 max-w-sm">
                Paste any public or private GitHub repository above to import and edit code in 0ms, or switch to Preview for Web & Android sandboxes.
              </p>
            </div>
          ) : viewMode === 'diff' ? (
            <div className="flex-1 flex flex-col overflow-hidden bg-neutral-950 font-mono text-xs">
              {/* Diff Header with Accept All and Reject All Controls */}
              <div className="flex items-center justify-between px-4 py-2 bg-neutral-900/90 border-b border-neutral-800 shrink-0">
                <div className="flex items-center gap-2">
                  <GitCompare className="w-4 h-4 text-emerald-400" />
                  <span className="font-semibold text-neutral-200">
                    Surgical Diffs ({normalizedHunks.length} hunk{normalizedHunks.length !== 1 ? 's' : ''})
                  </span>
                </div>

                {normalizedHunks.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAcceptAll}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium transition active:scale-95 shadow-sm"
                      title="Accept all diff hunks across workspace"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      <span>Accept All</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleRejectAll}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-neutral-800 hover:bg-rose-900/60 text-neutral-300 hover:text-rose-200 border border-neutral-700 transition active:scale-95"
                      title="Reject all diff hunks across workspace"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reject All</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Hunk Review List */}
              <div className="flex-1 p-4 overflow-y-auto space-y-4 custom-scrollbar">
                {normalizedHunks.length === 0 ? (
                  <div className="text-neutral-500 text-center py-12">
                    No surgical diff hunks applied yet in this turn.
                  </div>
                ) : (
                  normalizedHunks.map((hunk) => {
                    const status = hunkStates[hunk.id] || hunk.status || 'pending';
                    const isAccepted = status === 'accepted';
                    const isRejected = status === 'rejected';

                    return (
                      <div
                        key={hunk.id}
                        className={`rounded-xl border overflow-hidden transition-all ${
                          isAccepted
                            ? 'border-emerald-800/80 bg-emerald-950/10'
                            : isRejected
                            ? 'border-rose-800/80 bg-rose-950/10 opacity-60'
                            : 'border-neutral-800 bg-neutral-900/40'
                        }`}
                      >
                        {/* Hunk Header */}
                        <div className="flex items-center justify-between px-3 py-2 bg-neutral-900 border-b border-neutral-800 text-neutral-300">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-semibold text-neutral-100 truncate">{hunk.filePath}</span>
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-neutral-800 text-neutral-400 border border-neutral-700">
                              Hunk #{hunk.hunkIndex + 1}
                            </span>
                            {isAccepted ? (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-800 font-medium">
                                ✓ Accepted
                              </span>
                            ) : isRejected ? (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-950 text-rose-300 border border-rose-800 font-medium">
                                ✗ Rejected
                              </span>
                            ) : (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-950/60 text-amber-300 border border-amber-800/60 font-medium">
                                ● Pending Review
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleAcceptHunk(hunk)}
                              disabled={isAccepted}
                              className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition ${
                                isAccepted
                                  ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                  : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm'
                              }`}
                              title="Accept this hunk"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{isAccepted ? 'Accepted' : 'Accept'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRejectHunk(hunk)}
                              disabled={isRejected}
                              className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition ${
                                isRejected
                                  ? 'bg-rose-950 text-rose-300 border border-rose-800'
                                  : 'bg-neutral-800 hover:bg-rose-900/60 text-neutral-300 hover:text-rose-200 border border-neutral-700'
                              }`}
                              title="Reject this hunk"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>{isRejected ? 'Rejected' : 'Reject'}</span>
                            </button>
                          </div>
                        </div>

                        {/* Cursor-style Hunk Body with line numbers and red/green highlights */}
                        <div className="p-2 bg-black font-mono text-[11px] space-y-0.5 overflow-x-auto divide-y divide-neutral-900/30">
                          {hunk.removedLines.map((line, rIdx) => (
                            <div
                              key={`r-${rIdx}`}
                              className="flex items-stretch px-2 py-0.5 leading-relaxed bg-rose-950/30 text-rose-300 border-l-2 border-rose-500 line-through opacity-80"
                            >
                              <div className="w-8 text-right pr-2 text-neutral-600 select-none text-[10px] shrink-0 font-sans">
                                {rIdx + 1}
                              </div>
                              <div className="w-4 text-center select-none shrink-0 font-bold text-rose-400">
                                -
                              </div>
                              <pre className="whitespace-pre overflow-x-auto flex-1 font-mono text-[11px] text-rose-200">
                                {line || ' '}
                              </pre>
                            </div>
                          ))}

                          {hunk.addedLines.map((line, aIdx) => (
                            <div
                              key={`a-${aIdx}`}
                              className="flex items-stretch px-2 py-0.5 leading-relaxed bg-emerald-950/30 text-emerald-200 border-l-2 border-emerald-500"
                            >
                              <div className="w-8 text-right pr-2 text-neutral-600 select-none text-[10px] shrink-0 font-sans">
                                {aIdx + 1}
                              </div>
                              <div className="w-4 text-center select-none shrink-0 font-bold text-emerald-400">
                                +
                              </div>
                              <pre className="whitespace-pre overflow-x-auto flex-1 font-mono text-[11px] text-emerald-100">
                                {line || ' '}
                              </pre>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col overflow-hidden min-h-0">
              {/* Code View Header with 1-Click Rollback File Button */}
              <div className="flex items-center justify-between px-3 py-1.5 bg-neutral-900 border-b border-neutral-800 text-xs text-neutral-400 shrink-0">
                <span className="truncate">
                  Editing: <span className="font-mono text-white font-medium">{activeFile}</span>
                </span>
                {onRollback && (
                  <button
                    type="button"
                    onClick={() => onRollback(activeFile)}
                    disabled={!canRollback}
                    className="flex items-center gap-1 px-2.5 py-0.5 rounded-lg border border-neutral-700 bg-neutral-800 text-neutral-300 hover:text-white hover:bg-neutral-700 disabled:opacity-40 transition"
                    title={`1-Click Rollback: restore previous version of ${activeFile}`}
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>⏮ Rollback File</span>
                  </button>
                )}
              </div>

              <textarea
                value={currentFileObj?.content || ''}
                onChange={(e) => onUpdateFile?.(activeFile, e.target.value)}
                spellCheck={false}
                className="flex-1 w-full bg-neutral-950 p-4 font-mono text-xs leading-relaxed text-neutral-100 outline-none resize-none custom-scrollbar"
              />
            </div>
          )}

          {/* Integrated Console Output & Python Plots Bar */}
          {(consoleLogs.length > 0 || pyPlots.length > 0) && (
            <div className="max-h-48 border-t border-neutral-800 bg-black p-2.5 font-mono text-[11px] text-neutral-300 overflow-y-auto shrink-0">
              <div className="flex justify-between text-[10px] uppercase text-neutral-500 mb-1">
                <span className="flex items-center gap-1.5">
                  <Terminal className="w-3 h-3 text-zinc-300" />
                  <span>Sandbox Console</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setConsoleLogs([]);
                    setPyPlots([]);
                  }}
                  className="hover:text-white flex items-center gap-1 text-[10px]"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              </div>
              {consoleLogs.map((log, i) => (
                <div key={i} className="text-zinc-300 leading-tight">
                  &gt; {log}
                </div>
              ))}
              {pyPlots.length > 0 && (
                <div className="mt-2 grid grid-cols-1 gap-2">
                  {pyPlots.map((b64, idx) => (
                    <img
                      key={idx}
                      src={`data:image/png;base64,${b64}`}
                      alt={`Python chart ${idx + 1}`}
                      className="max-w-full rounded border border-neutral-800"
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default LotAgentIDE;
