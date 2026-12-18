/**
 * LOT CODE Autonomous Engine & Artifact Sanitizer
 *
 * Implements Milestone 3 (R3):
 * 1. React App Artifact Extraction, Sanitization, and Validation:
 *    - Guaranteed self-contained `function App()` or `export default function App()`
 *    - Stripping and stubbing of illegal relative imports & missing UI components
 *    - Preservation of safe libraries (react, lucide-react)
 *    - Stripping of dangerous Node.js built-ins (fs, child_process, net, etc.)
 *    - Syntax and structure validation
 * 2. Structured PCB Specification Extraction:
 *    - JSON code fence & conversational hardware extraction
 *    - Deterministic SVG preview generation
 * 3. Autonomous Action Payload Extraction:
 *    - Multi-service support: food_ordering, ticket_booking, flight_booking, calendar, code_patch
 *    - Canonical status 'pending_review' with estimated cost
 * 4. Autonomous Coding Agent ReAct loop (LotCodeEngine.runTask)
 */

import { LotAgentMode, LOT_MODES } from "../agent/modes";
import { LotCodeWorkspace, PatchResult } from "../agent/lotCodeWorkspace";
import { completeWithModel, ChatMessage } from "../agent/modelClient";
import { generateRepoMap, querySymbolGraph, type TopSymbolSummary } from "../ast/repoMapEngine";
import { evaluateCriticGate, triageCodingTask } from "../agent/codingPipelineStages";
import { AgentWorkspace, isAgentWorkspace } from "../workspace/types";
import { VirtualWorkspace } from "../workspace/virtualWorkspace";
import { evaluateTwoStage } from "../agent/hitlGate";
import { discoverInstructions } from "../agent/instructionDiscovery";
import { StagedOverlayWorkspace } from "../agent/stagedOverlay";
import { buildFastInfiniteContext } from "../contextManager";
import { compressToolObservation } from "../intelligence/contextCompressor";
import {
  DiffVerificationSummary,
  executeSelfHealingLoop,
  SelfHealingLoopOptions,
} from "../agent/selfHealingLoop";
import { parseSearchReplaceHunks } from "../diff/diffEngine";
import { RollbackManager, rollbackManager as globalRollbackManager } from "../diff/rollbackManager";
import { createBoundedRepairCallback } from "../agent/repairRunner";
import {
  completeWithNativeTools,
  createLotCodeCompleteAdapter,
  hasEnabledMcpConfig,
} from "../agent/nativeToolClient";
import type { McpToolRouteEntry, OpenAIMcpToolDefinition } from "../mcp/mcpClient";
import {
  MCP_CODE_EXEC_TOOL_NAME,
  buildMcpCodeModeTool,
  callMcpToolByRoute,
  discoverMcpToolsForConfig,
  executeMcpCodeModeBatch,
  formatMcpCodeModeDirectory,
  type McpRuntimeConfig,
} from "../mcp/mcpRegistry";
import {
  buildCodingDiffHunks,
  type CodingCheckpointRef,
  type CodingDiffHunk,
  type CodingFilePatch,
  type CodingHunkStatus,
  type CodingPlanStep,
  type CodingStreamEvent,
} from "../agent/codingStreamProtocol";
import { SubagentRole } from "../agent/subagents";
import {
  computeProposedEditContent,
  editFile as editFileTool,
  generateUnifiedDiff,
  getToolDefinitions,
  normalizeToolPath,
  readFile as readFileTool,
  runBash as runBashTool,
  searchCode as searchCodeTool,
  spawnSubagent as spawnSubagentTool,
  STANDARD_TOOL_SCHEMAS,
  ToolContext,
  validateSyntaxPreWrite,
} from "../agent/tools";

export { STANDARD_TOOL_SCHEMAS, getToolDefinitions };
export type { DiffVerificationSummary };

// ============================================================================
// Types & Contracts (M3: Agent Workflows Contracts)
// ============================================================================

export interface ReactAppArtifact {
  title: string;
  code: string;
  sanitizedCode: string;
  dependencies: Record<string, string>;
  isValid: boolean;
  validationError?: string;
}

export interface PcbComponent {
  designator: string;
  package: string;
  value: string;
  x: number;
  y: number;
  rotation: number;
}

export interface PcbNet {
  name: string;
  pins: string[];
}

export interface PcbSpecification {
  title: string;
  boardDimensions: { widthMm: number; heightMm: number; layers: number };
  components: PcbComponent[];
  nets: PcbNet[];
  svgPreview?: string;
}

export interface AutonomousActionPayload {
  service: "ticket_booking" | "food_ordering" | "flight_booking" | "calendar" | "code_patch";
  actionName: string;
  parameters: Record<string, any>;
  status: "pending_review" | "approved" | "executed" | "cancelled";
  estimatedCost?: string;
}

export interface SanitizedReactArtifact {
  cleanCode: string;
  hasAppExport: boolean;
  warnings: string[];
}

// ReAct Agent Types
export type AgentEventType =
  | "thought"
  | "tool_call"
  | "tool_result"
  | "diff_generated"
  | "verification"
  | "error"
  | "done"
  | "plan_step"
  | "diff_hunk"
  | "checkpoint"
  | "hitl_request";

export interface AgentStepEvent {
  type: AgentEventType;
  message: string;
  callId?: string;
  toolName?: string;
  toolArgs?: Record<string, any>;
  ok?: boolean;
  outputSummary?: string;
  verification?: DiffVerificationSummary;
  step?: CodingPlanStep;
  patch?: CodingFilePatch;
  hunk?: CodingDiffHunk;
  checkpoint?: CodingCheckpointRef;
  requestId?: string;
  target?: string;
  reason?: string;
  policyRule?: string;
  summary?: string;
  diffBlock?: {
    filePath: string;
    diff: string;
    newContent?: string;
    requiresApproval: boolean;
    applied: boolean;
    hunks?: CodingDiffHunk[];
    snapshotId?: string;
    verification?: DiffVerificationSummary;
  };
  timestamp: number;
}

export interface LotCodeRunConfig {
  prompt: string;
  mode: LotAgentMode;
  workspace: LotCodeWorkspace | AgentWorkspace;
  targetFiles?: string[];
  onEvent?: (event: AgentStepEvent) => void;
  onStreamEvent?: (event: CodingStreamEvent) => void;
  rollbackManager?: RollbackManager;
  transactionId?: string;
  useNativeTools?: boolean;
  autoApply?: boolean;
  stage2Confirmed?: boolean;
  approvalToken?: string;
  runVerification?: boolean;
  verificationOptions?: Partial<SelfHealingLoopOptions>;
  maxIterations?: number;
  totalBudgetMs?: number;
  mcpConfig?: McpRuntimeConfig;
  learnedHints?: string[];
  sessionId?: string;
  hfToken?: string;
  complete?: (messages: ChatMessage[]) => Promise<string>;
}

export interface LotCodeRunResult {
  success: boolean;
  summary: string;
  autoApplied: boolean;
  transactionId?: string;
  checkpoint?: CodingCheckpointRef;
  generatedDiffs: Array<{
    filePath: string;
    diff: string;
    newContent?: string;
    requiresApproval: boolean;
    applied: boolean;
    hunks?: CodingDiffHunk[];
    snapshotId?: string;
    verification?: DiffVerificationSummary;
  }>;
  appliedPatches: PatchResult[];
  finalFiles: Record<string, string>;
  steps: AgentStepEvent[];
  streamEvents?: CodingStreamEvent[];
  iterations: number;
  durationMs: number;
  verification?: DiffVerificationSummary;
}

// ============================================================================
// 1. React App Artifact Extraction & Sanitization
// ============================================================================

const DANGEROUS_NODE_MODULES = [
  "fs",
  "child_process",
  "net",
  "tls",
  "dns",
  "cluster",
  "dgram",
  "readline",
  "v8",
  "vm",
  "module",
  "worker_threads",
  "node:fs",
  "node:child_process",
  "node:net",
  "node:tls",
  "node:dns",
  "node:cluster",
];

const KNOWN_UI_STUBS: Record<string, string> = {
  Card: `const Card = ({ children, className = "", ...props }: any) => <div className={\`rounded-xl border border-white/10 bg-slate-900/70 backdrop-blur-sm p-4 shadow-md text-slate-100 \${className}\`} {...props}>{children}</div>;`,
  CardHeader: `const CardHeader = ({ children, className = "", ...props }: any) => <div className={\`pb-2 border-b border-white/5 mb-3 flex flex-col space-y-1.5 \${className}\`} {...props}>{children}</div>;`,
  CardTitle: `const CardTitle = ({ children, className = "", ...props }: any) => <h3 className={\`font-semibold text-lg tracking-tight text-white \${className}\`} {...props}>{children}</h3>;`,
  CardDescription: `const CardDescription = ({ children, className = "", ...props }: any) => <p className={\`text-sm text-slate-400 \${className}\`} {...props}>{children}</p>;`,
  CardContent: `const CardContent = ({ children, className = "", ...props }: any) => <div className={\`pt-1 \${className}\`} {...props}>{children}</div>;`,
  CardFooter: `const CardFooter = ({ children, className = "", ...props }: any) => <div className={\`pt-3 border-t border-white/5 mt-3 flex items-center justify-between \${className}\`} {...props}>{children}</div>;`,
  Button: `const Button = ({ children, className = "", variant = "default", size = "default", ...props }: any) => <button className={\`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-all bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm active:scale-95 disabled:opacity-50 disabled:pointer-events-none \${className}\`} {...props}>{children}</button>;`,
  Input: `const Input = ({ className = "", ...props }: any) => <input className={\`w-full rounded-lg border border-white/10 bg-slate-800/80 px-3 py-2 text-sm text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition \${className}\`} {...props} />;`,
  Textarea: `const Textarea = ({ className = "", ...props }: any) => <textarea className={\`w-full rounded-lg border border-white/10 bg-slate-800/80 px-3 py-2 text-sm text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition \${className}\`} {...props} />;`,
  Badge: `const Badge = ({ children, className = "", variant = "default", ...props }: any) => <span className={\`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 \${className}\`} {...props}>{children}</span>;`,
  Tabs: `const Tabs = ({ children, className = "", defaultValue, ...props }: any) => <div className={\`w-full \${className}\`} {...props}>{children}</div>;`,
  TabsList: `const TabsList = ({ children, className = "", ...props }: any) => <div className={\`flex items-center space-x-1 rounded-lg bg-slate-800/60 p-1 border border-white/5 \${className}\`} {...props}>{children}</div>;`,
  TabsTrigger: `const TabsTrigger = ({ children, className = "", ...props }: any) => <button className={\`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors text-slate-300 hover:text-white \${className}\`} {...props}>{children}</button>;`,
  TabsContent: `const TabsContent = ({ children, className = "", ...props }: any) => <div className={\`mt-3 \${className}\`} {...props}>{children}</div>;`,
  Dialog: `const Dialog = ({ children }: any) => <div>{children}</div>;`,
  DialogTrigger: `const DialogTrigger = ({ children }: any) => <div>{children}</div>;`,
  DialogContent: `const DialogContent = ({ children, className = "" }: any) => <div className={\`p-4 rounded-xl bg-slate-900 border border-white/10 \${className}\`}>{children}</div>;`,
  DialogHeader: `const DialogHeader = ({ children, className = "" }: any) => <div className={\`mb-3 \${className}\`}>{children}</div>;`,
  DialogTitle: `const DialogTitle = ({ children, className = "" }: any) => <h3 className={\`text-lg font-bold text-white \${className}\`}>{children}</h3>;`,
  Select: `const Select = ({ children }: any) => <div>{children}</div>;`,
  SelectTrigger: `const SelectTrigger = ({ children, className = "" }: any) => <div className={\`px-3 py-2 rounded-lg border border-white/10 bg-slate-800/80 text-sm \${className}\`}>{children}</div>;`,
  SelectValue: `const SelectValue = ({ placeholder }: any) => <span>{placeholder || "Select option"}</span>;`,
  SelectContent: `const SelectContent = ({ children, className = "" }: any) => <div className={\`p-1 rounded-lg bg-slate-800 border border-white/10 \${className}\`}>{children}</div>;`,
  SelectItem: `const SelectItem = ({ children, className = "", ...props }: any) => <div className={\`px-3 py-1.5 text-sm rounded cursor-pointer hover:bg-slate-700 \${className}\`} {...props}>{children}</div>;`,
  Alert: `const Alert = ({ children, className = "" }: any) => <div className={\`p-3 rounded-lg border border-amber-500/20 bg-amber-500/10 text-amber-300 text-sm \${className}\`}>{children}</div>;`,
  AlertTitle: `const AlertTitle = ({ children, className = "" }: any) => <h5 className={\`font-medium mb-1 \${className}\`}>{children}</h5>;`,
  AlertDescription: `const AlertDescription = ({ children, className = "" }: any) => <p className={\`text-xs text-amber-200/80 \${className}\`}>{children}</p>;`,
  Progress: `const Progress = ({ value = 0, className = "" }: any) => <div className={\`w-full bg-slate-800 rounded-full h-2 overflow-hidden \${className}\`}><div className="bg-indigo-500 h-full transition-all" style={{ width: \`\${Math.min(100, Math.max(0, value))}%\` }} /></div>;`,
  Switch: `const Switch = ({ checked, onCheckedChange, className = "" }: any) => <button type="button" onClick={() => onCheckedChange?.(!checked)} className={\`w-11 h-6 flex items-center rounded-full p-1 transition-colors \${checked ? "bg-indigo-600" : "bg-slate-700"} \${className}\`}><div className={\`bg-white w-4 h-4 rounded-full shadow-md transform transition-transform \${checked ? "translate-x-5" : "translate-x-0"}\`} /></button>;`,
  Separator: `const Separator = ({ className = "" }: any) => <hr className={\`border-white/10 my-3 \${className}\`} />;`,
  ScrollArea: `const ScrollArea = ({ children, className = "" }: any) => <div className={\`overflow-auto \${className}\`}>{children}</div>;`,
};

/**
 * Validates the syntax and fundamental structure of React code.
 */
export function validateReactCode(code: string): { isValid: boolean; error?: string } {
  if (!code || !code.trim()) {
    return { isValid: false, error: "React code is empty" };
  }

  const trimmed = code.trim();

  // Basic brace/bracket balance checking (ignoring content inside strings)
  let braceCount = 0;
  let parenCount = 0;
  let bracketCount = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i];
    const prev = i > 0 ? trimmed[i - 1] : "";
    const next = i < trimmed.length - 1 ? trimmed[i + 1] : "";

    // Comments handling
    if (!inSingleQuote && !inDoubleQuote && !inTemplate) {
      if (!inLineComment && !inBlockComment && char === "/" && next === "/") {
        inLineComment = true;
        i++;
        continue;
      }
      if (inLineComment && (char === "\n" || char === "\r")) {
        inLineComment = false;
        continue;
      }
      if (!inLineComment && !inBlockComment && char === "/" && next === "*") {
        inBlockComment = true;
        i++;
        continue;
      }
      if (inBlockComment && char === "*" && next === "/") {
        inBlockComment = false;
        i++;
        continue;
      }
    }

    if (inLineComment || inBlockComment) continue;

    // String literals handling
    if (char === "'" && !inDoubleQuote && !inTemplate && prev !== "\\") {
      // Natural language apostrophe check (e.g. "Today's", "Don't", "Users'")
      if (!inSingleQuote && /[a-zA-Z0-9]/.test(prev)) {
        continue;
      }
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (char === '"' && !inSingleQuote && !inTemplate && prev !== "\\") {
      if (!inDoubleQuote && /[a-zA-Z0-9]/.test(prev)) {
        continue;
      }
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (char === "`" && !inSingleQuote && !inDoubleQuote && prev !== "\\") {
      inTemplate = !inTemplate;
      continue;
    }

    if (inSingleQuote || inDoubleQuote || inTemplate) continue;

    // Braces
    if (char === "{") braceCount++;
    else if (char === "}") {
      braceCount--;
      if (braceCount < 0) return { isValid: false, error: "Unmatched closing curly brace '}'" };
    } else if (char === "(") parenCount++;
    else if (char === ")") {
      parenCount--;
      if (parenCount < 0) return { isValid: false, error: "Unmatched closing parenthesis ')'" };
    } else if (char === "[") bracketCount++;
    else if (char === "]") {
      bracketCount--;
      if (bracketCount < 0) return { isValid: false, error: "Unmatched closing square bracket ']'" };
    }
  }

  if (braceCount !== 0) {
    return { isValid: false, error: `Unbalanced curly braces: ${braceCount > 0 ? braceCount + " unclosed '{'" : -braceCount + " extra '}'"}` };
  }
  if (parenCount !== 0) {
    return { isValid: false, error: `Unbalanced parentheses: ${parenCount > 0 ? parenCount + " unclosed '('" : -parenCount + " extra ')'"}` };
  }
  if (bracketCount !== 0) {
    return { isValid: false, error: `Unbalanced square brackets: ${bracketCount > 0 ? bracketCount + " unclosed '['" : -bracketCount + " extra ']'"}` };
  }

  // Ensure an App export or component is present
  const hasAppExport =
    /export\s+default\s+function\s+App\b/.test(trimmed) ||
    /export\s+default\s+App\b/.test(trimmed) ||
    /function\s+App\b/.test(trimmed) ||
    /const\s+App\s*=/.test(trimmed);

  if (!hasAppExport) {
    return { isValid: false, error: "Missing required 'App' component export" };
  }

  return { isValid: true };
}

/**
 * Transforms raw React code into a clean, self-contained `function App()` or `export default function App()`.
 * Strips dangerous Node.js built-ins, replaces relative imports with clean inline stubs,
 * and guarantees zero runtime preview crashes.
 */
export function sanitizeReactCode(rawCode: string): string {
  if (!rawCode || !rawCode.trim()) {
    return `import React from "react";\n\nexport default function App() {\n  return (\n    <div className="p-6 text-slate-400 text-center">No preview available</div>\n  );\n}\n`;
  }

  let code = rawCode.trim();

  // 1. Strip markdown code fences if present
  code = code.replace(/```(?:tsx|jsx|javascript|typescript|react|html)?\s*([\s\S]*?)```/gi, "$1");
  code = code.replace(/^```[a-z0-9_-]*\s*\n/i, "").replace(/\n```\s*$/i, "").trim();

  // 2. Strip dangerous Node.js built-ins
  for (const mod of DANGEROUS_NODE_MODULES) {
    const importRegex = new RegExp(`^\\s*import\\s+((?:(?!import\\b)[\\s\\S])*?)\\s+from\\s+['"](?:node:)?${mod}['"];?\\s*$`, "gm");
    code = code.replace(importRegex, `// [lot-sanitizer] Stripped dangerous Node.js built-in: ${mod}`);

    const requireRegex = new RegExp(`(?:const|let|var)\\s+[\\w\\s{},:]+\\s*=\\s*require\\(['"](?:node:)?${mod}['"]\\);?`, "g");
    code = code.replace(requireRegex, `/* stripped require("${mod}") */ null`);
  }

  // 3. Strip CSS/SCSS/LESS imports
  code = code.replace(/^\s*import\s+['"][^'"]+\.(?:css|scss|sass|less)['"];?\s*$/gm, "// [lot-sanitizer] Stripped local stylesheet import");

  // 4. Collect imported identifiers from relative / alias imports (e.g., ./components, ../utils, @/components/ui/card)
  const relativeImportRegex = /^\s*import\s+((?:(?!import\b)[\s\S])*?)\s+from\s+['"](?:\.{1,2}\/|@\/)[^'"]*['"];?\s*$/gm;
  const importedIdentifiers = new Set<string>();

  code = code.replace(relativeImportRegex, (_match, specifiers) => {
    const rawSpec = specifiers.trim();
    // Default import: import Foo from '...'
    if (/^[A-Za-z0-9_$]+$/.test(rawSpec)) {
      importedIdentifiers.add(rawSpec);
    } else {
      // Named imports: import { Foo, Bar as Baz } from '...'
      const namedMatch = rawSpec.match(/\{([\s\S]*?)\}/);
      if (namedMatch) {
        namedMatch[1].split(",").forEach((item: string) => {
          const parts = item.trim().split(/\s+as\s+/);
          const alias = parts[parts.length - 1].trim();
          if (alias) importedIdentifiers.add(alias);
        });
      }
      // Namespace import: import * as Foo from '...'
      const namespaceMatch = rawSpec.match(/\*\s+as\s+([A-Za-z0-9_$]+)/);
      if (namespaceMatch) {
        importedIdentifiers.add(namespaceMatch[1]);
      }
    }
    return `// [lot-sanitizer] Stripped relative import: ${rawSpec}`;
  });

  // 5. Generate inline stubs for stripped identifiers not already defined in the file
  const generatedStubs: string[] = [];
  for (const id of Array.from(importedIdentifiers)) {
    // Check if symbol is already defined in the code (e.g. function Id or const Id)
    const isDefined = new RegExp(`(?:function|const|let|var|class|type|interface)\\s+${id}\\b`).test(code);
    if (!isDefined) {
      if (KNOWN_UI_STUBS[id]) {
        generatedStubs.push(KNOWN_UI_STUBS[id]);
      } else if (id === "cn" || id === "classNames") {
        generatedStubs.push(`const ${id} = (...inputs: any[]) => inputs.filter(Boolean).join(" ");`);
      } else if (/date/i.test(id)) {
        generatedStubs.push(
          `const ${id} = (...args: any[]) => { try { const v = args[0]; if (v instanceof Date) return v.toLocaleDateString(); return String(v || ""); } catch { return ""; } };`
        );
      } else if (/^[A-Z]/.test(id)) {
        // Generic UI component stub
        generatedStubs.push(
          `const ${id} = ({ children, className = "", ...props }: any) => <div className={\`p-2.5 rounded-lg border border-white/5 bg-slate-800/40 \${className}\`} {...props}>{children || <span>${id}</span>}</div>;`
        );
      } else {
        // Generic helper function stub
        generatedStubs.push(`const ${id} = (...args: any[]) => (args[0] !== undefined ? (typeof args[0] === "object" ? "" : args[0]) : null);`);
      }
    }
  }

  // 6. Ensure React and Hook imports
  const usesHooks = /(?:useState|useEffect|useRef|useMemo|useCallback|useId)\s*\(/.test(code);
  const hasReactImport = /import\s+React\b/.test(code) || /import\s+\*\s+as\s+React\b/.test(code);

  let reactPreamble = "";
  if (!hasReactImport) {
    if (usesHooks) {
      reactPreamble = `import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";\n`;
    } else {
      reactPreamble = `import React from "react";\n`;
    }
  }

  // Check Lucide icons usage: if <IconName ... /> is used but not imported
  // Ensure lucide-react import exists if any JSX looks like an icon
  const hasLucideImport = /from\s+['"]lucide-react['"]/.test(code);
  if (!hasLucideImport) {
    const lucideMatches = code.match(/<([A-Z][A-Za-z0-9]+)\s+[^>]*\/>/g);
    if (lucideMatches && lucideMatches.length > 0) {
      // Find candidate icons
      const candidateIcons = new Set<string>();
      for (const m of lucideMatches) {
        const tagName = m.match(/<([A-Z][A-Za-z0-9]+)/)?.[1];
        if (
          tagName &&
          !importedIdentifiers.has(tagName) &&
          !new RegExp(`(?:function|const|let|var)\\s+${tagName}\\b`).test(code) &&
          tagName !== "App"
        ) {
          candidateIcons.add(tagName);
        }
      }
      if (candidateIcons.size > 0) {
        reactPreamble += `import { ${Array.from(candidateIcons).join(", ")} } from "lucide-react";\n`;
      }
    }
  }

  // Prepend stubs and preambles
  if (generatedStubs.length > 0) {
    code = `// --- Auto-injected Inline Stubs for Preview Sandbox ---\n` + generatedStubs.join("\n") + "\n\n" + code;
  }
  if (reactPreamble) {
    code = reactPreamble + code;
  }

  // 7. Guarantee root component App export
  // Scenario A: export default function XYZ() (where XYZ !== App)
  const defaultFuncMatch = code.match(/export\s+default\s+function\s+([A-Za-z0-9_]+)\b/);
  if (defaultFuncMatch) {
    const exportedName = defaultFuncMatch[1];
    if (exportedName !== "App") {
      // Convert `export default function XYZ` -> `function XYZ` and append `export default function App() { return <XYZ />; }`
      code = code.replace(/export\s+default\s+function\s+([A-Za-z0-9_]+)\b/, "function $1");
      code += `\n\nexport default function App() {\n  return <${exportedName} />;\n}\n`;
    }
  }
  // Scenario B: export default XYZ (named identifier export)
  else if (/export\s+default\s+([A-Za-z0-9_]+)\s*;?/.test(code)) {
    const namedExportMatch = code.match(/export\s+default\s+([A-Za-z0-9_]+)\s*;?/);
    const exportedName = namedExportMatch ? namedExportMatch[1] : "";
    if (exportedName && exportedName !== "App") {
      code = code.replace(/export\s+default\s+([A-Za-z0-9_]+)\s*;?/, "");
      code += `\n\nexport default function App() {\n  return <${exportedName} />;\n}\n`;
    }
  }
  // Scenario C: export default () => or export default function() (anonymous)
  else if (/export\s+default\s+(?:\(\)|function\s*\(\))/.test(code)) {
    code = code.replace(/export\s+default\s+(?:\(\)|function\s*\(\))/, "export default function App()");
  }
  // Scenario D: App exists, but lacks export default
  else if (/function\s+App\s*\(/.test(code) || /const\s+App\s*=/.test(code)) {
    if (!/export\s+default\s+App\b/.test(code)) {
      code += "\n\nexport default App;\n";
    }
  }
  // Scenario E: Naked JSX without component wrapper
  else {
    const trimmedCode = code.trim();
    if (trimmedCode.startsWith("<") && (trimmedCode.endsWith(">") || trimmedCode.endsWith(");"))) {
      code = `import React from "react";\n\nexport default function App() {\n  return (\n${trimmedCode}\n  );\n}\n`;
    } else {
      // Find candidate component declaration (e.g. function Calculator() or const Dashboard =)
      const candidateCompMatch = code.match(/(?:function\s+([A-Z][A-Za-z0-9_]*)|const\s+([A-Z][A-Za-z0-9_]*)\s*=)/);
      const compName = candidateCompMatch ? candidateCompMatch[1] || candidateCompMatch[2] : null;
      if (compName) {
        code += `\n\nexport default function App() {\n  return <${compName} />;\n}\n`;
      } else {
        // Fallback wrap inside App
        code += `\n\nexport default function App() {\n  return (\n    <div className="p-6 text-slate-100 font-sans">\n      <h2 className="text-xl font-bold mb-2">LOT Live Runtime</h2>\n      <p className="text-slate-400 text-sm">App mounted successfully.</p>\n    </div>\n  );\n}\n`;
      }
    }
  }

  return code.trim();
}

/**
 * Extracts React App artifact from LLM text/markdown response, sanitizes it, and validates it.
 */
export function extractReactArtifact(content: string): ReactAppArtifact | null {
  if (!content || typeof content !== "string") return null;

  // Search for code blocks: ```tsx, ```jsx, ```javascript, ```typescript, ```react
  const fenceRegex = /```(?:tsx|jsx|javascript|typescript|react)?\s*([\s\S]*?)```/gi;
  let rawCode: string | null = null;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(content)) !== null) {
    const candidate = match[1].trim();
    if (
      candidate.includes("import React") ||
      candidate.includes("export default") ||
      candidate.includes("function App") ||
      candidate.includes("return (") ||
      /<[A-Za-z0-9]+[\s>]/.test(candidate)
    ) {
      rawCode = candidate;
      break;
    }
  }

  // If no fence matched, check if entire content is React code
  if (!rawCode) {
    const trimmed = content.trim();
    if (
      trimmed.includes("import React") ||
      (trimmed.includes("export default function") && trimmed.includes("return")) ||
      (trimmed.startsWith("<") && trimmed.includes("</"))
    ) {
      rawCode = trimmed;
    }
  }

  if (!rawCode) return null;

  // Extract title from preceding headings or comments
  let title = "Interactive React App";
  const headingMatch = content.match(/#+\s+([^\n]+)/);
  if (headingMatch) {
    title = headingMatch[1].trim().replace(/[#*`_]/g, "");
  } else {
    const compNameMatch = rawCode.match(/(?:function|const)\s+([A-Z][A-Za-z0-9_]+)/);
    if (compNameMatch && compNameMatch[1] !== "App") {
      title = compNameMatch[1].replace(/([A-Z])/g, " $1").trim();
    }
  }

  const sanitizedCode = sanitizeReactCode(rawCode);
  const validation = validateReactCode(sanitizedCode);

  // Extract dependencies
  const dependencies: Record<string, string> = {
    react: "^18.2.0",
    "react-dom": "^18.2.0",
  };

  if (/['"]lucide-react['"]/.test(sanitizedCode)) {
    dependencies["lucide-react"] = "^0.344.0";
  }
  if (/['"]framer-motion['"]/.test(sanitizedCode)) {
    dependencies["framer-motion"] = "^11.0.0";
  }
  if (/['"]canvas-confetti['"]/.test(sanitizedCode)) {
    dependencies["canvas-confetti"] = "^1.9.0";
  }
  if (/['"]recharts['"]/.test(sanitizedCode)) {
    dependencies["recharts"] = "^2.12.0";
  }
  if (/['"]clsx['"]/.test(sanitizedCode)) {
    dependencies["clsx"] = "^2.1.0";
  }
  if (/['"]tailwind-merge['"]/.test(sanitizedCode)) {
    dependencies["tailwind-merge"] = "^2.2.0";
  }

  return {
    title,
    code: rawCode,
    sanitizedCode,
    dependencies,
    isValid: validation.isValid,
    validationError: validation.error,
  };
}

// ============================================================================
// 2. Structured PCB Specification Extraction & Deterministic SVG Preview
// ============================================================================

/**
 * Deterministically generates an interactive, high-detail SVG preview of a PCB Specification.
 */
export function generatePcbSvgPreview(spec: PcbSpecification): string {
  const { widthMm, heightMm, layers } = spec.boardDimensions;
  const scale = 10; // 10 px per mm
  const pad = 24;
  const boardWidth = widthMm * scale;
  const boardHeight = heightMm * scale;
  const svgWidth = boardWidth + pad * 2;
  const svgHeight = boardHeight + pad * 2;

  // Corner mounting holes (4mm diameter)
  const holeRadius = 2 * scale;
  const holeRing = 3.2 * scale;
  const cornerInset = 4 * scale;

  // Board Substrate & Grid
  const substrate = `
    <rect x="${pad}" y="${pad}" width="${boardWidth}" height="${boardHeight}" rx="14" fill="#0d2417" stroke="#1c4b31" stroke-width="3" />
    <defs>
      <pattern id="pcb-grid" width="20" height="20" patternUnits="userSpaceOnUse">
        <circle cx="2" cy="2" r="0.75" fill="#1b4d33" opacity="0.6" />
      </pattern>
    </defs>
    <rect x="${pad}" y="${pad}" width="${boardWidth}" height="${boardHeight}" rx="14" fill="url(#pcb-grid)" />
    <!-- Silkscreen border inset -->
    <rect x="${pad + 16}" y="${pad + 16}" width="${boardWidth - 32}" height="${boardHeight - 32}" rx="8" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="1.5" stroke-dasharray="6 4" />
  `;

  // Mounting Holes
  const holes = [
    { x: pad + cornerInset, y: pad + cornerInset },
    { x: pad + boardWidth - cornerInset, y: pad + cornerInset },
    { x: pad + cornerInset, y: pad + boardHeight - cornerInset },
    { x: pad + boardWidth - cornerInset, y: pad + boardHeight - cornerInset },
  ]
    .map(
      (h) => `
    <circle cx="${h.x}" cy="${h.y}" r="${holeRing}" fill="none" stroke="#d97706" stroke-width="2.5" />
    <circle cx="${h.x}" cy="${h.y}" r="${holeRadius}" fill="#050a07" />
  `
    )
    .join("");

  // Map components by designator for trace calculations
  const compMap = new Map<string, PcbComponent>();
  spec.components.forEach((c) => compMap.set(c.designator, c));

  // Render Nets (Copper Traces)
  let tracesSvg = "";
  spec.nets.forEach((net, netIdx) => {
    const isTopLayer = netIdx % 2 === 0;
    const strokeColor = isTopLayer ? "#ef4444" : "#3b82f6";
    const strokeDash = isTopLayer ? "" : 'stroke-dasharray="6 3"';

    const points: Array<{ x: number; y: number }> = [];
    net.pins.forEach((pinStr) => {
      const [des] = pinStr.split(".");
      const comp = compMap.get(des);
      if (comp) {
        const cx = pad + comp.x * scale;
        const cy = pad + comp.y * scale;
        points.push({ x: cx, y: cy });
      }
    });

    if (points.length >= 2) {
      let pathD = `M ${points[0].x} ${points[0].y}`;
      for (let i = 1; i < points.length; i++) {
        // Orthogonal routing point
        const midX = points[i].x;
        const midY = points[i - 1].y;
        pathD += ` L ${midX} ${midY} L ${points[i].x} ${points[i].y}`;
      }
      tracesSvg += `
        <path d="${pathD}" fill="none" stroke="${strokeColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.8" ${strokeDash}>
          <title>Net: ${net.name}</title>
        </path>
      `;
    }
  });

  // Render Components
  let componentsSvg = "";
  spec.components.forEach((comp) => {
    const cx = pad + comp.x * scale;
    const cy = pad + comp.y * scale;
    const pkg = (comp.package || "").toUpperCase();

    // Surface Mount IC / MCU (QFN, SOIC, DIP, BGA)
    if (pkg.includes("QFN") || pkg.includes("MCU") || pkg.includes("SOIC") || pkg.includes("ESP") || pkg.includes("IC")) {
      const w = 18 * scale;
      const h = 18 * scale;
      componentsSvg += `
        <g transform="rotate(${comp.rotation || 0}, ${cx}, ${cy})">
          <!-- Chip Body -->
          <rect x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" rx="3" fill="#181d22" stroke="#475569" stroke-width="1.5" />
          <!-- Pin 1 Dot -->
          <circle cx="${cx - w / 2 + 5}" cy="${cy - h / 2 + 5}" r="2.5" fill="#f8fafc" />
          <!-- Edge Contact Pads -->
          <rect x="${cx - w / 2 - 4}" y="${cy - h / 2 + 6}" width="4" height="6" fill="#f59e0b" />
          <rect x="${cx - w / 2 - 4}" y="${cy + h / 2 - 12}" width="4" height="6" fill="#f59e0b" />
          <rect x="${cx + w / 2}" y="${cy - h / 2 + 6}" width="4" height="6" fill="#f59e0b" />
          <rect x="${cx + w / 2}" y="${cy + h / 2 - 12}" width="4" height="6" fill="#f59e0b" />
          <!-- Silkscreen Label -->
          <text x="${cx}" y="${cy}" text-anchor="middle" fill="#ffffff" font-size="12" font-family="monospace" font-weight="bold">${comp.designator}</text>
          <text x="${cx}" y="${cy + 13}" text-anchor="middle" fill="#94a3b8" font-size="9" font-family="sans-serif">${comp.value || comp.package}</text>
        </g>
      `;
    }
    // Resistors & Capacitors (0805, 0603, 1206)
    else if (pkg.includes("0805") || pkg.includes("0603") || pkg.includes("1206") || comp.designator.startsWith("R") || comp.designator.startsWith("C")) {
      const isCap = comp.designator.startsWith("C");
      const bodyColor = isCap ? "#854d0e" : "#3f1d0b";
      componentsSvg += `
        <g transform="rotate(${comp.rotation || 0}, ${cx}, ${cy})">
          <!-- Body -->
          <rect x="${cx - 10}" y="${cy - 5}" width="20" height="10" rx="1.5" fill="${bodyColor}" stroke="#78350f" stroke-width="1" />
          <!-- Silver End Terminals -->
          <rect x="${cx - 13}" y="${cy - 6}" width="4" height="12" fill="#cbd5e1" />
          <rect x="${cx + 9}" y="${cy - 6}" width="4" height="12" fill="#cbd5e1" />
          <!-- Label -->
          <text x="${cx}" y="${cy - 9}" text-anchor="middle" fill="#f8fafc" font-size="9" font-family="monospace">${comp.designator}</text>
          <text x="${cx}" y="${cy + 16}" text-anchor="middle" fill="#cbd5e1" font-size="8" font-family="sans-serif">${comp.value}</text>
        </g>
      `;
    }
    // Diodes / LEDs
    else if (comp.designator.startsWith("D") || pkg.includes("LED")) {
      componentsSvg += `
        <g transform="rotate(${comp.rotation || 0}, ${cx}, ${cy})">
          <circle cx="${cx}" cy="${cy}" r="7" fill="#10b981" stroke="#047857" stroke-width="1.5" opacity="0.9" />
          <circle cx="${cx}" cy="${cy}" r="3" fill="#ffffff" opacity="0.8" />
          <text x="${cx}" y="${cy + 16}" text-anchor="middle" fill="#f8fafc" font-size="9" font-family="monospace">${comp.designator}</text>
        </g>
      `;
    }
    // USB-C / Connectors / Headers
    else {
      componentsSvg += `
        <g transform="rotate(${comp.rotation || 0}, ${cx}, ${cy})">
          <rect x="${cx - 16}" y="${cy - 10}" width="32" height="20" rx="3" fill="#334155" stroke="#94a3b8" stroke-width="1.5" />
          <line x1="${cx - 10}" y1="${cy}" x2="${cx + 10}" y2="${cy}" stroke="#f59e0b" stroke-width="2" />
          <text x="${cx}" y="${cy - 13}" text-anchor="middle" fill="#f8fafc" font-size="9" font-family="monospace">${comp.designator} (${comp.package})</text>
        </g>
      `;
    }
  });

  // Header & Footer Silkscreen Text
  const headerText = `
    <text x="${pad + 20}" y="${pad + 12}" fill="#ffffff" font-size="13" font-family="sans-serif" font-weight="bold">${spec.title}</text>
    <text x="${pad + boardWidth - 20}" y="${pad + 12}" text-anchor="end" fill="#94a3b8" font-size="10" font-family="monospace">${widthMm}x${heightMm}mm | ${layers}-LAYER FR4</text>
    <text x="${pad + boardWidth - 20}" y="${pad + boardHeight + 16}" text-anchor="end" fill="#475569" font-size="9" font-family="monospace">LOT EDA ENGINE</text>
  `;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="100%" height="100%" style="background:#090d0b; border-radius:12px;">${substrate}${holes}${tracesSvg}${componentsSvg}${headerText}</svg>`;
}

/**
 * Extracts structured PCB JSON specifications from LLM response text or code fences.
 */
export function extractPcbSpecification(content: string): PcbSpecification | null {
  if (!content || typeof content !== "string") return null;

  let rawJson: any = null;

  // 1. Try matching JSON/PCB code fences
  const jsonFenceRegex = /```(?:json|pcb|pcb-json|circuit)?\s*(\{[\s\S]*?\})\s*```/gi;
  let match: RegExpExecArray | null;
  while ((match = jsonFenceRegex.exec(content)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && (parsed.components || parsed.boardDimensions || parsed.board || parsed.nets)) {
        rawJson = parsed;
        break;
      }
    } catch {
      // Continue searching
    }
  }

  // 2. Try XML/Tag format <pcb_spec>...</pcb_spec>
  if (!rawJson) {
    const tagMatch = content.match(/<pcb_spec>([\s\S]*?)<\/pcb_spec>/i);
    if (tagMatch) {
      try {
        rawJson = JSON.parse(tagMatch[1].trim());
      } catch {
        // Fallback
      }
    }
  }

  // 3. Try parsing bare JSON object if content contains key markers
  if (!rawJson) {
    const bareJsonMatch = content.match(/\{(?:[^{}]|(\{[^{}]*\}))*\}/);
    if (bareJsonMatch) {
      try {
        const candidate = JSON.parse(bareJsonMatch[0]);
        if (candidate.components || candidate.boardDimensions || candidate.nets) {
          rawJson = candidate;
        }
      } catch {
        // Fallback
      }
    }
  }

  // 4. Try parsing TSCircuit TSX or Markdown list of hardware
  if (!rawJson) {
    const hasPcbKeywords = /(?:pcb|printed circuit board|schematic|boardDimensions|components|nets|0805|qfn)/i.test(content);
    if (!hasPcbKeywords) return null;

    // Build synthesized spec from textual descriptions
    const titleMatch = content.match(/(?:#+\s*([^\n]+)|title[:=]\s*["']?([^"'\n]+))/i);
    const title = titleMatch ? (titleMatch[1] || titleMatch[2]).trim() : "Custom PCB Breakout";

    // Detect components from bullet points: - U1: ESP32-S3 (QFN-48) at (30, 20)
    const components: PcbComponent[] = [];
    const compRegex = /(?:[-*]|\d+\.)\s*([URCDJ]\d+)\s*[:=]\s*([^(\n,]+)(?:\(([^)]+)\))?(?:.*?at\s*\(?(\d+)[,\s]+(\d+)\)?)?/gi;
    let compMatch: RegExpExecArray | null;

    while ((compMatch = compRegex.exec(content)) !== null) {
      components.push({
        designator: compMatch[1].toUpperCase(),
        value: (compMatch[2] || "").trim(),
        package: (compMatch[3] || (compMatch[1].startsWith("U") ? "QFN-48" : "0805")).trim(),
        x: compMatch[4] ? parseInt(compMatch[4], 10) : 15 + components.length * 10,
        y: compMatch[5] ? parseInt(compMatch[5], 10) : 20,
        rotation: 0,
      });
    }

    if (components.length > 0) {
      rawJson = {
        title,
        boardDimensions: { widthMm: 60, heightMm: 40, layers: 2 },
        components,
        nets: [
          { name: "VCC", pins: components.map((c) => `${c.designator}.1`).slice(0, 3) },
          { name: "GND", pins: components.map((c) => `${c.designator}.2`).slice(0, 3) },
        ],
      };
    }
  }

  if (!rawJson) return null;

  // Normalize structure into PcbSpecification
  const widthMm =
    typeof rawJson.boardDimensions?.widthMm === "number"
      ? rawJson.boardDimensions.widthMm
      : typeof rawJson.board?.width === "number"
      ? rawJson.board.width
      : 60;

  const heightMm =
    typeof rawJson.boardDimensions?.heightMm === "number"
      ? rawJson.boardDimensions.heightMm
      : typeof rawJson.board?.height === "number"
      ? rawJson.board.height
      : 40;

  const layers =
    typeof rawJson.boardDimensions?.layers === "number"
      ? rawJson.boardDimensions.layers
      : typeof rawJson.board?.layers === "number"
      ? rawJson.board.layers
      : 2;

  const normalizedComponents: PcbComponent[] = Array.isArray(rawJson.components)
    ? rawJson.components.map((c: any, idx: number) => ({
        designator: String(c.designator || c.id || c.name || `U${idx + 1}`).toUpperCase(),
        package: String(c.package || c.footprint || "0805"),
        value: String(c.value || c.val || c.name || ""),
        x: typeof c.x === "number" ? c.x : 10 + (idx % 4) * 12,
        y: typeof c.y === "number" ? c.y : 10 + Math.floor(idx / 4) * 12,
        rotation: typeof c.rotation === "number" ? c.rotation : 0,
      }))
    : [];

  const normalizedNets: PcbNet[] = Array.isArray(rawJson.nets)
    ? rawJson.nets.map((n: any, idx: number) => ({
        name: String(n.name || n.net || `NET_${idx + 1}`),
        pins: Array.isArray(n.pins)
          ? n.pins.map((p: any) => (typeof p === "string" ? p : `${p.component}.${p.pin}`))
          : [],
      }))
    : [];

  const spec: PcbSpecification = {
    title: String(rawJson.title || "Custom PCB Hardware Design"),
    boardDimensions: { widthMm, heightMm, layers },
    components: normalizedComponents,
    nets: normalizedNets,
  };

  spec.svgPreview = rawJson.svgPreview || generatePcbSvgPreview(spec);
  return spec;
}

// ============================================================================
// 3. Autonomous Action Payload Extraction
// ============================================================================

/**
 * Extracts structured autonomous action payloads across food_ordering, ticket_booking,
 * flight_booking, calendar, and code_patch services.
 */
export function extractAutonomousAction(content: string): AutonomousActionPayload | null {
  if (!content || typeof content !== "string") return null;

  let rawAction: any = null;

  // 1. Try code fences ```json, ```action, ```action-payload
  const actionFenceRegex = /```(?:json|action|action-payload|action_payload)?\s*(\{[\s\S]*?\})\s*```/gi;
  let match: RegExpExecArray | null;

  while ((match = actionFenceRegex.exec(content)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (
        parsed &&
        (parsed.service ||
          parsed.actionName ||
          parsed.restaurant ||
          parsed.flightNumber ||
          parsed.eventTitle ||
          parsed.event ||
          parsed.targetFile)
      ) {
        rawAction = parsed;
        break;
      }
    } catch {
      // Continue
    }
  }

  // 2. Try XML tags <action_payload>...</action_payload> or <action>...</action>
  if (!rawAction) {
    const xmlMatch = content.match(/<(?:action_payload|action|autonomous_action)>([\s\S]*?)<\/(?:action_payload|action|autonomous_action)>/i);
    if (xmlMatch) {
      try {
        rawAction = JSON.parse(xmlMatch[1].trim());
      } catch {
        // Continue
      }
    }
  }

  // 3. Identify and normalize service
  let service: AutonomousActionPayload["service"] | null = null;
  let actionName = "execute_action";
  let parameters: Record<string, any> = {};
  let estimatedCost: string | undefined;

  if (rawAction) {
    const svcRaw = String(rawAction.service || "").toLowerCase();
    const actionRaw = String(rawAction.actionName || rawAction.action || "").toLowerCase();

    if (svcRaw.includes("food") || actionRaw.includes("food") || rawAction.restaurant) {
      service = "food_ordering";
      actionName = rawAction.actionName || "order_food";
      parameters = {
        restaurant: rawAction.restaurant || rawAction.parameters?.restaurant || "Paradise Biryani",
        items: rawAction.items || rawAction.parameters?.items || [{ name: "Chicken Biryani", qty: 1, price: 350 }],
        address: rawAction.address || rawAction.deliveryAddress || rawAction.parameters?.address || "Delivery Address on File",
        payment: rawAction.payment || rawAction.paymentMethod || "UPI / Card",
        total: rawAction.total || rawAction.totalInr || 350,
      };
      estimatedCost = rawAction.estimatedCost || `₹${parameters.total}`;
    } else if (svcRaw.includes("ticket") || actionRaw.includes("ticket") || rawAction.event || rawAction.venue) {
      service = "ticket_booking";
      actionName = rawAction.actionName || "book_tickets";
      parameters = {
        event: rawAction.event || rawAction.eventTitle || rawAction.parameters?.event || "Concert / Movie",
        venue: rawAction.venue || rawAction.parameters?.venue || "Main Auditorium",
        date: rawAction.date || rawAction.showtime || rawAction.parameters?.date || new Date().toISOString().split("T")[0],
        seats: rawAction.seats || rawAction.parameters?.seats || ["A1", "A2"],
        category: rawAction.category || rawAction.tier || "Standard",
      };
      estimatedCost = rawAction.estimatedCost || (rawAction.totalInr ? `₹${rawAction.totalInr}` : "₹1,200");
    } else if (svcRaw.includes("flight") || actionRaw.includes("flight") || rawAction.flightNumber || rawAction.origin) {
      service = "flight_booking";
      actionName = rawAction.actionName || "book_flight";
      parameters = {
        origin: rawAction.origin || rawAction.parameters?.origin || "HYD",
        destination: rawAction.destination || rawAction.parameters?.destination || "BLR",
        date: rawAction.date || rawAction.departureDate || rawAction.parameters?.date || "2026-12-01",
        airline: rawAction.airline || rawAction.parameters?.airline || "IndiGo",
        flightNumber: rawAction.flightNumber || rawAction.parameters?.flightNumber || "6E-512",
        passenger: rawAction.passenger || rawAction.passengers || "Passenger",
        cabinClass: rawAction.cabinClass || "Economy",
      };
      estimatedCost = rawAction.estimatedCost || (rawAction.totalInr ? `₹${rawAction.totalInr}` : "₹4,500");
    } else if (svcRaw.includes("calendar") || actionRaw.includes("calendar") || rawAction.startTime || rawAction.attendees) {
      service = "calendar";
      actionName = rawAction.actionName || "schedule_meeting";
      parameters = {
        title: rawAction.title || rawAction.eventTitle || rawAction.parameters?.title || "Project Sync",
        startTime: rawAction.startTime || rawAction.parameters?.startTime || new Date().toISOString(),
        endTime: rawAction.endTime || rawAction.parameters?.endTime || new Date(Date.now() + 3600000).toISOString(),
        attendees: rawAction.attendees || rawAction.parameters?.attendees || ["team@lot.io"],
        location: rawAction.location || rawAction.parameters?.location || "Google Meet",
      };
    } else if (svcRaw.includes("patch") || actionRaw.includes("patch") || rawAction.targetFile || rawAction.diff) {
      service = "code_patch";
      actionName = rawAction.actionName || "apply_code_patch";
      parameters = {
        targetFile: rawAction.targetFile || rawAction.filePath || rawAction.parameters?.targetFile || "index.ts",
        diff: rawAction.diff || rawAction.patch || rawAction.parameters?.diff || "",
        description: rawAction.description || rawAction.parameters?.description || "Code update",
      };
    }
  }

  // 4. Fallback to Natural Language Detection if no code fence JSON
  if (!service) {
    // Food Ordering natural language
    const foodMatch = content.match(/(?:order(?:ed|ing)?\s+food|biryani|restaurant|zomato|swiggy)\s+from\s+([A-Za-z0-9\s'&]+)/i);
    if (foodMatch) {
      service = "food_ordering";
      actionName = "order_food";
      parameters = {
        restaurant: foodMatch[1].trim(),
        items: [{ name: "Order Items", qty: 1, price: 540 }],
        address: "User Address on File",
        payment: "UPI / Card on file",
        total: 540,
      };
      estimatedCost = "₹540";
    }

    // Flight Booking natural language
    const flightMatch = content.match(/flight\s+([A-Z0-9-]+)?\s*from\s+([A-Za-z]+)\s+to\s+([A-Za-z]+)/i);
    if (flightMatch) {
      service = "flight_booking";
      actionName = "book_flight";
      parameters = {
        airline: "IndiGo",
        flightNumber: flightMatch[1] || "6E-204",
        origin: flightMatch[2],
        destination: flightMatch[3],
        date: "2026-12-15",
        passenger: "Primary Traveler",
        cabinClass: "Economy",
      };
      estimatedCost = "₹5,200";
    }

    // Ticket Booking natural language
    const ticketMatch = content.match(/tickets?\s+for\s+([A-Za-z0-9\s]+?)\s+at\s+([A-Za-z0-9\s]+)/i);
    if (ticketMatch) {
      service = "ticket_booking";
      actionName = "book_tickets";
      parameters = {
        event: ticketMatch[1].trim(),
        venue: ticketMatch[2].trim(),
        date: "2026-11-20",
        seats: ["F10", "F11"],
        category: "Gold",
      };
      estimatedCost = "₹1,500";
    }

    // Calendar natural language
    const calendarMatch = content.match(/schedule(?:d)?\s+(?:meeting|call|sync)\s+["']?([^"'\n]+?)["']?\s+(?:on|at)\s+([^\n]+)/i);
    if (calendarMatch) {
      service = "calendar";
      actionName = "schedule_meeting";
      parameters = {
        title: calendarMatch[1].trim(),
        startTime: calendarMatch[2].trim(),
        endTime: "1 hour later",
        attendees: ["colleague@company.com"],
        location: "Virtual Room",
      };
    }

    // Code Patch natural language
    const patchMatch = content.match(/(?:apply|create)\s+patch\s+(?:to|for)\s+([A-Za-z0-9_./-]+)/i);
    if (patchMatch) {
      service = "code_patch";
      actionName = "apply_code_patch";
      parameters = {
        targetFile: patchMatch[1].trim(),
        diff: "@@ -1 +1 @@\n-// old code\n+// updated code",
        description: "Apply automated code patch",
      };
    }
  }

  if (!service) return null;

  return {
    service,
    actionName,
    parameters,
    status: "pending_review",
    estimatedCost,
  };
}

/**
 * Adapter helper for Canvas components (AutonomousActionCard) requiring ActionCardPayload structure.
 */
export function extractAutonomousActionPayload(content: string): any {
  const action = extractAutonomousAction(content);
  if (!action) return null;

  const tierMap: Record<string, string> = {
    food_ordering: "SAFE_READ",
    ticket_booking: "SAFE_READ",
    flight_booking: "SAFE_READ",
    calendar: "SAFE_READ",
    code_patch: "WORKSPACE_WRITE",
  };

  return {
    id: `act_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    service: action.service,
    title: action.actionName.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    task: `Execute ${action.service}: ${JSON.stringify(action.parameters)}`,
    status: action.status,
    tier: tierMap[action.service] || "SAFE_READ",
    requiresApproval: true,
    actions: [
      {
        id: "step_1",
        description: `Verify and dispatch ${action.service} parameters`,
        type: action.service === "code_patch" ? "patch" : "browser",
        target: action.parameters.targetFile || action.parameters.restaurant || action.parameters.event,
        status: "pending",
      },
    ],
    parameters: action.parameters,
    estimatedCost: action.estimatedCost,
  };
}

// ============================================================================
// 4. Autonomous Coding Agent ReAct Loop (LotCodeEngine Class)
// ============================================================================

interface ParsedAction {
  thought: string;
  name: string;
  path?: string;
  query?: string;
  search?: string;
  replace?: string;
  patch?: string;
  content?: string;
  startLine?: number;
  endLine?: number;
  maxResults?: number;
  includeRepoMap?: boolean;
  isRegex?: boolean;
  caseSensitive?: boolean;
  command?: string;
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  role?: string;
  targetFiles?: string[];
  maxIterations?: number;
  rawArgs?: Record<string, any>;
  body: string;
  parsed: boolean;
}

const PROTOCOL = `You are LOT CODE, an autonomous software engineer working inside a live code workspace.

LANGUAGE POLICY:
- Respond strictly in English only (no Hinglish or non-English prose) in all thoughts, tool calls, observations, and final summaries.

Work in a loop. On EACH turn reply with EXACTLY ONE action, in this format and nothing else:

<thought>one or two sentences of reasoning in English</thought>
<action name="ACTION" path="..." query="...">
BODY
</action>

Standard 5-tool interface (plus finish):
- read_file     path="..." [startLine="1" endLine="200"] — read a file with 1-based line numbers. Always read an existing file before editing it.
- search_code   query="..." [path="..." maxResults="50" includeRepoMap="true" isRegex="false"] — search the codebase (ripgrep/regex + optional AST repo map ranking).
- edit_file     path="..." — create or modify a file. BODY may be one or more SEARCH/REPLACE blocks:
<<<<<<< SEARCH
exact existing lines
=======
replacement lines
>>>>>>> REPLACE
  (or unified diff hunks, or full file content when creating a new file).
- run_bash      command="..." [cwd="." timeoutMs="15000"] — execute a bounded command in the workspace (requires approval in gated modes).
- spawn_subagent role="researcher|coder|security_auditor" [targetFiles="a.ts,b.ts" maxIterations="4"] — delegate a focused subtask to an isolated subagent context window; BODY is the English task prompt.
- finish        — BODY is a concise English summary of everything you changed and how to verify it.

Legacy aliases also accepted: list_files, search, create_file.

Rules:
- One <action> per reply for writes/commands, or multiple read-only calls (read_file / search_code) batched in one reply.
- Always call read_file on an existing file before calling edit_file on it.
- Complete, runnable code only. No "// TODO" or "// rest of code" placeholders. Include types and error handling.
- When the task is done, call finish. Do not keep going.`;

function extractBalancedJsonObjectFromIndex(text: string, braceStart: number): string | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = braceStart; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escaped = true;
      continue;
    }
    if (ch === "\"") {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          return text.slice(braceStart, i + 1);
        }
      }
    }
  }
  return undefined;
}

function extractAttr(attrs: string, key: string): string | undefined {
  // Handle JSON-wrapped attribute values even when inner quotes are unescaped (`name="{"toolName":"edit_file",...}"`)
  const jsonStartMatch = attrs.match(new RegExp(`(?:^|\\s)${key}\\s*=\\s*["']?(\\{)`, "i"));
  if (jsonStartMatch && typeof jsonStartMatch.index === "number") {
    const braceIdx = attrs.indexOf("{", jsonStartMatch.index);
    if (braceIdx !== -1) {
      const balanced = extractBalancedJsonObjectFromIndex(attrs, braceIdx);
      if (balanced) return balanced;
    }
  }
  const dq = attrs.match(new RegExp(`(?:^|\\s)${key}\\s*=\\s*"([^"]*)"`, "i"));
  if (dq) return dq[1];
  const sq = attrs.match(new RegExp(`(?:^|\\s)${key}\\s*=\\s*'([^']*)'`, "i"));
  if (sq) return sq[1];
  return undefined;
}

function parseOptionalInt(val?: string): number | undefined {
  if (val === undefined || val === "") return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

function parseOptionalBool(val?: string): boolean | undefined {
  if (val === undefined || val === "") return undefined;
  const low = val.trim().toLowerCase();
  if (low === "true" || low === "1") return true;
  if (low === "false" || low === "0") return false;
  return undefined;
}

function repairRelaxedJson(rawJson: string): Record<string, any> | null {
  const trimmed = rawJson.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, any>)
      : null;
  } catch {
    let out = "";
    let inString = false;
    let escaped = false;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\" && inString) {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === "\"") {
        inString = !inString;
        out += ch;
        continue;
      }
      if (inString) {
        if (ch === "\n") {
          out += "\\n";
          continue;
        }
        if (ch === "\r") {
          out += "\\r";
          continue;
        }
        if (ch === "\t") {
          out += "\\t";
          continue;
        }
      }
      out += ch;
    }
    const noTrailingComma = out.replace(/,\s*([}\]])/g, "$1");
    try {
      const parsed = JSON.parse(noTrailingComma);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, any>)
        : null;
    } catch {
      return null;
    }
  }
}

export function stripInternalAgentMarkup(text: string): string {
  return String(text || "")
    .replace(/<(?:thought|thinking|think)>[\s\S]*?(?:<\/(?:thought|thinking|think)>|$)/gi, "")
    .replace(/<\/(?:thought|thinking|think)>/gi, "")
    .replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/gi, "")
    .replace(/<\/tool_call>/gi, "")
    .replace(/<action\b[^>]*>[\s\S]*?(?:<\/action>|$)/gi, "")
    .replace(/<\/action>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseSingleToolCallPayload(
  rawJson: string,
  thought: string,
  depth = 0
): ParsedAction | null {
  const payload = repairRelaxedJson(rawJson);
  if (!payload) return null;
  const outerArgs = (payload.args || payload.arguments || payload.input || {}) as Record<string, any>;
  const rawName = String(
    payload.toolName || payload.toolname || payload.tool_name || payload.name || ""
  ).trim();
  if (!rawName) return null;

  if (rawName.startsWith("{") && depth < 3) {
    const unwrapped = parseSingleToolCallPayload(rawName, thought, depth + 1);
    if (unwrapped) {
      const mergedArgs =
        outerArgs && typeof outerArgs === "object" && !Array.isArray(outerArgs)
          ? { ...(unwrapped.rawArgs || {}), ...outerArgs }
          : unwrapped.rawArgs;
      return {
        ...unwrapped,
        path: unwrapped.path ?? mergedArgs?.path,
        content: unwrapped.content ?? mergedArgs?.content,
        rawArgs: mergedArgs,
        body: unwrapped.body || String(mergedArgs?.content ?? mergedArgs?.patch ?? mergedArgs?.prompt ?? ""),
      };
    }
  }

  const recoveredJsonName = rawName.startsWith("{")
    ? rawName.match(/"(?:toolName|toolname|tool_name|name)"\s*:\s*"([A-Za-z0-9_-]+)"/i)?.[1]?.trim()
    : undefined;
  if (recoveredJsonName) {
    const recoveredPath = rawName.match(/"path"\s*:\s*"([^"\r\n]+)"/i)?.[1];
    const fallbackBody = String(outerArgs?.content ?? outerArgs?.patch ?? payload.body ?? "");
    return {
      thought,
      name: recoveredJsonName.toLowerCase(),
      path: outerArgs?.path ?? recoveredPath,
      rawArgs: outerArgs && typeof outerArgs === "object" && !Array.isArray(outerArgs) ? outerArgs : {},
      body: fallbackBody,
      parsed: Boolean(fallbackBody.trim() || outerArgs?.path || recoveredPath),
    };
  }

  let name = rawName.toLowerCase();
  const args = outerArgs;
  let inferredPath = args.path;
  if (
    !inferredPath &&
    /\.(?:html?|css|scss|tsx?|jsx?|mjs|cjs|json|py|md|svg)$/i.test(rawName) &&
    (args.content !== undefined || payload.body !== undefined)
  ) {
    inferredPath = rawName;
    name = "edit_file";
  }
  return {
    thought,
    name,
    path: inferredPath,
    query: args.query,
    search: args.search,
    replace: args.replace,
    patch: args.patch,
    content: args.content,
    startLine: args.startLine,
    endLine: args.endLine,
    maxResults: args.maxResults,
    includeRepoMap: args.includeRepoMap,
    isRegex: args.isRegex,
    caseSensitive: args.caseSensitive,
    command: args.command,
    cwd: args.cwd,
    timeoutMs: args.timeoutMs,
    maxOutputBytes: args.maxOutputBytes,
    role: args.role,
    targetFiles: Array.isArray(args.targetFiles) ? args.targetFiles : undefined,
    maxIterations: args.maxIterations,
    rawArgs: args && typeof args === "object" && !Array.isArray(args) ? args : {},
    body: String(args.content ?? args.patch ?? args.prompt ?? payload.body ?? ""),
    parsed: true,
  };
}

function parseSingleXmlAction(attrs: string, rawBody: string, thought: string): ParsedAction {
  const body = (rawBody || "").replace(/^\n/, "").replace(/\n\s*$/, "");
  const rawName = (extractAttr(attrs, "name") || "").trim();
  if (rawName.startsWith("{")) {
    const unwrapped = parseSingleToolCallPayload(rawName, thought);
    if (unwrapped) return unwrapped;
  }
  const nameMatch =
    rawName.startsWith("{")
      ? rawName.match(/"(?:toolName|toolname|tool_name|name)"\s*:\s*"([A-Za-z0-9_-]+)"/i)
      : null;
  const recoveredXmlName = nameMatch?.[1]?.trim();
  if (recoveredXmlName) {
    const recoveredPath = rawName.match(/"path"\s*:\s*"([^"\r\n]+)"/i)?.[1];
    return {
      thought,
      name: recoveredXmlName.toLowerCase(),
      path: recoveredPath ?? extractAttr(attrs, "path"),
      body,
      parsed: Boolean(body.trim() || recoveredPath),
    };
  }

  let name = rawName.toLowerCase();
  let inferredPath = extractAttr(attrs, "path");
  if (
    !inferredPath &&
    /\.(?:html?|css|scss|tsx?|jsx?|mjs|cjs|json|py|md|svg)$/i.test(rawName) &&
    body.trim().length > 0
  ) {
    inferredPath = rawName;
    name = "edit_file";
  }
  const targetFilesAttr =
    extractAttr(attrs, "targetFiles") ?? extractAttr(attrs, "target_files") ?? extractAttr(attrs, "files");

  return {
    thought,
    name,
    path: inferredPath,
    query: extractAttr(attrs, "query"),
    search: extractAttr(attrs, "search"),
    replace: extractAttr(attrs, "replace"),
    startLine: parseOptionalInt(
      extractAttr(attrs, "startLine") ?? extractAttr(attrs, "start_line") ?? extractAttr(attrs, "start")
    ),
    endLine: parseOptionalInt(
      extractAttr(attrs, "endLine") ?? extractAttr(attrs, "end_line") ?? extractAttr(attrs, "end")
    ),
    maxResults: parseOptionalInt(extractAttr(attrs, "maxResults") ?? extractAttr(attrs, "max_results")),
    includeRepoMap: parseOptionalBool(
      extractAttr(attrs, "includeRepoMap") ?? extractAttr(attrs, "include_repo_map")
    ),
    isRegex: parseOptionalBool(
      extractAttr(attrs, "isRegex") ?? extractAttr(attrs, "is_regex") ?? extractAttr(attrs, "regex")
    ),
    caseSensitive: parseOptionalBool(
      extractAttr(attrs, "caseSensitive") ?? extractAttr(attrs, "case_sensitive")
    ),
    command: extractAttr(attrs, "command") ?? extractAttr(attrs, "cmd"),
    cwd: extractAttr(attrs, "cwd"),
    timeoutMs: parseOptionalInt(extractAttr(attrs, "timeoutMs") ?? extractAttr(attrs, "timeout_ms")),
    maxOutputBytes: parseOptionalInt(
      extractAttr(attrs, "maxOutputBytes") ?? extractAttr(attrs, "max_output_bytes")
    ),
    role: extractAttr(attrs, "role"),
    targetFiles: targetFilesAttr
      ? targetFilesAttr
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined,
    maxIterations: parseOptionalInt(
      extractAttr(attrs, "maxIterations") ?? extractAttr(attrs, "max_iterations")
    ),
    rawArgs: (() => {
      try {
        const trimmed = body.trim();
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
          const parsedJson = JSON.parse(trimmed);
          if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
            return parsedJson as Record<string, any>;
          }
        }
      } catch {}
      return undefined;
    })(),
    body,
    parsed: true,
  };
}

export function parseActions(reply: string): ParsedAction[] {
  const thoughtMatch = reply.match(/<(?:thought|thinking)>([\s\S]*?)<\/(?:thought|thinking)>/i);
  const thought = thoughtMatch
    ? thoughtMatch[1].replace(/<\/?(?:thought|thinking|think)>/gi, "").trim()
    : "";

  const results: ParsedAction[] = [];

  // 1. Collect all structured <tool_call>{...}</tool_call> blocks (or unclosed trailing block at EOF)
  const toolCallGlobal = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/gi;
  let tcMatch: RegExpExecArray | null;
  while ((tcMatch = toolCallGlobal.exec(reply)) !== null) {
    const parsed = parseSingleToolCallPayload(tcMatch[1], results.length === 0 ? thought : "");
    if (parsed) results.push(parsed);
  }
  if (results.length > 0) {
    return results;
  }

  // 2. Collect all XML <action name="..." ...>BODY</action> blocks safely (ignoring `>` inside {...} or quotes)
  const lowerReply = reply.toLowerCase();
  let scanIdx = 0;
  while (scanIdx < reply.length) {
    const openStart = lowerReply.indexOf("<action", scanIdx);
    if (openStart === -1) break;
    const afterKeyword = reply[openStart + 7];
    if (afterKeyword && !/\s|>/.test(afterKeyword)) {
      scanIdx = openStart + 7;
      continue;
    }
    let braceDepth = 0;
    let inString = false;
    let stringQuote = "";
    let escaped = false;
    let tagEnd = -1;
    for (let k = openStart + 7; k < reply.length; k++) {
      const ch = reply[k];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\" && inString) {
        escaped = true;
        continue;
      }
      if (!inString && (ch === "\"" || ch === "'")) {
        // Inside JSON attribute values `{...}`, double quotes delimit JSON strings
        inString = true;
        stringQuote = ch;
        continue;
      }
      if (inString && ch === stringQuote && braceDepth === 0) {
        inString = false;
        stringQuote = "";
        continue;
      }
      if (inString && stringQuote === "\"" && ch === "\"" && braceDepth > 0) {
        // Check whether a `{...}` JSON block follows the outer `name="` attribute
        const nextChar = reply[k + 1] || "";
        if ((nextChar === " " || nextChar === ">" || nextChar === "\n") && braceDepth === 0) {
          inString = false;
          stringQuote = "";
        }
      }
      if (ch === "{") braceDepth++;
      else if (ch === "}" && braceDepth > 0) braceDepth--;
      else if (ch === ">" && braceDepth === 0 && !inString) {
        tagEnd = k;
        break;
      }
    }
    if (tagEnd === -1) break;
    const closeStart = lowerReply.indexOf("</action>", tagEnd + 1);
    if (closeStart === -1) break;
    const attrs = reply.slice(openStart + 7, tagEnd);
    const body = reply.slice(tagEnd + 1, closeStart);
    results.push(parseSingleXmlAction(attrs, body, results.length === 0 ? thought : ""));
    scanIdx = closeStart + "</action>".length;
  }
  if (results.length > 0) {
    return results;
  }

  const hasUnparsedToolMarkup = /<(?:tool_call|action)\b/i.test(reply);
  if (hasUnparsedToolMarkup) {
    return [{ thought, name: "malformed", body: stripInternalAgentMarkup(reply), parsed: false }];
  }

  return [{ thought, name: "finish", body: stripInternalAgentMarkup(reply), parsed: false }];
}

function parseAction(reply: string): ParsedAction {
  return parseActions(reply)[0];
}

const READ_ONLY_BATCH_ACTIONS = new Set([
  "read_file",
  "search_code",
  "search",
  "list_files",
  "query_graph",
]);

function buildStructuredCodingHunks(
  filePath: string,
  originalContent: string,
  finalContent: string,
  patchSource: string | undefined,
  status: CodingHunkStatus
): CodingDiffHunk[] {
  if (patchSource && /<<<<<<<\s*SEARCH/i.test(patchSource)) {
    const parsed = parseSearchReplaceHunks(patchSource, filePath);
    if (parsed.length > 0) {
      return parsed.map((h, idx) => ({
        id: h.id || `hunk-${filePath}-${idx}-${Date.now().toString(36)}`,
        filePath,
        hunkIndex: idx,
        searchBlock: h.searchBlock,
        replaceBlock: h.replaceBlock,
        oldLines: h.searchBlock ? h.searchBlock.split(/\r?\n/) : [],
        newLines: h.replaceBlock ? h.replaceBlock.split(/\r?\n/) : [],
        matchedRange: h.matchedRange,
        matchType: h.matchType || "exact",
        confidence: h.confidence ?? 1.0,
        status,
      }));
    }
  }
  return buildCodingDiffHunks(filePath, originalContent, finalContent, status);
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more chars truncated)` : text;
}

const PRE_CONTEXT_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "onto", "your",
  "fix", "add", "update", "edit", "make", "change", "create", "remove", "file",
  "files", "code", "function", "method", "class", "please", "need", "should",
  "when", "where", "what", "how", "using", "check", "verify", "test", "tests",
]);

function extractPromptKeywords(prompt: string, targetFiles?: string[]): string[] {
  const tokens = new Set<string>();
  const addTextTokens = (text: string) => {
    for (const raw of text.split(/[^a-zA-Z0-9_]+/)) {
      if (!raw || raw.length < 2) continue;
      const lower = raw.toLowerCase();
      if (!PRE_CONTEXT_STOPWORDS.has(lower)) tokens.add(lower);
      // Split camelCase boundaries (e.g. buildRepoMap -> build, repo, map)
      const camelParts = raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/\s+/);
      for (const part of camelParts) {
        const lp = part.toLowerCase();
        if (lp.length >= 2 && !PRE_CONTEXT_STOPWORDS.has(lp)) tokens.add(lp);
      }
      for (const sub of lower.split("_")) {
        if (sub.length >= 2 && !PRE_CONTEXT_STOPWORDS.has(sub)) tokens.add(sub);
      }
    }
  };
  addTextTokens(prompt || "");
  if (Array.isArray(targetFiles)) {
    for (const tf of targetFiles) addTextTokens(tf);
  }
  return Array.from(tokens).slice(0, 32);
}

/**
 * Generates AST RepoMap and ranks relevant files & symbols against the user's task
 * and targetFiles for injection into turn context (index >= 1, never mutating index-0 systemPrompt).
 */
async function buildSpeculativeRepoContext(
  prompt: string,
  targetFiles: string[] | undefined,
  fileList: string[],
  ws: AgentWorkspace
): Promise<{
  formattedMap: string;
  rankedFiles: string[];
  speculativeHints: string;
}> {
  let formattedMap = "";
  let topSymbols: TopSymbolSummary[] = [];

  try {
    const wsFiles = await ws.getWorkspaceFiles();
    const structured: Record<string, { path: string; content: string }> = {};
    for (const [p, content] of Object.entries(wsFiles)) {
      structured[p] = { path: p, content };
    }
    const repoResult = generateRepoMap(structured, { maxTokens: 1500 });
    formattedMap = repoResult.formattedMap;
    topSymbols = repoResult.topSymbols;
  } catch {
    if (ws instanceof VirtualWorkspace) {
      formattedMap = ws.generateRepoMap();
    }
  }

  const keywords = extractPromptKeywords(prompt, targetFiles);
  const targetSet = new Set((targetFiles || []).map((f) => f.replace(/\\/g, "/").replace(/^\.\//, "")));

  const fileSymbolBonus = new Map<string, number>();
  const scoredSymbols = topSymbols
    .map((sym) => {
      const symNameLower = sym.name.toLowerCase();
      const shortName = symNameLower.includes(".") ? symNameLower.split(".").pop() || symNameLower : symNameLower;
      const sigLower = sym.signature.toLowerCase();
      const pathLower = sym.filePath.toLowerCase();
      let score = sym.pageRank * 10;
      if (targetSet.has(sym.filePath)) score += 50;
      for (const kw of keywords) {
        if (shortName === kw || symNameLower === kw) score += 30;
        else if (symNameLower.includes(kw)) score += 15;
        if (pathLower.includes(kw)) score += 12;
        if (sigLower.includes(kw)) score += 6;
      }
      const prevBonus = fileSymbolBonus.get(sym.filePath) ?? 0;
      if (score > prevBonus) fileSymbolBonus.set(sym.filePath, score);
      return { sym, score };
    })
    .sort((a, b) => b.score - a.score);

  const scoredFiles = fileList
    .map((filePath, idx) => {
      const clean = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
      const pathLower = clean.toLowerCase();
      let score = fileSymbolBonus.get(clean) ?? 0;
      if (targetSet.has(clean)) score += 60;
      for (const kw of keywords) {
        if (pathLower.includes(kw)) score += 14;
      }
      return { filePath, score, idx };
    })
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  const rankedFiles = scoredFiles.map((f) => f.filePath);
  const topHintFiles = scoredFiles.filter((f) => f.score > 0).slice(0, 6);
  const topHintSymbols = scoredSymbols.filter((s) => s.score > 0).slice(0, 10);

  const hintLines: string[] = [];
  if (topHintFiles.length > 0) {
    hintLines.push(
      `Likely relevant files: ${topHintFiles.map((f) => f.filePath).join(", ")}`
    );
  }
  if (topHintSymbols.length > 0) {
    hintLines.push("Top ranked symbols:");
    for (const { sym } of topHintSymbols) {
      hintLines.push(`- [${sym.kind}] ${sym.signature} (${sym.filePath})`);
    }
  }

  const speculativeHints = hintLines.length > 0 ? clip(hintLines.join("\n"), 1200) : "";
  return { formattedMap, rankedFiles, speculativeHints };
}

function formatSearchCodeObservation(
  query: string,
  searchRes: Awaited<ReturnType<typeof searchCodeTool>>
): string {
  if (searchRes.error) {
    return `Search error: ${searchRes.error}`;
  }
  const lines = searchRes.matches.map((r) => `${r.path}:${r.line}: ${r.text}`);
  const meta = `total_count=${searchRes.total_count}, truncated=${searchRes.truncated}`;
  const symInfo =
    searchRes.repoMapSymbols && searchRes.repoMapSymbols.length
      ? `\nTop RepoMap symbols: ${searchRes.repoMapSymbols
          .slice(0, 5)
          .map((s) => `${s.filePath}#${s.name}`)
          .join(", ")}`
      : "";
  return lines.length
    ? `${lines.join("\n")}\n(${meta})${symInfo}`
    : `No matches for "${query}" (${meta}).`;
}

function getReadOnlyToolArgs(act: ParsedAction, normalizedTool: string): Record<string, unknown> {
  if (normalizedTool === "read_file") {
    return { path: act.path || "", startLine: act.startLine, endLine: act.endLine };
  }
  if (normalizedTool === "search_code") {
    return {
      query: act.query || "",
      path: act.path,
      maxResults: act.maxResults,
      includeRepoMap: act.includeRepoMap,
      isRegex: act.isRegex,
    };
  }
  if (normalizedTool === "query_graph") {
    return { target: act.path || act.query || "" };
  }
  return {};
}

function getReadOnlyToolMessage(act: ParsedAction, normalizedTool: string): string {
  if (normalizedTool === "read_file") return `Reading ${act.path || ""}`;
  if (normalizedTool === "search_code") return `Searching for "${act.query || ""}"`;
  if (normalizedTool === "query_graph") return `Querying AST graph for "${act.path || act.query || ""}"`;
  return "Listing workspace files";
}

export class LotCodeEngine {
  // Standardized 5-Tool Schemas
  static tools = STANDARD_TOOL_SCHEMAS;

  // Static Bridge Methods
  static extractReactArtifact = extractReactArtifact;
  static sanitizeReactCode = sanitizeReactCode;
  static sanitizeReactApp = (raw: string): SanitizedReactArtifact => ({
    cleanCode: sanitizeReactCode(raw),
    hasAppExport: true,
    warnings: [],
  });
  static validateReactCode = validateReactCode;
  static extractPcbSpecification = extractPcbSpecification;
  static generatePcbSvgPreview = generatePcbSvgPreview;
  static extractAutonomousAction = extractAutonomousAction;
  static extractAutonomousActionPayload = extractAutonomousActionPayload;

  // ReAct Task Loop
  static async runTask(config: LotCodeRunConfig): Promise<LotCodeRunResult> {
    const startTime = Date.now();
    const steps: AgentStepEvent[] = [];
    const streamEvents: CodingStreamEvent[] = [];
    const generatedDiffs: LotCodeRunResult["generatedDiffs"] = [];
    const appliedPatches: PatchResult[] = [];

    const modeConfig = LOT_MODES[config.mode] || LOT_MODES.act;
    const allowWrite = modeConfig.allowFileWrite;
    const autoApply = config.autoApply ?? config.mode === "auto";
    const maxIterations = Math.max(1, Math.min(config.maxIterations ?? 10, 16));
    const totalBudgetMs = config.totalBudgetMs ?? 90000;

    let mcpRouteMap = new Map<string, McpToolRouteEntry>();
    let mcpOpenAiTools: OpenAIMcpToolDefinition[] = [];
    if (hasEnabledMcpConfig(config.mcpConfig)) {
      try {
        const discovery = await discoverMcpToolsForConfig(config.mcpConfig, { timeoutMs: 8000 });
        mcpRouteMap = discovery.routeMap;
        mcpOpenAiTools = discovery.openAiTools;
      } catch {
        // Remote MCP discovery failure must not abort the coding loop
      }
    }

    const resolvedSessionId =
      config.sessionId || config.transactionId || `lot_session_${Date.now()}`;
    const resolvedHfToken = config.hfToken || config.mcpConfig?.hfToken;
    const preTriage = triageCodingTask({
      prompt: config.prompt,
      mode: config.mode,
      targetFiles: config.targetFiles,
    });

    let nativeFallbackFlag = false;
    const useMcpCodeMode = Boolean(
      mcpOpenAiTools.length > 0 &&
        (config.mcpConfig?.codeMode === true || (config.mcpConfig?.codeMode !== false && mcpOpenAiTools.length > 5))
    );
    const mcpToolsForModel = useMcpCodeMode ? [buildMcpCodeModeTool(mcpOpenAiTools)] : mcpOpenAiTools;
    const allowedMcpTools = new Set<string>([
      ...(useMcpCodeMode ? [MCP_CODE_EXEC_TOOL_NAME] : []),
      ...Array.from(mcpRouteMap.keys()).map((k) => k.toLowerCase()),
      ...Array.from(mcpRouteMap.values()).map((v) => v.originalName.toLowerCase()),
    ]);

    const defaultPerCallTimeoutMs = Math.min(28000, Math.max(8000, totalBudgetMs));
    const complete =
      config.complete ??
      (config.useNativeTools
        ? createLotCodeCompleteAdapter({
            extraTools: mcpToolsForModel,
            parallelToolCalls: true,
            temperature: 0.2,
            maxTokens: 6144,
            timeoutMs: defaultPerCallTimeoutMs,
            totalTimeoutMs: Math.min(48000, totalBudgetMs),
            sessionId: resolvedSessionId,
            reasoningEffort: preTriage.recommendedEffort,
            hfToken: resolvedHfToken,
            onTelemetry: (meta) => {
              if (meta.fallbackUsed) nativeFallbackFlag = true;
            },
          })
        : (messages: ChatMessage[]) =>
            completeWithModel(messages, {
              temperature: 0.2,
              maxTokens: 3072,
              timeoutMs: defaultPerCallTimeoutMs,
            }));

    const repairComplete =
      config.complete ??
      (config.useNativeTools
        ? async (messages: ChatMessage[]) => {
            const res = await completeWithNativeTools({
              messages,
              tools: [],
              temperature: 0.1,
              maxTokens: 2048,
              timeoutMs: defaultPerCallTimeoutMs,
              totalTimeoutMs: Math.min(24000, totalBudgetMs),
              sessionId: resolvedSessionId,
              reasoningEffort: "low",
              hfToken: resolvedHfToken,
              allowSchemaFallback: false,
            });
            return res.content;
          }
        : (messages: ChatMessage[]) =>
            completeWithModel(messages, {
              temperature: 0.1,
              maxTokens: 2048,
              timeoutMs: defaultPerCallTimeoutMs,
            }));

    let callSeq = 0;
    const nextCallId = (toolName: string) => `call_${++callSeq}_${toolName}`;

    const emitStream = (streamEvent: CodingStreamEvent) => {
      streamEvents.push(streamEvent);
      config.onStreamEvent?.(streamEvent);
    };

    const emit = (event: Omit<AgentStepEvent, "timestamp">) => {
      const timestamp = Date.now();
      const full: AgentStepEvent = { ...event, timestamp };
      steps.push(full);
      config.onEvent?.(full);

      // Mirror onto canonical CodingStreamEvent channel additively
      switch (full.type) {
        case "plan_step":
          if (full.step) {
            emitStream({ type: "plan_step", step: full.step, timestamp });
          }
          break;
        case "thought":
          emitStream({ type: "thought", message: full.message, timestamp });
          break;
        case "tool_call":
          emitStream({
            type: "tool_call",
            callId: full.callId || nextCallId(full.toolName || "tool"),
            toolName: full.toolName || "tool",
            toolArgs: full.toolArgs,
            message: full.message,
            timestamp,
          });
          break;
        case "tool_result":
          emitStream({
            type: "tool_result",
            callId: full.callId || `call_${callSeq}_${full.toolName || "tool"}`,
            toolName: full.toolName || "tool",
            ok: full.ok ?? true,
            outputSummary: full.outputSummary ?? full.message,
            message: full.message,
            timestamp,
          });
          break;
        case "diff_hunk":
          if (full.patch && full.hunk) {
            emitStream({
              type: "diff_hunk",
              patch: full.patch,
              hunk: full.hunk,
              message: full.message,
              timestamp,
            });
          }
          break;
        case "diff_generated":
          if (full.diffBlock) {
            emitStream({
              type: "diff_generated",
              message: full.message,
              diffBlock: full.diffBlock,
              verification: full.verification,
              timestamp,
            });
          }
          break;
        case "verification":
          if (full.verification) {
            emitStream({
              type: "verification",
              message: full.message,
              verification: full.verification,
              timestamp,
            });
          }
          break;
        case "checkpoint":
          if (full.checkpoint) {
            emitStream({
              type: "checkpoint",
              checkpoint: full.checkpoint,
              timestamp,
            });
          }
          break;
        case "hitl_request":
          emitStream({
            type: "hitl_request",
            requestId: full.requestId || `hitl_${timestamp}`,
            toolName: full.toolName || "edit_file",
            target: full.target || "",
            reason: full.reason || full.message,
            policyRule: full.policyRule || "STAGE_2_CONFIRMATION_REQUIRED",
            timestamp,
          });
          break;
        case "error":
          emitStream({ type: "error", message: full.message, recoverable: true, timestamp });
          break;
        case "done":
          emitStream({
            type: "done",
            message: full.message,
            summary: full.summary,
            checkpoint: full.checkpoint,
            timestamp,
          });
          break;
      }
    };

    const ws: AgentWorkspace = isAgentWorkspace(config.workspace)
      ? config.workspace
      : new VirtualWorkspace(config.workspace);

    const readFiles = new Set<string>();
    const rb = config.rollbackManager ?? globalRollbackManager;
    const transactionId = config.transactionId ?? rb.beginTransaction();
    const txSnapshotIds: string[] = [];
    const txFiles = new Set<string>();
    let latestCheckpoint: CodingCheckpointRef | undefined;

    const recordAndEmitCheckpoint = (
      snapshotId: string | undefined,
      filePath: string,
      label: string
    ): CodingCheckpointRef => {
      if (snapshotId) {
        rb.recordTransactionSnapshot(transactionId, snapshotId);
        if (!txSnapshotIds.includes(snapshotId)) {
          txSnapshotIds.push(snapshotId);
        }
      }
      if (filePath) {
        txFiles.add(filePath);
      }
      const checkpoint: CodingCheckpointRef = {
        transactionId,
        snapshotIds: [...txSnapshotIds],
        label,
        createdAt: Date.now(),
        files: Array.from(txFiles),
      };
      latestCheckpoint = checkpoint;
      emit({
        type: "checkpoint",
        message: `Checkpoint ${checkpoint.transactionId} (${checkpoint.files.length} file(s))`,
        checkpoint,
      });
      return checkpoint;
    };

    const boundedRepairCallback = createBoundedRepairCallback({
      complete: repairComplete,
      maxRepairAttempts: 2,
      onRepairAttempt: (ctx) => {
        emit({
          type: "thought",
          message: `Running bounded self-heal repair attempt ${ctx.attempt}/2 on ${ctx.filePath} (${ctx.failedStage})`,
        });
      },
      onRepairResult: (res) => {
        if (!res.applied && res.reason) {
          emit({
            type: "thought",
            message: `Repair attempt ${res.attempt} on ${res.filePath} skipped: ${res.reason}`,
          });
        }
      },
    });

    const toolCtx: ToolContext = {
      workspace: ws,
      readFiles,
      rollbackManager: rb,
      mode: config.mode,
      stage2Confirmed: config.stage2Confirmed ?? autoApply,
      approvalToken: config.approvalToken,
      complete,
      depth: 0,
      maxSubagentDepth: 1,
      onEvent: emit,
    };

    emit({
      type: "plan_step",
      message: "Inspect workspace & build context map",
      step: { id: "step-inspect", label: "Inspect workspace & build context map", status: "running" },
    });

    emit({
      type: "thought",
      message: `LOT CODE started in ${modeConfig.name} (${config.mode}). ${
        allowWrite
          ? autoApply
            ? "Changes apply automatically."
            : "Changes need your approval."
          : "Read-only: proposing changes only."
      }${nativeFallbackFlag ? " (compatibility mode)" : ""}`,
    });

    // F11: Hierarchical AGENTS.md / LOT.md instruction auto-discovery
    const discovered = await discoverInstructions({
      workspace: ws,
      workspaceRoot: ws.mode === "local" ? ws.rootDir : undefined,
      targetFiles: config.targetFiles,
    });

    const fileList = await ws.listFiles();
    const {
      formattedMap: rawRepoMap,
      rankedFiles,
      speculativeHints: repoSpeculativeHints,
    } = await buildSpeculativeRepoContext(config.prompt, config.targetFiles, fileList, ws);

    const triage = triageCodingTask({
      prompt: config.prompt,
      mode: config.mode,
      targetFiles: config.targetFiles,
      workspaceFileCount: fileList.length,
    });
    const triageSpecHint =
      `STAGE 1 TRIAGE & SPEC (${triage.scope}, reasoning_effort=${triage.recommendedEffort}): ${triage.specSummary}\n` +
      `Graph tool available: <action name="query_graph" path="<symbolOrFile>"></action> (finds AST callers & dependencies).`;

    const learnedSkillBlock =
      Array.isArray(config.learnedHints) && config.learnedHints.length > 0
        ? `VERIFIED CODING SKILLS FROM PRIOR SESSIONS:\n${config.learnedHints
            .slice(0, 4)
            .map((rule, idx) => `${idx + 1}. ${String(rule).slice(0, 240)}`)
            .join("\n")}`
        : "";
    const speculativeHints = [triageSpecHint, learnedSkillBlock, repoSpeculativeHints]
      .filter(Boolean)
      .join("\n\n");

    const repoMap = clip(rawRepoMap, 4000);
    const displayedFiles =
      rankedFiles.length > 120
        ? [...rankedFiles.slice(0, 120), `... (+${rankedFiles.length - 120} more files)`]
        : rankedFiles;
    const targetHint =
      config.targetFiles && config.targetFiles.length
        ? `\n\nThe user points you at these files first: ${config.targetFiles.join(", ")}.`
        : "";

    const virtualWorkspaceRule =
      ws.mode === "virtual" || fileList.length === 0
        ? `\n\nWORKSPACE RULE: Virtual workspace creates parent directories automatically when calling edit_file — NEVER call run_bash with "mkdir" or shell setup commands, and NEVER call run_bash or spawn_subagent to check whether newly created files exist (staged edits are already tracked and visible via read_file/list_files). MULTI-FILE OVERRIDE FOR VIRTUAL APPS: Emit multiple edit_file calls (for example index.html, style.css, AND script.js) together in ONE single reply so all required files are created cleanly within serverless time limits. Always create any JS logic file (e.g. script.js) referenced by index.html before calling finish.`
        : "";
    const modeHint =
      (!allowWrite
        ? `\n\nMODE CONSTRAINT: Active mode is "${config.mode}" (read-only). Do NOT call run_bash or edit_file. Use only read_file, search_code, query_graph, spawn_subagent (researcher or security_auditor), and finish.`
        : "") + virtualWorkspaceRule;

    const mcpHint =
      mcpOpenAiTools.length > 0
        ? useMcpCodeMode
          ? `\n\nCONNECTED REMOTE MCP TOOLS (${mcpOpenAiTools.length}, Code Mode active):\n` +
            `${formatMcpCodeModeDirectory(mcpRouteMap, 25)}\n` +
            `Use \`mcp_code_exec\` with \`{"calls":[{"tool":"<name>","args":{...}}]}\` to invoke connected MCP tools cleanly in a batch (max 6 calls).`
          : `\n\nCONNECTED REMOTE MCP TOOLS (${mcpOpenAiTools.length}):\n` +
            mcpOpenAiTools
              .slice(0, 20)
              .map((t) => `- ${t.function.name}: ${t.function.description.slice(0, 140)}`)
              .join("\n") +
            `\nYou may invoke any connected MCP tool via <tool_call>{"toolName":"<name>","args":{...}}</tool_call> or <action name="<name>">{...json args...}</action>.`
        : "";

    emit({
      type: "plan_step",
      message: "Workspace context ready",
      step: { id: "step-inspect", label: "Inspect workspace & build context map", status: "done" },
    });
    emit({
      type: "plan_step",
      message: "Execute engineering loop",
      step: { id: "step-execute", label: "Analyze files & synthesize verified changes", status: "running" },
    });

    // F12: Keep PROTOCOL byte-identical at index 0; place instructions/hints/summaries at index >= 1
    const history: ChatMessage[] = [
      {
        role: "user",
        content:
          `TASK:\n${config.prompt}\n\n` +
          `WORKSPACE FILES (${fileList.length}):\n${displayedFiles.join("\n") || "(empty workspace)"}\n\n` +
          `REPOSITORY MAP:\n${repoMap || "(no symbols indexed yet)"}` +
          targetHint +
          modeHint +
          mcpHint +
          `\n\nBegin. Reply with an action in English (batch multiple read_file/search_code calls when inspecting multiple targets).`,
      },
    ];
    let rollingSummary = "";

    let summary = "";
    let success = false;
    let malformedStreak = 0;
    let iterations = 0;
    let traceRegatherCount = 0;
    const failuresByFile = new Map<string, number>();
    const alreadyRolledBackFiles = new Set<string>();
    const stagedFileContents = new Map<string, string>();
    let latestVerification: DiffVerificationSummary | undefined;
    let lastTurnToolSignature = "";
    let consecutiveIdenticalTurns = 0;

    const buildActionSignature = (act: ParsedAction): string =>
      JSON.stringify({
        name: act.name,
        path: act.path || "",
        query: act.query || "",
        command: act.command || "",
        search: (act.search || "").slice(0, 120),
        replace: (act.replace || "").slice(0, 120),
        rawArgs: act.rawArgs || null,
        body: act.body ? act.body.slice(0, 180) : "",
      });

    const executeReadOnlyAction = async (
      act: ParsedAction,
      normalizedBatchTool: string,
      callId: string,
      batchArgs: Record<string, unknown>,
      clipLimit: number,
      prefixLabel?: string
    ): Promise<string> => {
      const label = prefixLabel ? `${prefixLabel} ` : "";
      const hitlBatch = evaluateTwoStage(
        { toolName: normalizedBatchTool, args: batchArgs, thought: act.thought || actionThoughtForTurn },
        { mode: config.mode, workspaceRoot: ws.rootDir }
      );
      if (hitlBatch.decision === "DENY") {
        const deniedMsg = `Action blocked by HITL Guard (${hitlBatch.policyRule}): ${hitlBatch.reason}`;
        emit({
          type: "tool_result",
          callId,
          toolName: normalizedBatchTool,
          ok: false,
          outputSummary: deniedMsg,
          message: deniedMsg,
        });
        return `${label}${normalizedBatchTool}: ${deniedMsg}`;
      }

      try {
        if (normalizedBatchTool === "list_files") {
          const diskFiles = await ws.listFiles();
          const mergedSet = new Set([...diskFiles, ...stagedFileContents.keys()]);
          const files = Array.from(mergedSet).sort();
          const summaryMsg = `${files.length} file(s)`;
          emit({
            type: "tool_result",
            callId,
            toolName: "list_files",
            ok: true,
            outputSummary: summaryMsg,
            message: summaryMsg,
          });
          return `${label}list_files:\n${files.length ? files.map((f) => (stagedFileContents.has(f) && !diskFiles.includes(f) ? `${f} (staged awaiting approval)` : f)).join("\n") : "(workspace is empty)"}`;
        }
        if (normalizedBatchTool === "read_file") {
          const fp = act.path || "";
          const canonicalFp = normalizeToolPath(fp, ws.mode);
          const stagedContent = stagedFileContents.get(canonicalFp);
          if (stagedContent !== undefined) {
            const allLines = stagedContent.split(/\r?\n/);
            const sLine = Math.max(1, act.startLine ?? 1);
            const eLine = Math.min(allLines.length, act.endLine ?? allLines.length);
            const sliced = allLines
              .slice(sLine - 1, eLine)
              .map((line, idx) => `${sLine + idx} | ${line}`)
              .join("\n");
            readFiles.add(canonicalFp);
            const msg = `Read ${canonicalFp} (staged, ${allLines.length} lines)`;
            emit({
              type: "tool_result",
              callId,
              toolName: "read_file",
              ok: true,
              outputSummary: msg,
              message: msg,
            });
            const obs = clip(sliced, clipLimit);
            return prefixLabel ? `${label}read_file(${fp}):\n${obs}` : obs;
          }
          const readRes = await readFileTool(
            { path: fp, startLine: act.startLine, endLine: act.endLine },
            toolCtx
          );
          const msg = readRes.found
            ? `Read ${readRes.filePath} (${readRes.totalLines} lines)`
            : `Missing ${fp}`;
          emit({
            type: "tool_result",
            callId,
            toolName: "read_file",
            ok: readRes.found,
            outputSummary: msg,
            message: msg,
          });
          const obs = readRes.found
            ? clip(readRes.content, clipLimit)
            : `${readRes.error || `File not found: ${fp}`}. If "${fp}" is a new file you are creating, do NOT read it first — call edit_file directly with path="${fp}" and full runnable content.`;
          return prefixLabel ? `${label}read_file(${fp}):\n${obs}` : obs;
        }
        if (normalizedBatchTool === "query_graph") {
          const target = act.path || act.query || "";
          const wsFiles = { ...(await ws.getWorkspaceFiles()), ...Object.fromEntries(stagedFileContents) };
          const structured: Record<string, { path: string; content: string }> = {};
          for (const [p, content] of Object.entries(wsFiles)) {
            structured[p] = { path: p, content };
          }
          const graphRes = querySymbolGraph(structured, { target });
          const summaryMsg = `${graphRes.focalNodes.length} symbol(s), ${graphRes.callers.length} caller(s), ${graphRes.dependencies.length} dep(s)`;
          emit({
            type: "tool_result",
            callId,
            toolName: "query_graph",
            ok: true,
            outputSummary: summaryMsg,
            message: summaryMsg,
          });
          return prefixLabel
            ? `${label}query_graph("${target}"):\n${clip(graphRes.formattedSummary, clipLimit)}`
            : clip(graphRes.formattedSummary, clipLimit);
        }
        const q = act.query || "";
        const searchRes = await searchCodeTool(
          {
            query: q,
            path: act.path,
            maxResults: act.maxResults ?? 15,
            includeRepoMap: act.includeRepoMap,
            isRegex: act.isRegex,
            caseSensitive: act.caseSensitive,
          },
          toolCtx
        );
        const msg = searchRes.error
          ? `Search error: ${searchRes.error}`
          : `${searchRes.matches.length}/${searchRes.total_count} match(es)`;
        emit({
          type: "tool_result",
          callId,
          toolName: "search_code",
          ok: !searchRes.error,
          outputSummary: msg,
          message: msg,
        });
        const formatted = formatSearchCodeObservation(q, searchRes);
        const compressedObs =
          formatted.length > 2600
            ? compressToolObservation(formatted, q, 2600).text
            : formatted;
        return prefixLabel ? `${label}search_code("${q}"):\n${compressedObs}` : compressedObs;
      } catch (batchErr: any) {
        const errMsg = batchErr?.message || "Read-only tool call failed";
        if (!prefixLabel) {
          emit({ type: "error", message: errMsg });
        }
        emit({
          type: "tool_result",
          callId,
          toolName: normalizedBatchTool,
          ok: false,
          outputSummary: errMsg,
          message: normalizedBatchTool === "read_file" ? `Error reading ${act.path || ""}` : errMsg,
        });
        return `${label}${normalizedBatchTool} error: ${errMsg}`;
      }
    };

    let actionThoughtForTurn = "";

    for (let i = 0; i < maxIterations; i++) {
      if (Date.now() - startTime > totalBudgetMs) {
        emit({
          type: "done",
          message: `Stopped after ${iterations} step(s): time budget reached. Partial changes are shown above.`,
        });
        summary = summary || "Stopped early on the time budget; review the changes proposed so far.";
        break;
      }
      iterations = i + 1;

      const ctxWindow = buildFastInfiniteContext(PROTOCOL, history, rollingSummary, {
        discoveredInstructions: discovered.mergedPrompt,
        volatileContext: speculativeHints,
      });
      const hasPostMsg = Boolean(
        discovered.mergedPrompt.trim() ||
          ctxWindow.updatedSummary.trim() ||
          speculativeHints.trim()
      );
      const keptCount = ctxWindow.optimizedMessages.length - 1 - (hasPostMsg ? 1 : 0);
      if (keptCount > 0 && keptCount < history.length) {
        history.splice(0, history.length - keptCount);
      }
      rollingSummary = ctxWindow.updatedSummary;

      let reply: string;
      try {
        reply = await complete(ctxWindow.optimizedMessages);
      } catch (err: any) {
        emit({ type: "error", message: `Model call failed: ${err?.message || "unknown error"}` });
        summary = "The coding model could not be reached. No changes were applied.";
        break;
      }

      const actions = parseActions(reply);
      const primaryAction = actions[0];
      const cleanTurnThought = primaryAction.thought
        .replace(/<\/?(?:thought|thinking|think)>/gi, "")
        .trim();
      actionThoughtForTurn = cleanTurnThought;
      if (cleanTurnThought) emit({ type: "thought", message: cleanTurnThought });
      history.push({ role: "assistant", content: reply });

      if (!primaryAction.parsed) {
        malformedStreak++;
        if (malformedStreak >= 2 || primaryAction.name === "finish") {
          const cleanFallback = stripInternalAgentMarkup(primaryAction.body);
          summary =
            cleanFallback ||
            (generatedDiffs.length > 0
              ? `Prepared ${generatedDiffs.length} workspace file change(s). Review diffs and preview in LOT CODE.`
              : "Finished.");
          success = true;
          emit({
            type: "plan_step",
            message: "Engineering loop finished",
            step: { id: "step-execute", label: "Analyze files & synthesize verified changes", status: "done" },
          });
          emit({ type: "done", message: summary, summary, checkpoint: latestCheckpoint });
          break;
        }
        history.push({
          role: "user",
          content: "<observation>Your previous tool call/action block had malformed JSON or XML and could not be executed. Re-emit a valid JSON tool call or valid XML <action name=\"...\"> block with properly escaped strings.</observation>",
        });
        continue;
      }
      malformedStreak = 0;

      // OpenCode-style Doom-Loop Guard: abort 3 consecutive identical non-finish tool turns
      const nonFinishActions = actions.filter((a) => a.parsed && a.name !== "finish");
      if (nonFinishActions.length > 0) {
        const turnSig = nonFinishActions.map(buildActionSignature).join("|");
        if (turnSig === lastTurnToolSignature) {
          consecutiveIdenticalTurns++;
        } else {
          lastTurnToolSignature = turnSig;
          consecutiveIdenticalTurns = 1;
        }
        if (consecutiveIdenticalTurns >= 3) {
          const repeatedTool = nonFinishActions[0].name;
          const loopMsg = `Doom-loop guard triggered: "${repeatedTool}" was called 3 consecutive times with identical inputs.`;
          emit({ type: "thought", message: loopMsg });
          emit({ type: "tool_result", toolName: repeatedTool, ok: false, message: loopMsg });
          history.push({
            role: "user",
            content: `<observation>DOOM-LOOP GUARD: ${loopMsg} Stop repeating this exact call. Inspect a different file/symbol with query_graph/search_code, change your patch approach, or call <action name="finish"> with what you have verified.</observation>`,
          });
          continue;
        }
      }

      // Execute actions: contiguous runs of >= 2 read-only tools execute concurrently via Promise.all;
      // write/exec/subagent/MCP/finish actions execute strictly sequentially & HITL-gated.
      const turnObservations: string[] = [];
      let didFinish = false;
      let actionIdx = 0;

      while (actionIdx < actions.length) {
        const batchStart = actionIdx;
        while (
          actionIdx < actions.length &&
          actions[actionIdx].parsed &&
          READ_ONLY_BATCH_ACTIONS.has(actions[actionIdx].name)
        ) {
          actionIdx++;
        }

        const readRunLen = actionIdx - batchStart;
        if (readRunLen >= 2) {
          const readSlice = actions.slice(batchStart, actionIdx);
          const batchDescriptors = readSlice.map((batchAct) => {
            const normalizedBatchTool =
              batchAct.name === "search" ? "search_code" : batchAct.name;
            const callId = nextCallId(normalizedBatchTool);
            const batchArgs = getReadOnlyToolArgs(batchAct, normalizedBatchTool);
            emit({
              type: "tool_call",
              callId,
              toolName: normalizedBatchTool,
              toolArgs: batchArgs,
              message: getReadOnlyToolMessage(batchAct, normalizedBatchTool),
            });
            return { batchAct, normalizedBatchTool, callId, batchArgs };
          });

          const batchObservations = await Promise.all(
            batchDescriptors.map(({ batchAct, normalizedBatchTool, callId, batchArgs }, idx) =>
              executeReadOnlyAction(
                batchAct,
                normalizedBatchTool,
                callId,
                batchArgs,
                3500,
                `[${idx + 1}]`
              )
            )
          );
          turnObservations.push(...batchObservations);
          continue;
        }

        if (readRunLen === 1) {
          actionIdx = batchStart;
        }

        const action = actions[actionIdx++];
        if (!action.parsed) continue;

        if (action.name === "finish") {
          summary = stripInternalAgentMarkup(action.body) || "Task complete.";
          success = true;
          emit({
            type: "plan_step",
            message: "Engineering loop finished",
            step: { id: "step-execute", label: "Analyze files & synthesize verified changes", status: "done" },
          });
          if (modeConfig.enforceSecurityReview && generatedDiffs.length && !latestVerification) {
            const fallbackSummary: DiffVerificationSummary = {
              status: "unverified",
              syntaxOk: true,
              lintTypecheckOk: false,
              testsOk: false,
              attempts: 0,
              errors: [],
            };
            emit({
              type: "verification",
              message: `Review: ${generatedDiffs.length} file change(s) generated. ${
                autoApply ? "Applied automatically." : "Apply from the diff viewer when you're satisfied."
              }`,
              verification: fallbackSummary,
            });
          }
          emit({ type: "done", message: summary, summary, checkpoint: latestCheckpoint });
          didFinish = true;
          break;
        }

        // F13: Reasoning-blind 2-stage HITL guard before executing any tool
        const normalizedToolName =
          action.name === "search"
            ? "search_code"
            : action.name === "bash" || action.name === "exec"
              ? "run_bash"
              : action.name === "subagent"
                ? "spawn_subagent"
                : action.name;

        const isWriteAction = normalizedToolName === "edit_file" || normalizedToolName === "create_file";
        const isExecAction = normalizedToolName === "run_bash";
        const normalizedRole = String(action.role || "researcher").trim().toLowerCase();
        const isMutatingSubagent =
          normalizedToolName === "spawn_subagent" &&
          normalizedRole !== "researcher" &&
          normalizedRole !== "security_auditor";

        const hitlArgs: Record<string, unknown> = {
          path: action.path,
          query: action.query,
          command: action.command ?? (isExecAction ? action.body : undefined),
          cwd: action.cwd,
          role: action.role,
          targetFiles: action.targetFiles,
        };

        const stage2Confirmed = isExecAction
          ? config.stage2Confirmed
          : isWriteAction || isMutatingSubagent || allowedMcpTools.has(normalizedToolName)
            ? config.stage2Confirmed ?? (autoApply ? true : undefined)
            : undefined;

        const hitlDecision = evaluateTwoStage(
          { toolName: normalizedToolName, args: hitlArgs, thought: action.thought || actionThoughtForTurn },
          {
            mode: config.mode,
            stage2Confirmed,
            approvalToken: config.approvalToken,
            workspaceRoot: ws.rootDir,
            allowedMcpTools,
          }
        );

        let observation = "";

        if (hitlDecision.decision === "DENY") {
          // In read-only modes (plan/audit), safe file edit proposals are still surfaced as unapplied diffs
          if (isWriteAction && !allowWrite && hitlDecision.policyRule === "READ_ONLY_MODE_RESTRICTED") {
            const targetPath = action.path || "";
            if (!targetPath) {
              observation = "Missing path attribute.";
            } else {
              generatedDiffs.push({
                filePath: targetPath,
                diff: action.body,
                newContent: action.body,
                requiresApproval: true,
                applied: false,
              });
              emit({
                type: "diff_generated",
                message: `Proposed change to ${targetPath} (not applied — ${config.mode} mode is read-only)`,
                diffBlock: {
                  filePath: targetPath,
                  diff: action.body,
                  newContent: action.body,
                  requiresApproval: true,
                  applied: false,
                },
              });
              observation = `Proposed change to ${targetPath} recorded (read-only mode; not applied to the workspace).`;
            }
          } else {
            emit({
              type: "tool_result",
              toolName: normalizedToolName,
              message: `Action blocked by HITL Guard (${hitlDecision.policyRule}): ${hitlDecision.reason}`,
            });
            observation = `Action blocked by security policy (${hitlDecision.policyRule}): ${hitlDecision.reason}. Choose an allowed action (read_file, search_code, or finish).`;
          }
          turnObservations.push(observation);
          continue;
        }

        switch (normalizedToolName) {
          case "list_files":
          case "read_file":
          case "search_code": {
            const callId = nextCallId(normalizedToolName);
            const toolArgs = getReadOnlyToolArgs(action, normalizedToolName);
            emit({
              type: "tool_call",
              callId,
              toolName: normalizedToolName,
              ...(normalizedToolName !== "list_files" ? { toolArgs } : {}),
              message: getReadOnlyToolMessage(action, normalizedToolName),
            });
            observation = await executeReadOnlyAction(
              action,
              normalizedToolName,
              callId,
              toolArgs,
              4000
            );
            break;
          }

        case "create_file":
        case "edit_file": {
          const targetPath = action.path || "";
          if (!targetPath) {
            observation = "Missing path attribute.";
            break;
          }

          let editPayload: {
            path: string;
            search?: string;
            replace?: string;
            patch?: string;
            content?: string;
          };

          if (action.name === "create_file") {
            if (!action.body) {
              observation = `No content provided for ${targetPath}.`;
              break;
            }
            editPayload = { path: targetPath, content: action.body };
          } else if (action.search !== undefined || action.replace !== undefined) {
            editPayload = { path: targetPath, search: action.search, replace: action.replace };
          } else if (action.content !== undefined) {
            editPayload = { path: targetPath, content: action.content };
          } else if (action.patch !== undefined) {
            editPayload = { path: targetPath, patch: action.patch };
          } else {
            if (!action.body.trim()) {
              observation = `No content provided for ${targetPath}.`;
              break;
            }
            const looksLikePatch =
              /<<<<<<<\s*SEARCH/i.test(action.body) || /^@@\s+-\d+/m.test(action.body);
            editPayload = looksLikePatch
              ? { path: targetPath, patch: action.body }
              : { path: targetPath, content: action.body };
          }

          emit({
            type: "tool_call",
            toolName: action.name,
            toolArgs: { path: targetPath },
            message: `${action.name === "create_file" ? "Writing" : "Editing"} ${targetPath}`,
          });

          // Stage 2 requires confirmation in `act` mode when `autoApply === false`: stage diff without mutating disk
          if (hitlDecision.decision === "REQUIRE_CONFIRMATION") {
            const canonical = normalizeToolPath(targetPath, ws.mode);
            const existedOnDisk = await ws.fileExists(canonical);
            const stagedExisting = stagedFileContents.get(canonical);
            const existedBefore = existedOnDisk || stagedExisting !== undefined;
            if (existedOnDisk && stagedExisting === undefined && !readFiles.has(canonical)) {
              const errMsg = `Read-before-edit required: call read_file on "${canonical}" before editing an existing file.`;
              emit({ type: "error", message: errMsg });
              observation = errMsg;
              break;
            }
            const originalContent = stagedExisting ?? (existedOnDisk ? ((await ws.readFile(canonical)) ?? "") : "");
            const proposed = computeProposedEditContent(originalContent, existedBefore, canonical, editPayload);
            if (!proposed.ok) {
              emit({ type: "error", message: `Could not prepare diff for ${canonical}: ${proposed.error}` });
              observation = `Failed to prepare diff for ${canonical}: ${proposed.error}`;
              break;
            }

            let finalContent = proposed.newContent;
            let stagedVerification: DiffVerificationSummary;

            if (config.runVerification === false) {
              const syntaxRes = validateSyntaxPreWrite(canonical, proposed.newContent);
              if (!syntaxRes.ok) {
                stagedVerification = {
                  status: "failed",
                  syntaxOk: false,
                  lintTypecheckOk: false,
                  testsOk: false,
                  attempts: 1,
                  errors: syntaxRes.errors,
                };
                latestVerification = stagedVerification;
                emit({
                  type: "verification",
                  message: `Pre-write verification failed for ${canonical}: ${syntaxRes.errors.join("; ")}`,
                  verification: stagedVerification,
                });
                emit({ type: "error", message: `Syntax check failed for ${canonical}: ${syntaxRes.errors.join("; ")}` });
                observation = `Pre-write syntax check failed for ${canonical}: ${syntaxRes.errors.join("; ")}`;
                break;
              }
              stagedVerification = {
                status: "unverified",
                syntaxOk: true,
                lintTypecheckOk: false,
                testsOk: false,
                attempts: 0,
                errors: [],
              };
              latestVerification = stagedVerification;
              emit({
                type: "verification",
                message: `Verification skipped (runVerification=false) for ${canonical}; syntax check passed (awaiting approval).`,
                verification: stagedVerification,
              });
            } else {
              emit({
                type: "verification",
                message: `Running verification pipeline for ${canonical} (staged preview)...`,
                verification: {
                  status: "running",
                  syntaxOk: false,
                  lintTypecheckOk: false,
                  testsOk: false,
                  attempts: 1,
                  errors: [],
                },
              });

              const overlayWs = new StagedOverlayWorkspace(ws, { [canonical]: proposed.newContent });
              try {
                const healRes = await executeSelfHealingLoop(canonical, proposed.newContent, {
                  maxAttempts: 3,
                  workspace: overlayWs,
                  repairCallback: boundedRepairCallback,
                  ...config.verificationOptions,
                });
                finalContent = healRes.finalCode;
                stagedVerification = healRes.verification;
              } finally {
                await overlayWs.destroy();
              }

              latestVerification = stagedVerification;
              emit({
                type: "verification",
                message:
                  stagedVerification.status === "passed"
                    ? `Verification passed for ${canonical} (${stagedVerification.attempts} attempt(s), awaiting approval).`
                    : `Verification failed for ${canonical}: ${stagedVerification.errors.join("; ")}`,
                verification: stagedVerification,
              });

              const critic = evaluateCriticGate({
                filePath: canonical,
                proposedCode: finalContent,
                verification: stagedVerification,
                priorFailuresOnFile: failuresByFile.get(canonical) ?? 0,
                alreadyRolledBack: alreadyRolledBackFiles.has(canonical),
              });

              if (!stagedVerification.syntaxOk) {
                failuresByFile.set(canonical, (failuresByFile.get(canonical) ?? 0) + 1);
                emit({ type: "error", message: `Syntax check failed for ${canonical}: ${stagedVerification.errors.join("; ")}` });
                observation = `Pre-write syntax check failed for ${canonical}: ${stagedVerification.errors.join("; ")}. Inspect file syntax/imports via read_file or query_graph and apply a corrected edit.`;
                break;
              }

              // Stage 5 Critic & Gate: route cleanly between Local Fix (-> Sandbox Edit)
              // and Rollback (-> restore checkpoint & re-enter Graph Context).
              if (
                critic.action !== "clean_output" &&
                traceRegatherCount < 2 &&
                i + 1 < maxIterations &&
                Date.now() - startTime < totalBudgetMs * 0.8
              ) {
                traceRegatherCount++;
                failuresByFile.set(canonical, (failuresByFile.get(canonical) ?? 0) + 1);
                const refHint =
                  critic.referencedSymbols.length > 0
                    ? ` (check symbols: ${critic.referencedSymbols.join(", ")})`
                    : "";

                if (critic.action === "rollback") {
                  alreadyRolledBackFiles.add(canonical);
                  await rb.rollbackTransactionAsync(transactionId, ws).catch(() => {});
                  let graphSummary = "";
                  try {
                    const wsFiles = await ws.getWorkspaceFiles();
                    const structured: Record<string, { path: string; content: string }> = {};
                    for (const [p, content] of Object.entries(wsFiles)) {
                      structured[p] = { path: p, content };
                    }
                    const g = querySymbolGraph(structured, {
                      target: critic.referencedSymbols[0] || canonical,
                    });
                    if (g.focalNodes.length > 0) {
                      graphSummary = `\n${clip(g.formattedSummary, 900)}`;
                    }
                  } catch {
                    // Best-effort AST caller lookup during rollback
                  }
                  emit({
                    type: "thought",
                    message: `Critic & Gate (Rollback -> Graph Context): Trace-driven re-gather for ${canonical} — ${critic.reason}`,
                  });
                  observation = `CRITIC ROLLBACK for ${canonical}: ${critic.reason}. Staged changes rolled back cleanly. Trace re-gather triggered: inspect callers/types via query_graph or read_file${refHint} before re-planning.${graphSummary}`;
                  break;
                }

                emit({
                  type: "thought",
                  message: `Critic & Gate (Local fix): Trace-driven re-gather for ${canonical}${refHint} — ${critic.reason}`,
                });
                observation = `VERIFICATION FAILED for ${canonical}: ${stagedVerification.errors
                  .slice(0, 4)
                  .join("; ")}. Local fix trace: inspect callers/types via query_graph, search_code, or read_file${refHint}, then emit a fixed patch.`;
                break;
              }
            }

            const unified = generateUnifiedDiff(canonical, originalContent, finalContent);
            const structuredHunks = buildStructuredCodingHunks(
              canonical,
              originalContent,
              finalContent,
              editPayload.patch ??
                (editPayload.search !== undefined
                  ? `<<<<<<< SEARCH\n${editPayload.search}\n=======\n${editPayload.replace ?? ""}\n>>>>>>> REPLACE`
                  : undefined),
              "pending"
            );
            const stagedSnap = rb.captureSnapshot(canonical, existedBefore, originalContent, {
              workspace: ws,
              patchedContent: finalContent,
              appliedHunks: structuredHunks,
              transactionId,
              description: `Staged ${canonical} awaiting Stage-2 approval`,
            });
            const stagedPatch: CodingFilePatch = {
              filePath: canonical,
              operation: existedBefore ? "modify" : "create",
              hunks: structuredHunks,
              baseContent: originalContent,
              proposedContent: finalContent,
              unifiedDiff: unified,
              requiresApproval: true,
              applied: false,
              snapshotId: stagedSnap.id,
              verification: stagedVerification,
            };
            for (const hunk of structuredHunks) {
              emit({
                type: "diff_hunk",
                message: `Staged hunk #${hunk.hunkIndex + 1} for ${canonical}`,
                patch: stagedPatch,
                hunk,
              });
            }
            recordAndEmitCheckpoint(stagedSnap.id, canonical, `Staged change to ${canonical}`);
            emit({
              type: "hitl_request",
              requestId: hitlDecision.requestId || stagedSnap.id,
              toolName: action.name,
              target: canonical,
              reason: hitlDecision.reason,
              policyRule: hitlDecision.policyRule,
              message: `Approval required before writing ${canonical}`,
            });

            generatedDiffs.push({
              filePath: canonical,
              diff: unified,
              newContent: finalContent,
              requiresApproval: true,
              applied: false,
              hunks: structuredHunks,
              snapshotId: stagedSnap.id,
              verification: stagedVerification,
            });
            stagedFileContents.set(canonical, finalContent);
            readFiles.add(canonical);
            emit({
              type: "diff_generated",
              message: `Prepared change to ${canonical} — awaiting your approval`,
              verification: stagedVerification,
              diffBlock: {
                filePath: canonical,
                diff: unified,
                newContent: finalContent,
                requiresApproval: true,
                applied: false,
                hunks: structuredHunks,
                snapshotId: stagedSnap.id,
                verification: stagedVerification,
              },
            });
            observation =
              stagedVerification.status === "passed"
                ? `Staged ${canonical} cleanly (${finalContent.length} chars, verification=passed, awaiting Stage-2 user approval). It is already saved in session diffs and visible to read_file/list_files — do NOT re-create ${canonical} or check it via bash; proceed directly to create any remaining files (e.g. script.js) or call finish.`
                : stagedVerification.status === "unverified"
                  ? `Staged ${canonical} (${finalContent.length} chars, syntax check passed, awaiting Stage-2 user approval). Proceed directly to any remaining files or call finish.`
                  : `Staged diff for ${canonical} with verification failures (${stagedVerification.errors.join("; ")}); fix or request approval.`;
            break;
          }

          // Confirmed / auto-apply edit via F8 edit_file tool
          const editRes = await editFileTool(editPayload, toolCtx);

          if (!editRes.applied) {
            if (!editRes.syntaxCheck.ok) {
              const failedSyntaxVerification: DiffVerificationSummary = {
                status: "failed",
                syntaxOk: false,
                lintTypecheckOk: false,
                testsOk: false,
                attempts: 1,
                errors: editRes.syntaxCheck.errors,
              };
              latestVerification = failedSyntaxVerification;
              emit({
                type: "verification",
                message: `Verification failed for ${editRes.filePath}: ${editRes.syntaxCheck.errors.join("; ")}`,
                verification: failedSyntaxVerification,
              });
            }
            appliedPatches.push({
              filePath: editRes.filePath,
              success: false,
              appliedLines: 0,
              rejectedLines: 1,
              error: editRes.error,
            });
            emit({
              type: "error",
              message: `Could not apply change to ${editRes.filePath}: ${editRes.error}`,
            });
            observation = `Failed to apply to ${editRes.filePath}: ${editRes.error}`;
            break;
          }

          const preEditContent = rb.getSnapshot(editRes.snapshotId)?.originalContent ?? "";
          let finalContent = editRes.newContent;
          let verificationSummary: DiffVerificationSummary = {
            status: "unverified",
            syntaxOk: editRes.syntaxCheck.ok,
            lintTypecheckOk: false,
            testsOk: false,
            attempts: 0,
            errors: [],
          };

          if (config.runVerification !== false) {
            emit({
              type: "verification",
              message: `Running verification pipeline for ${editRes.filePath}...`,
              verification: {
                status: "running",
                syntaxOk: true,
                lintTypecheckOk: false,
                testsOk: false,
                attempts: 1,
                errors: [],
              },
            });

            const healRes = await executeSelfHealingLoop(editRes.filePath, editRes.newContent, {
              maxAttempts: 3,
              workspace: ws,
              repairCallback: boundedRepairCallback,
              ...config.verificationOptions,
            });
            finalContent = healRes.finalCode;
            if (finalContent !== editRes.newContent) {
              await ws.writeFile(editRes.filePath, finalContent);
            }
            verificationSummary = healRes.verification;
          }

          latestVerification = verificationSummary;
          emit({
            type: "verification",
            message:
              verificationSummary.status === "passed"
                ? `Verification passed for ${editRes.filePath} (${verificationSummary.attempts} attempt(s)).`
                : verificationSummary.status === "unverified"
                  ? `Verification skipped (runVerification=false) for ${editRes.filePath}; syntax check passed.`
                  : `Verification failed for ${editRes.filePath}: ${verificationSummary.errors.join("; ")}`,
            verification: verificationSummary,
          });

          const finalDiff = generateUnifiedDiff(editRes.filePath, preEditContent, finalContent);
          const requiresApproval = !autoApply;
          const appliedHunkStatus: CodingHunkStatus = autoApply ? "accepted" : "pending";
          const structuredHunks = buildStructuredCodingHunks(
            editRes.filePath,
            preEditContent,
            finalContent,
            editPayload.patch ??
              (editPayload.search !== undefined
                ? `<<<<<<< SEARCH\n${editPayload.search}\n=======\n${editPayload.replace ?? ""}\n>>>>>>> REPLACE`
                : undefined),
            appliedHunkStatus
          );
          const appliedPatchObj: CodingFilePatch = {
            filePath: editRes.filePath,
            operation: preEditContent ? "modify" : "create",
            hunks: structuredHunks,
            baseContent: preEditContent,
            proposedContent: finalContent,
            unifiedDiff: finalDiff,
            requiresApproval,
            applied: true,
            snapshotId: editRes.snapshotId,
            verification: verificationSummary,
          };
          for (const hunk of structuredHunks) {
            emit({
              type: "diff_hunk",
              message: `Hunk #${hunk.hunkIndex + 1} for ${editRes.filePath}`,
              patch: appliedPatchObj,
              hunk,
            });
          }
          recordAndEmitCheckpoint(
            editRes.snapshotId,
            editRes.filePath,
            `${action.name === "create_file" ? "Created" : "Edited"} ${editRes.filePath}`
          );

          appliedPatches.push({
            filePath: editRes.filePath,
            success: true,
            appliedLines: finalContent.split(/\r?\n/).length,
            rejectedLines: 0,
            newContent: finalContent,
          });
          generatedDiffs.push({
            filePath: editRes.filePath,
            diff: finalDiff,
            newContent: finalContent,
            requiresApproval,
            applied: true,
            hunks: structuredHunks,
            snapshotId: editRes.snapshotId,
            verification: verificationSummary,
          });

          emit({
            type: "diff_generated",
            message: `${action.name === "create_file" ? "Created" : "Edited"} ${editRes.filePath}${
              requiresApproval ? " — awaiting your approval" : ""
            }`,
            verification: verificationSummary,
            diffBlock: {
              filePath: editRes.filePath,
              diff: finalDiff,
              newContent: finalContent,
              requiresApproval,
              applied: true,
              hunks: structuredHunks,
              snapshotId: editRes.snapshotId,
              verification: verificationSummary,
            },
          });

          observation =
            verificationSummary.status === "passed"
              ? `Applied and verified ${editRes.filePath} cleanly.`
              : verificationSummary.status === "unverified"
                ? `Applied ${editRes.filePath} (syntax check passed; full verification skipped with runVerification=false).`
                : `Applied ${editRes.filePath}, but verification reported failures: ${verificationSummary.errors.join("; ")}`;
          break;
        }

        case "run_bash": {
          const command = action.command ?? action.body ?? "";
          emit({
            type: "tool_call",
            toolName: "run_bash",
            toolArgs: { command, cwd: action.cwd, timeoutMs: action.timeoutMs },
            message: `Running command: ${command}`,
          });

          if (hitlDecision.decision === "REQUIRE_CONFIRMATION") {
            emit({
              type: "hitl_request",
              requestId: hitlDecision.requestId || `hitl_bash_${Date.now()}`,
              toolName: "run_bash",
              target: command,
              reason: hitlDecision.reason,
              policyRule: hitlDecision.policyRule,
              message: `Command requires Stage 2 human confirmation: ${command}`,
            });
            emit({
              type: "error",
              message: `Command requires Stage 2 human confirmation: ${command}`,
            });
            observation = `Command execution blocked pending Stage 2 confirmation: ${hitlDecision.reason}`;
            break;
          }

          try {
            const bashRes = await runBashTool(
              {
                command,
                cwd: action.cwd,
                timeoutMs: action.timeoutMs,
                maxOutputBytes: action.maxOutputBytes,
              },
              toolCtx
            );
            emit({
              type: "tool_result",
              toolName: "run_bash",
              message: `Command exited with code ${bashRes.exitCode}${bashRes.truncated ? " (truncated)" : ""}`,
            });
            observation =
              `exitCode=${bashRes.exitCode}, truncated=${bashRes.truncated}\n` +
              (bashRes.stdout ? `STDOUT:\n${clip(bashRes.stdout, 2000)}\n` : "") +
              (bashRes.stderr ? `STDERR:\n${clip(bashRes.stderr, 1000)}` : "");
          } catch (err: any) {
            emit({ type: "error", message: err?.message || "Command execution failed" });
            observation = `Command error: ${err?.message || "unknown error"}`;
          }
          break;
        }

        case "spawn_subagent": {
          const role = (action.role || "researcher") as SubagentRole;
          const subPrompt = action.body || action.query || "";
          emit({
            type: "tool_call",
            toolName: "spawn_subagent",
            toolArgs: { role, targetFiles: action.targetFiles, maxIterations: action.maxIterations },
            message: `Spawning isolated ${role} subagent`,
          });

          if (hitlDecision.decision === "REQUIRE_CONFIRMATION") {
            emit({
              type: "hitl_request",
              requestId: hitlDecision.requestId || `hitl_sub_${Date.now()}`,
              toolName: "spawn_subagent",
              target: role,
              reason: hitlDecision.reason,
              policyRule: hitlDecision.policyRule,
              message: `Subagent (${role}) requires Stage 2 human confirmation.`,
            });
            emit({
              type: "error",
              message: `Subagent (${role}) requires Stage 2 human confirmation.`,
            });
            observation = `Subagent delegation (${role}) blocked pending Stage 2 confirmation: ${hitlDecision.reason}`;
            break;
          }

          const subRes = await spawnSubagentTool(
            {
              role,
              prompt: subPrompt,
              targetFiles: action.targetFiles,
              maxIterations: action.maxIterations,
            },
            toolCtx
          );
          emit({
            type: "tool_result",
            toolName: "spawn_subagent",
            message: `Subagent (${subRes.role}) finished in ${subRes.durationMs}ms (${subRes.filesRead.length} file(s) read)`,
          });
          observation =
            `Subagent (${subRes.role}) summary: ${subRes.summary}\n` +
            `Files read: ${subRes.filesRead.join(", ") || "none"}\n` +
            (subRes.findings.length ? `Findings:\n- ${subRes.findings.join("\n- ")}` : "Findings: none");
          break;
        }

        case MCP_CODE_EXEC_TOOL_NAME: {
          const callId = nextCallId(MCP_CODE_EXEC_TOOL_NAME);
          const rawCalls = Array.isArray(action.rawArgs?.calls)
            ? (action.rawArgs!.calls as Array<{ tool: string; args?: Record<string, unknown> }>)
            : [];
          emit({
            type: "tool_call",
            callId,
            toolName: MCP_CODE_EXEC_TOOL_NAME,
            toolArgs: { callCount: rawCalls.length },
            message: `Running MCP Code Mode batch (${rawCalls.length} call(s))`,
          });

          if (hitlDecision.decision === "REQUIRE_CONFIRMATION") {
            emit({
              type: "hitl_request",
              requestId: hitlDecision.requestId || `hitl_mcp_${Date.now()}`,
              toolName: MCP_CODE_EXEC_TOOL_NAME,
              target: rawCalls.map((c) => c?.tool || "").filter(Boolean).join(", ") || MCP_CODE_EXEC_TOOL_NAME,
              reason: hitlDecision.reason,
              policyRule: hitlDecision.policyRule,
              message: `MCP Code Mode batch requires Stage 2 confirmation`,
            });
            observation = `MCP Code Mode batch paused pending Stage 2 confirmation: ${hitlDecision.reason}`;
            break;
          }

          if (rawCalls.length === 0) {
            emit({
              type: "tool_result",
              callId,
              toolName: MCP_CODE_EXEC_TOOL_NAME,
              ok: false,
              message: "No MCP calls supplied.",
            });
            observation = `mcp_code_exec requires a non-empty "calls" array: [{"tool":"<name>","args":{...}}].`;
            break;
          }

          const batchRes = await executeMcpCodeModeBatch(mcpRouteMap, rawCalls, {
            timeoutMs: 15_000,
            maxCalls: 6,
            authorizeCall: (innerTool, innerArgs) => {
              const innerGate = evaluateTwoStage(
                { toolName: innerTool, args: innerArgs },
                {
                  mode: config.mode,
                  stage2Confirmed,
                  approvalToken: config.approvalToken,
                  workspaceRoot: ws.rootDir,
                  allowedMcpTools,
                }
              );
              return innerGate.decision === "ALLOW"
                ? { allowed: true }
                : { allowed: false, reason: `${innerGate.policyRule}: ${innerGate.reason}` };
            },
          });

          emit({
            type: "tool_result",
            callId,
            toolName: MCP_CODE_EXEC_TOOL_NAME,
            ok: batchRes.ok,
            outputSummary: `Executed ${batchRes.results.length} MCP call(s)`,
            message: `MCP Code Mode executed ${batchRes.results.length} call(s)`,
          });
          observation = batchRes.results
            .map((r) => `[MCP ${r.tool} (${r.ok ? "ok" : "error"}, ${r.durationMs}ms)]:\n${clip(r.text, 1200)}`)
            .join("\n\n");
          break;
        }

        default: {
          let mcpEntry: McpToolRouteEntry | undefined;
          for (const entry of mcpRouteMap.values()) {
            if (
              entry.openAiName.toLowerCase() === normalizedToolName ||
              entry.originalName.toLowerCase() === normalizedToolName
            ) {
              mcpEntry = entry;
              break;
            }
          }

          if (mcpEntry) {
            const callId = nextCallId(mcpEntry.openAiName);
            const mcpArgs: Record<string, unknown> =
              action.rawArgs ??
              (() => {
                const fallbackArgs: Record<string, unknown> = {};
                if (action.query) fallbackArgs.query = action.query;
                if (action.path) fallbackArgs.path = action.path;
                return fallbackArgs;
              })();

            emit({
              type: "tool_call",
              callId,
              toolName: mcpEntry.openAiName,
              toolArgs: mcpArgs,
              message: `Calling MCP tool ${mcpEntry.originalName} (${mcpEntry.server.name})`,
            });

            if (hitlDecision.decision === "REQUIRE_CONFIRMATION") {
              emit({
                type: "hitl_request",
                requestId: hitlDecision.requestId || `hitl_mcp_${Date.now()}`,
                toolName: mcpEntry.openAiName,
                target: mcpEntry.originalName,
                reason: hitlDecision.reason,
                policyRule: hitlDecision.policyRule,
                message: `MCP tool "${mcpEntry.originalName}" requires Stage 2 confirmation`,
              });
              observation = `MCP tool "${mcpEntry.originalName}" paused pending Stage 2 confirmation: ${hitlDecision.reason}`;
              break;
            }

            try {
              const mcpResult = await callMcpToolByRoute(mcpRouteMap, mcpEntry.openAiName, mcpArgs, {
                timeoutMs: 15_000,
              });
              const summaryText = mcpResult.ok
                ? `MCP ${mcpEntry.originalName} completed (${mcpResult.durationMs}ms)`
                : `MCP ${mcpEntry.originalName} returned an error`;
              emit({
                type: "tool_result",
                callId,
                toolName: mcpEntry.openAiName,
                ok: mcpResult.ok,
                outputSummary: summaryText,
                message: summaryText,
              });
              observation = `[MCP ${mcpEntry.server.name} -> ${mcpEntry.originalName}]:\n${clip(mcpResult.text, 3500)}`;
            } catch (mcpErr: any) {
              const errMsg = mcpErr?.message || "MCP tool execution failed";
              emit({
                type: "tool_result",
                callId,
                toolName: mcpEntry.openAiName,
                ok: false,
                outputSummary: errMsg,
                message: errMsg,
              });
              observation = `MCP tool error (${mcpEntry.originalName}): ${errMsg}`;
            }
            break;
          }

          observation = `Unknown action "${action.name}". Use read_file, search_code, edit_file, run_bash, spawn_subagent, or finish.`;
          break;
        }
        }
        turnObservations.push(observation);
      }

      if (didFinish) {
        break;
      }

      if (turnObservations.length > 0) {
        history.push({ role: "user", content: `<observation>\n${turnObservations.join("\n\n")}\n</observation>` });
      }
    }

    if (!summary) {
      summary = `Reached the ${maxIterations}-step limit. Review the ${generatedDiffs.length} change(s) proposed above; ask again to continue.`;
      emit({
        type: "plan_step",
        message: "Engineering loop finished",
        step: { id: "step-execute", label: "Analyze files & synthesize verified changes", status: "done" },
      });
      emit({ type: "done", message: summary, summary, checkpoint: latestCheckpoint });
    }

    return {
      success,
      summary,
      autoApplied: autoApply && allowWrite,
      transactionId,
      checkpoint: latestCheckpoint,
      generatedDiffs,
      appliedPatches,
      finalFiles: await ws.getWorkspaceFiles(),
      steps,
      streamEvents,
      iterations,
      durationMs: Date.now() - startTime,
      verification: latestVerification,
    };
  }
}

const activeCodingWorkspaces = new Map<string, { workspace: AgentWorkspace; createdAt: number }>();
const MAX_ACTIVE_CODING_WORKSPACES = 200;

export function registerActiveCodingWorkspace(transactionId: string, workspace: AgentWorkspace): void {
  if (!transactionId) return;
  if (activeCodingWorkspaces.size >= MAX_ACTIVE_CODING_WORKSPACES) {
    const oldestKey = activeCodingWorkspaces.keys().next().value;
    if (oldestKey) activeCodingWorkspaces.delete(oldestKey);
  }
  activeCodingWorkspaces.set(transactionId, { workspace, createdAt: Date.now() });
}

export function getActiveCodingWorkspace(transactionId: string): AgentWorkspace | undefined {
  return activeCodingWorkspaces.get(transactionId)?.workspace;
}
