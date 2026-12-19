"""
LOT AI — Self-Hosted `mem0ai/mem0` Persistent Memory Service.

Key production safeguards built in:
1. Telemetry disabled (`MEM0_TELEMETRY=false`) to avoid outbound PostHog calls / blocking I/O.
2. Strictly uses server-mode Qdrant (`QDRANT_HOST:QDRANT_PORT`) — never embedded Qdrant —
   to prevent HNSW index corruption under concurrent async writes.
3. Routes LLM fact-extraction through LOT AI's own Rust `/v1` loopback (`lot-1-flash`)
   and uses local HuggingFace embeddings (`BAAI/bge-small-en-v1.5`) so zero OpenAI keys are required.
4. Enforces mandatory `user_id` tenant isolation and provides a TTL decay prune endpoint.
"""

import asyncio
import os
import time
from typing import Any, Dict, List, Optional

os.environ["MEM0_TELEMETRY"] = "false"

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="LOT AI Mem0 Memory Service", version="2.1.0")

_memory_instance: Any = None
_write_locks: Dict[str, asyncio.Lock] = {}


def _get_lock(user_id: str) -> asyncio.Lock:
    if user_id not in _write_locks:
        _write_locks[user_id] = asyncio.Lock()
    return _write_locks[user_id]


def get_mem0():
    global _memory_instance
    if _memory_instance is not None:
        return _memory_instance

    try:
        from mem0 import Memory  # type: ignore
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail="mem0ai is not installed. Run pip install -r memory-mem0/requirements.txt",
        ) from exc

    rust_base_url = os.environ.get("RUST_CORE_INTERNAL_URL", "http://rust-core:8080/v1")
    internal_token = os.environ.get("INTERNAL_SERVICE_TOKEN", "lot-internal-dev-token")
    qdrant_host = os.environ.get("QDRANT_HOST", "qdrant")
    qdrant_port = int(os.environ.get("QDRANT_PORT", "6333"))

    config = {
        "vector_store": {
            "provider": "qdrant",
            "config": {
                "host": qdrant_host,
                "port": qdrant_port,
                "collection_name": "lot_mem0",
                "embedding_model_dims": 384,
            },
        },
        "llm": {
            "provider": "openai",
            "config": {
                "model": "lot-1-flash",
                "api_key": internal_token,
                "openai_base_url": rust_base_url,
                "temperature": 0.1,
            },
        },
        "embedder": {
            "provider": "huggingface",
            "config": {
                "model": "BAAI/bge-small-en-v1.5",
            },
        },
    }
    _memory_instance = Memory.from_config(config)
    return _memory_instance


class SearchRequest(BaseModel):
    user_id: str = Field(..., min_length=1)
    query: str = Field(..., min_length=1)
    limit: int = Field(default=5, ge=1, le=20)


class MessageItem(BaseModel):
    role: str
    content: str


class AddMemoryRequest(BaseModel):
    user_id: str = Field(..., min_length=1)
    agent_id: str = Field(default="lot-chat")
    messages: List[MessageItem]


class PruneRequest(BaseModel):
    user_id: str = Field(..., min_length=1)
    max_age_days: int = Field(default=60, ge=1, le=3650)


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "service": "lot-ai-mem0-service",
        "telemetry_disabled": os.environ.get("MEM0_TELEMETRY") == "false",
        "qdrant_mode": "server",
    }


@app.post("/v1/memories/search")
async def search_memories(req: SearchRequest):
    mem = get_mem0()
    raw = await asyncio.to_thread(mem.search, query=req.query, user_id=req.user_id, limit=req.limit)
    results = raw.get("results", raw) if isinstance(raw, dict) else (raw or [])
    items = []
    for r in results:
        if isinstance(r, dict) and r.get("memory"):
            items.append({
                "id": r.get("id"),
                "memory": r["memory"],
                "score": r.get("score"),
            })
    return {"user_id": req.user_id, "memories": items}


@app.post("/v1/memories/add")
async def add_memories(req: AddMemoryRequest):
    mem = get_mem0()
    payload = [{"role": m.role, "content": m.content} for m in req.messages]
    metadata = {"agent_id": req.agent_id, "stored_at_unix": int(time.time())}
    async with _get_lock(req.user_id):
        res = await asyncio.to_thread(
            mem.add,
            payload,
            user_id=req.user_id,
            metadata=metadata,
        )
    return {"status": "stored", "user_id": req.user_id, "result": res}


@app.post("/v1/memories/prune")
async def prune_stale_memories(req: PruneRequest):
    """TTL-based cleanup addressing Mem0's lack of native memory expiration."""
    mem = get_mem0()
    cutoff = int(time.time()) - (req.max_age_days * 86400)
    raw = await asyncio.to_thread(mem.get_all, user_id=req.user_id)
    records = raw.get("results", raw) if isinstance(raw, dict) else (raw or [])
    deleted = 0
    async with _get_lock(req.user_id):
        for r in records:
            if not isinstance(r, dict):
                continue
            meta = r.get("metadata") or {}
            stored_at = meta.get("stored_at_unix")
            mem_id = r.get("id")
            if mem_id and isinstance(stored_at, int) and stored_at < cutoff:
                await asyncio.to_thread(mem.delete, memory_id=mem_id)
                deleted += 1
    return {"status": "pruned", "user_id": req.user_id, "deleted_count": deleted}
