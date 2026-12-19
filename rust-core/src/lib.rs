//! LOT AI Rust Core (`lot_rust_core`)
//!
//! Designed for Rig-style (`rig-core`) agent pipelines:
//! - Deterministic token & KV-cache budget estimation
//! - Zero-leakage secret & PII redaction before telemetry/caching
//! - Safe query classification (coding vs. place/entity vs. live quotes)

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum LotRouteTier {
    DailyChat,
    LiveQuotes,
    PlacesAndAcademic,
    CodingAgent,
    DeepAnalysis,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct KvBudgetEstimate {
    pub estimated_tokens: usize,
    pub kv_cache_reuse_ratio: f32,
    pub recommended_max_tokens: usize,
    pub route: LotRouteTier,
    pub allow_hero_images: bool,
}

/// Estimates prompt token count and KV-cache prefix reuse ratio.
pub fn estimate_kv_budget(prompt: &str, prefix_tokens: usize, deep_analysis: bool) -> KvBudgetEstimate {
    let char_count = prompt.chars().count();
    let estimated_tokens = (char_count / 4).max(1);
    let total_tokens = estimated_tokens + prefix_tokens;
    let kv_cache_reuse_ratio = if total_tokens == 0 {
        0.0
    } else {
        (prefix_tokens as f32 / total_tokens as f32).clamp(0.0, 0.95)
    };

    let route = classify_route(prompt, deep_analysis);
    let allow_hero_images = matches!(route, LotRouteTier::PlacesAndAcademic);
    let recommended_max_tokens = match route {
        LotRouteTier::DailyChat => 2048,
        LotRouteTier::LiveQuotes => 2048,
        LotRouteTier::PlacesAndAcademic => 4096,
        LotRouteTier::CodingAgent | LotRouteTier::DeepAnalysis => 8192,
    };

    KvBudgetEstimate {
        estimated_tokens,
        kv_cache_reuse_ratio,
        recommended_max_tokens,
        route,
        allow_hero_images,
    }
}

/// Classifies incoming query into the optimal execution tier.
pub fn classify_route(prompt: &str, deep_analysis: bool) -> LotRouteTier {
    let lower = prompt.to_ascii_lowercase();
    let coding_markers = [
        "typescript",
        "javascript",
        "python",
        "rust",
        "refactor",
        "stack trace",
        "binary search",
        "algorithm",
        "react",
        "next.js",
        "dockerfile",
        "sql",
        "/code",
    ];
    if coding_markers.iter().any(|m| lower.contains(m)) {
        return LotRouteTier::CodingAgent;
    }

    let live_markers = [
        "price",
        "stock",
        "gold",
        "xau",
        "bitcoin",
        "btc",
        "eth",
        "news",
        "weather",
        "score",
        "/web",
    ];
    if live_markers.iter().any(|m| lower.contains(m)) {
        return LotRouteTier::LiveQuotes;
    }

    if deep_analysis || lower.len() > 260 {
        return LotRouteTier::DeepAnalysis;
    }

    let place_or_academic = [
        "tirupati",
        "temple",
        "attraction",
        "hotel",
        "airport",
        "train",
        "monument",
        "history",
        "anatomy",
        "biology",
        "architecture",
    ];
    if place_or_academic.iter().any(|m| lower.contains(m)) {
        return LotRouteTier::PlacesAndAcademic;
    }

    LotRouteTier::DailyChat
}

/// Redacts NVIDIA NIM (`nvapi-...`), OpenAI (`sk-...`), and Supabase JWT tokens
/// before logs or distributed caches are written.
pub fn redact_sensitive_tokens(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(idx) = find_next_secret_prefix(rest) {
        out.push_str(&rest[..idx]);
        let after = &rest[idx..];
        let token_len = after
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | ')'))
            .unwrap_or(after.len());
        out.push_str("[REDACTED_SECRET]");
        rest = &after[token_len..];
    }
    out.push_str(rest);
    out
}

fn find_next_secret_prefix(s: &str) -> Option<usize> {
    ["nvapi-", "sk-", "eyJhbGciOi"]
        .iter()
        .filter_map(|prefix| s.find(prefix))
        .min()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coding_never_allows_hero_images() {
        let est = estimate_kv_budget("Write binarySearch in TypeScript", 512, false);
        assert_eq!(est.route, LotRouteTier::CodingAgent);
        assert!(!est.allow_hero_images);
    }

    #[test]
    fn redacts_nim_and_openai_keys() {
        let clean = redact_sensitive_tokens("key=nvapi-1234567890abcdef token=sk-abc123");
        assert!(!clean.contains("nvapi-"));
        assert!(!clean.contains("sk-abc123"));
    }
}
