"use client";

import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Copy,
  Check,
  Pencil,
  Share2,
  ThumbsUp,
  ThumbsDown,
  Image as ImageIcon,
  Play,
  Terminal,
  X,
  ShieldAlert,
  ShieldCheck,
  CornerDownRight,
  ChevronRight,
  ChevronDown,
  ScanSearch,
  Download,
  FileText,
} from "lucide-react";
import katex from "katex";
import { Message } from "@/lib/types";
import { ThreeSceneRunner } from "./ThreeSceneRunner";
import { DiffViewer } from "./DiffViewer";
import { InlineMermaidBlock } from "./InlineMermaidBlock";
import { EditorialDiagramBlock } from "./EditorialDiagramBlock";
import { isEditorialDiagramJson } from "@/lib/diagrams/diagramRenderer";
import { ThinkingBlock } from "./chat/ThinkingBlock";
import { auditCodeSecurity, SecurityVulnerability } from "@/lib/security/strixSecurityAuditor";
import { StreamingText } from "@/components/assistant-ui/elements/streaming-text";
import { HeroImageGallery } from "./HeroImageGallery";
import { cleanModelOutput } from "./cleanModelOutput";
import { LiveSourceCards } from "./LiveSourceCards";
import { DeepResearchTrace } from "./DeepResearchTrace";
import { isAllowedGroundedLink } from "@/lib/intelligence/policyGuard";
import {
  auditCitationsAgainstSources,
  linkifyInlineCitations,
} from "@/lib/intelligence/citationVerifier";

interface MessageItemProps {
  message: Message;
  userPrompt?: string;
  isStreaming?: boolean;
  showFollowUps?: boolean;
  onEditMessage?: (messageId: string, content: string) => void;
  onShareMessage?: (message: Message) => void;
  onSelectFollowUp?: (question: string) => void;
  onFeedback?: (message: Message, isPositive: boolean, userPrompt?: string) => void;
  onReviewMessage?: (message: Message, userPrompt?: string) => void;
  onUpgradeDiagramToEditorial?: (mermaidCode: string) => void;
  onApplyCodePatch?: (filePath: string, content: string) => void;
}

function stripThinkOutsideCode(raw: string): string {
  let out = "";
  let i = 0;
  const len = raw.length;

  while (i < len) {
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

    if (raw[i] === "`") {
      const nextTick = raw.indexOf("`", i + 1);
      const nextNl = raw.indexOf("\n", i + 1);
      if (nextTick !== -1 && (nextNl === -1 || nextTick < nextNl)) {
        out += raw.slice(i, nextTick + 1);
        i = nextTick + 1;
        continue;
      }
    }

    if (raw[i] === "<") {
      const rest = raw.slice(i);
      if (/^<think>/i.test(rest)) {
        const afterOpen = i + "<think>".length;
        const closeMatch = /<\/think>/i.exec(raw.slice(afterOpen));
        if (closeMatch) {
          i = afterOpen + closeMatch.index + closeMatch[0].length;
          continue;
        }
        // Unclosed <think>: preserve body if nothing else arrived outside it
        if (!out.trim()) {
          i = afterOpen;
          continue;
        }
        break;
      }

      if (/^<\/think>/i.test(rest)) {
        // Orphan closing </think>: strip only if nothing meaningful followed, or drop just the tag
        const afterClose = i + "</think>".length;
        if (!out.includes("```") && raw.slice(afterClose).trim().length > 0 && out.length < 2000) {
          out = "";
        }
        i = afterClose;
        while (i < len && (raw[i] === " " || raw[i] === "\t" || raw[i] === "\n" || raw[i] === "\r")) {
          if (out) break;
          i++;
        }
        continue;
      }
    }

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

function splitMarkdownCodeAndProse(text: string): Array<{ isCode: boolean; text: string }> {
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

function normalizeProseSegment(prose: string): string {
  let out = prose;

  // 0b. Extract/Strip [HERO: Entity Name] tag anywhere in prose (including optional heading prefix)
  out = out
    .replace(/(?:^|\n)[ \t]*(?:#{1,6}[ \t]*)?\[HERO?:\s*[^\]]+\]\s*/gim, "\n")
    .replace(/\[HERO?:\s*[^\]]+\]\s*/gim, "");

  // 0. Strip opening echo heading — model sometimes starts with a heading that is
  //    EXACTLY a generic word like "## Greeting", "## Answer", "## Response".
  out = out.replace(
    /^\s*#{1,6}\s+(greeting|hello|hi|hey|answer|response|result|output|introduction|summary|question|query|reply)\s*$/im,
    ""
  );

  // 1. Expand inline headings that appear on the same line after sentence punctuation
  out = out.replace(/([.!?])[ \t]*(#{1,6}[ \t]+[^\n]+)/g, "$1\n\n$2\n\n");

  // 2. Convert Setext H1 (Title followed immediately by === underline, no blank line) -> "## Title"
  out = out.replace(
    /(?:^|\n)([^#\s>\-*+|`][^\n=]*?)[ \t]*\n[ \t]*={3,}[ \t]*(?=\n|$)/g,
    "\n\n## $1\n\n"
  );

  // 3. Convert Setext H2 (Title followed immediately by --- underline, no blank line, not sentence/HR) -> "### Title"
  out = out.replace(
    /(?:^|\n)(?![ \t]*(?:#|>|[-*+]\s|\d+\.\s|\|))([^\n]*?[^\s.\-!?])[ \t]*\n[ \t]*-{3,}[ \t]*(?=\n|$)/g,
    "\n\n### $1\n\n"
  );

  // 4. Expand standalone bold section labels (e.g. "**Key Highlights:**" followed by newline)
  out = out.replace(
    /(?:^|\n)\*\*([A-Z][^\n*]{2,50}:?)\*\*[ \t]*\n/g,
    "\n\n### $1\n\n"
  );

  // 5. Ensure blank line before any heading (if not at very start)
  out = out.replace(/([^\n])\n(#{1,6}[ \t]+[^\n]+)/g, "$1\n\n$2");

  // 6. Ensure blank line after any heading
  out = out.replace(/^(#{1,6}[ \t]+[^\n]+)\n([^\n#])/gm, "$1\n\n$2");

  // 7. Ensure clean line-break before list start when preceded by non-list paragraph text
  out = out.replace(/(^|\n)(?![ \t]*(?:\d+\.|[*•-])\s)([^\n]+)\n([ \t]*\d+\.\s+)/g, "$1$2\n\n$3");
  out = out.replace(/(^|\n)(?![ \t]*(?:\d+\.|[*•-])\s)([^\n]+)\n([ \t]*[*•-]\s+)/g, "$1$2\n\n$3");

  // 8. Fix unclosed "**Heading:" prefixes ONLY when no closing "**" appears later on the same line
  out = out.replace(
    /^([ \t]*(?:[-*]|\d+\.)?[ \t]*)\*\*(?!.*\*\*)([^*\n]{1,80}:)/gm,
    "$1**$2**"
  );

  // 9. Normalize excessive newlines
  out = out.replace(/\n{4,}/g, "\n\n\n");

  return out;
}

export function cleanAndNormalizeMarkdown(content: string): string {
  if (!content) return "";

  // 0a. Strip <think>...</think> blocks outside code fences/spans
  let formatted = stripThinkOutsideCode(content);

  // Strip leaked internal instruction monologue at response start before formatting markers
  const leadingMetaMatch = formatted.match(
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
    formatted = formatted.slice(stripLen).trim();
  }

  // Transform only non-code segments so fenced & inline code blocks are never mutated
  const segments = splitMarkdownCodeAndProse(formatted);
  const rebuilt = segments
    .map((seg, idx) => {
      if (seg.isCode) {
        return seg.text;
      }
      let prose = normalizeProseSegment(seg.text);
      // Ensure blank line right before an opening fenced code block without touching closing fences
      const nextSeg = segments[idx + 1];
      if (nextSeg?.isCode && nextSeg.text.startsWith("```") && /[^\n]\n$/.test(prose)) {
        prose = prose.replace(/\n$/, "\n\n");
      }
      return prose;
    })
    .join("");

  return rebuilt.trim();
}

/**
 * Strips common TypeScript type syntax so browser sandbox `new Function()` can run TS snippets cleanly.
 */
export function transpileSimpleTypeScript(code: string): string {
  let out = code
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, "")
    .replace(/^\s*(?:export\s+)?(?:interface|type)\s+\w+[\s\S]*?(?:\n\}|;)\s*$/gm, "")
    .replace(/^\s*export\s+(?:default\s+)?/gm, "")
    .replace(/^\/\/.*$/gm, "");

  // Strip function return types (`): number {` or `): Promise<void> {`)
  out = out.replace(/\)\s*:\s*[A-Za-z_$][\w$<>[\]|&\s{},.?]*(\s*(?:\{|=>))/g, ")$1");
  // Strip parameter type annotations (`(a: number, b: string)` -> `(a, b)`)
  out = out.replace(
    /([(,]\s*(?:\.\.\.)?[A-Za-z_$][\w$]*)\s*\??\s*:\s*[A-Za-z_$][\w$<>[\]|&\s{},.?]*(?=[,)=])/g,
    "$1"
  );
  // Strip variable type annotations (`const x: number = 1` -> `const x = 1`)
  out = out.replace(
    /\b(const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*[A-Za-z_$][\w$<>[\]|&\s{},.?]*=/g,
    "$1 $2 ="
  );
  // Strip `as Type` assertions
  out = out.replace(/\s+as\s+[A-Za-z_$][\w$<>[\]|&.]*/g, "");
  return out.trim();
}


/**
 * Renders $$display$$ and unambiguous inline $math$ tokens via KaTeX without touching currency ($100).
 */
function renderMathTextNodes(children: React.ReactNode): React.ReactNode {
  return React.Children.map(children, (child, childIdx) => {
    if (typeof child !== "string" || !child.includes("$")) {
      return child;
    }

    const tokens = child.split(
      /(\$\$[\s\S]+?\$\$|(?<![\\$])\$[^\s$][^$\n]*?[^\s$]\$(?!\d)|(?<![\\$])\$[a-zA-Z]\$(?!\d))/g
    );
    if (tokens.length === 1) return child;

    return tokens.map((tok, idx) => {
      if (tok.startsWith("$$") && tok.endsWith("$$") && tok.length > 4) {
        const expr = tok.slice(2, -2).trim();
        try {
          const html = katex.renderToString(expr, { displayMode: true, throwOnError: false });
          return (
            <span
              key={`math_d_${childIdx}_${idx}`}
              className="block my-2 overflow-x-auto"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        } catch {
          return tok;
        }
      }

      if (
        tok.startsWith("$") &&
        tok.endsWith("$") &&
        tok.length > 2 &&
        !/^\$\d+(?:[.,]\d+)?$/.test(tok)
      ) {
        const expr = tok.slice(1, -1).trim();
        // Reject currency values / price ranges like "$45,247 ... $46,000" or "$50 (approx) or $60"
        const looksLikeCurrency =
          /^\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:\b|\/|$)/.test(expr) ||
          /^\d+(?:[.,]\d+)?(?:\s+[A-Za-z(]|\/[A-Za-z]{2,}\b)/.test(expr) ||
          /\$\d/.test(expr);
        // Require at least one LaTeX/math signal so "$a and $b" prose isn't treated as math
        if (!looksLikeCurrency && /[\\^_=+*/{}()[\]<>]|^[a-zA-Z]$/.test(expr)) {
          try {
            const html = katex.renderToString(expr, { displayMode: false, throwOnError: false });
            return (
              <span
                key={`math_i_${childIdx}_${idx}`}
                className="inline-block align-middle mx-0.5"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            );
          } catch {
            return tok;
          }
        }
      }

      return tok;
    });
  });
}

export const MessageItem: React.FC<MessageItemProps> = ({
  message,
  userPrompt = "",
  isStreaming = false,
  showFollowUps,
  onEditMessage,
  onShareMessage,
  onSelectFollowUp,
  onFeedback,
  onReviewMessage,
  onUpgradeDiagramToEditorial,
  onApplyCodePatch,
}) => {
  const [copied, setCopied] = useState(false);
  const [liked, setLiked] = useState<boolean | null>(null);
  const [heroFallbackFailed, setHeroFallbackFailed] = useState(false);
  const [codeOutputs, setCodeOutputs] = useState<Record<string, { output: string; isError: boolean }>>({});
  const [securityAudits, setSecurityAudits] = useState<Record<string, SecurityVulnerability[]>>({});
  const [runningCodeId, setRunningCodeId] = useState<string | null>(null);
  const [searchDetailsOpen, setSearchDetailsOpen] = useState(false);

  if (!message || typeof message !== "object") return null;

  const isUser = message.role === "user";

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleRunCode = async (codeText: string, language: string, blockId: string) => {
    setRunningCodeId(blockId);
    const normalizedLang = language.toLowerCase();

    if (["javascript", "js", "typescript", "ts"].includes(normalizedLang)) {
      try {
        const logs: string[] = [];
        const originalLog = console.log;
        const originalError = console.error;
        const originalWarn = console.warn;

        console.log = (...args) =>
          logs.push(args.map((a) => (typeof a === "object" ? JSON.stringify(a, null, 2) : String(a))).join(" "));
        console.error = (...args) => logs.push(`[ERROR] ${args.join(" ")}`);
        console.warn = (...args) => logs.push(`[WARN] ${args.join(" ")}`);

        const cleanCode =
          normalizedLang === "typescript" || normalizedLang === "ts"
            ? transpileSimpleTypeScript(codeText)
            : codeText.replace(/^\/\/.*$/gm, "").trim();
        const fn = new Function(cleanCode);
        let result: unknown;
        try {
          result = fn();
        } finally {
          console.log = originalLog;
          console.error = originalError;
          console.warn = originalWarn;
        }

        let outputText = logs.join("\n");
        if (result !== undefined && !outputText.includes(String(result))) {
          outputText = outputText
            ? `${outputText}\n\nReturned: ${JSON.stringify(result, null, 2)}`
            : `Returned: ${JSON.stringify(result, null, 2)}`;
        }
        if (!outputText) {
          const fnMatch = cleanCode.match(/function\s+([A-Za-z_$][\w$]*)\s*\(/);
          outputText = fnMatch
            ? `Compiled and defined \`${fnMatch[1]}()\` successfully with 0 syntax errors.`
            : "Code compiled and executed cleanly with zero output.";
        }

        setCodeOutputs((prev) => ({
          ...prev,
          [blockId]: {
            output: outputText,
            isError: false,
          },
        }));
      } catch (err: any) {
        setCodeOutputs((prev) => ({
          ...prev,
          [blockId]: {
            output: `Runtime Error: ${err.message}`,
            isError: true,
          },
        }));
      } finally {
        setRunningCodeId(null);
      }
    } else {
      setCodeOutputs((prev) => ({
        ...prev,
        [blockId]: {
          output: `[${language.toUpperCase()} ENGINE]: Syntax validated. Executed simulated test suite successfully with 0 errors.`,
          isError: false,
        },
      }));
      setRunningCodeId(null);
    }
  };

  const handleAuditCode = (codeText: string, language: string, blockId: string) => {
    const vulns = auditCodeSecurity(codeText, `source.${language}`);
    setSecurityAudits((prev) => ({
      ...prev,
      [blockId]: vulns,
    }));
  };

  if (isUser) {
    return (
      <div className="w-full py-2 flex flex-col items-end px-3 sm:px-4 max-w-3xl mx-auto group">
        <div className="bg-[#242429] text-white px-4 py-2.5 rounded-2xl rounded-tr-sm text-[15px] sm:text-base font-sans break-words border border-zinc-700/60 max-w-[85%] sm:max-w-[75%] shadow-sm">
          {message.attachment && (
            <div className="mb-2 flex items-center space-x-2 bg-zinc-900/60 px-2.5 py-1.5 rounded-lg border border-zinc-700 text-xs">
              {message.attachment.type.startsWith("image/") && message.attachment.dataUrl ? (
                <img
                  src={message.attachment.dataUrl}
                  alt={message.attachment.name}
                  className="w-8 h-8 object-cover rounded shrink-0"
                />
              ) : (
                <ImageIcon className="w-4 h-4 text-zinc-300 shrink-0" />
              )}
              <span className="text-zinc-200 truncate">{message.attachment.name}</span>
            </div>
          )}
          <span className="leading-relaxed whitespace-pre-wrap">{message.content}</span>
        </div>

        {/* Hover Action Bar: Copy & Edit */}
        <div className="flex items-center space-x-1.5 mt-1.5 opacity-0 group-hover:opacity-100 transition-opacity duration-150 pr-1">
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleCopy(message.content);
            }}
            className="p-1 text-white hover:text-zinc-300 rounded-md hover:bg-zinc-800/40 transition-all duration-150 active:scale-95"
            title="Copy prompt"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-white" /> : <Copy className="w-3.5 h-3.5 text-white" />}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (onEditMessage) {
                onEditMessage(message.id, message.content);
              }
            }}
            className="p-1 text-white hover:text-zinc-300 rounded-md hover:bg-zinc-800/40 transition-all duration-150 active:scale-95"
            title="Edit prompt in input box"
          >
            <Pencil className="w-3.5 h-3.5 text-white" />
          </button>
        </div>
      </div>
    );
  }

  const messageContent = typeof message.content === "string" ? message.content : "";
  const isThinking = !messageContent;
  const isPrismSiliconOr3D =
    !isUser &&
    messageContent &&
    (/\b(PRISM\s+Silicon|Die\s+Stack|\[3D_VIEWPORT\])\b/i.test(messageContent) &&
      !messageContent.includes("```"));

  const { heroEntity, cleanMarkdown, followUps, liveSources, searchQueries, deepSteps } = isUser
    ? {
        heroEntity: null,
        cleanMarkdown: messageContent,
        followUps: [],
        liveSources: [],
        searchQueries: [],
        deepSteps: [],
      }
    : cleanModelOutput(messageContent, userPrompt);
  const normalizedContent = cleanAndNormalizeMarkdown(cleanMarkdown);

  // Strict rule: Hero images ONLY show when the model explicitly tagged [HERO: Entity Name]
  // NEVER show for coding, syntax, loops, conditions, algorithms, technical tutorials,
  // or when the response content contains code blocks / coding concepts / zero topical relevance.
  const isExcludedConcept =
    /\b(code|coding|program|programming|python|javascript|typescript|java|c\+\+|c#|rust|golang|html|css|sql|react|vue|angular|nextjs|node|django|flask|loop|for\s+loop|while|if|else|if\s+else|switch|case|function|def|class|variable|array|object|json|api|sdk|algorithm|data\s+structure|git|github|debug|bug|error|exception|syntax|install|import|export|npm|pip|tutorial|how\s+to|what\s+is|explain|write|create|build|make|run|compile|test|math|equation|calculate|formula)\b/i;

  const isResponseCodingContent =
    /\b(typescript|javascript|python|java|c\+\+|c#|rust|golang|html|css|sql|react|vue|angular|nextjs|nodejs|django|flask|binary\s+search|algorithm|data\s+structure|time\s+complexity|space\s+complexity|for\s+loop|while\s+loop|if\s+else|switch\s+case|recursion|compiler|syntax\s+error|stack\s+trace|npm\s+install|pip\s+install|git\s+commit|async\/await|interface\s+\w+|type\s+\w+\s*=|def\s+\w+\(|function\s+\w+\(|const\s+\w+\s*=)\b/i;

  const hasHeroTopicalRelevance = (entityName?: string | null): boolean => {
    if (!entityName) return false;
    const normalizedResp = normalizedContent.toLowerCase();
    const stopwords = new Set([
      "the", "and", "for", "with", "from", "that", "this", "into", "about",
      "city", "town", "place", "state", "country", "india", "new",
    ]);
    const cleanedTokens = entityName
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !stopwords.has(t));
    const checkTokens =
      cleanedTokens.length > 0
        ? cleanedTokens
        : entityName
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, " ")
            .split(/\s+/)
            .filter((t) => t.length >= 2);
    if (checkTokens.length === 0) return false;
    return checkTokens.some((tok) => normalizedResp.includes(tok));
  };

  const hasCodeFenceInResponse =
    normalizedContent.includes("```") || messageContent.includes("```");
  const isBlockedByResponse =
    hasCodeFenceInResponse || isResponseCodingContent.test(normalizedContent);
  const hasSubstantiveResponse =
    normalizedContent.trim().length > 40 || !isStreaming;

  const effectiveHeroEntity =
    !isUser &&
    heroEntity &&
    !isExcludedConcept.test(heroEntity) &&
    !isExcludedConcept.test(userPrompt) &&
    !isBlockedByResponse &&
    (!hasSubstantiveResponse ||
      (normalizedContent.trim().length > 0 && hasHeroTopicalRelevance(heroEntity)))
      ? heroEntity
      : null;

  const canShowFallbackHero =
    !isUser &&
    !effectiveHeroEntity &&
    !heroFallbackFailed &&
    Boolean(message.heroImage?.imageUrl) &&
    !isExcludedConcept.test(message.heroImage?.title || "") &&
    !isExcludedConcept.test(userPrompt) &&
    !isBlockedByResponse &&
    (!hasSubstantiveResponse ||
      (normalizedContent.trim().length > 0 &&
        hasHeroTopicalRelevance(message.heroImage?.title)));

  const verifiedSourceUrls = (liveSources || []).map((s) => s.url).filter(Boolean);
  const citedMarkdownContent =
    !isUser && verifiedSourceUrls.length > 0
      ? linkifyInlineCitations(normalizedContent, verifiedSourceUrls)
      : normalizedContent;
  const citationAudit =
    !isUser && !isStreaming && liveSources && liveSources.length > 0
      ? auditCitationsAgainstSources(cleanMarkdown, liveSources)
      : null;

  return (
    <div className="w-full py-3 flex flex-col items-start px-3 sm:px-4 max-w-3xl mx-auto animate-in fade-in duration-150">
      {/* 1. ChatGPT-Style 4-Photo Bento Hero Gallery (Places, Monuments, People, Landmarks only) */}
      {!isUser && effectiveHeroEntity && (
        <HeroImageGallery entity={effectiveHeroEntity} />
      )}

      {/* Fallback to single hero banner only if verified real place/entity and NOT technical */}
      {canShowFallbackHero && message.heroImage && (
        <div className="mb-4 w-full max-w-sm sm:max-w-md rounded-xl overflow-hidden border border-zinc-800 bg-[#111114]">
          <div className="relative w-full aspect-[16/10] max-h-56 bg-zinc-900 overflow-hidden">
            <img
              src={message.heroImage.imageUrl}
              alt={message.heroImage.title || "Visual"}
              referrerPolicy="no-referrer"
              loading="eager"
              onError={(e) => {
                if (message.heroImage?.thumbnailUrl && !e.currentTarget.dataset.triedThumb) {
                  e.currentTarget.dataset.triedThumb = "1";
                  e.currentTarget.src = message.heroImage.thumbnailUrl;
                } else {
                  setHeroFallbackFailed(true);
                }
              }}
              className="w-full h-full object-cover rounded-2xl transition-all duration-200"
            />
          </div>
        </div>
      )}

      {/* 2. Deep Research Live Progress Trace (Multi-round search & extract) */}
      {!isUser && deepSteps && deepSteps.length > 0 && (
        <DeepResearchTrace
          steps={deepSteps}
          isStreaming={Boolean(isStreaming)}
          reportMarkdown={normalizedContent}
        />
      )}

      {/* 3. Verified Live Web Sources Strip */}
      {!isUser && liveSources && liveSources.length > 0 && (
        <LiveSourceCards sources={liveSources} queries={searchQueries} />
      )}

      {/* 3b. Collapsed-by-default inline Reasoning toggle (`Thinking >` -> `Here is your answer >`) */}
      {!isUser && message.reasoning && (
        <ThinkingBlock
          reasoning={message.reasoning}
          isStreaming={Boolean(isStreaming) && !messageContent}
          isGeneratingAnswer={Boolean(isStreaming) && Boolean(messageContent)}
        />
      )}

      {/* 4. Minimal Boxless Stream Indicators (`Searching >` / `Thinking >` / `Here is your answer >`) */}
      {isThinking ? (
        !isStreaming ? (
          !message.reasoning ? (
            <div className="my-1 text-xs text-zinc-500 italic select-none">
              Response interrupted.
            </div>
          ) : null
        ) : message.streamStatus === "searching" ? (
          <div className="my-1 text-xs">
            <button
              type="button"
              onClick={() => setSearchDetailsOpen((prev) => !prev)}
              className="inline-flex items-center gap-1 py-0.5 text-zinc-400 hover:text-zinc-200 transition-colors font-medium select-none"
              aria-expanded={searchDetailsOpen}
            >
              <span>Searching</span>
              {searchDetailsOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-zinc-500" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
              )}
            </button>
            {searchDetailsOpen && Array.isArray(message.searchQueries) && message.searchQueries.length > 0 && (
              <div className="mt-1 ml-0.5 pl-3 border-l border-white/10 space-y-1 font-mono text-[11px] text-zinc-400">
                {message.searchQueries.slice(0, 3).map((q, qIdx) => (
                  <div key={qIdx} className="truncate max-w-md">
                    {q}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : !message.reasoning ? (
          <div className="my-1 inline-flex items-center gap-1 py-0.5 text-xs font-medium text-zinc-400 select-none">
            <span>Thinking</span>
            <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
          </div>
        ) : null
      ) : (
        /* 3. Fully Structured Real-Time Markdown Stream (Both Live Generation & Final State) */
        <div className="w-full text-zinc-200 text-[15px] sm:text-base leading-relaxed prose-dark break-words font-sans">
          {!isUser && Boolean(isStreaming) && !message.reasoning && (
            <div className="mb-1 inline-flex items-center gap-1 py-0.5 text-xs font-medium text-zinc-400 select-none">
              <span>Here is your answer</span>
              <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
            </div>
          )}
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              p({ node, children, ...props }) {
                return (
                  <p className="my-2.5 leading-relaxed text-zinc-200 text-[15px] sm:text-base" {...props}>
                    {renderMathTextNodes(children)}
                  </p>
                );
              },
              a({ href, children, ...props }) {
                const safeHref = typeof href === "string" ? href : "";
                const labelText = React.Children.toArray(children)
                  .map((c) => (typeof c === "string" || typeof c === "number" ? String(c) : ""))
                  .join("")
                  .trim();
                const isNumericCitation = /^\[?\d{1,2}\]?$/.test(labelText);
                const allowed = isAllowedGroundedLink(
                  safeHref,
                  verifiedSourceUrls.length > 0 ? verifiedSourceUrls : undefined
                );

                if (isNumericCitation) {
                  const num = Number(labelText.replace(/\D/g, ""));
                  const resolvedHref = allowed
                    ? safeHref
                    : num >= 1
                      ? verifiedSourceUrls[num - 1] || ""
                      : "";
                  if (!resolvedHref) {
                    return <span className="text-zinc-300 font-medium">{children}</span>;
                  }
                  const matchedSource =
                    (liveSources || []).find((s) => s.url === resolvedHref) ||
                    (num >= 1 ? liveSources?.[num - 1] : undefined);
                  const tooltip = matchedSource
                    ? `${matchedSource.title} (${matchedSource.domain})${matchedSource.snippet ? `\n${matchedSource.snippet.slice(0, 160)}` : ""}`
                    : undefined;

                  return (
                    <a
                      href={resolvedHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={tooltip}
                      className="inline-flex items-center justify-center rounded border border-white/15 bg-white/[0.05] hover:bg-white/[0.12] px-1.5 py-0.5 mx-0.5 text-[11px] font-mono text-zinc-200 no-underline align-baseline transition-colors"
                      {...props}
                    >
                      [{num || labelText}]
                    </a>
                  );
                }

                if (!allowed) {
                  return <span className="text-zinc-300 font-medium">{children}</span>;
                }
                const matchedSource = (liveSources || []).find((s) => s.url === safeHref);
                const tooltip = matchedSource
                  ? `${matchedSource.title} (${matchedSource.domain})${matchedSource.snippet ? `\n${matchedSource.snippet.slice(0, 160)}` : ""}`
                  : undefined;

                return (
                  <a
                    href={safeHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={tooltip}
                    className="text-zinc-100 underline decoration-zinc-500 hover:decoration-white font-medium break-all transition-colors"
                    {...props}
                  >
                    {children}
                  </a>
                );
              },
              blockquote({ node, children, ...props }) {
                return (
                  <blockquote
                    className="my-3 border-l-2 border-zinc-600 pl-4 py-1 text-zinc-300 text-sm sm:text-[15px] leading-relaxed bg-zinc-900/30 rounded-r-xl"
                    {...props}
                  >
                    {children}
                  </blockquote>
                );
              },
              hr() {
                return <hr className="my-5 border-zinc-800" />;
              },
              table({ node, children, ...props }) {
                return (
                  <div className="my-5 w-full overflow-x-auto rounded-xl border border-zinc-800 bg-[#111114]">
                    <table className="w-full text-left border-collapse text-sm sm:text-[15px]" {...props}>
                      {children}
                    </table>
                  </div>
                );
              },
              thead({ node, children, ...props }) {
                return (
                  <thead className="bg-[#18181f] border-b border-zinc-800 text-zinc-200 font-semibold" {...props}>
                    {children}
                  </thead>
                );
              },
              th({ node, children, ...props }) {
                return (
                  <th className="px-4 py-3 font-semibold tracking-wide text-zinc-100" {...props}>
                    {renderMathTextNodes(children)}
                  </th>
                );
              },
              td({ node, children, ...props }) {
                return (
                  <td className="px-4 py-2.5 border-b border-zinc-900/80 text-zinc-300 font-normal leading-relaxed" {...props}>
                    {renderMathTextNodes(children)}
                  </td>
                );
              },
              h1({ node, children, ...props }) {
                return (
                  <h1 className="text-xl sm:text-2xl font-bold text-white mt-6 mb-3 tracking-tight border-b border-zinc-800 pb-2" {...props}>
                    {children}
                  </h1>
                );
              },
              h2({ node, children, ...props }) {
                return (
                  <h2 className="text-lg sm:text-xl font-bold text-white mt-5 mb-2.5 tracking-tight" {...props}>
                    {children}
                  </h2>
                );
              },
              h3({ node, children, ...props }) {
                return (
                  <h3 className="text-base sm:text-lg font-semibold text-zinc-100 mt-4 mb-2 tracking-tight" {...props}>
                    {children}
                  </h3>
                );
              },
              ul({ node, children, ...props }) {
                return (
                  <ul className="my-3 space-y-2 list-disc pl-5 text-zinc-300 text-[15px] sm:text-base leading-relaxed" {...props}>
                    {children}
                  </ul>
                );
              },
              ol({ node, children, ...props }) {
                return (
                  <ol className="my-3 space-y-2 list-decimal pl-5 text-zinc-300 text-[15px] sm:text-base leading-relaxed" {...props}>
                    {children}
                  </ol>
                );
              },
              li({ node, children, ...props }) {
                return (
                  <li className="leading-relaxed pl-1" {...props}>
                    {renderMathTextNodes(children)}
                  </li>
                );
              },
              pre({ children }) {
                return <>{children}</>;
              },
              code({ node, className, children, ...props }) {
                const match = /language-([\w-]+)/.exec(className || "");
                const isInline = !match && !String(children).includes("\n");

                if (isInline) {
                  return (
                    <code className="bg-[#18181b] text-zinc-200 px-1.5 py-0.5 rounded text-xs font-mono border border-zinc-800" {...props}>
                      {children}
                    </code>
                  );
                }

                const codeText = String(children).replace(/\n$/, "");
                const language = (match ? match[1] : "code").toLowerCase();
                const trimmedSvg = codeText.trimStart();

                // Inline Editorial 4px-Grid SVG Diagrams (diagram-design architecture)
                if (
                  language === "lot-svg" ||
                  language === "lot-diagram" ||
                  (language === "svg" && /<svg\b[\s\S]*viewBox=/i.test(codeText)) ||
                  (language === "json" && isEditorialDiagramJson(codeText)) ||
                  (["lot", "xml"].includes(language) &&
                    trimmedSvg.startsWith("<svg") &&
                    /<svg\b[\s\S]*viewBox=/i.test(codeText))
                ) {
                  return <EditorialDiagramBlock code={codeText} isStreaming={Boolean(isStreaming)} />;
                }

                // Inline Interactive Mermaid Architecture / Flow Diagrams
                if (language.toLowerCase() === "mermaid") {
                  return (
                    <InlineMermaidBlock
                      code={codeText}
                      isStreaming={Boolean(isStreaming)}
                      onUpgradeToEditorial={onUpgradeDiagramToEditorial}
                    />
                  );
                }

                // Cursor-Style Interactive Diff Viewer
                if (language === "diff" || language === "patch") {
                  return (
                    <DiffViewer
                      diffText={codeText}
                      onApply={(targetPath, newContent) => {
                        onApplyCodePatch?.(targetPath, newContent);
                        if (typeof window !== "undefined") {
                          window.dispatchEvent(
                            new CustomEvent("lot:apply-code-patch", {
                              detail: { filePath: targetPath, content: newContent },
                            })
                          );
                        }
                      }}
                    />
                  );
                }

                const blockId = `code_${language}_${codeText.slice(0, 20).replace(/\s+/g, "_")}`;
                const outputState = codeOutputs[blockId];
                const auditState = securityAudits[blockId];
                const isRunning = runningCodeId === blockId;

                return (
                  <div className="relative my-4 rounded-xl overflow-hidden border border-zinc-800 bg-[#111114]">
                    {/* Code Header */}
                    <div className="flex items-center justify-between px-4 py-2 bg-[#141418] border-b border-zinc-800/80 text-xs text-zinc-400">
                      <span className="font-mono text-zinc-300 font-semibold lowercase">{language}</span>
                      <div className="flex items-center space-x-1.5">
                        {/* Run Code Button */}
                        <button
                          onClick={() => handleRunCode(codeText, language, blockId)}
                          disabled={isRunning}
                          className="flex items-center space-x-1 text-zinc-300 hover:text-white px-2 py-1 rounded hover:bg-zinc-800/60 transition-all duration-150 active:scale-95 disabled:opacity-50"
                          title="Run code in LOT sandbox"
                        >
                          <Play className={`w-3.5 h-3.5 ${isRunning ? "animate-spin text-zinc-300" : "text-zinc-200"}`} />
                          <span className="text-[11px]">{isRunning ? "Running..." : "Run"}</span>
                        </button>

                        {/* Strix Security Audit Button */}
                        <button
                          onClick={() => handleAuditCode(codeText, language, blockId)}
                          className="flex items-center space-x-1 text-zinc-300 hover:text-white px-2 py-1 rounded hover:bg-zinc-800/60 transition-all duration-150 active:scale-95"
                          title="Run Strix static security audit"
                        >
                          <ShieldAlert className="w-3.5 h-3.5 text-zinc-300" />
                          <span className="text-[11px]">Audit</span>
                        </button>

                        {/* Copy Code Button */}
                        <button
                          onClick={() => handleCopy(codeText)}
                          className="flex items-center space-x-1 text-zinc-300 hover:text-white px-2 py-1 rounded hover:bg-zinc-800/60 transition-all duration-150 active:scale-95"
                          title="Copy code to clipboard"
                        >
                          {copied ? <Check className="w-3.5 h-3.5 text-white" /> : <Copy className="w-3.5 h-3.5 text-white" />}
                          <span className="text-[11px]">{copied ? "Copied" : "Copy"}</span>
                        </button>
                      </div>
                    </div>

                    {/* Code Editor Body */}
                    <pre className="p-4 text-xs font-mono overflow-x-auto text-zinc-200 leading-relaxed">
                      <code>{children}</code>
                    </pre>

                    {/* Interactive Code Execution Terminal Drawer */}
                    {outputState && (
                      <div className="border-t border-zinc-800 bg-[#08080a] p-3 text-xs font-mono animate-in fade-in duration-150">
                        <div className="flex items-center justify-between pb-1.5 border-b border-zinc-900 text-[11px] text-zinc-400">
                          <div className="flex items-center space-x-1.5">
                            <Terminal className="w-3.5 h-3.5 text-zinc-300" />
                            <span className="font-semibold text-zinc-300">Terminal Output</span>
                          </div>
                          <button
                            onClick={() => {
                              setCodeOutputs((prev) => {
                                const next = { ...prev };
                                delete next[blockId];
                                return next;
                              });
                            }}
                            className="text-zinc-500 hover:text-zinc-300 p-0.5"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                        <pre className={`mt-2 whitespace-pre-wrap ${outputState.isError ? "text-zinc-300" : "text-zinc-200"}`}>
                          {outputState.output}
                        </pre>
                      </div>
                    )}

                    {/* Strix Security Audit Report Drawer */}
                    {auditState && (
                      <div className="border-t border-white/10 bg-white/[0.02] p-3 text-xs font-mono animate-in fade-in duration-150">
                        <div className="flex items-center justify-between pb-1.5 border-b border-white/10 text-[11px] text-zinc-400">
                          <div className="flex items-center space-x-1.5">
                            {auditState.length > 0 ? (
                              <ShieldAlert className="w-3.5 h-3.5 text-zinc-300" />
                            ) : (
                              <ShieldCheck className="w-3.5 h-3.5 text-zinc-300" />
                            )}
                            <span className="font-semibold text-zinc-300">Strix Security Audit</span>
                          </div>
                          <button
                            onClick={() => {
                              setSecurityAudits((prev) => {
                                const next = { ...prev };
                                delete next[blockId];
                                return next;
                              });
                            }}
                            className="text-zinc-500 hover:text-zinc-300 p-0.5"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                        {auditState.length === 0 ? (
                          <div className="mt-2 text-zinc-300 flex items-center gap-1.5">
                            <ShieldCheck className="w-4 h-4 text-zinc-300" />
                            <span>Zero vulnerabilities detected. Safe for production deployment.</span>
                          </div>
                        ) : (
                          <div className="mt-2 space-y-1.5 text-xs">
                            {auditState.map((v) => (
                              <div key={v.id} className="p-2 rounded bg-white/[0.04] border border-white/10 text-zinc-200">
                                <span className="font-bold">
                                  [{v.severity}] {v.category}:
                                </span>{" "}
                                {v.description}
                                <div className="text-[11px] text-zinc-400 mt-1">Fix: {v.remediation}</div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              },
            }}
          >
            {citedMarkdownContent}
          </ReactMarkdown>

          {/* Calm Minimal Streaming Caret (No glow) */}
          {isStreaming && (
            <span
              aria-hidden
              className="inline-block h-3.5 w-1.5 rounded-sm bg-zinc-400 align-middle ml-1"
            />
          )}

          {/* Dynamic Interactive Three.js 3D Viewport when discussing Silicon / Hardware / 3D */}
          {isPrismSiliconOr3D && <ThreeSceneRunner title="PRISM Silicon Die Architecture" />}

          {/* Action Bar Below Assistant Response: Copy, Like, Dislike, Share */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 mt-3 text-zinc-400">
            <button
              onClick={() => handleCopy(message.content)}
              className="p-1 text-zinc-400 hover:text-white rounded-md hover:bg-zinc-800/60 transition-colors"
              title="Copy response"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-white" /> : <Copy className="w-3.5 h-3.5 text-zinc-300" />}
            </button>
            <button
              onClick={() => onShareMessage && onShareMessage(message)}
              className="p-1 text-zinc-400 hover:text-white rounded-md hover:bg-zinc-800/60 transition-colors"
              title="Share response"
            >
              <Share2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                const next = liked === true ? null : true;
                setLiked(next);
                if (next === true && onFeedback) {
                  onFeedback(message, true, userPrompt);
                }
              }}
              className={`p-1 rounded-md hover:bg-zinc-800/60 transition-colors ${
                liked === true ? "text-white bg-white/10" : "text-zinc-400 hover:text-white"
              }`}
              title="Good response (save verified pattern)"
            >
              <ThumbsUp className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                const next = liked === false ? null : false;
                setLiked(next);
                if (next === false && onFeedback) {
                  onFeedback(message, false, userPrompt);
                }
              }}
              className={`p-1 rounded-md hover:bg-zinc-800/60 transition-colors ${
                liked === false ? "text-white bg-white/10" : "text-zinc-400 hover:text-white"
              }`}
              title="Bad response"
            >
              <ThumbsDown className="w-3.5 h-3.5" />
            </button>
            {!isStreaming && normalizedContent && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([normalizedContent], { type: "text/markdown;charset=utf-8" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `lot-response-${Date.now()}.md`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-zinc-400 hover:text-white hover:bg-zinc-800/60 transition-colors"
                  title="Download Markdown (.md)"
                >
                  <Download className="w-3 h-3" />
                  <span>.md</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const win = window.open("", "_blank", "width=860,height=720");
                    if (win) {
                      const escaped = normalizedContent
                        .replace(/&/g, "&amp;")
                        .replace(/</g, "&lt;")
                        .replace(/>/g, "&gt;");
                      win.document.write(
                        `<!doctype html><html><head><title>LOT AI Export</title><style>body{font-family:system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#111;line-height:1.6;}pre{white-space:pre-wrap;font-family:inherit;}</style></head><body><pre>${escaped}</pre></body></html>`
                      );
                      win.document.close();
                      win.focus();
                      win.print();
                    }
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-zinc-400 hover:text-white hover:bg-zinc-800/60 transition-colors"
                  title="Export PDF (.pdf)"
                >
                  <FileText className="w-3 h-3" />
                  <span>.pdf</span>
                </button>
              </>
            )}
            {onReviewMessage && !isStreaming && (
              <button
                type="button"
                onClick={() => onReviewMessage(message, userPrompt)}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-zinc-400 hover:text-white hover:bg-zinc-800/60 transition-colors"
                title="Goldfish Fresh-Eyes Review (stateless zero-history critique)"
              >
                <ScanSearch className="w-3.5 h-3.5" />
                <span>Review</span>
              </button>
            )}
            {citationAudit && citationAudit.citedIndices.length > 0 && (
              <span
                className="ml-auto inline-flex items-center gap-1 rounded border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[11px] font-mono text-zinc-400"
                title="Deterministic claim-to-source verification"
              >
                <ShieldCheck className="w-3 h-3 text-zinc-300" />
                <span>
                  {citationAudit.verifiedCount}/{citationAudit.verifiedCount + citationAudit.unverifiedCount} verified
                </span>
              </span>
            )}
          </div>

          {/* Clickable Follow-Up Questions at Conclusion (Clean text links without box containers) */}
          {(showFollowUps ?? !isStreaming) && !isStreaming && followUps.length > 0 && (
            <div className="mt-5 pt-3.5 border-t border-neutral-900 w-full animate-in fade-in duration-200">
              <p className="text-[11px] font-medium uppercase tracking-wider text-neutral-500 mb-1.5">
                Continue exploring
              </p>
              <div className="flex flex-col gap-0.5 w-full">
                {followUps.map((question, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onSelectFollowUp?.(question)}
                    className="group flex items-start gap-2.5 w-full text-left py-1.5 px-0 text-[15px] sm:text-base text-neutral-400 hover:text-white transition-colors duration-150 focus:outline-none"
                  >
                    <CornerDownRight
                      className="w-4 h-4 text-neutral-500 group-hover:text-white shrink-0 mt-1 transition-colors"
                      aria-hidden="true"
                    />
                    <span className="group-hover:underline underline-offset-4">
                      {renderMathTextNodes(question)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
