/**
 * Strix Autonomous AI Security Auditor & Remediation Engine
 * Inspired by https://github.com/usestrix/strix
 * Performs automated static vulnerability, secret-leak, and Supabase RLS auditing.
 */

export interface SecurityVulnerability {
  id: string;
  severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  category:
    | "SQL_INJECTION"
    | "XSS"
    | "SSRF"
    | "AUTH_BYPASS"
    | "INSECURE_SECRET"
    | "RCE"
    | "RLS_EXPOSURE";
  file: string;
  line?: number;
  description: string;
  remediation: string;
}

export function auditCodeSecurity(code: string, fileName = "input.ts"): SecurityVulnerability[] {
  const vulnerabilities: SecurityVulnerability[] = [];
  const lowerFile = fileName.toLowerCase();

  // 1. Hardcoded Secrets Check
  if (/(api[_-]?key|secret|password|token)\s*[:=]\s*['"`][a-zA-Z0-9_\-]{16,}['"`]/i.test(code)) {
    vulnerabilities.push({
      id: "STRIX-SEC-001",
      severity: "CRITICAL",
      category: "INSECURE_SECRET",
      file: fileName,
      description: "Hardcoded API secret or credential detected in source code.",
      remediation: "Store all sensitive credentials in environment variables (`process.env.SECRET_KEY`).",
    });
  }

  // 2. Client-side Exposure of Server-Only Secrets (service_role / DATABASE_URL / NEXT_PUBLIC_*_SECRET)
  const isClientModule =
    /"use client"|'use client'/i.test(code) || /(?:^|\/)components\//i.test(fileName);
  if (
    (isClientModule && /\b(SUPABASE_SERVICE_ROLE_KEY|DATABASE_URL|POSTGRES_URL)\b/.test(code)) ||
    /\bNEXT_PUBLIC_[A-Z0-9_]*(SERVICE_ROLE|SECRET|PRIVATE_KEY)\b/.test(code)
  ) {
    vulnerabilities.push({
      id: "STRIX-SEC-004",
      severity: "CRITICAL",
      category: "INSECURE_SECRET",
      file: fileName,
      description: "Server-only database or service_role secret referenced in client-exposed code.",
      remediation: "Keep `SUPABASE_SERVICE_ROLE_KEY` and `DATABASE_URL` strictly inside server API routes.",
    });
  }

  // 3. Direct Raw SQL Query / SQL Injection
  if (/(\$query|db\.query|SELECT\s+.*FROM|exec\()\s*.*(\+|\$\{)/i.test(code)) {
    vulnerabilities.push({
      id: "STRIX-SEC-002",
      severity: "CRITICAL",
      category: "SQL_INJECTION",
      file: fileName,
      description: "Unsanitized dynamic string concatenation detected in SQL/Database query.",
      remediation: "Use parameterized queries or prepared statements (`$1, $2` or ORM bindings).",
    });
  }

  // 4. Unsafe eval / innerHTML (XSS / RCE)
  if (/\b(eval\(|dangerouslySetInnerHTML|innerHTML\s*=)/i.test(code)) {
    vulnerabilities.push({
      id: "STRIX-SEC-003",
      severity: "HIGH",
      category: "XSS",
      file: fileName,
      description: "Unsafe DOM insertion or dynamic evaluation detected (potential XSS/RCE).",
      remediation: "Use sanitized React text nodes or DOMPurify before injecting dynamic content.",
    });
  }

  // 5. Supabase / Postgres Row Level Security (RLS) Pre-Flight Checks
  if (lowerFile.endsWith(".sql") || /\bcreate\s+table\b/i.test(code)) {
    const createsTable = /\bcreate\s+table\b/i.test(code);
    const enablesRls = /\benable\s+row\s+level\s+security\b/i.test(code);
    const createsPolicy = /\bcreate\s+policy\b/i.test(code);

    if (createsTable && !enablesRls) {
      vulnerabilities.push({
        id: "STRIX-RLS-001",
        severity: "HIGH",
        category: "RLS_EXPOSURE",
        file: fileName,
        description: "SQL schema creates a table without enabling Row Level Security (`ENABLE ROW LEVEL SECURITY`).",
        remediation: "Run `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` and add `CREATE POLICY` scoped to `auth.uid()`.",
      });
    } else if (enablesRls && !createsPolicy) {
      vulnerabilities.push({
        id: "STRIX-RLS-002",
        severity: "HIGH",
        category: "RLS_EXPOSURE",
        file: fileName,
        description: "Row Level Security is enabled without defining any access `CREATE POLICY`.",
        remediation: "Define an explicit `CREATE POLICY ... USING (auth.uid() = user_id)` rule.",
      });
    }

    if (/\bcreate\s+policy\b[\s\S]{0,200}?\b(using|with\s+check)\s*\(\s*true\s*\)/i.test(code)) {
      vulnerabilities.push({
        id: "STRIX-RLS-003",
        severity: "HIGH",
        category: "RLS_EXPOSURE",
        file: fileName,
        description: "Overly permissive RLS policy (`USING (true)` or `WITH CHECK (true)`) exposes all rows publicly.",
        remediation: "Restrict policy access to authenticated owners (`auth.uid() = user_id`).",
      });
    }
  }

  return vulnerabilities;
}

export function auditWorkspaceSecurity(
  files: Record<string, string>
): SecurityVulnerability[] {
  const all: SecurityVulnerability[] = [];
  for (const [filePath, content] of Object.entries(files || {})) {
    if (typeof content !== "string" || !content.trim()) continue;
    if (!/\.(ts|tsx|js|jsx|sql)$/i.test(filePath)) continue;
    all.push(...auditCodeSecurity(content, filePath));
  }
  return all;
}

export function generateSecurityAuditReport(vulnerabilities: SecurityVulnerability[]): string {
  if (vulnerabilities.length === 0) {
    return "### Strix Security Audit: 0 Vulnerabilities Detected (Clean Build)";
  }

  const rows = vulnerabilities
    .map(
      (v) =>
        `| **${v.severity}** | \`${v.category}\` | \`${v.file}\` | ${v.description} | ${v.remediation} |`
    )
    .join("\n");

  return `### Strix Security Audit Report\n\n| Severity | Category | File | Issue | Remediation |\n| :--- | :--- | :--- | :--- | :--- |\n${rows}`;
}
