# LOT AI — High-Performance Rust Core (`rust-core`)

Zero-LiteLLM, zero-Ollama Rust (`axum` + `tokio`) backend powering:
- **White-Labeled Direct NVIDIA NIM Pool:** Lock-free round-robin failover across `NVIDIA_NIM_KEYS` behind `LOT-1 Flash`, `LOT-1 Pro`, `LOT-1 Code`, and `LOT-1 Vision`.
- **25ms 3-Stage Qdrant RAG (`src/rag.rs`):** Payload pre-filter (`user_id`, `namespace`) -> HNSW nearest neighbour -> cosine threshold & deduplication (`POST /api/rag/search`, `POST /api/rag/upsert`).
- **CAG & KV-Cache Prefix Pinning (`src/acp.rs`):** Byte-stable `pinned_prefix` with 80% compaction threshold.
- **MCP + ACP + HITL Security:** Tool catalog (`GET /api/mcp/tools`), `UntrustedWebOrTool` HITL escalation (`POST /api/hitl/evaluate`), and SHA-256 delegated quote verification (`POST /api/verify-quote`).
- **Unified Scanner & Self-Learning (`src/scanner.rs`):** File/image/doc routing (`POST /api/scan/classify`), LOT-1 Vision OCR (`POST /api/scan/vision`), and gated EvoTest skill distillation (`POST /api/learn/distill`).
- **Live Web Grounding (`src/web.rs`) & Cross-Device Chat Sync:** SearXNG JSON connector (`live_web: true`) and same-email thread sync (`GET/POST /api/sync/chats`).

## Run

```bash
cp .env.example .env
# Edit NVIDIA_NIM_KEYS in .env
cargo run --release
```
