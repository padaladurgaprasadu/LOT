// lib/ide/previewBundler.ts
/**
 * Browser-safe multi-file HTML / CSS / JS / TSX preview bundler.
 * Assembles self-contained iframe `srcDoc` documents with an injected
 * LOT_CONSOLE_LOG / LOT_RUNTIME_ERROR postMessage bridge.
 *
 * Zero Node built-ins (`fs`, `path`, `child_process`) — safe for client bundles.
 */

import type { AgentFile } from "@/lib/lotSuperAgent";

export type PreviewTarget = "web" | "android";

export interface PreviewBundleOptions {
  target?: PreviewTarget;
}

export interface PreviewBundleResult {
  html: string;
  srcDoc: string;
  entryFile: string;
  mode: "html" | "react-tsx" | "empty";
  includedFiles: string[];
}

export const DEFAULT_WEB_SANDBOX_HTML = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    min-height: 100%;
    font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif;
    background-color: #09090b;
    background-image: radial-gradient(rgba(255,255,255,0.06) 1px, transparent 1px);
    background-size: 20px 20px;
    color: #fafafa;
    -webkit-font-smoothing: antialiased;
  }
  .shell { max-width: 560px; margin: 40px auto; padding: 0 24px; }
  .card {
    background: #111114;
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 12px;
    padding: 24px;
  }
  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #a1a1aa;
    margin-bottom: 14px;
  }
  .dot { width: 6px; height: 6px; border-radius: 999px; background: #e4e4e7; }
  h1 { font-size: 18px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 8px; color: #fafafa; }
  p { font-size: 13px; line-height: 1.55; color: #a1a1aa; margin: 0 0 20px; }
  .grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 1px;
    background: rgba(255,255,255,0.08);
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 8px;
    overflow: hidden;
    margin-bottom: 20px;
  }
  .cell { background: #0c0c0f; padding: 12px 14px; }
  .val { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 15px; font-weight: 600; color: #fafafa; font-variant-numeric: tabular-nums; }
  .lbl { font-size: 11px; color: #71717a; margin-top: 2px; }
  .actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  button {
    background: #fafafa;
    color: #09090b;
    border: 1px solid #fafafa;
    padding: 8px 14px;
    border-radius: 7px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: opacity 0.15s ease;
  }
  button:hover { opacity: 0.9; }
  .hint { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #71717a; }
</style></head>
<body><div class="shell"><div class="card">
  <div class="eyebrow"><span class="dot"></span><span>Isolated Browser Runtime</span></div>
  <h1>LOT Sandbox Ready</h1>
  <p>Zero-cold-boot execution frame for HTML, CSS, JavaScript, TypeScript, and React components with live console telemetry.</p>
  <div class="grid">
    <div class="cell"><div class="val" id="clicks">0</div><div class="lbl">Events</div></div>
    <div class="cell"><div class="val">0ms</div><div class="lbl">Cold Boot</div></div>
    <div class="cell"><div class="val">ES2022</div><div class="lbl">Runtime</div></div>
  </div>
  <div class="actions">
    <button onclick="var el=document.getElementById('clicks');var next=Number(el.textContent)+1;el.textContent=next;console.log('Sandbox event #'+next+' dispatched OK');">Ping Runtime</button>
    <span class="hint">Type /code in chat or edit files</span>
  </div>
</div></div></body></html>`;

export const DEFAULT_ANDROID_SANDBOX_HTML = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    min-height: 100%;
    font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif;
    background: #09090b;
    color: #fafafa;
    -webkit-font-smoothing: antialiased;
  }
  .phone { padding: 20px 18px; }
  .bar { display: flex; justify-content: space-between; font-family: ui-monospace, monospace; font-size: 11px; color: #71717a; margin-bottom: 20px; }
  h2 { font-size: 17px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 6px; color: #fafafa; }
  p { font-size: 12px; color: #a1a1aa; margin: 0 0 18px; line-height: 1.5; }
  .row { padding: 11px 0; border-top: 1px solid rgba(255,255,255,0.08); display: flex; justify-content: space-between; font-size: 12px; color: #a1a1aa; }
  .ok { color: #fafafa; font-family: ui-monospace, monospace; }
  button { width: 100%; margin-top: 18px; padding: 10px; background: #fafafa; color: #09090b; border: none; border-radius: 8px; font-size: 12px; font-weight: 600; cursor: pointer; }
</style></head>
<body><div class="phone">
  <div class="bar"><span>09:41</span><span>360 × 640</span></div>
  <h2>Mobile Sandbox Ready</h2>
  <p>Sandboxed responsive mobile viewport for generated web & React UIs.</p>
  <div class="row"><span>Runtime</span><span class="ok">READY</span></div>
  <div class="row"><span>Viewport</span><span class="ok">360x640</span></div>
  <div class="row"><span>Events</span><span class="ok" id="taps">0</span></div>
  <button onclick="var el=document.getElementById('taps');var next=Number(el.textContent)+1;el.textContent=next;console.log('Mobile touch #'+next);">Test Touch Event</button>
</div></body></html>`;

export function buildErrorBridgeScript(): string {
  return `<script>
(function() {
  if (window.__lotBridgeInstalled) return;
  window.__lotBridgeInstalled = true;
  var post = function(payload) {
    try { window.parent.postMessage(payload, '*'); } catch (_) {}
  };
  var serialize = function(args) {
    return Array.prototype.slice.call(args).map(function(a) {
      if (typeof a === 'object' && a !== null) {
        try { return JSON.stringify(a); } catch (_) { return String(a); }
      }
      return String(a);
    }).join(' ');
  };
  var origLog = console.log;
  console.log = function() {
    post({ type: 'LOT_CONSOLE_LOG', level: 'log', message: serialize(arguments) });
    if (origLog) origLog.apply(console, arguments);
  };
  var origWarn = console.warn;
  console.warn = function() {
    post({ type: 'LOT_CONSOLE_LOG', level: 'warn', message: '[warn] ' + serialize(arguments) });
    if (origWarn) origWarn.apply(console, arguments);
  };
  var origError = console.error;
  console.error = function() {
    var msg = serialize(arguments);
    post({ type: 'LOT_CONSOLE_LOG', level: 'error', message: '[error] ' + msg });
    if (origError) origError.apply(console, arguments);
  };
  window.onerror = function(msg, url, line, col) {
    post({
      type: 'LOT_RUNTIME_ERROR',
      message: String(msg) + (line ? ' (line ' + line + (col ? ':' + col : '') + ')' : '')
    });
  };
  window.addEventListener('unhandledrejection', function(evt) {
    var reason = evt && evt.reason ? (evt.reason.message || String(evt.reason)) : 'Unhandled promise rejection';
    post({ type: 'LOT_RUNTIME_ERROR', message: reason });
  });
})();
</script>`;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function escapeScriptClose(code: string): string {
  return code.replace(/<\/script>/gi, "<\\/script>");
}

function stripLocalAssetRefs(html: string, includedPaths: Set<string>): string {
  // Remove <link rel="stylesheet" href="..."> and <script src="..."> that point to inlined workspace files
  let out = html.replace(
    /<link\b[^>]*href=["']([^"']+)["'][^>]*>/gi,
    (tag, href) => {
      const clean = normalizePath(href.split("?")[0]);
      if (includedPaths.has(clean)) return "";
      return tag;
    }
  );
  out = out.replace(
    /<script\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi,
    (tag, src) => {
      const clean = normalizePath(src.split("?")[0]);
      if (includedPaths.has(clean)) return "";
      return tag;
    }
  );
  return out;
}

function injectIntoHeadAndBody(
  html: string,
  headFragments: string[],
  bodyScripts: string[]
): string {
  let result = html;
  const headInsert = headFragments.filter(Boolean).join("\n");
  const bodyInsert = bodyScripts.filter(Boolean).join("\n");

  if (headInsert) {
    if (/<head[^>]*>/i.test(result)) {
      result = result.replace(/<head[^>]*>/i, (m) => `${m}\n${headInsert}`);
    } else if (/<html[^>]*>/i.test(result)) {
      result = result.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${headInsert}</head>`);
    } else {
      result = `${headInsert}\n${result}`;
    }
  }

  if (bodyInsert) {
    if (/<\/body>/i.test(result)) {
      result = result.replace(/<\/body>/i, `${bodyInsert}\n</body>`);
    } else if (/<\/html>/i.test(result)) {
      result = result.replace(/<\/html>/i, `${bodyInsert}\n</html>`);
    } else {
      result = `${result}\n${bodyInsert}`;
    }
  }

  return result;
}

function sortByPriority(paths: string[], priorities: string[]): string[] {
  return [...paths].sort((a, b) => {
    const na = normalizePath(a).toLowerCase();
    const nb = normalizePath(b).toLowerCase();
    const pa = priorities.findIndex((p) => na === p || na.endsWith(`/${p}`));
    const pb = priorities.findIndex((p) => nb === p || nb.endsWith(`/${p}`));
    if (pa !== -1 && pb !== -1) return pa - pb;
    if (pa !== -1) return -1;
    if (pb !== -1) return 1;
    return na.localeCompare(nb);
  });
}

function buildMultiFileReactRuntime(
  moduleFiles: Array<{ path: string; content: string }>,
  entryPath: string
): string {
  const serializedModules = JSON.stringify(
    moduleFiles.reduce<Record<string, string>>((acc, f) => {
      acc[normalizePath(f.path)] = f.content;
      return acc;
    }, {})
  ).replace(/<\/script>/gi, "<\\/script>");

  const safeEntry = JSON.stringify(normalizePath(entryPath));

  return `
<script crossorigin src="https://unpkg.com/react@18/umd/react.development.js"></script>
<script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.development.js"></script>
<script crossorigin src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
<script>
(function() {
  var rawModules = ${serializedModules};
  var entryPath = ${safeEntry};
  var cache = {};

  function dirname(p) {
    var idx = p.lastIndexOf('/');
    return idx >= 0 ? p.slice(0, idx) : '';
  }

  function joinPaths(base, rel) {
    var stack = base ? base.split('/').filter(Boolean) : [];
    var parts = rel.split('/');
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (!part || part === '.') continue;
      if (part === '..') stack.pop();
      else stack.push(part);
    }
    return stack.join('/');
  }

  function resolveModule(fromPath, request) {
    if (request === 'react') return '__react__';
    if (request === 'react-dom' || request === 'react-dom/client') return '__react_dom__';
    var candidate = request;
    if (request.indexOf('@/') === 0) {
      candidate = request.slice(2);
    } else if (request.indexOf('./') === 0 || request.indexOf('../') === 0) {
      candidate = joinPaths(dirname(fromPath), request);
    }
    var exts = ['', '.tsx', '.ts', '.jsx', '.js', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];
    for (var i = 0; i < exts.length; i++) {
      var k = candidate + exts[i];
      if (Object.prototype.hasOwnProperty.call(rawModules, k)) return k;
    }
    return null;
  }

  function createFallbackModule(request) {
    // Graceful React component/icon proxy so third-party packages like lucide-react never crash the preview
    if (typeof Proxy === 'function' && window.React) {
      return new Proxy({}, {
        get: function(_target, prop) {
          if (prop === '__esModule') return true;
          if (prop === 'default') return function FallbackDefault(props) {
            return window.React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center' } }, props && props.children ? props.children : null);
          };
          return function FallbackIconOrExport(props) {
            return window.React.createElement('span', {
              'data-lot-module': request,
              'data-lot-export': String(prop),
              className: props && props.className ? props.className : undefined,
              style: { display: 'inline-block', width: '1em', height: '1em', borderRadius: '2px', border: '1px solid currentColor', opacity: 0.65 }
            });
          };
        }
      });
    }
    return {};
  }

  function requireModule(fromPath, request) {
    var resolved = resolveModule(fromPath, request);
    if (!resolved) {
      if (request.slice(-4) === '.css') return {};
      if (request.indexOf('.') !== 0 && request.indexOf('@/') !== 0 && request.indexOf('/') !== 0) {
        return createFallbackModule(request);
      }
      throw new Error('Cannot resolve module "' + request + '" from "' + fromPath + '"');
    }
    if (resolved === '__react__') return window.React;
    if (resolved === '__react_dom__') return window.ReactDOM;
    if (cache[resolved]) return cache[resolved].exports;

    var mod = { exports: {} };
    cache[resolved] = mod;

    var source = rawModules[resolved];
    var compiled = window.Babel.transform(source, {
      filename: resolved,
      presets: [
        ['env', { modules: 'commonjs' }],
        ['react', { runtime: 'classic' }],
        'typescript'
      ]
    }).code;

    var localRequire = function(req) { return requireModule(resolved, req); };
    var fn = new Function('require', 'module', 'exports', 'React', 'ReactDOM', compiled);
    fn(localRequire, mod, mod.exports, window.React, window.ReactDOM);
    return mod.exports;
  }

  function mount() {
    if (!window.React || !window.ReactDOM || !window.Babel) {
      window.parent.postMessage({ type: 'LOT_RUNTIME_ERROR', message: 'Preview runtime libraries (React/Babel) unavailable.' }, '*');
      return;
    }
    try {
      var mod = requireModule('', './' + entryPath);
      var RootComp = mod && (mod.default || mod.App || mod[Object.keys(mod)[0]]);
      var rootEl = document.getElementById('root') || document.getElementById('app');
      if (!rootEl) {
        rootEl = document.createElement('div');
        rootEl.id = 'root';
        document.body.appendChild(rootEl);
      }
      if (typeof RootComp === 'function') {
        if (window.ReactDOM.createRoot) {
          window.ReactDOM.createRoot(rootEl).render(window.React.createElement(RootComp));
        } else {
          window.ReactDOM.render(window.React.createElement(RootComp), rootEl);
        }
      }
    } catch (err) {
      window.parent.postMessage({
        type: 'LOT_RUNTIME_ERROR',
        message: (err && err.message) ? err.message : String(err)
      }, '*');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
})();
</script>`;
}

export function assemblePreviewBundle(
  files: Record<string, AgentFile>,
  options: PreviewBundleOptions = {}
): PreviewBundleResult {
  const target: PreviewTarget = options.target === "android" ? "android" : "web";
  const allEntries = Object.values(files || {}).filter(
    (f) => f && typeof f.path === "string"
  );

  if (allEntries.length === 0) {
    const defaultHtml =
      target === "android"
        ? DEFAULT_ANDROID_SANDBOX_HTML
        : DEFAULT_WEB_SANDBOX_HTML;
    const bridge = buildErrorBridgeScript();
    const srcDoc = injectIntoHeadAndBody(defaultHtml, [bridge], []);
    return {
      html: srcDoc,
      srcDoc,
      entryFile: "default-sandbox.html",
      mode: "empty",
      includedFiles: [],
    };
  }

  const byNormPath = new Map<string, AgentFile>();
  for (const file of allEntries) {
    byNormPath.set(normalizePath(file.path), file);
  }

  const allPaths = Array.from(byNormPath.keys());
  const htmlPaths = sortByPriority(
    allPaths.filter((p) => /\.html?$/i.test(p)),
    ["index.html", "public/index.html"]
  );
  const cssPaths = sortByPriority(
    allPaths.filter((p) => /\.css$/i.test(p)),
    ["styles.css", "style.css", "index.css", "main.css", "src/index.css"]
  );
  const tsxPaths = sortByPriority(
    allPaths.filter((p) => /\.(tsx|jsx)$/i.test(p)),
    ["src/main.tsx", "src/index.tsx", "src/App.tsx", "App.tsx", "index.tsx", "App.jsx"]
  );
  const tsPaths = sortByPriority(
    allPaths.filter((p) => /\.ts$/i.test(p) && !/\.d\.ts$/i.test(p)),
    ["src/index.ts", "index.ts", "main.ts"]
  );
  const jsPaths = sortByPriority(
    allPaths.filter((p) => /\.(js|mjs)$/i.test(p)),
    ["script.js", "main.js", "app.js", "index.js", "src/index.js"]
  );

  const bridgeScript = buildErrorBridgeScript();

  const cssTags = cssPaths.map((p) => {
    const content = byNormPath.get(p)?.content || "";
    return `<style data-lot-file="${p}">\n${content}\n</style>`;
  });

  // React / TSX / JSX multi-file mode
  if (tsxPaths.length > 0) {
    const modulePaths = [...tsxPaths, ...tsPaths, ...jsPaths];
    const moduleFiles = modulePaths.map((p) => ({
      path: p,
      content: byNormPath.get(p)?.content || "",
    }));

    // Prefer App.tsx/App.jsx as mount entrypoint if present, else first TSX file
    const appEntry =
      tsxPaths.find((p) => /(^|\/)app\.(tsx|jsx)$/i.test(p)) || tsxPaths[0];

    const baseHtml =
      htmlPaths.length > 0
        ? stripLocalAssetRefs(
            byNormPath.get(htmlPaths[0])?.content || "",
            new Set([...cssPaths, ...jsPaths])
          )
        : `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-[#0B0E14] text-[#F3F6FA]">
  <div id="root"></div>
</body>
</html>`;

    const reactRuntime = buildMultiFileReactRuntime(moduleFiles, appEntry);
    const srcDoc = injectIntoHeadAndBody(
      baseHtml,
      [bridgeScript, ...cssTags],
      [reactRuntime]
    );

    return {
      html: srcDoc,
      srcDoc,
      entryFile: appEntry,
      mode: "react-tsx",
      includedFiles: [
        ...(htmlPaths.length > 0 ? [htmlPaths[0]] : []),
        ...cssPaths,
        ...modulePaths,
      ],
    };
  }

  // Standard multi-file HTML / CSS / JS mode
  const entryHtmlPath = htmlPaths[0] || "";
  const rawHtml = entryHtmlPath
    ? byNormPath.get(entryHtmlPath)?.content || ""
    : target === "android"
    ? DEFAULT_ANDROID_SANDBOX_HTML
    : DEFAULT_WEB_SANDBOX_HTML;

  const cleanedHtml = stripLocalAssetRefs(
    rawHtml,
    new Set([...cssPaths, ...jsPaths])
  );

  const jsTags = jsPaths.map((p) => {
    const content = escapeScriptClose(byNormPath.get(p)?.content || "");
    return `<script data-lot-file="${p}">\n${content}\n</script>`;
  });

  // Ensure unstyled HTML apps always have readable high-contrast base styling while staying overrideable
  const defaultContrastBase = entryHtmlPath
    ? `<style data-lot-contrast-base>html, body { background-color: #ffffff; color: #111827; font-family: system-ui, -apple-system, sans-serif; }</style>`
    : "";

  const srcDoc = injectIntoHeadAndBody(
    cleanedHtml,
    [defaultContrastBase, bridgeScript, ...cssTags],
    jsTags
  );

  return {
    html: srcDoc,
    srcDoc,
    entryFile: entryHtmlPath || "default-sandbox.html",
    mode: "html",
    includedFiles: [
      ...(entryHtmlPath ? [entryHtmlPath] : []),
      ...cssPaths,
      ...jsPaths,
    ],
  };
}
