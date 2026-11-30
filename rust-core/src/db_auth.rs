//! LOT AI — Rust Backend Database Connection (Postgres sqlx) & Supabase JWT Auth Verifier
//!
//! Env vars (rust-core/.env):
//!   DATABASE_URL=postgresql://postgres.<ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres
//!   SUPABASE_URL=https://<your-project-ref>.supabase.co
//!   SUPABASE_ANON_KEY=<your-anon-key>

use axum::http::{HeaderMap, StatusCode};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sqlx::{postgres::PgPoolOptions, PgPool};
use std::time::Duration;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VerifiedUser {
    pub id: Uuid,
    pub email: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct DbThread {
    pub id: Uuid,
    pub user_id: Uuid,
    pub title: String,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct DbMessage {
    pub id: Uuid,
    pub thread_id: Uuid,
    pub user_id: Uuid,
    pub role: String,
    pub content: String,
}

/// Initializes a fast, pooled Postgres connection to Supabase (ap-south-1 Mumbai recommended for India).
pub async fn connect_postgres(database_url: &str) -> Result<PgPool, sqlx::Error> {
    PgPoolOptions::new()
        .max_connections(15)
        .acquire_timeout(Duration::from_secs(5))
        .connect(database_url)
        .await
}

/// Extracts Bearer JWT token cleanly from Authorization header.
pub fn extract_bearer_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| raw.strip_prefix("Bearer ").or_else(|| raw.strip_prefix("bearer ")))
        .map(str::trim)
        .filter(|tok| !tok.is_empty())
}

/// Verifies Supabase Auth JWT against `{SUPABASE_URL}/auth/v1/user` and returns `VerifiedUser`.
pub async fn verify_supabase_jwt(
    http: &Client,
    supabase_url: &str,
    supabase_anon_key: &str,
    headers: &HeaderMap,
) -> Result<VerifiedUser, (StatusCode, String)> {
    let token = extract_bearer_token(headers)
        .ok_or((StatusCode::UNAUTHORIZED, "Missing Bearer authorization token".to_string()))?;

    let base = supabase_url.trim_end_matches('/');
    if base.is_empty() || supabase_anon_key.trim().is_empty() {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "SUPABASE_URL and SUPABASE_ANON_KEY are not configured on rust-core".to_string(),
        ));
    }

    let endpoint = format!("{base}/auth/v1/user");
    let resp = http
        .get(&endpoint)
        .header("apikey", supabase_anon_key.trim())
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("Supabase auth unreachable: {e}")))?;

    if !resp.status().is_success() {
        return Err((
            StatusCode::UNAUTHORIZED,
            format!("Invalid or expired Supabase session (HTTP {})", resp.status()),
        ));
    }

    #[derive(Deserialize)]
    struct AuthUserResp {
        id: Uuid,
        email: Option<String>,
    }

    let parsed: AuthUserResp = resp
        .json()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("Invalid Supabase user payload: {e}")))?;

    Ok(VerifiedUser {
        id: parsed.id,
        email: parsed.email.unwrap_or_default(),
    })
}

/// Fetches synced threads strictly owned by `user.id`.
pub async fn list_user_threads(pool: &PgPool, user_id: Uuid) -> Result<Vec<DbThread>, sqlx::Error> {
    sqlx::query_as::<_, DbThread>(
        r#"
        SELECT id, user_id, title, mode
        FROM public.threads
        WHERE user_id = $1
        ORDER BY updated_at DESC
        LIMIT 100
        "#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await
}

/// Inserts or updates a thread in Postgres for the authenticated user.
pub async fn upsert_user_thread(
    pool: &PgPool,
    thread: &DbThread,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO public.threads (id, user_id, title, mode, updated_at)
        VALUES ($1, $2, $3, $4, NOW())
        ON CONFLICT (id) DO UPDATE
          SET title = EXCLUDED.title,
              mode = EXCLUDED.mode,
              updated_at = NOW()
        WHERE public.threads.user_id = $2
        "#,
    )
    .bind(thread.id)
    .bind(thread.user_id)
    .bind(&thread.title)
    .bind(&thread.mode)
    .execute(pool)
    .await?;
    Ok(())
}

/// Appends a message to a thread in Postgres for the authenticated user.
pub async fn insert_user_message(
    pool: &PgPool,
    msg: &DbMessage,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO public.messages (id, thread_id, user_id, role, content)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (id) DO NOTHING
        "#,
    )
    .bind(msg.id)
    .bind(msg.thread_id)
    .bind(msg.user_id)
    .bind(&msg.role)
    .bind(&msg.content)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn extracts_bearer_token_cleanly() {
        let mut headers = HeaderMap::new();
        assert_eq!(extract_bearer_token(&headers), None);

        headers.insert("authorization", HeaderValue::from_static("Bearer eyJhbGciOiJIUzI1NiJ9.abc"));
        assert_eq!(extract_bearer_token(&headers), Some("eyJhbGciOiJIUzI1NiJ9.abc"));
    }
}
