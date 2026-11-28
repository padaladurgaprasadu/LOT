/**
 * Dynamic Contract Loader & React SSR Probe
 * Zero top-level static imports of M1-M4 modules so `tsc --noEmit` and runner startup
 * never crash while M1-M4 are implemented in parallel.
 */

import * as fs from "fs";
import * as path from "path";
import { pathToFileURL } from "url";
import { TestAssertionError } from "./framework";

const REPO_ROOT = path.resolve(__dirname, "../..");

export function resolveRepoPath(relPathFromRoot: string): string {
  return path.resolve(REPO_ROOT, relPathFromRoot);
}

export function fileExistsInRepo(relPathFromRoot: string): boolean {
  return fs.existsSync(resolveRepoPath(relPathFromRoot));
}

export function readRepoFile(relPathFromRoot: string): string {
  const absPath = resolveRepoPath(relPathFromRoot);
  if (!fs.existsSync(absPath)) {
    throw new TestAssertionError(`Expected file missing in repository: ${relPathFromRoot}`);
  }
  return fs.readFileSync(absPath, "utf-8");
}

/**
 * Dynamically imports a module relative to the repo root via file:// URL
 * and validates that all required exports exist.
 */
export async function loadContractModule<T = Record<string, any>>(
  relPathFromRoot: string,
  requiredExports: string[] = []
): Promise<T> {
  const absPath = resolveRepoPath(relPathFromRoot);
  if (!fs.existsSync(absPath)) {
    throw new TestAssertionError(
      `Contract module missing (${relPathFromRoot}) — awaiting milestone implementation`
    );
  }

  let mod: Record<string, any>;
  try {
    mod = await import(pathToFileURL(absPath).href);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new TestAssertionError(`Contract module failed to load (${relPathFromRoot}): ${msg}`);
  }

  for (const exp of requiredExports) {
    const hasTop = mod && Object.prototype.hasOwnProperty.call(mod, exp) && mod[exp] !== undefined;
    const hasNamedOnMod = mod && mod[exp] !== undefined;
    const hasDefault =
      mod?.default &&
      typeof mod.default === "object" &&
      mod.default[exp] !== undefined;
    if (!hasTop && !hasNamedOnMod && !hasDefault) {
      throw new TestAssertionError(
        `Contract export "${exp}" missing from ${relPathFromRoot} (awaiting milestone implementation)`
      );
    }
  }

  return mod as T;
}

/**
 * Loads the first available candidate module from a list of relative paths.
 */
export async function loadFirstAvailableContract<T = Record<string, any>>(
  candidates: Array<{ path: string; requiredExports?: string[] }>
): Promise<{ module: T; path: string }> {
  const errors: string[] = [];
  for (const candidate of candidates) {
    try {
      const mod = await loadContractModule<T>(candidate.path, candidate.requiredExports || []);
      return { module: mod, path: candidate.path };
    } catch (err: unknown) {
      errors.push(`${candidate.path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new TestAssertionError(
    `None of the candidate contract modules are ready:\n  - ${errors.join("\n  - ")}`
  );
}

/**
 * Renders a React component to static HTML markup on Node using dynamic imports
 * of `react` and `react-dom/server` (no top-level JSX/React dependency in runner).
 */
export async function renderReactComponentToHtml(
  relPathFromRoot: string,
  exportName: string,
  props: Record<string, any> = {}
): Promise<string> {
  const ReactMod = await import("react");
  const React = ReactMod.default ?? ReactMod;
  const ReactDomServer = await import("react-dom/server");
  const mod = await loadContractModule<Record<string, any>>(relPathFromRoot, [exportName]);
  const Component = mod[exportName] ?? mod.default?.[exportName] ?? mod.default;

  if (typeof Component !== "function") {
    throw new TestAssertionError(`Export "${exportName}" in ${relPathFromRoot} is not a React component function`);
  }

  const prevReact = (globalThis as Record<string, any>).React;
  (globalThis as Record<string, any>).React = React;
  try {
    const element = React.createElement(Component, props);
    return ReactDomServer.renderToStaticMarkup(element);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new TestAssertionError(`Failed to render <${exportName}> from ${relPathFromRoot}: ${msg}`);
  } finally {
    if (prevReact === undefined) {
      delete (globalThis as Record<string, any>).React;
    } else {
      (globalThis as Record<string, any>).React = prevReact;
    }
  }
}
