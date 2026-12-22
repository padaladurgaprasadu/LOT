"use client";

import React, { useState, useRef, useEffect } from "react";
import {
  Plus,
  Mic,
  MicOff,
  ArrowUp,
  Square,
  Paperclip,
  Sparkles,
  X,
  FileCode,
  ImageIcon,
  Music,
  Globe,
  Code2,
  Cpu,
  Newspaper,
  Check,
  GraduationCap,
  Terminal,
  MessageSquare,
  Video,
  Radio,
  CornerDownRight,
} from "lucide-react";
import { Attachment, IndustryFocus } from "@/lib/types";
import { LotOsMode } from "@/lib/lot-os/types";
import { getAuthHeaders } from "@/lib/authClient";
import { extractMermaidAndDiagramToIr } from "@/lib/diagrams/diagramVerifier";

export interface ChatInputProps {
  onSendMessage: (
    message: string,
    attachment?: Attachment,
    searchFocus?: IndustryFocus,
    options?: {
      forceWebSearch?: boolean;
      deepResearch?: boolean;
      editorialDiagram?: boolean;
      goldfishReview?: boolean;
      reviewTargetContent?: string;
      reviewUserGoal?: string;
    }
  ) => void;
  isLoading: boolean;
  onStopGeneration?: () => void;
  queuedMessage?: { content: string } | null;
  onClearQueue?: () => void;
  onOpenScheduleTasks?: () => void;
  onOpenLotCode?: () => void;
  onOpenBrowserAgent?: () => void;
  hfMcpEnabled?: boolean;
  onHfMcpEnabledChange?: (enabled: boolean) => void;
  externalInput?: string;
  editNonce?: number;
  isEditing?: boolean;
  onCancelEdit?: () => void;
  searchFocus?: IndustryFocus;
  onSearchFocusChange?: (focus: IndustryFocus) => void;
  deepResearch?: boolean;
  onDeepResearchChange?: (enabled: boolean) => void;
  forceWebSearch?: boolean;
  onForceWebSearchChange?: (enabled: boolean) => void;
  editorialDiagram?: boolean;
  onEditorialDiagramChange?: (enabled: boolean) => void;
  activeMode?: string;
  onSelectMode?: (mode: string) => void;
  onStartMeetily?: () => void;
}

export const ChatInput: React.FC<ChatInputProps> = ({
  onSendMessage,
  isLoading,
  onStopGeneration,
  queuedMessage,
  onClearQueue,
  onOpenScheduleTasks,
  onOpenLotCode,
  onOpenBrowserAgent,
  hfMcpEnabled: controlledHfMcp,
  onHfMcpEnabledChange,
  externalInput,
  editNonce = 0,
  isEditing = false,
  onCancelEdit,
  searchFocus = "all",
  onSearchFocusChange,
  deepResearch: controlledDeepResearch,
  onDeepResearchChange,
  forceWebSearch: controlledForceWebSearch,
  onForceWebSearchChange,
  editorialDiagram: controlledEditorialDiagram,
  onEditorialDiagramChange,
  activeMode = "chat",
  onSelectMode,
  onStartMeetily,
}) => {
  const [input, setInput] = useState("");
  const [internalFocus, setInternalFocus] = useState<IndustryFocus>(searchFocus);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isScanningFile, setIsScanningFile] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [thinkingMenuOpen, setThinkingMenuOpen] = useState(false);
  const [deepResearchState, setDeepResearchState] = useState(Boolean(controlledDeepResearch));
  const [forceWebSearchState, setForceWebSearchState] = useState(Boolean(controlledForceWebSearch));
  const [editorialDiagramState, setEditorialDiagramState] = useState(Boolean(controlledEditorialDiagram));
  const deepResearch =
    controlledDeepResearch !== undefined ? controlledDeepResearch : deepResearchState;
  const forceWebSearch =
    controlledForceWebSearch !== undefined ? controlledForceWebSearch : forceWebSearchState;
  const editorialDiagram =
    controlledEditorialDiagram !== undefined ? controlledEditorialDiagram : editorialDiagramState;

  const updateDeepResearch = (val: boolean) => {
    setDeepResearchState(val);
    onDeepResearchChange?.(val);
  };
  const updateForceWebSearch = (val: boolean) => {
    setForceWebSearchState(val);
    onForceWebSearchChange?.(val);
  };
  const updateEditorialDiagram = (val: boolean) => {
    setEditorialDiagramState(val);
    onEditorialDiagramChange?.(val);
  };

  useEffect(() => {
    setInternalFocus(searchFocus);
  }, [searchFocus]);

  const SLASH_COMMANDS = [
    { cmd: "/editorial", label: "Editorial SVG", hint: "4px-grid accessible SVG diagram" },
    { cmd: "/mcp", label: "Hugging Face MCP", hint: "Search Hub models, Spaces & papers via MCP" },
    { cmd: "/review", label: "Goldfish Review", hint: "Stateless fresh-eyes critique" },
    { cmd: "/deep", label: "Deep Research", hint: "Multi-round web + citation audit" },
    { cmd: "/web", label: "Web Grounding", hint: "Force live web search" },
    { cmd: "/diagram", label: "Mermaid Diagram", hint: "Visual architecture or flowchart" },
    { cmd: "/code", label: "Code Patch", hint: "Unified diff engineering mode" },
    { cmd: "/remember", label: "Remember", hint: "Save fact to portable memory" },
  ];

  const slashPrefix = input.startsWith("/") && !input.includes(" ") && !input.includes("\n")
    ? input.toLowerCase()
    : "";
  const matchingSlashCommands = slashPrefix
    ? SLASH_COMMANDS.filter((c) => c.cmd.startsWith(slashPrefix))
    : [];

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const thinkingMenuRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<any>(null);
  const isListeningRef = useRef<boolean>(false);
  const baseInputRef = useRef<string>("");
  const lastFinalTranscriptRef = useRef<string>("");
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Sync external input and focus (re-triggers reliably on repeated edits via editNonce)
  useEffect(() => {
    if (externalInput !== undefined && externalInput !== "") {
      setInput(externalInput);
      if (textareaRef.current) {
        textareaRef.current.focus();
        const len = externalInput.length;
        textareaRef.current.setSelectionRange(len, len);
      }
    }
  }, [externalInput, editNonce]);

  // Clean auto-resize without layout repaint flashing (24px to 160px)
  useEffect(() => {
    const el = textareaRef.current;
    if (el) {
      el.style.height = "24px";
      const scrollH = el.scrollHeight;
      el.style.height = `${Math.min(Math.max(scrollH, 24), 160)}px`;
    }
  }, [input]);

  // Click outside to close popovers
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (plusMenuRef.current && !plusMenuRef.current.contains(event.target as Node)) {
        setPlusMenuOpen(false);
      }
      if (thinkingMenuRef.current && !thinkingMenuRef.current.contains(event.target as Node)) {
        setThinkingMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Continuous, uninterrupted Voice Input (Web Speech + LOT Voice fallback)
  const toggleSpeechRecognition = async () => {
    if (isListeningRef.current) {
      // STOP LISTENING
      isListeningRef.current = false;
      setIsListening(false);

      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {}
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
        try {
          mediaRecorderRef.current.stop();
        } catch {}
      }
      return;
    }

    // START LISTENING
    baseInputRef.current = input;
    lastFinalTranscriptRef.current = "";

    // 1. Web Speech API (Deduplicated against Android Chrome double-emission bug)
    if ("webkitSpeechRecognition" in window || "SpeechRecognition" in window) {
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      try {
        const recognition = new SpeechRecognition();
        recognitionRef.current = recognition;
        const isMobile = typeof navigator !== "undefined" && /Android|iPhone|iPad/i.test(navigator.userAgent);
        recognition.continuous = !isMobile;
        recognition.interimResults = true;
        recognition.lang = "en-US";

        recognition.onstart = () => {
          isListeningRef.current = true;
          setIsListening(true);
        };

        recognition.onresult = (event: any) => {
          let interimChunk = "";

          // Start strictly at event.resultIndex, NEVER 0 (prevents "hello hello" accumulation)
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            const transcript = res[0]?.transcript?.trim() || "";
            const confidence = res[0]?.confidence;

            // Filter out Android Chrome 0-confidence ghost duplicates
            if (res.isFinal && transcript && confidence !== 0) {
              if (transcript !== lastFinalTranscriptRef.current) {
                lastFinalTranscriptRef.current = transcript;
                const base = baseInputRef.current;
                const updated = base ? `${base.trim()} ${transcript}` : transcript;
                baseInputRef.current = updated;
                setInput(updated);
              }
            } else if (!res.isFinal && transcript) {
              interimChunk += " " + transcript;
            }
          }

          if (interimChunk) {
            const base = baseInputRef.current;
            setInput(base ? `${base.trim()} ${interimChunk.trim()}` : interimChunk.trim());
          }
        };

        recognition.onerror = (err: any) => {
          console.warn("Speech recognition error:", err);
          if (err.error === "not-allowed") {
            isListeningRef.current = false;
            setIsListening(false);
          }
        };

        recognition.onend = () => {
          lastFinalTranscriptRef.current = "";
          if (isListeningRef.current && !isMobile) {
            try {
              recognition.start();
            } catch {}
          } else {
            isListeningRef.current = false;
            setIsListening(false);
          }
        };

        recognition.start();
        return;
      } catch (err) {
        console.warn("Native speech init failed, falling back to MediaRecorder LOT Voice:", err);
      }
    }

    // 2. LOT Voice Fallback via MediaRecorder (Cross-platform webm / mp4 support)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const mimeTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ];
      const selectedMime = mimeTypes.find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t)) || "";
      const recorder = selectedMime ? new MediaRecorder(stream, { mimeType: selectedMime }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        const finalMime = recorder.mimeType || "audio/webm";
        const ext = finalMime.includes("mp4") ? "mp4" : "webm";
        const audioBlob = new Blob(audioChunksRef.current, { type: finalMime });

        if (audioBlob.size > 1000) {
          setIsTranscribing(true);
          const formData = new FormData();
          formData.append("audio", audioBlob, `recording.${ext}`);
          try {
            const authHeaders = await getAuthHeaders();
            const res = await fetch("/api/voice", {
              method: "POST",
              headers: authHeaders,
              body: formData,
            });
            if (res.ok) {
              const data = await res.json();
              if (data.text) {
                setInput((prev) => (prev ? `${prev.trim()} ${data.text.trim()}` : data.text.trim()));
              }
            }
          } catch (e) {
            console.error("LOT Voice fallback transcription failed:", e);
          } finally {
            setIsTranscribing(false);
          }
        }
      };

      recorder.start();
      isListeningRef.current = true;
      setIsListening(true);
    } catch (err) {
      console.warn("Microphone access denied or unavailable:", err);
      alert("Please allow microphone permissions to use voice input.");
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab" && matchingSlashCommands.length > 0) {
      e.preventDefault();
      setInput(`${matchingSlashCommands[0].cmd} `);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (matchingSlashCommands.length > 0 && input.trim() === slashPrefix) {
        setInput(`${matchingSlashCommands[0].cmd} `);
        return;
      }
      handleSubmit();
    }
  };

  const handleSubmit = () => {
    const raw = input.trim();
    if (raw || attachment) {
      if (isListeningRef.current) {
        toggleSpeechRecognition();
      }

      let outgoing = raw;
      let opts: {
        forceWebSearch?: boolean;
        deepResearch?: boolean;
        editorialDiagram?: boolean;
        goldfishReview?: boolean;
      } = {
        forceWebSearch: forceWebSearch || undefined,
        deepResearch: deepResearch || undefined,
        editorialDiagram: editorialDiagram || undefined,
      };

      if (/^\/mcp\s+/i.test(raw)) {
        outgoing = raw.replace(/^\/mcp\s+/i, "").trim();
        if (onHfMcpEnabledChange && !controlledHfMcp) {
          onHfMcpEnabledChange(true);
        }
      } else if (/^\/editorial\s+/i.test(raw)) {
        const topic = raw.replace(/^\/editorial\s+/i, "").trim();
        outgoing = `Design a crisp editorial SVG architecture diagram for: ${topic}`;
        opts = { ...opts, editorialDiagram: true };
      } else if (/^\/review(?:\s+[\s\S]*)?$/i.test(raw)) {
        const customTarget = raw.replace(/^\/review\s*/i, "").trim();
        outgoing = customTarget || "/review";
        opts = { ...opts, goldfishReview: true };
      } else if (/^\/deep\s+/i.test(raw)) {
        outgoing = raw.replace(/^\/deep\s+/i, "").trim();
        opts = { ...opts, deepResearch: true };
      } else if (/^\/web\s+/i.test(raw)) {
        outgoing = raw.replace(/^\/web\s+/i, "").trim();
        opts = { ...opts, forceWebSearch: true };
      } else if (/^\/diagram\s+/i.test(raw)) {
        const topic = raw.replace(/^\/diagram\s+/i, "").trim();
        if (editorialDiagram) {
          outgoing = `Design a crisp editorial SVG architecture diagram for: ${topic}`;
          opts = { ...opts, editorialDiagram: true };
        } else {
          outgoing = `Create a clear, valid Mermaid diagram (\`\`\`mermaid — always double-quote labels with parentheses like A["Label (Info)"]) and concise explanation for: ${topic}`;
        }
      } else if (/^\/code\s+/i.test(raw)) {
        const task = raw.replace(/^\/code\s+/i, "").trim();
        outgoing = `[Coder Mode]: Generate a clean Unified Diff patch to refactor and implement:\n${task}`;
      }

      onSendMessage(outgoing, attachment || undefined, internalFocus, opts);
      setInput("");
      setAttachment(null);
      if (textareaRef.current) {
        textareaRef.current.style.height = "24px";
      }
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();

    // 1. Audio Files -> Transcribe via LOT Voice
    if (file.type.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|webm)$/i.test(file.name)) {
      setIsTranscribing(true);
      const formData = new FormData();
      formData.append("audio", file, file.name);

      try {
        const authHeaders = await getAuthHeaders();
        const res = await fetch("/api/voice", {
          method: "POST",
          headers: authHeaders,
          body: formData,
        });
        if (res.ok) {
          const data = await res.json();
          setInput((prev) => `${prev}\n\n[Transcribed from ${file.name} via LOT Voice]:\n"${data.text}"\n`);
        }
      } catch (err) {
        console.error("Audio transcription failed:", err);
      } finally {
        setIsTranscribing(false);
        setPlusMenuOpen(false);
      }
      return;
    }

    // 2. Images -> Direct LOT-1 Vision multimodal attachment
    if (
      file.type.startsWith("image/") ||
      /\.(png|jpg|jpeg|webp)$/i.test(file.name)
    ) {
      reader.onload = (event) => {
        const dataUrl = event.target?.result as string;
        setAttachment({
          name: file.name,
          type: file.type || "image/png",
          dataUrl,
          scanKind: "Image",
          scanSummary: "Ready for LOT-1 Vision scan",
        });
        setPlusMenuOpen(false);
      };
      reader.readAsDataURL(file);
      return;
    }

    // 3. Documents (PDF / DOCX / PPTX) -> Route through /api/scan (Docling / ZIP XML / PDF extractor)
    if (
      file.type === "application/pdf" ||
      file.type.includes("officedocument") ||
      /\.(pdf|docx|pptx)$/i.test(file.name)
    ) {
      setIsScanningFile(true);
      reader.onload = async (event) => {
        const dataUrl = event.target?.result as string;
        try {
          const authHeaders = await getAuthHeaders();
          const res = await fetch("/api/scan", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...authHeaders },
            body: JSON.stringify({
              filename: file.name,
              mimeType: file.type,
              dataUrl,
            }),
          });
          const data = res.ok ? await res.json() : null;
          const result = data?.result;
          setAttachment({
            name: file.name,
            type: file.type || "application/pdf",
            dataUrl: "",
            extractedText: result?.extractedText || "",
            scanKind: "Document",
            scanSummary: result?.summary || "Document scanned & indexed",
            chunksCount: Array.isArray(result?.chunks) ? result.chunks.length : 0,
          });
        } catch {
          setAttachment({
            name: file.name,
            type: file.type || "application/pdf",
            dataUrl,
            scanKind: "Document",
            scanSummary: "Document attached",
          });
        } finally {
          setIsScanningFile(false);
          setPlusMenuOpen(false);
        }
      };
      reader.readAsDataURL(file);
      return;
    }

    // 4. Draw.io / Excalidraw Diagram Files -> Deterministic IR Extraction
    if (/\.(drawio|excalidraw)$/i.test(file.name)) {
      reader.onload = (event) => {
        const rawDiag = (event.target?.result as string) || "";
        const kind = /\.drawio$/i.test(file.name) ? "drawio" : "excalidraw";
        const irText = extractMermaidAndDiagramToIr(rawDiag, kind);
        setAttachment({
          name: file.name,
          type: file.type || "text/plain",
          dataUrl: "",
          extractedText: irText.slice(0, 32000),
          scanKind: "PlainOrCode",
          scanSummary: `Extracted ${kind.toUpperCase()} IR for Editorial SVG redraw`,
        });
        updateEditorialDiagram(true);
        setPlusMenuOpen(false);
      };
      reader.readAsText(file);
      return;
    }

    // 5. Plain Text & Code Files -> Chunked attachment + short inline option
    reader.onload = (event) => {
      const content = (event.target?.result as string) || "";
      setAttachment({
        name: file.name,
        type: file.type || "text/plain",
        dataUrl: "",
        extractedText: content.slice(0, 48000),
        scanKind: "PlainOrCode",
        scanSummary: `Indexed text (${Math.max(1, Math.ceil(content.length / 800))} chunks)`,
      });
      setPlusMenuOpen(false);
    };
    reader.readAsText(file);
  };

  const handleSelectFocus = (focus: IndustryFocus) => {
    setInternalFocus(focus);
    if (onSearchFocusChange) {
      onSearchFocusChange(focus);
    }
  };

  return (
    <div className="w-full max-w-3xl mx-auto px-3 sm:px-4 pb-2 sm:pb-3 pb-safe">
      {/* Attachment Preview / Scan Status Card */}
      {isScanningFile && (
        <div className="mb-2 flex items-center space-x-2 bg-[#141417] border border-zinc-800 rounded-xl px-3 py-2 max-w-xs text-xs text-zinc-300">
          <span>Scanning file & indexing chunks...</span>
        </div>
      )}
      {attachment && (
        <div className="mb-2 flex items-center space-x-2 bg-[#141417] border border-zinc-800 rounded-xl p-2 max-w-xs animate-in fade-in duration-100">
          {attachment.type.startsWith("image/") && attachment.dataUrl ? (
            <img
              src={attachment.dataUrl}
              alt={attachment.name}
              className="w-10 h-10 object-cover rounded-lg"
            />
          ) : (
            <FileCode className="w-6 h-6 text-zinc-400 shrink-0" />
          )}
          <div className="flex-1 min-w-0">
            <p className="text-xs text-white truncate font-medium">{attachment.name}</p>
            <span className="text-[10px] text-zinc-400 truncate block">
              {attachment.scanSummary || "Ready for analysis"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAttachment(null)}
            className="p-1 text-zinc-400 hover:text-white rounded-md hover:bg-zinc-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Queued Follow-Up Chip (Mid-run steering while active stream finishes) */}
      {queuedMessage && (
        <div className="mb-1.5 flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-[#121215] px-2.5 py-1 text-xs text-zinc-300">
          <div className="flex items-center gap-1.5 min-w-0">
            <CornerDownRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <span className="text-[11px] font-mono text-zinc-400 shrink-0">Queued next:</span>
            <span className="truncate text-zinc-200">{queuedMessage.content}</span>
          </div>
          {onClearQueue && (
            <button
              type="button"
              onClick={onClearQueue}
              className="p-0.5 text-zinc-400 hover:text-white rounded hover:bg-zinc-800 transition-colors shrink-0"
              title="Cancel queued follow-up"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Armed Mode / Focus Chips (Only visible when non-default mode active) */}
      {(deepResearch || forceWebSearch || editorialDiagram || controlledHfMcp || internalFocus !== "all") && (
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1">
          {controlledHfMcp && (
            <button
              type="button"
              onClick={() => onHfMcpEnabledChange?.(false)}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] hover:bg-white/[0.09] px-2.5 py-0.5 text-[11px] font-medium text-zinc-200 transition-colors"
            >
              <span>HF MCP</span>
              <X className="w-3 h-3 text-zinc-400" />
            </button>
          )}
          {editorialDiagram && (
            <button
              type="button"
              onClick={() => updateEditorialDiagram(false)}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] hover:bg-white/[0.09] px-2.5 py-0.5 text-[11px] font-medium text-zinc-200 transition-colors"
            >
              <span>Editorial SVG</span>
              <X className="w-3 h-3 text-zinc-400" />
            </button>
          )}
          {deepResearch && (
            <button
              type="button"
              onClick={() => updateDeepResearch(false)}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] hover:bg-white/[0.09] px-2.5 py-0.5 text-[11px] font-medium text-zinc-200 transition-colors"
            >
              <span>Deep Research</span>
              <X className="w-3 h-3 text-zinc-400" />
            </button>
          )}
          {!deepResearch && forceWebSearch && (
            <button
              type="button"
              onClick={() => updateForceWebSearch(false)}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] hover:bg-white/[0.09] px-2.5 py-0.5 text-[11px] font-medium text-zinc-200 transition-colors"
            >
              <span>Web Grounded</span>
              <X className="w-3 h-3 text-zinc-400" />
            </button>
          )}
          {internalFocus !== "all" && (
            <button
              type="button"
              onClick={() => handleSelectFocus("all")}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] hover:bg-white/[0.09] px-2.5 py-0.5 text-[11px] font-medium text-zinc-300 transition-colors"
            >
              <span>Focus: {internalFocus}</span>
              <X className="w-3 h-3 text-zinc-400" />
            </button>
          )}
        </div>
      )}

      {/* Clean Flat Input Container (No glowing shadows) */}
      <div className="relative flex flex-col bg-[#111114] border border-zinc-800 focus-within:border-zinc-500 rounded-2xl px-2.5 sm:px-3.5 py-2 sm:py-2.5 transition-colors duration-150">
        {/* Minimal Slash-Command Palette */}
        {matchingSlashCommands.length > 0 && (
          <div className="absolute bottom-full left-0 mb-2 w-72 rounded-xl border border-zinc-800 bg-[#121215] py-1 z-50">
            {matchingSlashCommands.map((item) => (
              <button
                key={item.cmd}
                type="button"
                onClick={() => {
                  setInput(`${item.cmd} `);
                  textareaRef.current?.focus();
                }}
                className="w-full flex items-center justify-between px-3 py-1.5 text-left text-xs hover:bg-zinc-900 transition-colors"
              >
                <span className="font-mono font-semibold text-white">{item.cmd}</span>
                <span className="text-[11px] text-zinc-400 truncate ml-2">{item.hint}</span>
              </button>
            ))}
          </div>
        )}
        {isEditing && (
          <div className="w-full flex items-center justify-between gap-2 px-2.5 py-1 bg-zinc-900 border border-zinc-700 rounded-lg mb-1.5 text-xs text-zinc-300">
            <span>Editing prompt — sending replaces the previous reply</span>
            <button
              type="button"
              onClick={() => {
                setInput("");
                onCancelEdit?.();
              }}
              className="text-[11px] font-medium text-zinc-400 hover:text-white px-2 py-0.5 rounded hover:bg-zinc-800 transition-colors shrink-0"
            >
              Cancel
            </button>
          </div>
        )}
        {/* Row 1 (Internal): Clean Listening Status (strict monochrome) */}
        {isListening && (
          <div className="w-full flex items-center gap-2 px-2.5 py-1.5 bg-zinc-900 border border-zinc-700 rounded-xl mb-1.5">
            <span className="w-2 h-2 rounded-full bg-zinc-100 shrink-0" />
            <span className="text-xs font-medium text-zinc-200 truncate">
              Listening to voice... speak freely
            </span>
            <div className="flex-1" />
            <button
              type="button"
              onClick={toggleSpeechRecognition}
              className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-600 transition-colors shrink-0"
            >
              Finish Speaking
            </button>
          </div>
        )}

        {/* Row 3 (Internal): Transcribing Indicator (strict monochrome) */}
        {isTranscribing && (
          <div className="w-full flex items-center gap-2 px-2.5 py-1 bg-zinc-900 border border-zinc-700 rounded-xl mb-1.5">
            <span className="w-2 h-2 rounded-full bg-zinc-300 shrink-0" />
            <span className="text-xs font-medium text-zinc-200">
              LOT Voice is transcribing your audio...
            </span>
          </div>
        )}

        {/* Main Input Row */}
        <div className="relative flex items-end w-full">
          {/* Plus Action Button (Photo & File Uploads only; tools live in Sidebar -> Plugins) */}
          <div className="relative mb-0.5 shrink-0" ref={plusMenuRef}>
            <button
              type="button"
              onClick={() => setPlusMenuOpen(!plusMenuOpen)}
              className="p-1.5 text-zinc-400 hover:text-white rounded-lg hover:bg-zinc-800/60 transition-colors active:scale-95"
              title="Add photo or file"
            >
              <Plus className="w-4 h-4" />
            </button>

            {/* Plus Menu Popover (Clean Photo / File Only) */}
            {plusMenuOpen && (
              <div className="absolute bottom-12 left-0 w-52 bg-[#141418] border border-zinc-800 rounded-xl py-1.5 z-50">
                <label className="flex items-center space-x-2.5 px-3.5 py-2 text-xs text-zinc-300 hover:text-white hover:bg-[#1c1c21] cursor-pointer transition-colors">
                  <ImageIcon className="w-3.5 h-3.5 text-zinc-300" />
                  <span>Upload Photo / Image</span>
                  <input
                    type="file"
                    onChange={handleFileUpload}
                    className="hidden"
                    accept="image/*,.png,.jpg,.jpeg,.webp"
                  />
                </label>
                <label className="flex items-center space-x-2.5 px-3.5 py-2 text-xs text-zinc-300 hover:text-white hover:bg-[#1c1c21] cursor-pointer transition-colors">
                  <Paperclip className="w-3.5 h-3.5 text-zinc-300" />
                  <span>Upload File</span>
                  <input
                    type="file"
                    onChange={handleFileUpload}
                    className="hidden"
                    accept=".pdf,.docx,.xlsx,.pptx,.rtf,.epub,.txt,.js,.ts,.tsx,.jsx,.py,.html,.css,.json,.md,.csv,.rs,.go,.drawio,.excalidraw,.mp3,.wav,.m4a,.ogg,.webm"
                  />
                </label>
              </div>
            )}
          </div>

        {/* Textarea */}
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            if (!(window as any).__lot_prewarmed) {
              (window as any).__lot_prewarmed = true;
              fetch("/api/prewarm").catch(() => {});
            }
          }}
          placeholder={
            isTranscribing
              ? "LOT Voice is transcribing audio..."
              : isListening
              ? "Listening continuously... speak freely"
              : "Ask LOT anything"
          }
          rows={1}
          className="flex-1 bg-transparent border-0 resize-none text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-0 text-[15px] sm:text-base leading-relaxed px-2 py-1 max-h-[160px] custom-scrollbar font-sans"
        />

        {/* Right Action Icons: Thinking/Deep Analysis Dropdown, Microphone & Send/Stop */}
        <div className="flex items-center space-x-1.5 mb-0.5 shrink-0 ml-1">
          <div className="relative" ref={thinkingMenuRef}>
            <button
              type="button"
              aria-label="Reasoning mode"
              onClick={() => setThinkingMenuOpen((prev) => !prev)}
              className="inline-flex items-center gap-1 bg-transparent border-0 text-zinc-400 hover:text-white text-xs font-medium px-1.5 py-1 focus:outline-none cursor-pointer transition-colors"
              title="Select Thinking or Deep Analysis mode"
            >
              <span>{deepResearch ? "Deep Analysis" : "Thinking"}</span>
              <svg className="w-3 h-3 opacity-70" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            {thinkingMenuOpen && (
              <div className="absolute bottom-9 right-0 w-36 rounded-xl border border-zinc-800 bg-[#141418] py-1 z-50">
                <button
                  type="button"
                  onClick={() => {
                    updateDeepResearch(false);
                    setThinkingMenuOpen(false);
                  }}
                  className={`w-full text-left px-3 py-1.5 text-xs transition-colors ${
                    !deepResearch ? "text-white font-medium" : "text-zinc-400 hover:text-white"
                  }`}
                >
                  Thinking
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateDeepResearch(true);
                    setThinkingMenuOpen(false);
                  }}
                  className={`w-full text-left px-3 py-1.5 text-xs transition-colors ${
                    deepResearch ? "text-white font-medium" : "text-zinc-400 hover:text-white"
                  }`}
                >
                  Deep Analysis
                </button>
              </div>
            )}
          </div>

          {/* Voice Input Button */}
          <button
            type="button"
            onClick={toggleSpeechRecognition}
            className={`p-1.5 rounded-lg transition-colors duration-150 ${
              isListening
                ? "bg-white text-black border border-zinc-300"
                : "text-zinc-400 hover:text-white hover:bg-zinc-800/60"
            }`}
            title={isListening ? "Stop listening" : "Voice Input (Continuous)"}
          >
            {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>

          {/* Send / Queue / Stop Generation Button */}
          {isLoading ? (
            <div className="flex items-center space-x-1">
              {(input.trim() || attachment) && (
                <button
                  type="button"
                  onClick={handleSubmit}
                  className="inline-flex items-center gap-1 px-2 py-1 bg-zinc-900 border border-zinc-700 text-zinc-200 hover:bg-zinc-800 hover:text-white rounded-lg text-[11px] font-medium transition-colors"
                  title="Queue follow-up to run next"
                >
                  <CornerDownRight className="w-3.5 h-3.5" />
                  <span>Queue</span>
                </button>
              )}
              <button
                type="button"
                onClick={onStopGeneration}
                className="p-1.5 bg-zinc-800 text-zinc-200 hover:bg-zinc-700 rounded-lg transition-colors"
                title="Stop generating"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!input.trim() && !attachment}
              className={`p-1.5 rounded-lg transition-colors duration-150 ${
                input.trim() || attachment
                  ? "bg-white text-black hover:bg-zinc-200"
                  : "text-zinc-600 cursor-not-allowed bg-transparent"
              }`}
              title="Send prompt"
            >
              <ArrowUp className="w-4 h-4 stroke-[2.5]" />
            </button>
          )}
        </div>
      </div>
    </div>

      <div className="text-center mt-2">
        <span className="text-[11px] text-zinc-600 font-sans tracking-tight select-none">
          LOT is an AI model it can make mistakes.
        </span>
      </div>
    </div>
  );
};

export default ChatInput;
