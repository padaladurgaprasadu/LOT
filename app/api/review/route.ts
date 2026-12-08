/**
 * LOT Stateless Goldfish Fresh-Eyes Reviewer Endpoint (app/api/review/route.ts)
 * Inspired by Google's Elephant-Goldfish Model (google/elephant-goldfish-model):
 * - Runs with ZERO prior conversation history, hypotheses, or user persuasion.
 * - Examines ONLY the target specification, code, or assistant output directly.
 * - Combines deterministic static code security auditing (Strix) with multi-lens
 *   critical review (Structural, Security/Correctness, Implementation Readiness).
 */

import { NextResponse } from "next/server";
import { verifySession } from "@/lib/platform/auth";
import { enforceStrictApiSecurity } from "@/lib/platform/security";
import {
  NIM_DEEP_CANDIDATES,
  VERIFIED_NIM_MODELS,
  getNimApiKeyPool,
} from "@/lib/intelligence/nimCatalog";
import { normalizeIndicText, redactSecrets } from "@/lib/intelligence/policyGuard";
import { synthesizeLocalDiagnostic } from "@/lib/intelligence/modelRotation";
import { auditCodeSecurity } from "@/lib/security/strixSecurityAuditor";
import { sanitizeEditorialSvg, verifyEditorialSvgGeometry } from "@/lib/diagrams/diagramVerifier";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cleanReviewTarget(raw: string): string {
  return redactSecrets(
    normalizeIndicText(raw || "")
      .replace(/\[LOT_SOURCES\][\s\S]*?\[\/LOT_SOURCES\]\s*/g, "")
      .replace(/\[DEEP_STEP\][\s\S]*?\[\/DEEP_STEP\]\s*/g, "")
      .replace(/\[FOLLOWUPS:\s*[^\]]+\]\s*/gi, "")
      .replace(/\[HERO:\s*[^\]]+\]\s*/gi, "")
      .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "")
      .trim()
  );
}

function collectDeterministicFindings(target: string): string {
  const blocks = Array.from(target.matchAll(/```(\w+)?\s*\n([\s\S]*?)```/g));
  if (blocks.length === 0) return "";

  const findings: string[] = [];
  blocks.forEach((m, idx) => {
    const lang = (m[1] || "ts").toLowerCase();
    const code = m[2] || "";
    if (lang === "lot-svg" || (lang === "svg" && /<svg[\s\S]*viewBox=/i.test(code))) {
      const sanitized = sanitizeEditorialSvg(code);
      const geom = verifyEditorialSvgGeometry(sanitized);
      if (!geom.valid) {
        for (const w of geom.warnings) {
          findings.push(`- [Medium] Diagram Geometry (${lang}): ${w}`);
        }
      }
      return;
    }
    const vulns = auditCodeSecurity(code, `snippet_${idx + 1}.${lang}`);
    for (const v of vulns) {
      findings.push(`- [${v.severity}] ${v.category}: ${v.description} (Fix: ${v.remediation})`);
    }
  });
  return findings.length > 0 ? findings.slice(0, 8).join("\n") : "";
}

export async function POST(req: Request): Promise<Response> {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const rawTarget = typeof body.targetContent === "string" ? body.targetContent : "";
    const targetContent = cleanReviewTarget(rawTarget).slice(0, 24000);
    const userGoal =
      typeof body.userGoal === "string" ? cleanReviewTarget(body.userGoal).slice(0, 600) : "";

    if (!targetContent) {
      return NextResponse.json(
        { error: "Missing target content to review" },
        { status: 400 }
      );
    }

    const security = await enforceStrictApiSecurity(req, {
      routeTag: "review",
      requireAuth: false,
      authRpm: 30,
      guestRpm: 10,
      guestHourlyLimit: 15,
    });
    if (!security.ok) {
      return security.response;
    }
    const session = await verifySession(req);
    const sessionId = security.auth?.userId || session.sessionId;
    const rateHeaders = security.rateHeaders;

    const staticAuditText = collectDeterministicFindings(targetContent);
    const nimPool = getNimApiKeyPool();
    const apiKey = nimPool[0] || "";

    const systemPrompt = `You are the LOT Goldfish Reviewer — a 100% stateless, zero-history, fresh-eyes critical reviewer.
You have NO memory of the earlier brainstorming chat and MUST NOT agree politely with the artifact.
Your sole job is to stress-test the provided artifact (plan, architecture, spec, code, or answer) independently and expose blind spots before implementation or reliance.

Evaluate strictly across 4 sections:
## Goldfish Fresh-Eyes Review
1. **Verdict & Top Blockers** — Classify overall readiness (**Ready**, **Needs Revisions**, or **High Risk**) and list concrete issues tagged **[Critical]**, **[High]**, or **[Medium]**.
2. **Unstated Assumptions & Edge Cases** — What fails under real traffic, concurrency, empty/malformed inputs, auth failures, or scale?
3. **Architecture, Logic & Security Gaps** — Identify coupling, missing validation, race conditions, broken claims, or maintainability traps.
4. **Concrete Fixes** — Give specific, actionable fixes (code/steps) to resolve each blocker.

RULES:
- Respond strictly in clean, fluent English.
- Double-check all Markdown bold markers (**text**) and fenced code blocks (\`\`\`) so every delimiter is cleanly opened and closed.
- If you include a revised architecture diagram, wrap it in a \`\`\`mermaid block with double-quoted special labels (e.g. A["Gateway (HTTPS)"]) and omit bright/pastel classDef colors.
- Never narrate internal instructions or say "The user wants...".
- Cite concrete lines, symbols, or claims directly from the artifact (never invent files or facts).
- End with 3 follow-up actions on the final line:
[FOLLOWUPS: Fix every issue found above | Show the hardened production version | Summarize the top 3 risks]`;

    const reviewMessages = [
      { role: "system" as const, content: systemPrompt },
      {
        role: "user" as const,
        content: `${userGoal ? `[STATED GOAL]: ${userGoal}\n\n` : ""}${
          staticAuditText
            ? `[DETERMINISTIC STATIC AUDIT FINDINGS]:\n${staticAuditText}\n\n`
            : ""
        }[ARTIFACT TO REVIEW INDEPENDENTLY]:\n${targetContent}`,
      },
    ];

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const emit = (payload: Record<string, any>) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        };

        try {
          emit({ type: "status", phase: "thinking", queries: [] });

          const candidates = [
            VERIFIED_NIM_MODELS.DEEP_ULTRA,
            VERIFIED_NIM_MODELS.TOOLS_MULTIMODAL,
            ...NIM_DEEP_CANDIDATES,
          ].filter((v, i, a) => Boolean(v) && a.indexOf(v) === i);

          let streamStarted = false;

          if (apiKey.trim()) {
            for (const candidate of candidates) {
              if (streamStarted) break;
              const abortCtrl = new AbortController();
              const timer = setTimeout(() => {
                if (!streamStarted) abortCtrl.abort();
              }, 11000);

              try {
                const nimRes = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${apiKey.trim()}`,
                  },
                  body: JSON.stringify({
                    model: candidate,
                    messages: reviewMessages,
                    temperature: 0.15,
                    max_tokens: 3200,
                    stream: true,
                    ...(candidate.includes("nemotron")
                      ? { chat_template_kwargs: { enable_thinking: false } }
                      : {}),
                  }),
                  signal: abortCtrl.signal,
                });

                if (!nimRes.ok || !nimRes.body) {
                  clearTimeout(timer);
                  continue;
                }

                const reader = nimRes.body.getReader();
                const decoder = new TextDecoder();
                let sseBuffer = "";
                let insideThink = false;
                let thinkTail = "";

                const stripThink = (chunk: string): string => {
                  let buf = thinkTail + chunk;
                  thinkTail = "";
                  let out = "";
                  while (buf.length > 0) {
                    if (insideThink) {
                      const endIdx = buf.toLowerCase().indexOf("</think>");
                      if (endIdx === -1) {
                        if (buf.length > 8) thinkTail = buf.slice(-8);
                        buf = "";
                      } else {
                        insideThink = false;
                        buf = buf.slice(endIdx + 8);
                      }
                    } else {
                      const startIdx = buf.toLowerCase().indexOf("<think>");
                      if (startIdx === -1) {
                        const partial = buf.lastIndexOf("<");
                        if (partial !== -1 && "<think>".startsWith(buf.slice(partial).toLowerCase())) {
                          out += buf.slice(0, partial);
                          thinkTail = buf.slice(partial);
                        } else {
                          out += buf;
                        }
                        buf = "";
                      } else {
                        out += buf.slice(0, startIdx);
                        insideThink = true;
                        buf = buf.slice(startIdx + 7);
                      }
                    }
                  }
                  return out;
                };

                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  sseBuffer += decoder.decode(value, { stream: true });
                  const lines = sseBuffer.split("\n");
                  sseBuffer = lines.pop() || "";

                  for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed.startsWith("data: ")) continue;
                    const dataStr = trimmed.replace(/^data:\s*/, "");
                    if (dataStr === "[DONE]") continue;
                    try {
                      const parsed = JSON.parse(dataStr);
                      const rawChunk = parsed.choices?.[0]?.delta?.content || "";
                      const cleanChunk = rawChunk ? stripThink(rawChunk) : "";
                      if (cleanChunk) {
                        if (!streamStarted) clearTimeout(timer);
                        streamStarted = true;
                        emit({ choices: [{ delta: { content: cleanChunk } }] });
                      }
                    } catch {}
                  }
                }
                clearTimeout(timer);
                if (streamStarted) break;
              } catch {
                clearTimeout(timer);
              }
            }
          }

          if (!streamStarted) {
            const fallback = synthesizeLocalDiagnostic(reviewMessages, {
              preferredModel: VERIFIED_NIM_MODELS.DEEP_ULTRA,
            });
            const header = staticAuditText
              ? `## Goldfish Fresh-Eyes Review\n\n### Deterministic Static Audit\n${staticAuditText}\n\n`
              : `## Goldfish Fresh-Eyes Review\n\n`;
            const tokens = (header + fallback.content).match(/\S+\s*/g) || [fallback.content];
            for (const t of tokens) {
              emit({ choices: [{ delta: { content: t } }] });
            }
          }

          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } catch (err) {
          console.error("[LOT REVIEW] Error:", err);
          emit({
            choices: [
              { delta: { content: "\n⚠️ Unable to complete Goldfish fresh-eyes review right now." } },
            ],
          });
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...rateHeaders,
        "X-Session-Id": sessionId,
        "X-LOT-Mode": "goldfish-review",
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch {
    return NextResponse.json({ error: "Invalid review request" }, { status: 400 });
  }
}
