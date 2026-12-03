// public/workers/pyodide.worker.js
// ES Module WebWorker for client-side Python / Data Science WASM execution (Pyodide v0.26.2)
import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.mjs";

let pyodideInstance = null;
let initPromise = null;

async function initPyodideRuntime() {
  if (pyodideInstance) return pyodideInstance;
  if (!initPromise) {
    initPromise = (async () => {
      const py = await loadPyodide({
        indexURL: "https://cdn.jsdelivr.net/pyodide/v0.26.2/full/",
      });
      await py.runPythonAsync(`
import sys, io, base64
_lot_plots = []
`);
      pyodideInstance = py;
      return py;
    })();
  }
  return initPromise;
}

const PRE_PLOT_HOOK = `
_lot_plots = []
try:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    def _lot_capture_show(*args, **kwargs):
        global _lot_plots
        for fig_num in plt.get_fignums():
            fig = plt.figure(fig_num)
            buf = io.BytesIO()
            fig.savefig(buf, format="png", dpi=130, bbox_inches="tight", facecolor="#0b0b0e", edgecolor="none")
            buf.seek(0)
            _lot_plots.append(base64.b64encode(buf.read()).decode("utf-8"))
        plt.close("all")
    plt.show = _lot_capture_show
except Exception:
    pass
`;

const POST_PLOT_HOOK = `
try:
    import matplotlib.pyplot as plt
    if plt.get_fignums():
        _lot_capture_show()
except Exception:
    pass
list(_lot_plots)
`;

self.onmessage = async (event) => {
  const { id, code } = event.data || {};
  try {
    const pyodide = await initPyodideRuntime();
    let stdoutBuffer = "";
    let stderrBuffer = "";

    pyodide.setStdout({
      batched: (msg) => {
        stdoutBuffer += msg + "\n";
      },
    });
    pyodide.setStderr({
      batched: (msg) => {
        stderrBuffer += msg + "\n";
      },
    });

    const source = String(code || "");

    // Auto-install stdlib/Pyodide built-in packages detected in imports
    try {
      await pyodide.loadPackagesFromImports(source);
    } catch {
      // Optional dynamic micropip fallback for pure-Python wheels if needed
    }

    await pyodide.runPythonAsync(PRE_PLOT_HOOK);
    const result = await pyodide.runPythonAsync(source);
    const pyPlots = await pyodide.runPythonAsync(POST_PLOT_HOOK);
    const plots = pyPlots && typeof pyPlots.toJs === "function" ? Array.from(pyPlots.toJs()) : [];
    if (pyPlots && typeof pyPlots.destroy === "function") {
      pyPlots.destroy();
    }

    const formattedResult =
      result === undefined || result === null ? "" : String(result);

    self.postMessage({
      id,
      status: "SUCCESS",
      stdout: stdoutBuffer.trimEnd(),
      stderr: stderrBuffer.trimEnd(),
      result: formattedResult,
      plots,
    });
  } catch (err) {
    self.postMessage({
      id,
      status: "ERROR",
      error: err?.message || String(err),
      plots: [],
    });
  }
};
