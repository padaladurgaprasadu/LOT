// lib/preview/fullstackBundler.ts
// Multi-file Full-Stack (React/TSX + HTML + Mock API Router) In-Browser Preview Bundler & Unit Test Runner

import type { AgentFile } from "@/lib/lotSuperAgent";

export interface BuildPreviewResult {
  html: string;
  mode: "vanilla" | "react-fullstack" | "empty";
  entryFile?: string;
  apiRoutes: string[];
}

export interface WorkspaceTestCaseResult {
  file: string;
  name: string;
  passed: boolean;
  error?: string;
}

export interface WorkspaceTestRunResult {
  total: number;
  passed: number;
  failed: number;
  results: WorkspaceTestCaseResult[];
  logs: string[];
}

const RUNTIME_TELEMETRY_BRIDGE = `
<script>
(function() {
  if (window.__lotBridgeAttached) return;
  window.__lotBridgeAttached = true;

  function safePost(payload) {
    try {
      window.parent.postMessage(payload, "*");
    } catch (_) {}
  }

  var origLog = console.log;
  var origErr = console.error;
  var origWarn = console.warn;

  function formatArgs(args) {
    return Array.prototype.slice.call(args).map(function(a) {
      if (typeof a === "object") {
        try { return JSON.stringify(a); } catch (_) { return String(a); }
      }
      return String(a);
    }).join(" ");
  }

  console.log = function() {
    safePost({ type: "LOT_CONSOLE", level: "info", msg: formatArgs(arguments) });
    origLog.apply(console, arguments);
  };
  console.warn = function() {
    safePost({ type: "LOT_CONSOLE", level: "warn", msg: formatArgs(arguments) });
    origWarn.apply(console, arguments);
  };
  console.error = function() {
    var msg = formatArgs(arguments);
    safePost({ type: "LOT_CONSOLE", level: "error", msg: msg });
    if (msg.indexOf("ReferenceError") !== -1 || msg.indexOf("TypeError") !== -1 || msg.indexOf("SyntaxError") !== -1 || msg.indexOf("Uncaught") !== -1) {
      safePost({ type: "LOT_RUNTIME_ERROR", error: msg });
    }
    origErr.apply(console, arguments);
  };

  window.onerror = function(message, source, lineno) {
    var formatted = String(message) + (lineno ? " (line " + lineno + ")" : "");
    safePost({ type: "LOT_CONSOLE", level: "error", msg: formatted });
    safePost({ type: "LOT_RUNTIME_ERROR", error: formatted });
    return false;
  };
  window.onunhandledrejection = function(event) {
    var msg = event && event.reason ? (event.reason.message || String(event.reason)) : "Unhandled Promise Rejection";
    safePost({ type: "LOT_CONSOLE", level: "error", msg: msg });
    safePost({ type: "LOT_RUNTIME_ERROR", error: msg });
  };
})();
</script>
`;

const DEFAULT_EMPTY_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #09090b; color: #e4e4e7; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 24px; text-align: center; }
    .card { max-width: 440px; border: 1px solid #27272a; border-radius: 12px; padding: 24px; background: #111114; }
    h1 { margin: 0 0 8px 0; font-size: 16px; color: #fafafa; font-weight: 600; }
    p { margin: 0; font-size: 13px; color: #a1a1aa; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>LOT Full-Stack Preview</h1>
    <p>Ask LOT to build any website, React full-stack app, backend API, or data tool to see its interactive preview here.</p>
  </div>
</body>
</html>`;

/**
 * Strips light TypeScript annotations when running quick inline JS unit checks.
 */
function stripTypeScriptAnnotations(code: string): string {
  return String(code || "")
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, "")
    .replace(/^\s*(?:export\s+)?(?:interface|type)\s+\w+[\s\S]*?(?:\n\}|;)\s*$/gm, "")
    .replace(/^\s*export\s+(?:default\s+)?/gm, "")
    .replace(/\)\s*:\s*[A-Za-z_$][\w$<>[\]|&\s{},.?]*(\s*(?:\{|=>))/g, ")$1")
    .replace(/([(,]\s*(?:\.\.\.)?[A-Za-z_$][\w$]*)\s*\??\s*:\s*[A-Za-z_$][\w$<>[\]|&\s{},.?]*(?=[,)=])/g, "$1")
    .replace(/\b(const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*[A-Za-z_$][\w$<>[\]|&\s{},.?]*=/g, "$1 $2 =")
    .replace(/\s+as\s+[A-Za-z_$][\w$<>[\]|&.]*/g, "");
}

function detectApiRoutePaths(files: AgentFile[]): string[] {
  const routes = new Set<string>();
  for (const f of files) {
    const p = (f.path || "").replace(/\\/g, "/");
    if (/(?:^|\/)(?:api|routes|server|backend)\//i.test(p) || /server\.(?:js|ts)$/i.test(p)) {
      const apiMatches = (f.content || "").match(/['"](\/api\/[a-zA-Z0-9_/-]+)['"]/g) || [];
      for (const m of apiMatches) {
        routes.add(m.slice(1, -1));
      }
      if (p.includes("/api/")) {
        const cleanRoute = "/" + p.slice(p.indexOf("api/")).replace(/\.(ts|js|tsx|jsx)$/, "").replace(/\/route$/, "");
        routes.add(cleanRoute);
      }
    }
  }
  return Array.from(routes);
}

/**
 * Builds an in-page fetch interceptor so frontend code calling `/api/...` routes gets realistic
 * stateful in-memory JSON CRUD behavior inside the isolated iframe preview without 404 errors.
 */
function buildMockApiInterceptorScript(files: AgentFile[], detectedRoutes: string[]): string {
  const serializedFiles = JSON.stringify(
    files
      .filter((f) => /(?:api|server|route|backend|mock|seed|data)/i.test(f.path))
      .map((f) => ({ path: f.path, content: (f.content || "").slice(0, 6000) }))
  );

  return `
<script>
(function() {
  var __origFetch = window.fetch ? window.fetch.bind(window) : null;
  var __mockDb = {};
  var __seedFiles = ${serializedFiles};
  var __knownRoutes = ${JSON.stringify(detectedRoutes)};

  function getBucket(path) {
    var clean = path.split("?")[0].replace(/^\\/+/, "");
    if (!__mockDb[clean]) {
      __mockDb[clean] = [
        { id: "1", title: "Sample Record 1", status: "active", createdAt: new Date().toISOString() },
        { id: "2", title: "Sample Record 2", status: "ready", createdAt: new Date().toISOString() }
      ];
    }
    return clean;
  }

  window.fetch = async function(input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    var method = ((init && init.method) || "GET").toUpperCase();

    if (url.startsWith("/api/") || url.startsWith("api/")) {
      var normalized = url.startsWith("/") ? url : "/" + url;
      var bucket = getBucket(normalized);
      var payloadBody = null;
      if (init && init.body && typeof init.body === "string") {
        try { payloadBody = JSON.parse(init.body); } catch (_) { payloadBody = { raw: init.body }; }
      }

      var responsePayload = { ok: true, route: normalized, method: method };
      if (method === "GET") {
        responsePayload = { ok: true, data: __mockDb[bucket], items: __mockDb[bucket], routes: __knownRoutes };
      } else if (method === "POST") {
        var created = Object.assign({ id: String(Date.now()), createdAt: new Date().toISOString() }, payloadBody || {});
        __mockDb[bucket].unshift(created);
        responsePayload = { ok: true, item: created, data: __mockDb[bucket] };
      } else if (method === "PUT" || method === "PATCH") {
        var idx = __mockDb[bucket].findIndex(function(r) { return payloadBody && r.id === payloadBody.id; });
        if (idx >= 0) {
          __mockDb[bucket][idx] = Object.assign({}, __mockDb[bucket][idx], payloadBody || {});
        }
        responsePayload = { ok: true, data: __mockDb[bucket] };
      } else if (method === "DELETE") {
        var delId = (payloadBody && payloadBody.id) || normalized.split("/").pop();
        __mockDb[bucket] = __mockDb[bucket].filter(function(r) { return r.id !== delId; });
        responsePayload = { ok: true, data: __mockDb[bucket] };
      }

      try {
        window.parent.postMessage({
          type: "LOT_CONSOLE",
          level: "info",
          msg: "[API " + method + "] " + normalized + " -> 200 OK"
        }, "*");
      } catch (_) {}

      return new Response(JSON.stringify(responsePayload), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (__origFetch) return __origFetch(input, init);
    return Promise.reject(new Error("Fetch unavailable for " + url));
  };
})();
</script>
`;
}

/**
 * Compiles any LOT Agent workspace (single HTML or multi-file React/TSX/Tailwind + API mock routes)
 * into a runnable self-contained HTML preview document for an <iframe srcDoc>.
 */
export function buildFullstackPreviewHtml(files: Record<string, AgentFile> | undefined): BuildPreviewResult {
  const fileList = Object.values(files || {}).filter((f) => f && typeof f.path === "string");
  if (fileList.length === 0) {
    return { html: DEFAULT_EMPTY_HTML, mode: "empty", apiRoutes: [] };
  }

  const detectedRoutes = detectApiRoutePaths(fileList);
  const apiScript = buildMockApiInterceptorScript(fileList, detectedRoutes);

  const reactEntry =
    fileList.find((f) => /(?:^|\/)src\/App\.(?:tsx|jsx|ts|js)$/i.test(f.path)) ||
    fileList.find((f) => /(?:^|\/)App\.(?:tsx|jsx|ts|js)$/i.test(f.path)) ||
    fileList.find((f) => /(?:^|\/)(?:page|index|main)\.(?:tsx|jsx)$/i.test(f.path)) ||
    fileList.find((f) => /\.(?:tsx|jsx)$/i.test(f.path));

  const htmlFile =
    fileList.find((f) => f.path === "index.html") ||
    fileList.find((f) => f.path.endsWith(".html"));

  const cssContent = fileList
    .filter((f) => f.path.endsWith(".css"))
    .map((f) => f.content || "")
    .join("\n");

  // 1. Multi-File React / JSX / TSX Full-Stack Bundle
  if (reactEntry) {
    const codeFiles = fileList.filter((f) => /\.(?:tsx|jsx|ts|js|json)$/i.test(f.path) && !/\.(?:test|spec)\./i.test(f.path));
    const serializedModules = JSON.stringify(
      codeFiles.reduce<Record<string, string>>((acc, f) => {
        const normPath = f.path.replace(/\\/g, "/").replace(/^\.\//, "");
        acc[normPath] = f.content || "";
        return acc;
      }, {})
    );

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LOT App Preview</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script crossorigin src="https://unpkg.com/react@18/umd/react.production.min.js"></script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js"></script>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
  <style>
    html, body, #root { min-height: 100%; margin: 0; }
    body { background: #09090b; color: #fafafa; font-family: system-ui, -apple-system, sans-serif; }
    ${cssContent}
  </style>
  ${RUNTIME_TELEMETRY_BRIDGE}
  ${apiScript}
</head>
<body>
  <div id="root"></div>
  <script>
  (function() {
    var rawFiles = ${serializedModules};
    var entryKey = ${JSON.stringify(reactEntry.path.replace(/\\/g, "/").replace(/^\.\//, ""))};

    if (!window.React || !window.ReactDOM || !window.Babel) {
      document.getElementById("root").innerHTML = "<div style='padding:24px;color:#e4e4e7;font-family:monospace'>Preview requires React/Babel CDN scripts. Switch to Code view or export workspace.</div>";
      return;
    }

    var moduleCache = {};

    function createIconProxy() {
      return new Proxy({}, {
        get: function(_, iconName) {
          return function IconFallback(props) {
            return window.React.createElement("span", {
              className: (props && props.className ? props.className + " " : "") + "inline-flex items-center justify-center font-mono text-[10px]",
              "aria-hidden": "true",
              style: { width: (props && props.size) || 14, height: (props && props.size) || 14 }
            }, "•");
          };
        }
      });
    }

    function resolveModulePath(fromPath, request) {
      if (!request.startsWith(".") && !request.startsWith("@/")) {
        return null;
      }
      var baseParts = request.startsWith("@/")
        ? request.slice(2).split("/")
        : (function() {
            var dirParts = fromPath.split("/").slice(0, -1);
            var reqParts = request.split("/");
            for (var i = 0; i < reqParts.length; i++) {
              if (reqParts[i] === "." || !reqParts[i]) continue;
              if (reqParts[i] === "..") dirParts.pop();
              else dirParts.push(reqParts[i]);
            }
            return dirParts;
          })();
      var candidateBase = baseParts.join("/");
      var suffixes = ["", ".tsx", ".ts", ".jsx", ".js", ".json", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];
      for (var j = 0; j < suffixes.length; j++) {
        var full = candidateBase + suffixes[j];
        if (Object.prototype.hasOwnProperty.call(rawFiles, full)) return full;
        if (Object.prototype.hasOwnProperty.call(rawFiles, "src/" + full)) return "src/" + full;
      }
      return null;
    }

    function loadModule(modPath) {
      if (moduleCache[modPath]) return moduleCache[modPath].exports;
      var code = rawFiles[modPath] || "";
      var mod = { exports: {} };
      moduleCache[modPath] = mod;

      if (modPath.endsWith(".json")) {
        try { mod.exports = JSON.parse(code); } catch (_) { mod.exports = {}; }
        return mod.exports;
      }

      function localRequire(req) {
        if (req === "react") return window.React;
        if (req === "react-dom" || req === "react-dom/client") return window.ReactDOM;
        if (req === "lucide-react") return createIconProxy();
        if (/\\.(css|scss|sass)$/i.test(req)) return {};
        var resolved = resolveModulePath(modPath, req);
        if (resolved) return loadModule(resolved);
        return {};
      }

      var transformed = window.Babel.transform(code, {
        filename: modPath,
        presets: ["react", "typescript", ["env", { modules: "commonjs" }]]
      }).code;

      var fn = new Function("module", "exports", "require", "React", transformed);
      fn(mod, mod.exports, localRequire, window.React);
      return mod.exports;
    }

    try {
      var entryExports = loadModule(entryKey);
      var RootComp = entryExports.default || entryExports.App || Object.values(entryExports).find(function(v) {
        return typeof v === "function";
      });
      if (!RootComp) {
        throw new Error("Could not find default export component in " + entryKey);
      }
      var rootEl = document.getElementById("root");
      if (window.ReactDOM.createRoot) {
        window.ReactDOM.createRoot(rootEl).render(window.React.createElement(RootComp));
      } else {
        window.ReactDOM.render(window.React.createElement(RootComp), rootEl);
      }
    } catch (err) {
      console.error("Preview Render Error:", err && err.message ? err.message : String(err));
      document.getElementById("root").innerHTML =
        "<div style='padding:20px;margin:20px;border:1px solid #3f3f46;border-radius:10px;background:#18181b;color:#f4f4f5;font-family:monospace;font-size:12px;'>" +
        "<div style='font-weight:700;margin-bottom:8px'>Runtime / Build Exception</div>" +
        "<pre style='white-space:pre-wrap;margin:0;color:#d4d4d8'>" + String(err && err.message ? err.message : err) + "</pre>" +
        "</div>";
    }
  })();
  </script>
</body>
</html>`;

    return {
      html,
      mode: "react-fullstack",
      entryFile: reactEntry.path,
      apiRoutes: detectedRoutes,
    };
  }

  // 2. Vanilla HTML / CSS / JS Full-Stack Bundle (with relative CSS/JS merge + API mock router)
  const jsFiles = fileList.filter(
    (f) => f.path.endsWith(".js") && !/\.(?:test|spec)\.js$/i.test(f.path)
  );
  const jsContent = jsFiles.map((f) => f.content || "").join("\n\n");

  let baseHtml =
    htmlFile?.content ||
    `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>LOT Web Sandbox</title></head>
<body><div id="app"></div></body>
</html>`;

  // Strip local link/script tags whose files are already inlined to prevent dead 404 requests
  baseHtml = baseHtml
    .replace(/<link[^>]+href=["'](?:\.\/)?(?:styles?\.css|index\.css)["'][^>]*>/gi, "")
    .replace(/<script[^>]+src=["'](?:\.\/)?(?:script\.js|app\.js|main\.js)["'][^>]*><\/script>/gi, "");

  const styleBlock = cssContent ? `<style>\n${cssContent}\n</style>` : "";
  const scriptBlock = jsContent ? `<script>\n${jsContent}\n</script>` : "";

  if (baseHtml.includes("</head>")) {
    baseHtml = baseHtml.replace("</head>", `${RUNTIME_TELEMETRY_BRIDGE}\n${apiScript}\n${styleBlock}\n</head>`);
  } else {
    baseHtml = `${RUNTIME_TELEMETRY_BRIDGE}\n${apiScript}\n${styleBlock}\n${baseHtml}`;
  }

  if (baseHtml.includes("</body>")) {
    baseHtml = baseHtml.replace("</body>", `${scriptBlock}\n</body>`);
  } else {
    baseHtml = `${baseHtml}\n${scriptBlock}`;
  }

  return {
    html: baseHtml,
    mode: "vanilla",
    entryFile: htmlFile?.path || jsFiles[0]?.path || "index.html",
    apiRoutes: detectedRoutes,
  };
}

/**
 * Executes in-browser JS/TS unit tests (`*.test.js`, `*.test.ts`, `*.spec.js`, `*.spec.ts`)
 * against workspace helper functions using minimal describe/it/test/expect shims.
 */
export function runWorkspaceJsTests(files: Record<string, AgentFile>): WorkspaceTestRunResult {
  const fileList = Object.values(files || {});
  const testFiles = fileList.filter((f) => /\.(?:test|spec)\.(?:js|ts)$/i.test(f.path));
  const sourceFiles = fileList.filter(
    (f) => /\.(?:js|ts)$/i.test(f.path) && !/\.(?:test|spec)\.(?:js|ts)$/i.test(f.path)
  );

  const results: WorkspaceTestCaseResult[] = [];
  const logs: string[] = [];

  if (testFiles.length === 0) {
    return { total: 0, passed: 0, failed: 0, results, logs };
  }

  const sharedSourceCode = sourceFiles
    .map((f) => stripTypeScriptAnnotations(f.content || ""))
    .join("\n\n");

  for (const tf of testFiles) {
    const cleanTest = stripTypeScriptAnnotations(tf.content || "");
    const localTests: Array<{ name: string; fn: () => void }> = [];

    const describe = (_suiteName: string, body: () => void) => {
      body();
    };
    const test = (name: string, fn: () => void) => {
      localTests.push({ name, fn });
    };
    const expect = (actual: any) => ({
      toBe(expected: any) {
        if (actual !== expected) {
          throw new Error(`Expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
        }
      },
      toEqual(expected: any) {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          throw new Error(`Expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
        }
      },
      toBeTruthy() {
        if (!actual) throw new Error(`Expected truthy value, got ${JSON.stringify(actual)}`);
      },
      toContain(sub: any) {
        if (!actual || typeof actual.includes !== "function" || !actual.includes(sub)) {
          throw new Error(`Expected ${JSON.stringify(actual)} to contain ${JSON.stringify(sub)}`);
        }
      },
    });

    try {
      const runner = new Function(
        "describe",
        "test",
        "it",
        "expect",
        `${sharedSourceCode}\n\n${cleanTest}`
      );
      runner(describe, test, test, expect);

      if (localTests.length === 0) {
        results.push({ file: tf.path, name: "Module evaluation", passed: true });
      } else {
        for (const tc of localTests) {
          try {
            tc.fn();
            results.push({ file: tf.path, name: tc.name, passed: true });
          } catch (err: any) {
            results.push({
              file: tf.path,
              name: tc.name,
              passed: false,
              error: err?.message || String(err),
            });
          }
        }
      }
    } catch (err: any) {
      results.push({
        file: tf.path,
        name: "Suite execution",
        passed: false,
        error: err?.message || String(err),
      });
    }
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  return {
    total: results.length,
    passed,
    failed,
    results,
    logs,
  };
}
