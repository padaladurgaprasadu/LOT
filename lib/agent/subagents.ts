/**
 * LOT Code Subagent Delegation Engine (F10)
 * Implements genuinely isolated subagent context windows (`ChatMessage[]`, isolated `readFiles` Set,
 * role-scoped permissions, bounded iterations, and recursion depth guard) to prevent context
 * pollution in large codebases.
 */

import { generateRepoMap } from "../ast/repoMapEngine";
import type { AgentWorkspace } from "../workspace/types";
import type { LotCodeWorkspace } from "./lotCodeWorkspace";
import { ChatMessage, completeWithModel, isModelConfigured } from "./modelClient";
import { auditCodeSecurity, StrixSecurityAuditor } from "./strixSecurityAuditor";
import { editFile } from "./tools/editFile";
import { readFile } from "./tools/readFile";
import { searchCode } from "./tools/searchCode";
import { toAgentWorkspace, ToolContext } from "./tools/types";

export type SubagentRole =
  | "researcher"
  | "coder"
  | "security_auditor"
  | "autoresearcher"
  | "graph_orchestrator"
  | "video_motion_designer";

export interface SubagentTask {
  id?: string;
  role: SubagentRole;
  prompt: string;
  files?: string[];
  targetFiles?: string[];
  maxIterations?: number;
  workspace?: AgentWorkspace | LotCodeWorkspace;
  complete?: (messages: ChatMessage[]) => Promise<string>;
  depth?: number;
  maxDepth?: number;
}

export interface SubagentResult {
  taskId: string;
  role: string;
  summary: string;
  findings: string[];
  filesRead: string[];
  filesModified?: string[];
  vulnerabilitiesFound?: number;
  durationMs: number;
}

const READ_ONLY_ROLES = new Set<SubagentRole>(["researcher", "security_auditor"]);

export const SUBAGENT_PROMPTS: Record<SubagentRole, string> = {
  researcher:
    "You are the LOT Codebase Researcher Subagent. Respond strictly in English only. Survey repository files, trace imports, and summarize architectural patterns without modifying files. Return a concise, high-signal summary.",
  coder:
    "You are the LOT Code Synthesizer Subagent. Respond strictly in English only. Write clean, typed, production-ready code complying with the project's architecture. Never leave placeholders or TODOs.",
  security_auditor:
    "You are the LOT Strix Security Auditor Subagent. Respond strictly in English only. Scan code for OWASP Top 10 vulnerabilities (SQLi, XSS, SSRF, RCE, Secret Leaks) without modifying files and report concrete findings with remediation fixes.",
  autoresearcher:
    "You are the LOT Karpathy AutoResearch Subagent. Respond strictly in English only. Run bounded hypothesize -> mutate -> verify loops to optimize algorithms and system throughput.",
  graph_orchestrator:
    "You are the LOT LangGraph Orchestrator Subagent. Respond strictly in English only. Coordinate stateful multi-agent graphs, manage checkpoint state, and execute self-correcting cycles.",
  video_motion_designer:
    "You are the LOT Video-ShotCraft Motion Designer Subagent. Respond strictly in English only. Synthesize programmatic Remotion React compositions and animate UI designs.",
};

function parseSubagentAction(reply: string): {
  name: string;
  path?: string;
  query?: string;
  body: string;
  parsed: boolean;
} {
  const match = reply.match(/<action\b([^>]*)>([\s\S]*?)<\/action>/i);
  if (!match) {
    return {
      name: "finish",
      body: reply.replace(/<\/?thought>/gi, "").trim(),
      parsed: false,
    };
  }
  const attrs = match[1] || "";
  const extract = (key: string) => {
    const dq = attrs.match(new RegExp(`${key}\\s*=\\s*"([^"]*)"`));
    if (dq) return dq[1];
    const sq = attrs.match(new RegExp(`${key}\\s*=\\s*'([^']*)'`));
    return sq ? sq[1] : undefined;
  };
  return {
    name: (extract("name") || "").trim().toLowerCase(),
    path: extract("path"),
    query: extract("query"),
    body: (match[2] || "").replace(/^\n/, "").replace(/\n\s*$/, ""),
    parsed: true,
  };
}

export async function spawnSubagent(task: SubagentTask): Promise<SubagentResult> {
  const start = Date.now();
  const taskId = task.id || `sub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const role: SubagentRole = task.role in SUBAGENT_PROMPTS ? task.role : "researcher";
  const depth = task.depth ?? 0;
  const maxDepth = task.maxDepth ?? 1;

  if (depth >= maxDepth) {
    return {
      taskId,
      role,
      summary: `Subagent recursion depth limit reached (${depth} >= ${maxDepth}). Delegation blocked.`,
      findings: [],
      filesRead: [],
      filesModified: [],
      vulnerabilitiesFound: 0,
      durationMs: Date.now() - start,
    };
  }

  const prompt = (task.prompt || "").trim();

  if (!prompt) {
    return {
      taskId,
      role,
      summary: "Empty subagent prompt provided; no actions executed.",
      findings: [],
      filesRead: [],
      filesModified: [],
      vulnerabilitiesFound: 0,
      durationMs: Date.now() - start,
    };
  }

  const isReadOnlyRole = READ_ONLY_ROLES.has(role);
  const targetFiles = task.targetFiles ?? task.files ?? [];
  const maxIter = Math.max(1, Math.min(task.maxIterations ?? 4, 8));

  // Fresh, strictly isolated session state (never shares parent readFiles or ChatMessage[])
  const subReadFiles = new Set<string>();
  const filesModified = new Set<string>();
  const findings: string[] = [];
  let vulnerabilitiesFound = 0;

  const ws = task.workspace ? toAgentWorkspace(task.workspace) : null;
  const subCtx: ToolContext | null = ws
    ? {
        workspace: ws,
        readFiles: subReadFiles,
        mode: isReadOnlyRole ? "plan" : "act",
        depth: depth + 1,
        maxSubagentDepth: maxDepth,
      }
    : null;

  const completeFn =
    task.complete ??
    (isModelConfigured()
      ? (msgs: ChatMessage[]) =>
          completeWithModel(msgs, { temperature: 0.2, maxTokens: 2048, timeoutMs: 15000 })
      : null);

  let llmSummary = "";
  let usedLlmSuccess = false;

  if (completeFn) {
    const allowedActions = isReadOnlyRole
      ? "read_file, search_code, finish"
      : "read_file, search_code, edit_file, finish";

    const systemMessage =
      `${SUBAGENT_PROMPTS[role]}\n\n` +
      `ISOLATED SUBAGENT CONTEXT RULES:\n` +
      `- Respond strictly in English only.\n` +
      `- Allowed actions: ${allowedActions}.\n` +
      `- ${isReadOnlyRole ? "You are READ-ONLY. Never call edit_file or run_bash." : "Read a file before editing it."}\n` +
      `- ${depth >= maxDepth ? "Recursion depth limit reached: spawn_subagent is DISABLED." : `Depth ${depth}/${maxDepth}.`}\n` +
      `- Reply with one <action name="..." path="..." query="...">BODY</action> per turn.`;

    const fileList = ws ? await ws.listFiles() : [];
    const subMessages: ChatMessage[] = [
      { role: "system", content: systemMessage },
      {
        role: "user",
        content:
          `SUBAGENT TASK (${role}):\n${prompt}\n` +
          (targetFiles.length ? `TARGET FILES: ${targetFiles.join(", ")}\n` : "") +
          (fileList.length ? `WORKSPACE FILES: ${fileList.slice(0, 40).join(", ")}\n` : "") +
          `Begin.`,
      },
    ];

    try {
      for (let i = 0; i < maxIter; i++) {
        const reply = await completeFn(subMessages);
        subMessages.push({ role: "assistant", content: reply });
        const action = parseSubagentAction(reply);

        if (!action.parsed || action.name === "finish") {
          llmSummary = action.body || `Subagent (${role}) completed task.`;
          usedLlmSuccess = true;
          break;
        }

        let observation = "";
        if (action.name === "spawn_subagent" || action.name === "subagent") {
          observation =
            depth >= maxDepth
              ? `Recursion depth limit reached (${depth} >= ${maxDepth}). Nested spawn_subagent is blocked.`
              : `Nested subagent delegation is restricted inside subagent loop.`;
        } else if (action.name === "run_bash" || action.name === "bash" || action.name === "exec") {
          observation = `run_bash is not permitted inside subagent context.`;
        } else if (action.name === "read_file") {
          if (!subCtx || !action.path) {
            observation = "Workspace or path missing for read_file.";
          } else {
            const res = await readFile({ path: action.path }, subCtx);
            observation = res.found
              ? res.content.slice(0, 3000)
              : res.error || `File not found: ${action.path}`;
          }
        } else if (action.name === "search_code" || action.name === "search") {
          if (!subCtx || !action.query) {
            observation = "Workspace or query missing for search_code.";
          } else {
            const res = await searchCode({ query: action.query, maxResults: 20 }, subCtx);
            observation = res.matches.length
              ? res.matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join("\n")
              : `No matches for "${action.query}".`;
          }
        } else if (action.name === "edit_file" || action.name === "create_file") {
          if (isReadOnlyRole) {
            observation = `Action "${action.name}" denied: role "${role}" is strictly read-only.`;
          } else if (!subCtx || !action.path) {
            observation = "Workspace or path missing for edit_file.";
          } else {
            const isSearchReplace = /<<<<<<<\s*SEARCH/i.test(action.body);
            const editRes = await editFile(
              isSearchReplace
                ? { path: action.path, patch: action.body }
                : { path: action.path, content: action.body },
              subCtx
            );
            if (editRes.applied) {
              filesModified.add(editRes.filePath);
              observation = `Updated ${editRes.filePath} cleanly.`;
            } else {
              observation = editRes.error || `Failed to edit ${action.path}.`;
            }
          }
        } else {
          observation = `Unsupported subagent action "${action.name}".`;
        }

        subMessages.push({
          role: "user",
          content: `<observation>\n${observation}\n</observation>`,
        });
      }

      if (!usedLlmSuccess) {
        llmSummary = `Subagent (${role}) completed ${maxIter} isolated iteration(s).`;
        usedLlmSuccess = true;
      }
    } catch {
      usedLlmSuccess = false;
    }
  }

  // Deterministic workspace inspection pass (runs when no LLM key/callback is configured,
  // or to enrich security_auditor / researcher findings over real workspace files)
  if (ws && subCtx && (!usedLlmSuccess || role === "security_auditor")) {
    const candidates =
      targetFiles.length > 0 ? targetFiles : (await ws.listFiles()).slice(0, 20);
    const inspectedContents: Record<string, { path: string; content: string }> = {};

    for (const filePath of candidates) {
      const readRes = await readFile({ path: filePath }, subCtx);
      if (!readRes.found) continue;
      const rawContent = (await ws.readFile(filePath)) ?? "";
      inspectedContents[readRes.filePath] = { path: readRes.filePath, content: rawContent };

      if (role === "security_auditor") {
        const vulns = auditCodeSecurity(rawContent, readRes.filePath);
        for (const v of vulns) {
          findings.push(`[${v.id}] (${v.severity}) ${readRes.filePath}: ${v.description}`);
        }
        const strix = StrixSecurityAuditor.audit(rawContent);
        if (!strix.taintClean) {
          for (const f of strix.findings) {
            const entry = `[STRIX] ${readRes.filePath}: ${f}`;
            if (!findings.includes(entry)) {
              findings.push(entry);
            }
          }
        }
        vulnerabilitiesFound = findings.length;
      }
    }

    if (role !== "security_auditor" && findings.length === 0 && Object.keys(inspectedContents).length > 0) {
      const repoMap = generateRepoMap(inspectedContents, { maxTokens: 1200 });
      for (const sym of repoMap.topSymbols.slice(0, 10)) {
        findings.push(`${sym.filePath}#${sym.name} (${sym.kind}, score ${sym.pageRank.toFixed(4)})`);
      }
      if (findings.length === 0) {
        for (const fp of Object.keys(inspectedContents)) {
          findings.push(`Inspected ${fp} (${inspectedContents[fp].content.length} chars)`);
        }
      }
    }
  }

  const readList = Array.from(subReadFiles);
  const summary =
    llmSummary ||
    (role === "security_auditor"
      ? `Security audit inspected ${readList.length} file(s) and found ${vulnerabilitiesFound} issue(s).`
      : `Subagent (${role}) inspected ${readList.length} file(s) for task: ${prompt.slice(0, 120)}`);

  return {
    taskId,
    role,
    summary,
    findings,
    filesRead: readList,
    filesModified: Array.from(filesModified),
    vulnerabilitiesFound,
    durationMs: Date.now() - start,
  };
}
