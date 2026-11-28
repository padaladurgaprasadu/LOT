//! Live Web Search & Structured URL Retrieval via self-hosted SearXNG.

use reqwest::Client;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebSource {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

pub async fn search_live_web(
    client: &Client,
    searxng_url: &str,
    query: &str,
    limit: usize,
) -> Vec<WebSource> {
    let endpoint = format!(
        "{}/search?format=json&q={}",
        searxng_url.trim_end_matches('/'),
        urlencoding(query)
    );

    let Ok(resp) = client.get(&endpoint).send().await else {
        return Vec::new();
    };
    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return Vec::new();
    };

    json.get("results")
        .and_then(|r| r.as_array())
        .map(|arr| {
            arr.iter()
                .take(limit)
                .filter_map(|item| {
                    let title = item.get("title")?.as_str()?.to_string();
                    let url = item.get("url")?.as_str()?.to_string();
                    let snippet = item
                        .get("content")
                        .and_then(|c| c.as_str())
                        .unwrap_or("")
                        .to_string();
                    Some(WebSource { title, url, snippet })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn urlencoding(input: &str) -> String {
    input
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            b' ' => "+".to_string(),
            _ => format!("%{:02X}", b),
        })
        .collect()
}
