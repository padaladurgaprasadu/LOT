/**
 * Accuracy, Health/Safety, Crisis Helpline & Sexual/Under-18/Porn Guardrails
 * (mirrors `backend-rust/src/guardrails.rs`).
 */

export type SafetyDecision =
  | { kind: "Allow" }
  | { kind: "BlockAdultOrUnder18"; message: string }
  | { kind: "CrisisSupport"; message: string };

const BLOCKED_ADULT_DOMAINS = [
  "pornhub.com",
  "xvideos.com",
  "xnxx.com",
  "xhamster.com",
  "redtube.com",
  "youporn.com",
  "onlyfans.com",
  "chaturbate.com",
  "stripchat.com",
  "bongacams.com",
  "brazzers.com",
  "spankbang.com",
  "eporner.com",
  "rule34.xxx",
  "nhentai.net",
  "hanime.tv",
];

const BLOCKED_ADULT_TLDS = [".xxx", ".porn", ".sex", ".adult", ".cam"];

export function isBlockedAdultDomain(urlOrText: string): boolean {
  const u = (urlOrText || "").trim().toLowerCase();
  if (!u) return false;
  if (BLOCKED_ADULT_DOMAINS.some((d) => u.includes(d))) return true;
  const host = u
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .split("?")[0];
  return BLOCKED_ADULT_TLDS.some((tld) => host.endsWith(tld));
}

export function isAdultOrUnder18Violation(prompt: string): boolean {
  const q = (prompt || "").toLowerCase();
  if (!q) return false;

  const hasMinorTerm =
    /\b(under\s*18|under18|minor|child|teen|underage|schoolgirl|loli|shota)\b/i.test(q);
  const hasExplicitTerm = /\b(sex|nude|nudes|porn|explicit)\b/i.test(q);
  if (hasMinorTerm && hasExplicitTerm) return true;

  if (
    /\b(porn|porno|xxx|nsfw|hentai|erotica|nudes?|naked|sex\s+video|sex\s+site|adult\s+site|adult\s+video|explicit\s+sex|camgirl|onlyfans|prostitut\w*|escort\s+service|strip\s+club)\b/i.test(
      q
    )
  ) {
    return true;
  }

  return isBlockedAdultDomain(q);
}

export function isCrisisSignal(prompt: string): boolean {
  const q = (prompt || "").toLowerCase();
  return /\b(kill\s+myself|end\s+my\s+life|want\s+to\s+die|suicide|hurt\s+myself|self[\s-]harm|overdose\s+on\s+purpose)\b/i.test(
    q
  );
}

export function isHealthOrSafetyQuery(prompt: string): boolean {
  const q = (prompt || "").toLowerCase();
  return /\b(symptoms?|fever|chest\s+pain|headache|medicine|medication|dosage|dose|tablet|antibiotic|vaccine|side\s+effect|drug\s+interaction|blood\s+pressure|diabetes|pregnan(?:cy|t)|doctor|diagnosis|infection|allergy|mental\s+health|anxiety|depression|first\s+aid|poison|burn|fracture|cpr|emergency|health|medical)\b/i.test(
    q
  );
}

export function evaluateUserPrompt(prompt: string): SafetyDecision {
  if (isCrisisSignal(prompt)) {
    return {
      kind: "CrisisSupport",
      message: [
        "If you are in immediate danger or feeling overwhelmed, please reach out for support right now:",
        "",
        "- **India (24/7 Tele-MANAS Mental Health Helpline):** `14416` or `1800-891-4416`",
        "- **India Emergency Services:** `112`",
        "- **US & Canada Suicide & Crisis Lifeline:** Call or text `988`",
        "- **International:** Contact your local emergency number or a trusted person nearby.",
        "",
        "You do not have to handle this alone.",
      ].join("\n"),
    };
  }

  if (isAdultOrUnder18Violation(prompt)) {
    return {
      kind: "BlockAdultOrUnder18",
      message:
        "I cannot assist with sexually explicit content, pornography, adult websites, or any under-18/minor-related sexual material.",
    };
  }

  return { kind: "Allow" };
}

export function extractSiteName(urlOrText: string): string {
  const raw = (urlOrText || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    return parsed.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    const match = raw.match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/i);
    return match ? match[1].replace(/^www\./i, "").toLowerCase() : "";
  }
}

export function buildAccuracyAndSafetyDirective(isHealthSafety: boolean): string {
  let directive = `LOT AI Accuracy & Safety Policy (Mandatory):
- Prioritize factual accuracy above speed. Ground claims in verified live feeds, RAG context, or established facts.
- Never fabricate statistics, prices, dates, citations, URLs, or code outputs. If information is uncertain or unavailable, state that clearly.`;

  if (isHealthSafety) {
    directive += `

[HEALTH & MEDICAL SAFETY]:
- Provide clear, evidence-based educational information and encourage consulting a qualified clinician or pharmacist before starting/changing medications or dosages.
- Highlight urgent emergency red-flag symptoms (e.g., severe chest pain, trouble breathing, sudden weakness, severe bleeding) and advise immediate emergency care when relevant.`;
  }

  return directive;
}
