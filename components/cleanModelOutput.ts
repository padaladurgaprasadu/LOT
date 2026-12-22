// components/cleanModelOutput.ts
import { SourceItem } from "./LiveSourceCards";
import { DeepStep } from "./DeepResearchTrace";
import { canonicalizeUrl, isSafePublicUrl } from "@/lib/intelligence/policyGuard";

// Blocklist for coding, tutorials, grammar, math, and conversational queries
const NON_VISUAL_QUERY_REGEX =
  /\b(how to|what is|why does|for loop|while loop|if else|switch case|function|variable|array|string|pointer|class|object|python|javascript|typescript|java|c\+\+|react|nextjs|html|css|sql|api|code|coding|program|programming|algorithm|syntax|tutorial|learn|error|bug|fix|install|compile|regex|git|linux|math|equation|formula|explain|difference between)\b/i;

/**
 * Hides any incomplete trailing citation/link URL (e.g. `[[1]](https://news.google.com/...`)
 * while `isStreaming` is true so raw URLs never flash as plain text mid-stream.
 */
export function sanitizeStreamingMarkdown(content: string, isStreaming: boolean): string {
  if (!isStreaming || !content) return content;
  return content
    .replace(/(\[\[?\d+\]?\]|\[[^\]\n]+\])\(\s*https?:\/\/[^\s)]*$/g, "$1")
    .replace(/(\[\[?\d+\]?\]|\[[^\]\n]+\])\(\s*$/g, "$1");
}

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
const MODEL_ATTRIBUTION_ENTITY =
  "(?:NVIDIA\\s+NIM|Nemotron(?:\\s*[-–]?\\s*[\\d.a-z]+)*|DeepSeek[-\\s]*R1|Llama[-\\s]*3\\.3[-\\s]*70B|Groq|OpenAI(?:\\s+GPT-?4o?)?|GPT-?4o?|Anthropic(?:\\s+(?:Claude|Fable)(?:\\s+[\\d.]+)?)?|Claude(?:\\s+[\\d.]+)?|Fable\\s+5|Google\\s+Gemini|Gemini(?:\\s+[\\d.]+\\s+\\w+)?|Qwen[-\\s]*2\\.5[-\\s]*Coder|Cursor\\s+Diff|Pollinations(?:\\.AI)?|ChatGPT)";

const WATERMARK_ATTRIBUTION_RE = new RegExp(
  `\\b(?:(?:powered|generated|trained|developed|built|created)\\s+by|via|using)\\s+${MODEL_ATTRIBUTION_ENTITY}(?:\\s+(?:and|or|,|with|using|via)\\s+${MODEL_ATTRIBUTION_ENTITY})*`,
  "gi"
);

// Always-internal persona/proxy watermarks (never legitimate user-facing facts outside code blocks)
const WATERMARK_ALWAYS_RE =
  /\b(?:Anthropic\s+Fable(?:\s+[\d.]+)?|Claude\s+Fable(?:\s+[\d.]+)?|Fable\s+5|Cursor\s+Diff|Pollinations\.AI|Pollinations|ChatGPT)\b/gi;

// Model/provider tokens stripped unless the user prompt is factually asking about that model/provider
const WATERMARK_MODEL_TOKEN_RE =
  /\b(?:NVIDIA\s+NIM|Nemotron(?:\s*[-–]?\s*[\d.a-z]+)*|DeepSeek[-\s]*R1|Llama[-\s]*3\.3[-\s]*70B|OpenAI\s+GPT-?4o?|GPT-?4o?|Google\s+Gemini|Qwen[-\s]*2\.5[-\s]*Coder)\b/gi;

const HINGLISH_PROSE_TOKEN_RE =
  /\b(?:bhai|yaar|bilkul|mast|karo|dekho|kya\s+hota(?:\s+hai)?|likho|samjhao|achha|theek\s+hai|aapka|isko|ye\s+code)\b/gi;

const INDIC_PROSE_CHAR_RE = /[\u0900-\u0D7F]+/g;

/**
 * Splits text into protected code spans (fenced ```...``` and inline `...`) and non-code prose.
 * Preserves fenced/inline code blocks verbatim.
 */
function splitCodeAndProse(text: string): Array<{ isCode: boolean; text: string }> {
  const segments: Array<{ isCode: boolean; text: string }> = [];
  const tokenRe = /```[\s\S]*?(?:```|$)|`[^`\n]+`/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ isCode: false, text: text.slice(lastIndex, match.index) });
    }
    segments.push({ isCode: true, text: match[0] });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ isCode: false, text: text.slice(lastIndex) });
  }
  return segments;
}

/**
 * Strips <think>/<thought>/<thinking>/<tool_call>/<action> markup outside code blocks.
 * If <think> is unclosed and nothing else arrived outside it, preserves the inner reasoning text.
 */
function stripControlTagsOutsideCode(raw: string): string {
  let out = "";
  let i = 0;
  const len = raw.length;

  while (i < len) {
    // 1. Fenced code block: copy verbatim
    if (raw.startsWith("```", i)) {
      const closeFence = raw.indexOf("```", i + 3);
      if (closeFence === -1) {
        out += raw.slice(i);
        break;
      }
      out += raw.slice(i, closeFence + 3);
      i = closeFence + 3;
      continue;
    }

    // 2. Inline code span: copy verbatim
    if (raw[i] === "`") {
      const nextTick = raw.indexOf("`", i + 1);
      const nextNl = raw.indexOf("\n", i + 1);
      if (nextTick !== -1 && (nextNl === -1 || nextTick < nextNl)) {
        out += raw.slice(i, nextTick + 1);
        i = nextTick + 1;
        continue;
      }
    }

    // 3. Control tags outside code
    if (raw[i] === "<") {
      const rest = raw.slice(i);
      const openMatch = rest.match(/^<(thought|thinking|think|tool_call|action)(?:\b[^>]*)?>/i);
      if (openMatch) {
        const tagName = openMatch[1].toLowerCase();
        const closeRe = new RegExp(`</${tagName}>`, "i");
        const afterOpen = i + openMatch[0].length;
        const closeMatch = closeRe.exec(raw.slice(afterOpen));
        if (closeMatch) {
          i = afterOpen + closeMatch.index + closeMatch[0].length;
          continue;
        }
        // Unclosed tag:
        if (tagName === "tool_call" || tagName === "action") {
          break;
        }
        // Unclosed think/thought/thinking: keep body if nothing else arrived yet
        if (!out.trim()) {
          i = afterOpen;
          continue;
        }
        break;
      }

      const closeOrphanMatch = rest.match(/^<\/(?:thought|thinking|think|tool_call|action)>/i);
      if (closeOrphanMatch) {
        i += closeOrphanMatch[0].length;
        continue;
      }
    }

    // Advance to next potential special char
    const nextSpecial = raw.slice(i + 1).search(/[`<]/);
    if (nextSpecial === -1) {
      out += raw.slice(i);
      break;
    }
    out += raw.slice(i, i + 1 + nextSpecial);
    i = i + 1 + nextSpecial;
  }

  return out.trim();
}

function isModelTopicRequestedInPrompt(matchedToken: string, safePrompt: string): boolean {
  if (!safePrompt) return false;
  const p = safePrompt.toLowerCase();
  const tok = matchedToken.toLowerCase();
  if (tok.includes("nvidia") || tok.includes("nim")) return /\bnvidia\b|\bnim\b/.test(p);
  if (tok.includes("nemotron")) return /\bnemotron\b/.test(p);
  if (tok.includes("deepseek")) return /\bdeepseek\b/.test(p);
  if (tok.includes("llama")) return /\bllama\b/.test(p);
  if (tok.includes("gpt")) return /\bgpt\b|\bopenai\b/.test(p);
  if (tok.includes("gemini")) return /\bgemini\b/.test(p);
  if (tok.includes("qwen")) return /\bqwen\b/.test(p);
  return false;
}

function sanitizeIndicProse(segment: string, isCodingPrompt: boolean): string {
  if (!/[\u0900-\u0D7F]/.test(segment)) return segment;
  if (isCodingPrompt) {
    return segment.replace(INDIC_PROSE_CHAR_RE, "");
  }

  return segment
    .split("\n")
    .map((line) => {
      if (!/[\u0900-\u0D7F]/.test(line)) return line;
      const indicMatches = line.match(INDIC_PROSE_CHAR_RE) || [];
      const indicChars = indicMatches.join("").length;
      const latinChars = (line.match(/[A-Za-z]/g) || []).length;
      // Preserve short parenthetical native-script glosses inside fluent English prose (e.g. "Tirupati (Telugu: తిరుపతి)")
      if (latinChars >= 16 && indicMatches.length <= 3 && indicChars / (indicChars + latinChars) < 0.25) {
        return line;
      }
      return line.replace(INDIC_PROSE_CHAR_RE, "");
    })
    .join("\n");
}

function stripUnbalancedBoldTokens(prose: string): string {
  // Clean broken timestamp bolding like `14:**27:**05` first
  const cleanedTimestamps = prose.replace(/(\b\d{1,2}:)\*\*(\d{2}:)\*\*(\d{2}\b)/g, "$1$2$3");
  return cleanedTimestamps
    .split("\n")
    .map((line) => {
      // Fix unclosed "**Heading:" prefixes ONLY when there is no closing "**" later on the line
      let fixedLine = line.replace(
        /^([ \t]*(?:[-*]|\d+\.)?[ \t]*)\*\*(?!.*\*\*)([^*\n]{1,80}:)/,
        "$1**$2**"
      );
      const matches = fixedLine.match(/\*\*/g);
      if (!matches || matches.length % 2 === 0) return fixedLine;
      // Remove a trailing dangling `**` left after prices/units/headings when unbalanced on the line
      if (/\*\*(?=\s*(?:\[\d+\]|\s*$|[,.;:!?)]|$))/.test(fixedLine)) {
        return fixedLine.replace(/\*\*(?=\s*(?:\[\d+\]|\s*$|[,.;:!?)]|$))/, "");
      }
      return fixedLine.replace(/\*\*/, "");
    })
    .join("\n");
}

function sanitizeNonCodeProse(text: string, safePrompt: string): string {
  const isCodingPrompt = NON_VISUAL_QUERY_REGEX.test(safePrompt);
  const parts = splitCodeAndProse(text);
  return parts
    .map((seg) => {
      if (seg.isCode) {
        return seg.text;
      }
      let out = seg.text
        .replace(WATERMARK_LINE_RE, "")
        .replace(WATERMARK_ATTRIBUTION_RE, "by LOT AI")
        .replace(WATERMARK_ALWAYS_RE, "LOT AI")
        .replace(WATERMARK_MODEL_TOKEN_RE, (m) =>
          isModelTopicRequestedInPrompt(m, safePrompt) ? m : "LOT AI"
        )
        .replace(/\bby\s+by\s+LOT\s+AI\b/gi, "by LOT AI");

      out = sanitizeIndicProse(out, isCodingPrompt);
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
    let text = stripControlTagsOutsideCode(safeRaw);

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

    // Extract/strip metadata tags ONLY outside fenced/inline code blocks
    const deepSteps: DeepStep[] = [];
    let liveSources: SourceItem[] = [];
    let searchQueries: string[] = [];
    let heroEntity: string | null = null;
    let followUps: string[] = [];

    const segments = splitCodeAndProse(text);
    text = segments
      .map((seg, idx) => {
        if (seg.isCode) return seg.text;
        let prose = seg.text;
        const isLastSegment = idx === segments.length - 1;

        // 1. Extract and Strip [DEEP_STEP]...[/DEEP_STEP] tags
        const stepRegex = /\[DEEP_STEP\]([\s\S]*?)\[\/DEEP_STEP\]\s*/g;
        let sMatch: RegExpExecArray | null;
        while ((sMatch = stepRegex.exec(prose)) !== null) {
          try {
            deepSteps.push(JSON.parse(sMatch[1]));
          } catch {}
        }
        prose = prose.replace(/\[DEEP_STEP\][\s\S]*?\[\/DEEP_STEP\]\s*/g, "");
        if (isLastSegment) {
          prose = prose.replace(/\[DEEP_STEP\](?=\{)[^\n]*$/g, "");
        }

        // 2. Extract and Strip [LOT_SOURCES]...[/LOT_SOURCES] tags
        const sourcesMatch = prose.match(/\[LOT_SOURCES\]([\s\S]*?)\[\/LOT_SOURCES\]\s*/);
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
          prose = prose.replace(/\[LOT_SOURCES\][\s\S]*?\[\/LOT_SOURCES\]\s*/gi, "");
        }
        prose = prose
          .replace(/\[LOT_SOURCES\][\s\S]*?\[\/LOT_SOURCES\]\s*/gi, "")
          .replace(/\[\/?LOT_SOURCES\]/gi, "");
        if (isLastSegment) {
          prose = prose.replace(/\[LOT_SOURCES\](?=[\[{])[^\n]*$/gi, "");
        }

        // 3. Extract and Strip [HERO: ...] tag (anywhere in non-code text; tolerates rare [HER: ...] typo)
        const heroMatch = prose.match(/\[HERO?:\s*([^\]]+)\]/i);
        if (heroMatch) {
          const rawTag = heroMatch[1].trim();
          prose = prose
            .replace(/(?:^|\n)[ \t]*(?:#{1,6}[ \t]*)?\[HERO?:\s*[^\]]+\]\s*/gi, "\n")
            .replace(/\[HERO?:\s*[^\]]+\]\s*/gi, "");

          if (!heroEntity && rawTag.toUpperCase() !== "NONE") {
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

        // 4. Extract and Strip [FOLLOWUPS: ...] tag (supports `]` inside questions)
        const followUpMatch =
          prose.match(/\[FOLLOWUPS:\s*([^\n]+)\](?=\s*(?:\n|$))/i) ||
          prose.match(/\[FOLLOWUPS:\s*([^\]]+)\]/i);
        if (followUpMatch) {
          if (followUps.length === 0) {
            followUps = followUpMatch[1]
              .split("|")
              .map((q) => q.trim())
              .filter((q) => q.length > 3)
              .slice(0, 3);
          }
          prose = prose.replace(followUpMatch[0], "");
        }
        if (isLastSegment) {
          prose = prose.replace(/\[FOLLOWUPS:[^\n]*$/i, "");
        }

        return prose;
      })
      .join("")
      .trim();

    if (
      heroEntity &&
      (NON_VISUAL_QUERY_REGEX.test(safePrompt) ||
        NON_VISUAL_QUERY_REGEX.test(heroEntity))
    ) {
      heroEntity = null;
    }

    text = sanitizeNonCodeProse(text, safePrompt);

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
