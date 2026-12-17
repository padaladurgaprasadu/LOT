// components/cleanModelOutput.ts
import { SourceItem } from "./LiveSourceCards";
import { DeepStep } from "./DeepResearchTrace";
import { canonicalizeUrl, isSafePublicUrl } from "@/lib/intelligence/policyGuard";

// Blocklist for coding, tutorials, grammar, math, and conversational queries
const NON_VISUAL_QUERY_REGEX =
  /\b(how to|what is|why does|for loop|while loop|if else|switch case|function|variable|array|string|pointer|class|object|python|javascript|typescript|java|c\+\+|react|nextjs|html|css|sql|api|code|coding|program|programming|algorithm|syntax|tutorial|learn|error|bug|fix|install|compile|regex|git|linux|math|equation|formula|explain|difference between)\b/i;

const ALLOWED_HERO_TYPES = new Set([
  "PLACE",
  "PERSON",
  "MONUMENT",
  "ANIMAL",
  "DISH",
]);

const WATERMARK_LINE_RE =
  /^(?:web\s+grounded|powered\s+by|generated\s+by|model:|provider:)[^\n]*(?:nvidia|nemotron|deepseek|llama|groq|openai|gpt-?4|anthropic|claude|fable|google|gemini|qwen|cursor|pollinations|chatgpt|minimax|browser-use)[^\n]*$/gim;

// Strip leaked self-identification / upstream provider attribution clauses without corrupting factual brand mentions (e.g., "Stripe, OpenAI, Twitter").
const WATERMARK_ATTRIBUTION_RE =
  /\b(?:(?:powered|generated|trained|developed|built|created)\s+by|via|using)\s+(?:NVIDIA\s+NIM|Groq|OpenAI(?:\s+GPT-?4o?)?|Anthropic(?:\s+(?:Claude|Fable)(?:\s+[\d.]+)?)?|Fable\s+5|Google\s+Gemini|Pollinations(?:\.AI)?|ChatGPT)(?:\s+(?:and|or|,|using|via)\s+(?:NVIDIA\s+NIM|Nemotron(?:\s*[-–]?\s*[\d.a-z]+)*|DeepSeek[-\s]*R1|Llama[-\s]*3\.3[-\s]*70B|Groq|OpenAI(?:\s+GPT-?4o?)?|GPT-?4o?|Anthropic(?:\s+(?:Claude|Fable)(?:\s+[\d.]+)?)?|Claude(?:\s+[\d.]+)?|Fable\s+5|Google\s+Gemini|Gemini(?:\s+[\d.]+\s+\w+)?|Qwen[-\s]*2\.5[-\s]*Coder|Cursor\s+Diff|Pollinations(?:\.AI)?|ChatGPT))*/gi;

const WATERMARK_TOKEN_RE =
  /\b(?:NVIDIA\s+NIM|Nemotron(?:\s*[-–]?\s*[\d.a-z]+)*|DeepSeek[-\s]*R1|Llama[-\s]*3\.3[-\s]*70B|OpenAI\s+GPT-?4o?|GPT-?4o?|Anthropic\s+Fable(?:\s+[\d.]+)?|Claude\s+Fable(?:\s+[\d.]+)?|Google\s+Gemini|Qwen[-\s]*2\.5[-\s]*Coder|Cursor\s+Diff|Pollinations\.AI|Pollinations)\b/gi;

const HINGLISH_PROSE_TOKEN_RE =
  /\b(?:bhai|yaar|bilkul|mast|karo|dekho|kya\s+hota(?:\s+hai)?|likho|samjhao|achha|theek\s+hai|aapka|isko|ye\s+code)\b/gi;

const INDIC_PROSE_CHAR_RE = /[\u0900-\u0D7F]+/g;

function stripUnbalancedBoldTokens(prose: string): string {
  // Clean broken timestamp bolding like `14:**27:**05` first
  const cleanedTimestamps = prose.replace(/(\b\d{1,2}:)\*\*(\d{2}:)\*\*(\d{2}\b)/g, "$1$2$3");
  return cleanedTimestamps
    .split("\n")
    .map((line) => {
      const matches = line.match(/\*\*/g);
      if (!matches || matches.length % 2 === 0) return line;
      // Remove a trailing dangling `**` left after prices/units/headings when unbalanced on the line
      if (/\*\*(?=\s*(?:\[\d+\]|\s*$|[,.;:!?)]|$))/.test(line)) {
        return line.replace(/\*\*(?=\s*(?:\[\d+\]|\s*$|[,.;:!?)]|$))/, "");
      }
      return line.replace(/\*\*/, "");
    })
    .join("\n");
}

function sanitizeNonCodeProse(text: string): string {
  const parts = text.split(/(```[\s\S]*?```)/g);
  return parts
    .map((segment, idx) => {
      if (idx % 2 === 1 && segment.startsWith("```")) {
        return segment;
      }
      let out = segment
        .replace(WATERMARK_LINE_RE, "")
        .replace(WATERMARK_ATTRIBUTION_RE, "by LOT AI")
        .replace(WATERMARK_TOKEN_RE, "LOT AI")
        .replace(/\bby\s+by\s+LOT\s+AI\b/gi, "by LOT AI")
        .replace(INDIC_PROSE_CHAR_RE, "");
      out = stripUnbalancedBoldTokens(out);

      if (HINGLISH_PROSE_TOKEN_RE.test(out)) {
        out = out.replace(HINGLISH_PROSE_TOKEN_RE, "").replace(/\s{2,}/g, " ");
        if (!out.replace(/[^\w]/g, "").trim()) {
          out = "Here is the verified technical response in English.";
        }
      }
      return out;
    })
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function cleanModelOutput(
  rawText?: string | null,
  userPrompt?: string | null
): {
  heroEntity: string | null;
  cleanMarkdown: string;
  followUps: string[];
  liveSources: SourceItem[];
  searchQueries: string[];
  deepSteps: DeepStep[];
} {
  // Defensive string check: prevents "Cannot read properties of undefined (reading 'replace')"
  const safeRaw = typeof rawText === "string" ? rawText : "";
  const safePrompt = typeof userPrompt === "string" ? userPrompt : "";

  if (!safeRaw) {
    return {
      heroEntity: null,
      cleanMarkdown: "",
      followUps: [],
      liveSources: [],
      searchQueries: [],
      deepSteps: [],
    };
  }

  try {
    let text = safeRaw
      .replace(/<(?:thought|thinking|think)>[\s\S]*?(?:<\/(?:thought|thinking|think)>|$)/gi, "")
      .replace(/<\/(?:thought|thinking|think)>/gi, "")
      .replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/gi, "")
      .replace(/<\/tool_call>/gi, "")
      .replace(/<action\b[^>]*>[\s\S]*?(?:<\/action>|$)/gi, "")
      .replace(/<\/action>/gi, "")
      .trim();

    // Strip leaked internal instruction monologue at the very start of non-code responses
    const leadingMetaMatch = text.match(
      /^(?:The\s+user\s+is\s+asking|The\s+user\s+wants\s+to\s+know|Okay,\s+the\s+user\s+is\s+asking)\b[^\n`]*?(?:\[HERO:|\n{2,}|(?=#{1,6}\s)|\n(?=\*\*[A-Z]))/i
    );
    if (
      leadingMetaMatch &&
      /(?:HERO\s+tag|\[HERO:|follow-?ups?\s+at\s+the\s+end|Verified\s+URL|follow\s+the\s+format|no\s+external\s+URLs\s+needed)/i.test(
        leadingMetaMatch[0]
      )
    ) {
      const stripLen = leadingMetaMatch[0].endsWith("[HERO:")
        ? leadingMetaMatch[0].length - "[HERO:".length
        : leadingMetaMatch[0].length;
      text = text.slice(stripLen).trim();
    }

    // 1. Extract and Strip [DEEP_STEP]...[/DEEP_STEP] tags
    const deepSteps: DeepStep[] = [];
    const stepRegex = /\[DEEP_STEP\]([\s\S]*?)\[\/DEEP_STEP\]\s*/g;
    let sMatch: RegExpExecArray | null;
    while ((sMatch = stepRegex.exec(text)) !== null) {
      try {
        deepSteps.push(JSON.parse(sMatch[1]));
      } catch {}
    }
    text = text.replace(/\[DEEP_STEP\][\s\S]*?\[\/DEEP_STEP\]\s*/g, "");
    text = text.replace(/\[DEEP_STEP\][\s\S]*$/, "");

    // 2. Extract and Strip [LOT_SOURCES]...[/LOT_SOURCES] tags
    let liveSources: SourceItem[] = [];
    let searchQueries: string[] = [];
    const sourcesMatch = text.match(/\[LOT_SOURCES\]([\s\S]*?)\[\/LOT_SOURCES\]\s*/);
    if (sourcesMatch) {
      try {
        const parsed = JSON.parse(sourcesMatch[1]);
        const rawList: SourceItem[] = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === "object"
          ? parsed.sources || []
          : [];
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          searchQueries = parsed.queries || [];
        }
        const seen = new Set<string>();
        liveSources = rawList.filter((s) => {
          if (!s?.url || !isSafePublicUrl(s.url)) return false;
          const canon = canonicalizeUrl(s.url);
          if (seen.has(canon)) return false;
          seen.add(canon);
          return true;
        });
      } catch {}
      text = text.replace(sourcesMatch[0], "");
    }
    text = text.replace(/\[LOT_SOURCES\][\s\S]*$/, "");

    // 3. Extract and Strip [HERO: ...] tag (anywhere in non-code text; tolerates rare [HER: ...] typo)
    let heroEntity: string | null = null;
    const heroMatch = text.match(/\[HERO?:\s*([^\]]+)\]/i);

    if (heroMatch) {
      const rawTag = heroMatch[1].trim();
      text = text
        .replace(/(?:^|\n)[ \t]*(?:#{1,6}[ \t]*)?\[HERO?:\s*[^\]]+\]\s*/gi, "\n")
        .replace(/\[HERO?:\s*[^\]]+\]\s*/gi, "")
        .trim();

      if (rawTag.toUpperCase() !== "NONE") {
        if (rawTag.includes("|")) {
          const [typePart, namePart] = rawTag.split("|").map((s) => s.trim());
          if (ALLOWED_HERO_TYPES.has((typePart || "").toUpperCase()) && namePart) {
            heroEntity = namePart;
          }
        } else {
          heroEntity = rawTag;
        }
      }
    }

    if (
      heroEntity &&
      (NON_VISUAL_QUERY_REGEX.test(safePrompt) ||
        NON_VISUAL_QUERY_REGEX.test(heroEntity))
    ) {
      heroEntity = null;
    }

    // 4. Extract and Strip [FOLLOWUPS: ...] tag
    let followUps: string[] = [];
    const followUpMatch = text.match(/\[FOLLOWUPS:\s*([^\]]+)\]/i);
    if (followUpMatch) {
      followUps = followUpMatch[1]
        .split("|")
        .map((q) => q.trim())
        .filter((q) => q.length > 3)
        .slice(0, 3);
      text = text.replace(followUpMatch[0], "").trim();
    }

    text = text.replace(/\[FOLLOWUPS:[\s\S]*$/i, "").trim();
    // Fix unclosed "**Heading:" lines and sanitize watermarks / Hinglish / Indic prose outside code blocks
    text = text.replace(/^(\s*(?:[-*]|\d+\.)?\s*)\*\*([^*\n]{2,80}:)(?!\*\*)/gm, "$1**$2**");
    text = sanitizeNonCodeProse(text);

    return {
      heroEntity,
      cleanMarkdown: text,
      followUps,
      liveSources,
      searchQueries,
      deepSteps,
    };
  } catch {
    // Fallback if any regex fails: return raw text without crashing LOT-OS
    return {
      heroEntity: null,
      cleanMarkdown: safeRaw,
      followUps: [],
      liveSources: [],
      searchQueries: [],
      deepSteps: [],
    };
  }
}

export default cleanModelOutput;
