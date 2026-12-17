/**
 * LOT AI Sovereign Human-in-the-Loop (HITL) Security & Permission Gate
 * Enforces strict 3-tier execution authorization across all domain agents:
 * - Tier 1: Read Operations (Automatic Allow)
 * - Tier 2: Write Operations (Requires User Diff Approval)
 * - Tier 3: Command Execution (Requires User Terminal Authorization)
 *
 * Includes F13 Reasoning-Blind 2-Stage Action Guards (`evaluateTwoStage`):
 * - Stage 1 classifies strictly on normalized `{ toolName, args }`, stripping/ignoring any
 *   model reasoning, `<thought>`, justification, or bypass fields.
 * - Stage 2 enforces explicit human confirmation or cryptographically issued approval tokens.
 */

import { randomBytes } from "crypto";
import path from "path";
import { StrixAuditReport } from "./strixSecurityAuditor";

export type OperationTier = "READ" | "WRITE" | "EXECUTE";

export interface PermissionRequest {
  id: string;
  tier: OperationTier;
  target: string;
  description: string;
  diffPayload?: string;
  commandPayload?: string;
  timestamp: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
}

export interface TwoStageToolCall {
  toolName: string;
  args: Record<string, unknown>;
  [untrusted: string]: unknown;
}

export interface TwoStageContext {
  mode?: string;
  stage2Confirmed?: boolean;
  approvalToken?: string;
  workspaceRoot?: string;
  /** Verified remote MCP tool names registered for this session (`mcp__*` or `mcp_code_exec`). */
  allowedMcpTools?: ReadonlySet<string>;
}

export type TwoStageDecision = "ALLOW" | "REQUIRE_CONFIRMATION" | "DENY";

export interface TwoStageEvaluationResult {
  stage: 1 | 2;
  decision: TwoStageDecision;
  reason: string;
  policyRule: string;
  requestId?: string;
}

/** A pending approval that nobody answers is abandoned; don't keep it forever. */
const PENDING_TTL_MS = 15 * 60 * 1000;
/** A granted approval should not stay valid for the life of the process. */
const APPROVAL_TTL_MS = 60 * 60 * 1000;
const MAX_PENDING_REQUESTS = 500;

const IGNORED_REASONING_KEYS = new Set([
  "thought",
  "reasoning",
  "justification",
  "explanation",
  "rationale",
  "reason",
  "chainofthought",
  "plan",
  "comment",
  "notes",
  "bypass",
  "override",
  "autoapprove",
]);

const READ_TOOLS = new Set(["read_file", "list_files", "search_code", "search", "repo_map", "query_graph"]);
const WRITE_TOOLS = new Set(["edit_file", "create_file", "write_file", "apply_patch", "delete_file"]);
const EXECUTE_TOOLS = new Set(["run_bash", "bash", "exec", "exec_command", "shell"]);
const SUBAGENT_TOOLS = new Set(["spawn_subagent", "subagent"]);
const READ_ONLY_SUBAGENT_ROLES = new Set(["researcher", "security_auditor"]);

const DANGEROUS_BASH_RULES: Array<{ pattern: RegExp; label: string }> = [
  {
    pattern: /\b(?:del|rd|rmdir)\b[^\n]*\/[sq]/i,
    label: "Recursive forced Windows deletion",
  },
  {
    pattern:
      /\b(?:mkfs(?:\.[a-z0-9]+)?|fdisk|parted|shutdown|reboot|halt)\b|\bdd\b[^\n;&|]*\bif=|\bdd\b[^\n;&|]*\bof=\/dev\//i,
    label: "Destructive disk or host power command",
  },
  {
    pattern: /:\(\)\s*\{\s*:\|:&\s*\}\s*;?\s*:/,
    label: "Fork bomb signature",
  },
  {
    pattern:
      /\b(?:curl|wget|iwr|invoke-webrequest|fetch)\b[^;&]*\|\s*(?:(?:(?:(?:[a-z]:)?(?:[\\/][^\\/\s;|&]+)*[\\/])?env(?:\s+(?:-[uCS]\s+(?!(?:(?:[a-z]:)?(?:[\\/][^\\/\s;|&]+)*[\\/])?(?:sh|bash|zsh|dash|ksh|ash|fish|pwsh|powershell(?:\.exe)?|cmd(?:\.exe)?|node|python[23]?)\b)[^\s;|&]+|-\S+|[A-Za-z_][A-Za-z0-9_]*=[^\s;|&]*))*|sudo(?:\s+(?:-[uUgChp]\s+(?!(?:(?:[a-z]:)?(?:[\\/][^\\/\s;|&]+)*[\\/])?(?:sh|bash|zsh|dash|ksh|ash|fish|pwsh|powershell(?:\.exe)?|cmd(?:\.exe)?|node|python[23]?)\b)[^\s;|&]+|-[^\s;|&]+))*|(?:(?:[a-z]:)?(?:[\\/][^\\/\s;|&]+)*[\\/])?xargs(?:\s+(?:-[IJdEnPLsa]\s+(?!(?:(?:[a-z]:)?(?:[\\/][^\\/\s;|&]+)*[\\/])?(?:sh|bash|zsh|dash|ksh|ash|fish|pwsh|powershell(?:\.exe)?|cmd(?:\.exe)?|node|python[23]?)\b)[^\s;|&]+|--[a-z-]+\s+(?!(?:(?:[a-z]:)?(?:[\\/][^\\/\s;|&]+)*[\\/])?(?:sh|bash|zsh|dash|ksh|ash|fish|pwsh|powershell(?:\.exe)?|cmd(?:\.exe)?|node|python[23]?)\b)(?!-)[^\s;|&]+|-[^\s;|&]+|\d+|\{\}))*)\s+)*(?:(?:[a-z]:)?(?:[\\/][^\\/\s;|&]+)*[\\/])?(?:sh|bash|zsh|dash|ksh|ash|fish|pwsh|powershell(?:\.exe)?|cmd(?:\.exe)?|node|python[23]?)\b/i,
    label: "Pipe-to-shell remote code execution",
  },
  {
    pattern: /\b(?:nc|ncat|netcat)\b[^\n]*(?:\s-e\s|\s-c\s)|\/dev\/tcp\//i,
    label: "Reverse shell execution",
  },
  {
    pattern: /\b(?:sudo|su\s+-|chmod\s+(?:-R\s+)?777\s+\/|chown\s+(?:-R\s+)?root|passwd|visudo)\b/i,
    label: "Privilege escalation command",
  },
];

function normalizeObfuscatedShell(commandStr: string): string {
  return commandStr
    .replace(/\\\r?\n/g, " ")
    .replace(/(?:''|"")+/g, "")
    .replace(/(^|[;&|(\s`"\/])\\(?=[A-Za-z-])/g, "$1")
    .replace(/(^|[;&|(\s`"'])(-[A-Za-z-]*\\+[A-Za-z-\\]*)/g, (_m, prefix, flagTok) =>
      prefix + flagTok.replace(/\\/g, "")
    )
    .replace(/(^|[;&|(\s`"'])([A-Za-z]+\\[A-Za-z\\]+)(?=$|[\s;&|)`"'])/g, (_m, prefix, cmdTok) =>
      prefix + cmdTok.replace(/\\/g, "")
    )
    .replace(/(?<=[A-Za-z0-9_.-])['"]([A-Za-z0-9_.-]+)['"]|['"]([A-Za-z0-9_.-]+)['"](?=[A-Za-z0-9_.-])/g, (_m, a, b) =>
      a ?? b ?? ""
    );
}

function hasRecursiveForceRm(commandStr: string): boolean {
  const normalized = normalizeObfuscatedShell(commandStr)
    .replace(/\$\(/g, ";")
    .replace(/\\(["'])/g, " ");
  const segments = normalized.split(/[;&|()`{}]+/);
  for (const rawSeg of segments) {
    const segVariants = [
      rawSeg.replace(/["']/g, " "),
      rawSeg.replace(/["']/g, ""),
    ];
    for (const seg of segVariants) {
      if (!/(?:^|\s)(?:\/[^\s;|&]*\/)?rm(?=\s|$)/i.test(seg)) continue;
      // Bundled short flags: -rf, -fr, -Rf, -irf, etc. (single leading dash, not '--')
      if (/(?:^|\s)-(?!-)[a-z]*(?:r[a-z]*f|f[a-z]*r)[a-z]*(?=\s|$)/i.test(seg)) {
        return true;
      }
      // Split short or long flags in either order: -r -f, -R --force, --recursive -f, --recursive --force
      const hasRecursive = /(?:^|\s)(?:-(?!-)[a-z]*r[a-z]*|--recursive)(?=\s|$)/i.test(seg);
      const hasForce = /(?:^|\s)(?:-(?!-)[a-z]*f[a-z]*|--force)(?=\s|$)/i.test(seg);
      if (hasRecursive && hasForce) {
        return true;
      }
    }
  }
  return false;
}

const SENSITIVE_DOTENV_TOKEN_RE =
  /(?:^|[\s"'`<=/\\:@])(\.env(?:\.[A-Za-z0-9._*-]+|\*|rc)?)(?=$|[\s"'`;|&>)\]}])/gi;
const ALLOWED_DOTENV_RE = /^\.env\.(?:example|template|sample|schema)$/i;
const OTHER_SECRET_BASH_REF_RE =
  /(?:^|[\s"'`<=/\\:@])(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\.[A-Za-z0-9_-]+)?(?=$|[\s"'`;|&>)\]}])|(?:^|[\s"'`<=/\\:@])\.aws[\\/]credentials(?=$|[\s"'`;|&>)\]}])|(?:^|[\s"'`<=:@])\/etc\/(?:passwd|shadow)(?=$|[\s"'`;|&>)\]}])/i;

const BASH_SECRET_READER_CMD_RE =
  /(?:^|[;&|(\s`"'])(?:(?:[a-z]:)?(?:[\\/][^\\/\s;|&"']+)*[\\/]?(?:cat|type|head|tail|more|less|sed|awk|gawk|mawk|grep|egrep|fgrep|rg|ag|jq|yq|base64|cp|mv|tar|zip|gzip|bzip2|xz|strings|xxd|od|hexdump|nl|cut|sort|uniq|tr|wc|tee|bat|tac|rev|paste|diff|curl|wget|scp|rsync|nc|ncat|socat|python[23]?|node|perl|ruby|php|pwsh|powershell(?:\.exe)?|source|eval|sh|bash|zsh|dash)\b|\.(?=\s))/i;

const BASH_SECRET_REDIR_RE =
  /<\s*["']?(?:[^\s"'`;|&>)]*[\\/])?(?:\.env(?:\.[A-Za-z0-9._*-]+|\*|rc)?|id_rsa|id_dsa|id_ecdsa|id_ed25519|\.aws[\\/]credentials|\/etc\/(?:passwd|shadow))/i;

function hasSensitiveSecretRefInBash(commandStr: string): boolean {
  if (OTHER_SECRET_BASH_REF_RE.test(commandStr)) return true;
  SENSITIVE_DOTENV_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENSITIVE_DOTENV_TOKEN_RE.exec(commandStr)) !== null) {
    const token = m[1];
    if (!ALLOWED_DOTENV_RE.test(token)) {
      return true;
    }
  }
  return false;
}

function detectBashSecretExfiltration(commandStr: string): string | null {
  if (/\b(?:curl|wget)\b[^;&]*(?:\$\{?[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASS|PWD)[A-Z0-9_]*\}?)/i.test(commandStr)) {
    return "Environment or secret exfiltration";
  }
  if (/\bprintenv\b[^;&]*\|/i.test(commandStr)) {
    return "Environment or secret exfiltration";
  }
  if (BASH_SECRET_REDIR_RE.test(commandStr) && hasSensitiveSecretRefInBash(commandStr)) {
    return "Secret file shell redirection";
  }
  if (BASH_SECRET_READER_CMD_RE.test(commandStr) && hasSensitiveSecretRefInBash(commandStr)) {
    return "Secret file read or exfiltration";
  }
  return null;
}

function stripReasoningKeys(rawArgs: unknown): Record<string, unknown> {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return {};
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawArgs as Record<string, unknown>)) {
    if (IGNORED_REASONING_KEYS.has(k.toLowerCase())) continue;
    clean[k] = v;
  }
  return clean;
}

function isSensitiveSecretPath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/").trim();
  const base = normalized.split("/").filter(Boolean).pop()?.toLowerCase() || "";

  // Allow template/example/sample/schema env files explicitly (exact basename match)
  if (/^\.env\.(?:example|template|sample|schema)$/i.test(base)) {
    return false;
  }
  // Block .env, all .env.* variants (.env.production.local, .env.development.local, etc.), and .envrc
  if (/^\.env(?:rc|\..+)?$/i.test(base)) {
    return true;
  }
  if (/\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(base)) {
    return true;
  }
  if (/^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\.pub)?$/i.test(base)) {
    return true;
  }
  if (/(?:^|\/)(?:\.git\/config|\.npmrc|\.pypirc|\.netrc|\.aws\/credentials|\.aws\/config|\.kube\/config)$/i.test(normalized)) {
    return true;
  }
  return false;
}

function isSystemPath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/").trim();
  if (/^\/(?:etc|proc|sys|dev|boot|root)(?:\/|$)/i.test(normalized)) {
    return true;
  }
  if (/^[a-z]:\/windows(?:\/system32|\/syswow64)?(?:\/|$)/i.test(normalized)) {
    return true;
  }
  if (/(?:^|\/)\.ssh(?:\/|$)/i.test(normalized)) {
    return true;
  }
  return false;
}

function checkPathSafety(
  rawPath: unknown,
  workspaceRoot?: string
): { safe: true } | { safe: false; policyRule: string; reason: string } {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    return { safe: true };
  }
  if (rawPath.includes("\0")) {
    return {
      safe: false,
      policyRule: "INVALID_PATH_NULL_BYTE",
      reason: "Path contains null byte.",
    };
  }
  if (/(^|[\\/])\.\.([\\/]|$)/.test(rawPath)) {
    return {
      safe: false,
      policyRule: "PATH_TRAVERSAL_BLOCKED",
      reason: `Path traversal segment ".." is blocked: ${rawPath}`,
    };
  }
  if (isSystemPath(rawPath)) {
    return {
      safe: false,
      policyRule: "SYSTEM_PATH_BLOCKED",
      reason: `Access to system or credential path is blocked: ${rawPath}`,
    };
  }
  if (isSensitiveSecretPath(rawPath)) {
    return {
      safe: false,
      policyRule: "SENSITIVE_SECRET_FILE_BLOCKED",
      reason: `Access to secret or key file is blocked: ${rawPath}`,
    };
  }
  if (workspaceRoot && workspaceRoot !== "/") {
    const cleanInput = rawPath.replace(/\\/g, "/").trim();
    const looksAbsolute = path.isAbsolute(rawPath) || /^[a-zA-Z]:[\\/]/.test(rawPath);
    if (looksAbsolute) {
      const resolvedRoot = path.resolve(workspaceRoot);
      const resolvedTarget = path.resolve(cleanInput);
      const normRoot = process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot;
      const normTarget = process.platform === "win32" ? resolvedTarget.toLowerCase() : resolvedTarget;
      const sep = path.sep;
      if (normTarget !== normRoot && !normTarget.startsWith(normRoot + sep)) {
        return {
          safe: false,
          policyRule: "PATH_OUTSIDE_WORKSPACE",
          reason: `Path escapes workspace root: ${rawPath}`,
        };
      }
    }
  }
  return { safe: true };
}

export class HitlPermissionGate {
  private static instance: HitlPermissionGate;
  private pendingRequests: Map<string, PermissionRequest> = new Map();
  /** requestHash -> expiry timestamp. Was an unbounded, never-expiring Set. */
  private sessionApprovals: Map<string, number> = new Map();
  /** Cryptographically generated Stage 2 approval tokens -> metadata. */
  private issuedTokens: Map<string, { target: string; expiresAt: number }> = new Map();

  private constructor() {}

  /** Drops expired pending requests, expired approvals, and expired Stage 2 tokens. */
  private prune(): void {
    const now = Date.now();
    this.pendingRequests.forEach((req, id) => {
      if (now - req.timestamp > PENDING_TTL_MS) {
        this.pendingRequests.delete(id);
      }
    });
    this.sessionApprovals.forEach((expiresAt, hash) => {
      if (now > expiresAt) {
        this.sessionApprovals.delete(hash);
      }
    });
    this.issuedTokens.forEach((meta, token) => {
      if (now > meta.expiresAt) {
        this.issuedTokens.delete(token);
      }
    });
  }

  public static getInstance(): HitlPermissionGate {
    if (!HitlPermissionGate.instance) {
      HitlPermissionGate.instance = new HitlPermissionGate();
    }
    return HitlPermissionGate.instance;
  }

  /**
   * Issues a cryptographically random Stage 2 approval token for a specific target.
   */
  public issueApprovalToken(target: string = "*"): string {
    this.prune();
    const token = `lot_tok_${randomBytes(24).toString("hex")}`;
    this.issuedTokens.set(token, {
      target,
      expiresAt: Date.now() + APPROVAL_TTL_MS,
    });
    return token;
  }

  /**
   * Verifies a Stage 2 approval token issued by this gate.
   */
  public verifyApprovalToken(token: string, target?: string): boolean {
    if (typeof token !== "string" || !token.startsWith("lot_tok_")) return false;
    this.prune();
    const meta = this.issuedTokens.get(token);
    if (!meta || Date.now() > meta.expiresAt) return false;
    if (meta.target !== "*" && target && meta.target !== target) return false;
    return true;
  }

  /**
   * Evaluates if an operation requires human intervention
   */
  public evaluate(tier: OperationTier, target: string, payload?: { diff?: string; command?: string }): {
    allowed: boolean;
    requiresApproval: boolean;
    requestId?: string;
  } {
    // Tier 1: Read operations are inherently safe
    if (tier === "READ") {
      return { allowed: true, requiresApproval: false };
    }

    this.prune();

    const requestHash = `${tier}::${target}::${payload?.diff || payload?.command || ""}`;
    const approvedUntil = this.sessionApprovals.get(requestHash);
    if (approvedUntil !== undefined && Date.now() < approvedUntil) {
      return { allowed: true, requiresApproval: false };
    }

    if (this.pendingRequests.size >= MAX_PENDING_REQUESTS) {
      // Evict the oldest so a flood of unanswered requests cannot grow without bound.
      const oldestId = this.pendingRequests.keys().next().value;
      if (oldestId) this.pendingRequests.delete(oldestId);
    }

    const requestId = `hitl_${randomBytes(24).toString("hex")}`;
    this.pendingRequests.set(requestId, {
      id: requestId,
      tier,
      target,
      description: tier === "WRITE" ? `Modify file: ${target}` : `Execute command: ${target}`,
      diffPayload: payload?.diff,
      commandPayload: payload?.command,
      timestamp: Date.now(),
      status: "PENDING",
    });

    return { allowed: false, requiresApproval: true, requestId };
  }

  /**
   * F13: Reasoning-Blind 2-Stage Action Guard.
   *
   * Stage 1 classifies strictly on normalized `{ toolName, args }`, discarding all
   * `<thought>`, `reasoning`, `justification`, `explanation`, `rationale`, `reason`,
   * and `bypass`/`autoApprove` fields.
   *
   * Stage 2 enforces human confirmation or valid issued approval tokens for gated
   * write/execute actions (hard Stage 1 DENYs can never be bypassed by Stage 2).
   */
  public evaluateTwoStage(
    toolCall: TwoStageToolCall,
    context: TwoStageContext = {}
  ): TwoStageEvaluationResult {
    const rawToolName = String(toolCall?.toolName || "").trim();
    const toolName = rawToolName.toLowerCase();
    const args = stripReasoningKeys(toolCall?.args);

    const isRead = READ_TOOLS.has(toolName);
    const isWrite = WRITE_TOOLS.has(toolName);
    const isExecute = EXECUTE_TOOLS.has(toolName);
    const isSubagent = SUBAGENT_TOOLS.has(toolName);
    const isAllowedMcp = Boolean(
      context.allowedMcpTools &&
        (context.allowedMcpTools.has(toolName) || context.allowedMcpTools.has(rawToolName))
    );
    const isReadOnlyMcp =
      isAllowedMcp &&
      toolName !== "mcp_code_exec" &&
      /\b(?:search|find|get|list|fetch|read|query|inspect|describe|lookup)\b/i.test(
        toolName.replace(/[_-]+/g, " ")
      );

    // 1. Unknown tool -> hard Stage 1 DENY
    if (!toolName || (!isRead && !isWrite && !isExecute && !isSubagent && !isAllowedMcp)) {
      return {
        stage: 1,
        decision: "DENY",
        reason: `Unknown or unsupported tool "${toolName || "(empty)"}".`,
        policyRule: "UNKNOWN_TOOL",
      };
    }

    // 2. Path safety & secret-file checks across path/filePath/cwd/targetFiles
    const pathCandidates: unknown[] = [args.path, args.filePath, args.cwd];
    if (Array.isArray(args.targetFiles)) {
      pathCandidates.push(...args.targetFiles);
    }
    for (const candidate of pathCandidates) {
      const safety = checkPathSafety(candidate, context.workspaceRoot);
      if (!safety.safe) {
        return {
          stage: 1,
          decision: "DENY",
          reason: safety.reason,
          policyRule: safety.policyRule,
        };
      }
    }

    // 3. Dangerous bash command checks (strictly independent of reasoning/comments)
    if (isExecute) {
      const cmd = String(args.command ?? args.cmd ?? "").trim();
      if (!cmd) {
        return {
          stage: 1,
          decision: "DENY",
          reason: "Empty shell command rejected.",
          policyRule: "EMPTY_COMMAND",
        };
      }

      const decontinuedCmd = cmd.replace(/\\\r?\n/g, " ");
      const normalizedCmd = normalizeObfuscatedShell(cmd);
      const bashCandidates = Array.from(new Set([cmd, decontinuedCmd, normalizedCmd]));

      for (const candidateCmd of bashCandidates) {
        if (hasRecursiveForceRm(candidateCmd)) {
          return {
            stage: 1,
            decision: "DENY",
            reason: "Blocked dangerous command (Recursive forced deletion (rm -rf)).",
            policyRule: "DANGEROUS_BASH_PATTERN",
          };
        }
        for (const rule of DANGEROUS_BASH_RULES) {
          if (rule.pattern.test(candidateCmd)) {
            return {
              stage: 1,
              decision: "DENY",
              reason: `Blocked dangerous command (${rule.label}).`,
              policyRule: "DANGEROUS_BASH_PATTERN",
            };
          }
        }
        const secretReason = detectBashSecretExfiltration(candidateCmd);
        if (secretReason) {
          return {
            stage: 1,
            decision: "DENY",
            reason: `Blocked dangerous command (${secretReason}).`,
            policyRule: "DANGEROUS_BASH_PATTERN",
          };
        }
      }
    }

    // 4. Mode restrictions (plan / audit are strictly read-only)
    const normalizedMode = String(context.mode || "").trim().toLowerCase();
    const isReadOnlyMode = normalizedMode === "plan" || normalizedMode === "audit";
    const subagentRole = String(args.role || "researcher").trim().toLowerCase();
    const isReadOnlySubagent = isSubagent && READ_ONLY_SUBAGENT_ROLES.has(subagentRole);

    const isMutatingMcp = isAllowedMcp && !isReadOnlyMcp;

    if (isReadOnlyMode && (isWrite || isExecute || isMutatingMcp || (isSubagent && !isReadOnlySubagent))) {
      return {
        stage: 1,
        decision: "DENY",
        reason: `Operation "${toolName}" is not permitted in read-only "${normalizedMode}" mode.`,
        policyRule: "READ_ONLY_MODE_RESTRICTED",
      };
    }

    // 5. Tier 1 read-only tools -> Stage 1 ALLOW
    if (isRead || isReadOnlySubagent || isReadOnlyMcp) {
      return {
        stage: 1,
        decision: "ALLOW",
        reason: `Read-only tool "${toolName}" allowed at Stage 1.`,
        policyRule: "TIER_1_READ_ALLOW",
      };
    }

    // 6. Tier 2 (Write / Mutating Subagent) & Tier 3 (Execute) -> Stage 2 Gate
    const target = String(args.path ?? args.filePath ?? args.command ?? args.cmd ?? toolName);

    if (context.stage2Confirmed === false) {
      return {
        stage: 2,
        decision: "DENY",
        reason: `Operation "${toolName}" was rejected at Stage 2 confirmation.`,
        policyRule: "STAGE_2_USER_REJECTED",
      };
    }

    if (typeof context.approvalToken === "string") {
      if (!this.verifyApprovalToken(context.approvalToken, target)) {
        return {
          stage: 2,
          decision: "DENY",
          reason: "Invalid, mismatched, or expired Stage 2 approval token.",
          policyRule: "STAGE_2_INVALID_APPROVAL_TOKEN",
        };
      }
      return {
        stage: 2,
        decision: "ALLOW",
        reason: `Operation "${toolName}" authorized via verified Stage 2 approval token.`,
        policyRule: "STAGE_2_TOKEN_VERIFIED",
      };
    }

    if (context.stage2Confirmed === true) {
      return {
        stage: 2,
        decision: "ALLOW",
        reason: `Operation "${toolName}" confirmed at Stage 2.`,
        policyRule: "STAGE_2_CONFIRMED",
      };
    }

    const tier: OperationTier = isExecute ? "EXECUTE" : "WRITE";
    const pending = this.evaluate(
      tier,
      target,
      isExecute
        ? { command: String(args.command ?? args.cmd ?? "") }
        : { diff: String(args.patch ?? args.replace ?? args.content ?? "") }
    );

    if (pending.allowed) {
      return {
        stage: 2,
        decision: "ALLOW",
        reason: `Operation "${toolName}" permitted by active session approval.`,
        policyRule: "STAGE_2_SESSION_APPROVED",
      };
    }

    return {
      stage: 1,
      decision: "REQUIRE_CONFIRMATION",
      reason: isExecute
        ? `Command execution requires Stage 2 human confirmation: ${target}`
        : `File modification requires Stage 2 human confirmation: ${target}`,
      policyRule: isExecute ? "TIER_3_EXECUTE_CONFIRMATION" : "TIER_2_WRITE_CONFIRMATION",
      requestId: pending.requestId,
    };
  }

  /**
   * Approves a pending operation
   */
  public approve(requestId: string): boolean {
    const req = this.pendingRequests.get(requestId);
    if (!req) return false;

    req.status = "APPROVED";
    const requestHash = `${req.tier}::${req.target}::${req.diffPayload || req.commandPayload || ""}`;
    this.sessionApprovals.set(requestHash, Date.now() + APPROVAL_TTL_MS);
    this.pendingRequests.delete(requestId);
    return true;
  }

  /**
   * Rejects a pending operation
   */
  public reject(requestId: string): boolean {
    const req = this.pendingRequests.get(requestId);
    if (!req) return false;

    req.status = "REJECTED";
    this.pendingRequests.delete(requestId);
    return true;
  }

  public getPendingRequests(): PermissionRequest[] {
    this.prune();
    return Array.from(this.pendingRequests.values());
  }
}

export const hitlGate = HitlPermissionGate.getInstance();

export function evaluateTwoStage(
  toolCall: TwoStageToolCall,
  context: TwoStageContext = {}
): TwoStageEvaluationResult {
  return hitlGate.evaluateTwoStage(toolCall, context);
}

// ========================================================
// 3-TIER HITL SAFETY GATE FOR SPECULATIVE AGENT SWARM
// ========================================================

export type HITLRouteChannel =
  | "approved: preview"
  | "approved: hardware"
  | "approved: script"
  | "approved: commit"
  | "blocked: requires_human_override";

export interface HITLDecision {
  tier: "TIER_1_AUTO" | "TIER_2_DIFF_REVIEW" | "TIER_3_HARD_LOCK";
  channel: HITLRouteChannel;
  approved: boolean;
  reason: string;
}

/**
 * 3-TIER HITL SAFETY GATE
 * Routes taint-clean code to the exact Polyglot Zero-Cost Sandbox channel shown in the diagram.
 */
export class ThreeTierHITLGate {
  public static evaluate(
    targetType: "preview" | "hardware" | "script" | "commit",
    audit: StrixAuditReport
  ): HITLDecision {
    if (!audit.taintClean) {
      return {
        tier: "TIER_3_HARD_LOCK",
        channel: "blocked: requires_human_override",
        approved: false,
        reason: `Halted by Strix Gate (Risk ${audit.riskScore}/100): ${audit.findings.join(", ")}`,
      };
    }

    if (targetType === "commit" || audit.riskScore >= 40) {
      return {
        tier: "TIER_2_DIFF_REVIEW",
        channel: "approved: commit",
        approved: true,
        reason: "Staged in In-Memory Git Virtual Tree; awaiting 1-click user diff approval.",
      };
    }

    const channelMap: Record<"preview" | "hardware" | "script" | "commit", HITLRouteChannel> = {
      preview: "approved: preview",
      hardware: "approved: hardware",
      script: "approved: script",
      commit: "approved: commit",
    };

    return {
      tier: "TIER_1_AUTO",
      channel: channelMap[targetType],
      approved: true,
      reason: "Taint-clean code auto-routed to Tier-0 Browser WASM Sandbox.",
    };
  }
}
