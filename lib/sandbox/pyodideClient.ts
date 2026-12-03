// lib/sandbox/pyodideClient.ts
// Browser-side client wrapper for running Python & Data Science code inside ES-module Pyodide WebWorker

export interface PyodideExecutionResult {
  success: boolean;
  stdout: string;
  stderr?: string;
  result: string;
  plots: string[];
  error?: string;
  durationMs: number;
}

let workerInstance: Worker | null = null;
let reqCounter = 0;

function getPyodideWorker(): Worker {
  if (typeof window === "undefined") {
    throw new Error("Pyodide worker is only available in browser contexts.");
  }
  if (!workerInstance) {
    workerInstance = new Worker("/workers/pyodide.worker.js", { type: "module" });
  }
  return workerInstance;
}

/**
 * Executes Python code inside the background Pyodide WASM worker.
 * Supports NumPy, Pandas, SciPy, and Matplotlib plots returned as base64 PNG strings.
 */
export function runPythonInBrowser(
  code: string,
  timeoutMs = 45000
): Promise<PyodideExecutionResult> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = getPyodideWorker();
    } catch (err: any) {
      resolve({
        success: false,
        stdout: "",
        result: "",
        plots: [],
        error: err?.message || "WebWorker unavailable",
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    const id = `py_${Date.now()}_${++reqCounter}`;
    const timer = setTimeout(() => {
      worker.removeEventListener("message", handleMessage);
      worker.removeEventListener("error", handleError);
      // Reset wedged worker so next run starts cleanly
      try {
        worker.terminate();
      } catch {}
      workerInstance = null;
      resolve({
        success: false,
        stdout: "",
        result: "",
        plots: [],
        error: `Python execution timed out after ${Math.round(timeoutMs / 1000)}s.`,
        durationMs: Date.now() - startedAt,
      });
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      worker.removeEventListener("message", handleMessage);
      worker.removeEventListener("error", handleError);
    };

    const handleMessage = (event: MessageEvent<any>) => {
      const data = event.data;
      if (!data || data.id !== id) return;
      cleanup();
      if (data.status === "SUCCESS") {
        resolve({
          success: true,
          stdout: String(data.stdout || ""),
          stderr: data.stderr ? String(data.stderr) : undefined,
          result: String(data.result || ""),
          plots: Array.isArray(data.plots) ? data.plots : [],
          durationMs: Date.now() - startedAt,
        });
      } else {
        resolve({
          success: false,
          stdout: String(data.stdout || ""),
          result: "",
          plots: [],
          error: String(data.error || "Python runtime error"),
          durationMs: Date.now() - startedAt,
        });
      }
    };

    const handleError = (err: ErrorEvent) => {
      cleanup();
      try {
        worker.terminate();
      } catch {}
      workerInstance = null;
      resolve({
        success: false,
        stdout: "",
        result: "",
        plots: [],
        error: err?.message || "Failed to initialize Pyodide Python WASM runtime.",
        durationMs: Date.now() - startedAt,
      });
    };

    worker.addEventListener("message", handleMessage);
    worker.addEventListener("error", handleError);
    worker.postMessage({ id, code });
  });
}
