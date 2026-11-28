//! LOT AI — Native Rust Agent Context Protocol (LOT-ACP), MCP Schemas & Verified Context Delegation
//!
//! Zero LiteLLM. Zero Ollama. Direct NVIDIA NIM key-pool routing behind white-labeled LOT-1 tiers.

use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicUsize, Ordering};

pub const NIM_BASE_URL: &str = "https://integrate.api.nvidia.com/v1";
pub const MAX_SWARM_AGENTS: usize = 8;
pub const COMPACT_THRESHOLD_RATIO: f32 = 0.80;

/// White-labeled indigenous LOT model tiers exposed to UI clients.
/// Underlying verified NVIDIA NIM model IDs remain strictly server-side.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum LotModelTier {
    Lot1Flash,  // Everyday help & fast sub-agents
    Lot1Pro,    // Deep analysis & multi-source synthesis (1M context)
    Lot1Code,   // Coding agent & surgical diffs
    Lot1Vision, // Image & document layout analysis
}

impl LotModelTier {
    pub fn internal_nim_model(&self) -> &'static str {
        match self {
            LotModelTier::Lot1Flash => "nvidia/nemotron-3.5-lightning-30b-a3b",
            LotModelTier::Lot1Pro => "nvidia/nemotron-3-ultra-550b-a55b",
            LotModelTier::Lot1Code => "nvidia/nemotron-3.5-super-vl-120b-a12b",
            LotModelTier::Lot1Vision => "nvidia/nemotron-3.5-super-vl-120b-a12b",
        }
    }
}

/// Lock-free round-robin pool for direct NVIDIA NIM API keys (~40-60 RPM per developer key).
pub struct DirectNimKeyPool {
    keys: Vec<String>,
    cursor: AtomicUsize,
}

impl DirectNimKeyPool {
    pub fn new(keys: Vec<String>) -> Result<Self, &'static str> {
        if keys.is_empty() {
            return Err("At least one NVIDIA NIM API key is required");
        }
        Ok(Self {
            keys,
            cursor: AtomicUsize::new(0),
        })
    }

    #[inline]
    pub fn next_key(&self) -> &str {
        let idx = self.cursor.fetch_add(1, Ordering::Relaxed) % self.keys.len();
        &self.keys[idx]
    }

    pub fn key_count(&self) -> usize {
        self.keys.len()
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum TrustLevel {
    TrustedSystem,
    UserDirect,
    UntrustedWebOrTool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContextEnvelope {
    pub immutable_prefix: String,
    pub prefix_fingerprint: u64,
    pub working_turns: Vec<ContextBlock>,
    pub ephemeral_rag_tail: Vec<ContextBlock>,
    pub active_tokens: usize,
    pub max_window_tokens: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContextBlock {
    pub role: String,
    pub content: String,
    pub trust: TrustLevel,
    pub source_url: Option<String>,
}

impl ContextEnvelope {
    pub fn new(immutable_prefix: String, max_window_tokens: usize) -> Self {
        let fp = fast_fingerprint(&immutable_prefix);
        Self {
            immutable_prefix,
            prefix_fingerprint: fp,
            working_turns: Vec::new(),
            ephemeral_rag_tail: Vec::new(),
            active_tokens: 0,
            max_window_tokens,
        }
    }

    pub fn needs_compaction(&self) -> bool {
        if self.max_window_tokens == 0 {
            return false;
        }
        (self.active_tokens as f32 / self.max_window_tokens as f32) >= COMPACT_THRESHOLD_RATIO
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DelegatedQuote {
    pub file_path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub quoted_text: String,
    pub file_fingerprint: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum VerificationError {
    FingerprintMismatch,
    LineRangeOutOfBounds,
    QuoteMismatch,
}

pub fn verify_delegated_quote(
    actual_file_content: &str,
    quote: &DelegatedQuote,
) -> Result<(), VerificationError> {
    if fast_fingerprint(actual_file_content) != quote.file_fingerprint {
        return Err(VerificationError::FingerprintMismatch);
    }

    let lines: Vec<&str> = actual_file_content.lines().collect();
    if quote.start_line == 0 || quote.end_line < quote.start_line || quote.end_line > lines.len() {
        return Err(VerificationError::LineRangeOutOfBounds);
    }

    let actual_slice = lines[quote.start_line - 1..quote.end_line].join("\n");
    if actual_slice.trim() != quote.quoted_text.trim() {
        return Err(VerificationError::QuoteMismatch);
    }

    Ok(())
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub enum PermissionTier {
    Read,
    Write,
    Manage,
    Full,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolAction {
    pub name: String,
    pub required_tier: PermissionTier,
    pub is_destructive_or_network: bool,
    pub target_path_or_cmd: String,
    pub triggered_by: TrustLevel,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GateDecision {
    Allow,
    RequireHumanApproval { reason: String },
    Deny { reason: String },
}

pub fn evaluate_hitl_gate(
    user_granted_tier: PermissionTier,
    auto_approve: bool,
    action: &ToolAction,
) -> GateDecision {
    if action.triggered_by == TrustLevel::UntrustedWebOrTool
        && action.required_tier > PermissionTier::Read
    {
        return GateDecision::RequireHumanApproval {
            reason: "Mutating action originated from untrusted web/tool context".to_string(),
        };
    }

    if action.required_tier > user_granted_tier {
        return GateDecision::Deny {
            reason: format!(
                "Action '{}' requires {:?}, but session grants {:?}",
                action.name, action.required_tier, user_granted_tier
            ),
        };
    }

    if action.is_destructive_or_network || !auto_approve {
        return GateDecision::RequireHumanApproval {
            reason: format!("Awaiting human approval for '{}'", action.target_path_or_cmd),
        };
    }

    GateDecision::Allow
}

#[derive(Debug, Clone, Serialize)]
pub struct McpToolSpec {
    pub name: &'static str,
    pub tier: PermissionTier,
    pub description: &'static str,
}

pub fn mcp_tool_catalog() -> Vec<McpToolSpec> {
    vec![
        McpToolSpec {
            name: "read_file",
            tier: PermissionTier::Read,
            description: "Read file slices with 1-based line numbers before editing",
        },
        McpToolSpec {
            name: "search_code",
            tier: PermissionTier::Read,
            description: "Search symbols and text across workspace with AST ranking",
        },
        McpToolSpec {
            name: "edit_file",
            tier: PermissionTier::Write,
            description: "Apply surgical SEARCH/REPLACE edits with pre-write syntax validation",
        },
        McpToolSpec {
            name: "run_bash",
            tier: PermissionTier::Manage,
            description: "Execute bounded sandbox build/test command with HITL policy gate",
        },
        McpToolSpec {
            name: "spawn_subagent",
            tier: PermissionTier::Manage,
            description: "Delegate isolated subtask to LOT-1 Flash or LOT-1 Code worker",
        },
    ]
}

pub fn fast_fingerprint(input: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    input.hash(&mut hasher);
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_hallucinated_worker_quote() {
        let src = "fn main() {\n    println!(\"hello LOT\");\n}\n";
        let fp = fast_fingerprint(src);

        let valid = DelegatedQuote {
            file_path: "src/main.rs".into(),
            start_line: 2,
            end_line: 2,
            quoted_text: "println!(\"hello LOT\");".into(),
            file_fingerprint: fp,
        };
        assert_eq!(verify_delegated_quote(src, &valid), Ok(()));

        let hallucinated = DelegatedQuote {
            quoted_text: "println!(\"fake line\");".into(),
            ..valid
        };
        assert_eq!(
            verify_delegated_quote(src, &hallucinated),
            Err(VerificationError::QuoteMismatch)
        );
    }

    #[test]
    fn enforces_hitl_on_untrusted_trigger() {
        let action = ToolAction {
            name: "apply_diff".into(),
            required_tier: PermissionTier::Write,
            is_destructive_or_network: false,
            target_path_or_cmd: "src/rag.rs".into(),
            triggered_by: TrustLevel::UntrustedWebOrTool,
        };
        assert!(matches!(
            evaluate_hitl_gate(PermissionTier::Full, true, &action),
            GateDecision::RequireHumanApproval { .. }
        ));
    }
}
