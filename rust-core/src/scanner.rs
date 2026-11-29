//! LOT AI — Unified Doc/File/Image Scanner, Reader & Autonomous Self-Learning Engine (Rust)
//!
//! Zero LiteLLM, zero Ollama, zero prior fine-tuning required.
//! - Scans & reads Images (PNG/JPEG/WebP), Scanned/Native PDFs, Office Docs, and Code/Text files
//! - Routes images & scanned pages directly to white-labeled LOT-1 Vision (NVIDIA NIM backend)
//! - Routes native PDFs/DOCX/PPTX through local Docling sidecar for table-faithful Markdown
//! - Runs an Actor -> Verifier -> Evolver test-time self-learning loop storing verified rules
//!   into Qdrant (`visual_episodes` & `learned_skills` namespaces) without updating model weights.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const NIM_BASE_URL: &str = "https://integrate.api.nvidia.com/v1";
pub const INTERNAL_VISION_MODEL: &str = "meta/llama-3.2-90b-vision-instruct";
pub const INTERNAL_EVOLVER_MODEL: &str = "minimax/minimax-m3.1-flash";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ScanInputKind {
    Image,        // PNG, JPEG, WebP -> LOT-1 Vision OCR + scene/diagram analysis
    Document,     // PDF, DOCX, PPTX -> Docling layout/table parser (or Vision OCR fallback)
    PlainOrCode,  // TXT, MD, RS, PY, TS, JSON, CSV -> direct zero-latency UTF-8 chunking
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScannedChunk {
    pub source_name: String,
    pub chunk_index: usize,
    pub namespace: String, // "workspace_docs" | "visual_episodes" | "learned_skills"
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    pub kind: ScanInputKind,
    pub summary: String,
    pub extracted_text: String,
    pub chunks: Vec<ScannedChunk>,
}

/// Detects input type cleanly from filename extension (pair with magic-byte check in production).
pub fn classify_file(filename: &str) -> ScanInputKind {
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp")
    {
        ScanInputKind::Image
    } else if lower.ends_with(".pdf") || lower.ends_with(".docx") || lower.ends_with(".pptx") {
        ScanInputKind::Document
    } else {
        ScanInputKind::PlainOrCode
    }
}

/// Structure-aware sliding-window chunker for 25ms Qdrant RAG indexing.
pub fn chunk_text(
    source_name: &str,
    namespace: &str,
    text: &str,
    chunk_size: usize,
    overlap: usize,
) -> Vec<ScannedChunk> {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() || chunk_size == 0 {
        return Vec::new();
    }
    let step = chunk_size.saturating_sub(overlap).max(1);
    let mut chunks = Vec::new();
    let mut start = 0;
    let mut idx = 0;

    while start < chars.len() {
        let end = (start + chunk_size).min(chars.len());
        let slice: String = chars[start..end].iter().collect();
        let trimmed = slice.trim().to_string();
        if !trimmed.is_empty() {
            chunks.push(ScannedChunk {
                source_name: source_name.to_string(),
                chunk_index: idx,
                namespace: namespace.to_string(),
                text: trimmed,
            });
            idx += 1;
        }
        if end == chars.len() {
            break;
        }
        start += step;
    }
    chunks
}

/// Builds a direct OpenAI-compatible multimodal JSON payload for LOT-1 Vision (NVIDIA NIM).
/// Supports screenshots, scanned bills/documents, circuit schematics, UI mockups, and photos.
pub fn build_vision_scan_payload(mime_type: &str, base64_data: &str, user_prompt: &str) -> Value {
    let data_uri = format!("data:{mime_type};base64,{base64_data}");
    json!({
        "model": INTERNAL_VISION_MODEL,
        "temperature": 0.2,
        "messages": [
            {
                "role": "system",
                "content": "You are LOT-1 Vision. Scan the image thoroughly: extract all readable text/tables verbatim (OCR), identify key objects/components, and answer the user accurately."
            },
            {
                "role": "user",
                "content": [
                    { "type": "text", "text": user_prompt },
                    { "type": "image_url", "image_url": { "url": data_uri } }
                ]
            }
        ]
    })
}

/// Deterministic verification signal required before committing any self-learned rule.
/// Prevents hallucination poisoning in autonomous test-time learning.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VerificationSignal {
    TestsPassed,       // e.g., cargo test / pytest exit code 0
    QuoteHashVerified, // SHA-256 verified file quote
    UserThumbsUp,      // Explicit positive user feedback
    UserCorrection,    // Explicit user correction / edited prompt
    Unverified,        // NEVER written to long-term learned_skills
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionEpisode {
    pub user_id: String,
    pub task_summary: String,
    pub initial_error: Option<String>,
    pub verified_solution: String,
    pub signal: VerificationSignal,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LearnedSkill {
    pub namespace: String, // "learned_skills" or "visual_episodes"
    pub trigger_pattern: String,
    pub rule: String,
    pub verified_by: VerificationSignal,
}

/// Autonomous Test-Time Evolver (EvoTest / Memento pattern — zero weight updates).
/// Distills verified execution traces or user corrections into compact reusable Qdrant rules.
pub fn distill_verified_skill(episode: &ExecutionEpisode) -> Option<LearnedSkill> {
    if episode.signal == VerificationSignal::Unverified {
        return None;
    }

    let rule = match &episode.initial_error {
        Some(err) if !err.trim().is_empty() => format!(
            "When encountering '{}', apply verified fix: {}",
            err.trim(),
            episode.verified_solution.trim()
        ),
        _ => format!(
            "Verified pattern for '{}': {}",
            episode.task_summary.trim(),
            episode.verified_solution.trim()
        ),
    };

    Some(LearnedSkill {
        namespace: "learned_skills".to_string(),
        trigger_pattern: episode.task_summary.clone(),
        rule,
        verified_by: episode.signal,
    })
}

/// Builds the background Evolver prompt (routed to fast LOT-1 Flash) to compress a raw
/// multi-turn transcript into a 2-sentence reusable skill before Qdrant upsert.
pub fn build_evolver_prompt(transcript: &str) -> Value {
    json!({
        "model": INTERNAL_EVOLVER_MODEL,
        "temperature": 0.1,
        "messages": [
            {
                "role": "system",
                "content": "Extract one concise, reusable 'When X happens -> do Y' engineering or visual-recognition rule from this verified session. Max 2 sentences. No filler."
            },
            {
                "role": "user",
                "content": transcript
            }
        ]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_images_docs_and_code() {
        assert_eq!(classify_file("schematic.PNG"), ScanInputKind::Image);
        assert_eq!(classify_file("manual.pdf"), ScanInputKind::Document);
        assert_eq!(classify_file("retriever.rs"), ScanInputKind::PlainOrCode);
    }

    #[test]
    fn blocks_unverified_self_learning_to_prevent_poisoning() {
        let ep = ExecutionEpisode {
            user_id: "u1".into(),
            task_summary: "Parse invoice table".into(),
            initial_error: Some("Misread column".into()),
            verified_solution: "Use OCR fallback".into(),
            signal: VerificationSignal::Unverified,
        };
        assert_eq!(distill_verified_skill(&ep), None);

        let verified_ep = ExecutionEpisode {
            signal: VerificationSignal::UserCorrection,
            ..ep
        };
        let skill = distill_verified_skill(&verified_ep).expect("should distill verified skill");
        assert_eq!(skill.namespace, "learned_skills");
        assert!(skill.rule.contains("Use OCR fallback"));
    }

    #[test]
    fn chunks_text_with_overlap() {
        let text = "a".repeat(1000);
        let chunks = chunk_text("notes.md", "workspace_docs", &text, 400, 100);
        assert_eq!(chunks.len(), 3);
        assert_eq!(chunks[0].chunk_index, 0);
    }
}
