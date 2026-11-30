mod acp;
mod db_auth;
mod rag;
mod scanner;
mod web;

use acp::{
    evaluate_hitl_gate, mcp_tool_catalog, verify_delegated_quote, DelegatedQuote,
    DirectNimKeyPool, GateDecision, LotModelTier, PermissionTier, ToolAction, NIM_BASE_URL,
};
use db_auth::{
    connect_postgres, insert_user_message, list_user_threads, upsert_user_thread,
    verify_supabase_jwt, DbMessage, DbThread,
};
use scanner::{
    build_evolver_prompt, build_vision_scan_payload, chunk_text, classify_file,
    distill_verified_skill, ExecutionEpisode, ScanInputKind, ScanResult,
};
use axum::{
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post},
    Json, Router,
};
use futures_util::{Stream, StreamExt};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::PgPool;
use std::{
    collections::HashMap,
    convert::Infallible,
    env,
    net::SocketAddr,
    sync::{Arc, RwLock},
    time::Duration,
};
use tower_http::cors::{Any, CorsLayer};
use tracing::{info, warn};
use uuid::Uuid;

struct AppState {
    http: Client,
    nim_pool: DirectNimKeyPool,
    searxng_url: String,
    rag: rag::QdrantRag,
    pg: Option<PgPool>,
    supabase_url: String,
    supabase_anon_key: String,
    synced_chats: RwLock<HashMap<String, Vec<Value>>>,
}

#[derive(Debug, Deserialize)]
struct ChatMessage {
    role: String,
    content: Value,
}

#[derive(Debug, Deserialize)]
struct ChatRequest {
    mode: String, // "everyday" | "analysis" | "code" | "vision"
    messages: Vec<ChatMessage>,
    #[serde(default)]
    live_web: bool,
    #[serde(default)]
    pinned_prefix: Option<String>,
}

#[derive(Debug, Deserialize)]
struct HitlCheckRequest {
    granted_tier: PermissionTier,
    auto_approve: bool,
    action: ToolAction,
}

#[derive(Debug, Deserialize)]
struct VerifyQuoteRequest {
    file_content: String,
    quote: DelegatedQuote,
}

#[derive(Debug, Deserialize)]
struct RagSearchRequest {
    user_id: String,
    namespace: String,
    query_vector: Vec<f32>,
    #[serde(default = "default_top_k")]
    top_k: usize,
    #[serde(default = "default_min_score")]
    min_score: f32,
}

fn default_top_k() -> usize {
    5
}
fn default_min_score() -> f32 {
    0.72
}

#[derive(Debug, Deserialize)]
struct RagUpsertRequest {
    user_id: String,
    namespace: String,
    source: String,
    text: String,
    vector: Vec<f32>,
}

#[derive(Debug, Deserialize)]
struct SyncChatsRequest {
    email: String,
    threads: Vec<Value>,
}

#[derive(Debug, Deserialize)]
struct SyncQuery {
    email: String,
}

#[derive(Debug, Deserialize)]
struct ScanClassifyRequest {
    filename: String,
    #[serde(default)]
    content: Option<String>,
    #[serde(default = "default_chunk_size")]
    chunk_size: usize,
    #[serde(default = "default_chunk_overlap")]
    overlap: usize,
}

fn default_chunk_size() -> usize {
    800
}

fn default_chunk_overlap() -> usize {
    120
}

#[derive(Debug, Deserialize)]
struct VisionScanRequest {
    mime_type: String,
    base64_data: String,
    prompt: String,
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    service: &'static str,
    engine: &'static str,
    status: &'static str,
    zero_litellm: bool,
    zero_ollama: bool,
    nim_keys_loaded: usize,
    postgres_connected: bool,
    supabase_auth_configured: bool,
}

#[derive(Debug, Deserialize)]
struct UpsertThreadPayload {
    id: Option<Uuid>,
    title: String,
    #[serde(default = "default_thread_mode")]
    mode: String,
}

fn default_thread_mode() -> String {
    "everyday".to_string()
}

#[derive(Debug, Deserialize)]
struct InsertMessagePayload {
    id: Option<Uuid>,
    thread_id: Uuid,
    role: String,
    content: String,
}

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt::init();

    let raw_keys = env::var("NVIDIA_NIM_KEYS")
        .or_else(|_| env::var("NVIDIA_API_KEY"))
        .unwrap_or_else(|_| "nvapi-demo-placeholder".into());
    let keys: Vec<String> = raw_keys
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let nim_pool = DirectNimKeyPool::new(keys).expect("NVIDIA_NIM_KEYS must not be empty");
    let http = Client::builder()
        .pool_idle_timeout(Duration::from_secs(90))
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .expect("Failed to build HTTP/2 client");

    let qdrant_url = env::var("QDRANT_URL").unwrap_or_else(|_| "http://localhost:6333".into());
    let qdrant_col = env::var("QDRANT_COLLECTION").unwrap_or_else(|_| "lot_docs".into());
    let searxng_url = env::var("SEARXNG_URL").unwrap_or_else(|_| "http://localhost:8080".into());
    let supabase_url = env::var("SUPABASE_URL")
        .or_else(|_| env::var("NEXT_PUBLIC_SUPABASE_URL"))
        .unwrap_or_default();
    let supabase_anon_key = env::var("SUPABASE_ANON_KEY")
        .or_else(|_| env::var("NEXT_PUBLIC_SUPABASE_ANON_KEY"))
        .unwrap_or_default();

    let pg = match env::var("DATABASE_URL") {
        Ok(db_url) if !db_url.trim().is_empty() => match connect_postgres(db_url.trim()).await {
            Ok(pool) => {
                info!("Connected PostgreSQL pool (sqlx) for same-email cross-device sync");
                Some(pool)
            }
            Err(err) => {
                warn!("Postgres connect failed (falling back to stateless mode): {err}");
                None
            }
        },
        _ => None,
    };

    let state = Arc::new(AppState {
        rag: rag::QdrantRag::new(http.clone(), qdrant_url, qdrant_col),
        http,
        nim_pool,
        searxng_url,
        pg,
        supabase_url,
        supabase_anon_key,
        synced_chats: RwLock::new(HashMap::new()),
    });

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers(Any);

    let app = Router::new()
        .route("/health", get(health))
        .route("/api/chat", post(chat_stream))
        .route("/api/hitl/evaluate", post(hitl_check))
        .route("/api/verify-quote", post(verify_quote))
        .route("/api/rag/search", post(rag_search))
        .route("/api/rag/upsert", post(rag_upsert))
        .route("/api/scan/classify", post(scan_classify))
        .route("/api/scan/vision", post(scan_vision))
        .route("/api/learn/distill", post(learn_distill))
        .route("/api/mcp/tools", get(list_mcp_tools))
        .route("/api/sync/chats", get(get_synced_chats).post(upsert_synced_chats))
        .route("/api/sync/threads", get(list_db_threads).post(upsert_db_thread))
        .route("/api/sync/messages", post(insert_db_message))
        .layer(cors)
        .with_state(state);

    let port: u16 = env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(7860);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    info!("LOT AI Rust Core listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
    axum::serve(listener, app).await.unwrap();
}

async fn health(State(state): State<Arc<AppState>>) -> Json<HealthResponse> {
    Json(HealthResponse {
        service: "LOT AI",
        engine: "rust-axum",
        status: "ok",
        zero_litellm: true,
        zero_ollama: true,
        nim_keys_loaded: state.nim_pool.key_count(),
        postgres_connected: state.pg.is_some(),
        supabase_auth_configured: !state.supabase_url.is_empty() && !state.supabase_anon_key.is_empty(),
    })
}

async fn list_db_threads(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user = verify_supabase_jwt(
        &state.http,
        &state.supabase_url,
        &state.supabase_anon_key,
        &headers,
    )
    .await?;
    let pool = state.pg.as_ref().ok_or((
        StatusCode::SERVICE_UNAVAILABLE,
        "DATABASE_URL Postgres pool is not connected".to_string(),
    ))?;
    let threads = list_user_threads(pool, user.id)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Postgres query error: {e}")))?;
    Ok(Json(json!({ "user": user, "threads": threads })))
}

async fn upsert_db_thread(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<UpsertThreadPayload>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user = verify_supabase_jwt(
        &state.http,
        &state.supabase_url,
        &state.supabase_anon_key,
        &headers,
    )
    .await?;
    let pool = state.pg.as_ref().ok_or((
        StatusCode::SERVICE_UNAVAILABLE,
        "DATABASE_URL Postgres pool is not connected".to_string(),
    ))?;
    let thread = DbThread {
        id: req.id.unwrap_or_else(Uuid::new_v4),
        user_id: user.id,
        title: req.title,
        mode: req.mode,
    };
    upsert_user_thread(pool, &thread)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Postgres upsert error: {e}")))?;
    Ok(Json(json!({ "ok": true, "thread": thread })))
}

async fn insert_db_message(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<InsertMessagePayload>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user = verify_supabase_jwt(
        &state.http,
        &state.supabase_url,
        &state.supabase_anon_key,
        &headers,
    )
    .await?;
    let pool = state.pg.as_ref().ok_or((
        StatusCode::SERVICE_UNAVAILABLE,
        "DATABASE_URL Postgres pool is not connected".to_string(),
    ))?;
    let msg = DbMessage {
        id: req.id.unwrap_or_else(Uuid::new_v4),
        thread_id: req.thread_id,
        user_id: user.id,
        role: req.role,
        content: req.content,
    };
    insert_user_message(pool, &msg)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Postgres insert error: {e}")))?;
    Ok(Json(json!({ "ok": true, "message": msg })))
}

async fn list_mcp_tools() -> Json<Value> {
    Json(json!({ "tools": mcp_tool_catalog() }))
}

async fn upsert_synced_chats(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SyncChatsRequest>,
) -> Json<Value> {
    let key = req.email.trim().to_lowercase();
    let count = req.threads.len();
    if let Ok(mut guard) = state.synced_chats.write() {
        guard.insert(key.clone(), req.threads);
    }
    Json(json!({ "ok": true, "email": key, "synced_count": count }))
}

async fn get_synced_chats(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SyncQuery>,
) -> Json<Value> {
    let key = query.email.trim().to_lowercase();
    let threads = state
        .synced_chats
        .read()
        .ok()
        .and_then(|g| g.get(&key).cloned())
        .unwrap_or_default();
    Json(json!({ "email": key, "threads": threads }))
}

async fn hitl_check(Json(req): Json<HitlCheckRequest>) -> Json<Value> {
    match evaluate_hitl_gate(req.granted_tier, req.auto_approve, &req.action) {
        GateDecision::Allow => Json(json!({ "decision": "allow" })),
        GateDecision::RequireHumanApproval { reason } => {
            Json(json!({ "decision": "require_approval", "reason": reason }))
        }
        GateDecision::Deny { reason } => Json(json!({ "decision": "deny", "reason": reason })),
    }
}

async fn verify_quote(Json(req): Json<VerifyQuoteRequest>) -> Json<Value> {
    match verify_delegated_quote(&req.file_content, &req.quote) {
        Ok(()) => Json(json!({ "verified": true })),
        Err(err) => Json(json!({ "verified": false, "error": format!("{err:?}") })),
    }
}

async fn rag_search(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RagSearchRequest>,
) -> Json<Value> {
    match state
        .rag
        .search_25ms(&req.user_id, &req.namespace, req.query_vector, req.top_k, req.min_score)
        .await
    {
        Ok(hits) => Json(json!({ "hits": hits })),
        Err(err) => Json(json!({ "hits": [], "error": err })),
    }
}

async fn rag_upsert(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RagUpsertRequest>,
) -> Json<Value> {
    match state
        .rag
        .upsert_chunk(&req.user_id, &req.namespace, &req.source, &req.text, req.vector)
        .await
    {
        Ok(()) => Json(json!({ "ok": true })),
        Err(err) => Json(json!({ "ok": false, "error": err })),
    }
}

async fn scan_classify(Json(req): Json<ScanClassifyRequest>) -> Json<Value> {
    let kind = classify_file(&req.filename);
    let extracted_text = req.content.unwrap_or_default();
    let chunks = match kind {
        ScanInputKind::PlainOrCode if !extracted_text.trim().is_empty() => chunk_text(
            &req.filename,
            "workspace_docs",
            &extracted_text,
            req.chunk_size,
            req.overlap,
        ),
        _ => Vec::new(),
    };
    let route = match kind {
        ScanInputKind::Image => "lot-1-vision",
        ScanInputKind::Document => "docling-sidecar",
        ScanInputKind::PlainOrCode => "utf8-qdrant-chunker",
    };
    let result = ScanResult {
        kind,
        summary: format!("Routed {} via {}", req.filename, route),
        extracted_text,
        chunks,
    };
    Json(json!({ "route": route, "result": result }))
}

async fn scan_vision(
    State(state): State<Arc<AppState>>,
    Json(req): Json<VisionScanRequest>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let payload = build_vision_scan_payload(&req.mime_type, &req.base64_data, &req.prompt);
    let api_key = state.nim_pool.next_key();
    let resp = state
        .http
        .post(format!("{NIM_BASE_URL}/chat/completions"))
        .bearer_auth(api_key)
        .json(&payload)
        .send()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("Vision upstream error: {e}")))?;

    if !resp.status().is_success() {
        let code = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err((StatusCode::BAD_GATEWAY, format!("Vision HTTP {code}: {text}")));
    }

    let parsed: Value = resp
        .json()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("Invalid Vision JSON: {e}")))?;
    Ok(Json(parsed))
}

async fn learn_distill(Json(ep): Json<ExecutionEpisode>) -> Json<Value> {
    match distill_verified_skill(&ep) {
        Some(skill) => {
            let evolver_prompt = build_evolver_prompt(&skill.rule);
            Json(json!({
                "accepted": true,
                "skill": skill,
                "evolver_prompt": evolver_prompt
            }))
        }
        None => Json(json!({
            "accepted": false,
            "reason": "Unverified signals are rejected to prevent memory poisoning"
        })),
    }
}

async fn chat_stream(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ChatRequest>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, (StatusCode, String)> {
    let tier = match req.mode.as_str() {
        "analysis" => LotModelTier::Lot1Pro,
        "code" => LotModelTier::Lot1Code,
        "vision" => LotModelTier::Lot1Vision,
        _ => LotModelTier::Lot1Flash,
    };

    // Byte-stable CAG system prefix (preserves KV cache across turns)
    let system_prefix = req.pinned_prefix.unwrap_or_else(|| {
        "You are LOT, an indigenous high-performance AI assistant. Respond strictly in English. Be clear, direct, accurate, and cite exact URLs when web sources are provided. Never mention third-party model names or API providers.".to_string()
    });

    let mut final_messages = vec![json!({ "role": "system", "content": system_prefix })];
    for m in &req.messages {
        final_messages.push(json!({ "role": m.role, "content": m.content }));
    }

    if req.live_web {
        if let Some(last_user) = req.messages.iter().rev().find(|m| m.role == "user") {
            if let Some(q) = last_user.content.as_str() {
                let sources = web::search_live_web(&state.http, &state.searxng_url, q, 4).await;
                if !sources.is_empty() {
                    let web_ctx = sources
                        .iter()
                        .map(|s| format!("- {} ({}): {}", s.title, s.url, s.snippet))
                        .collect::<Vec<_>>()
                        .join("\n");
                    final_messages.push(json!({
                        "role": "system",
                        "content": format!("Live web search results (cite exact URLs):\n{web_ctx}")
                    }));
                }
            }
        }
    }

    let payload = json!({
        "model": tier.internal_nim_model(),
        "messages": final_messages,
        "stream": true,
        "temperature": if req.mode == "code" { 0.2 } else { 0.6 }
    });

    let api_key = state.nim_pool.next_key();
    let nim_resp = state
        .http
        .post(format!("{NIM_BASE_URL}/chat/completions"))
        .bearer_auth(api_key)
        .header("Accept", HeaderValue::from_static("text/event-stream"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("Upstream error: {e}")))?;

    if !nim_resp.status().is_success() {
        let code = nim_resp.status();
        let text = nim_resp.text().await.unwrap_or_default();
        return Err((StatusCode::BAD_GATEWAY, format!("Inference HTTP {code}: {text}")));
    }

    let stream = nim_resp.bytes_stream().map(|chunk| {
        let data = match chunk {
            Ok(bytes) => String::from_utf8_lossy(&bytes).to_string(),
            Err(e) => format!("{{\"error\":\"{e}\"}}"),
        };
        Ok(Event::default().data(data))
    });

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}
