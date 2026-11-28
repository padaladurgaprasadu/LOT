//! 25ms 3-Stage RAG Retriever (Qdrant REST API)
//! Stage 1: Pre-filter (user_id + namespace payload index)
//! Stage 2: Semantic Search (Qdrant HNSW nearest neighbour)
//! Stage 3: Post-filter (cosine threshold + UTF-8-safe source deduplication)

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RagHit {
    pub id: String,
    pub score: f32,
    pub text: String,
    pub source: String,
}

pub struct QdrantRag {
    client: Client,
    base_url: String,
    collection: String,
}

impl QdrantRag {
    pub fn new(client: Client, base_url: String, collection: String) -> Self {
        Self {
            client,
            base_url: base_url.trim_end_matches('/').to_string(),
            collection,
        }
    }

    /// Executes 3-stage retrieval: Pre-filter -> HNSW -> Post-filter.
    pub async fn search_25ms(
        &self,
        user_id: &str,
        namespace: &str,
        query_vector: Vec<f32>,
        top_k: usize,
        min_score: f32,
    ) -> Result<Vec<RagHit>, String> {
        let url = format!("{}/collections/{}/points/search", self.base_url, self.collection);

        // Stage 1 (Pre-filter) + Stage 2 (HNSW nearest neighbour)
        let body = json!({
            "vector": query_vector,
            "limit": top_k.max(1) * 3,
            "with_payload": true,
            "filter": {
                "must": [
                    { "key": "user_id", "match": { "value": user_id } },
                    { "key": "namespace", "match": { "value": namespace } }
                ]
            }
        });

        let resp = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Qdrant unreachable: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Qdrant returned HTTP {}", resp.status()));
        }

        let parsed: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid Qdrant JSON: {e}"))?;

        // Stage 3 (Post-filter: score threshold + source deduplication)
        let mut seen_sources = HashSet::new();
        let mut results = Vec::new();

        if let Some(items) = parsed.get("result").and_then(|r| r.as_array()) {
            for item in items {
                let score = item.get("score").and_then(|s| s.as_f64()).unwrap_or(0.0) as f32;
                if score < min_score {
                    continue;
                }
                let payload = item.get("payload").unwrap_or(&serde_json::Value::Null);
                let text = payload.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let source = payload.get("source").and_then(|v| v.as_str()).unwrap_or("workspace").to_string();
                let id = item.get("id").map(|v| v.to_string()).unwrap_or_default();

                let prefix: String = text.chars().take(64).collect();
                if seen_sources.insert(format!("{source}:{prefix}")) {
                    results.push(RagHit { id, score, text, source });
                }
                if results.len() >= top_k {
                    break;
                }
            }
        }

        Ok(results)
    }

    pub async fn upsert_chunk(
        &self,
        user_id: &str,
        namespace: &str,
        source: &str,
        text: &str,
        vector: Vec<f32>,
    ) -> Result<(), String> {
        let url = format!("{}/collections/{}/points?wait=true", self.base_url, self.collection);
        let body = json!({
            "points": [{
                "id": uuid::Uuid::new_v4().to_string(),
                "vector": vector,
                "payload": {
                    "user_id": user_id,
                    "namespace": namespace,
                    "source": source,
                    "text": text
                }
            }]
        });

        let resp = self
            .client
            .put(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Qdrant upsert failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Qdrant upsert HTTP {}", resp.status()));
        }
        Ok(())
    }
}
