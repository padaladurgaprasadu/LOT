"""
Self-hosted `unclecode/crawl4ai` (Apache-2.0) Clean Web-to-Markdown Extraction Service for LOT AI.
Strips HTML/DOM noise into compact Markdown for token-efficient RAG & live verified research,
with built-in SSRF validation blocking private/loopback networks.
"""

import ipaddress
import socket
from urllib.parse import urlparse
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="LOT AI Crawl4AI Markdown Worker", version="2.0.0")


class ScrapeRequest(BaseModel):
    url: str
    max_chars: int = 4000


BLOCKED_ADULT_DOMAINS = (
    "pornhub.com", "xvideos.com", "xnxx.com", "xhamster.com", "redtube.com",
    "youporn.com", "onlyfans.com", "chaturbate.com", "stripchat.com",
    "bongacams.com", "brazzers.com", "spankbang.com", "eporner.com",
    "rule34.xxx", "nhentai.net", "hanime.tv",
)
BLOCKED_ADULT_TLDS = (".xxx", ".porn", ".sex", ".adult", ".cam")


def validate_public_url(raw_url: str) -> str:
    parsed = urlparse(raw_url)
    host_l = (parsed.hostname or "").lower()
    if any(d in host_l for d in BLOCKED_ADULT_DOMAINS) or host_l.endswith(BLOCKED_ADULT_TLDS):
        raise HTTPException(status_code=403, detail="Blocked: adult/pornographic websites are restricted in LOT AI")
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(status_code=400, detail="Only http/https URLs are permitted")
    try:
        infos = socket.getaddrinfo(parsed.hostname, None)
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                raise HTTPException(status_code=403, detail="SSRF blocked: non-public target address")
    except HTTPException:
        raise
    except socket.gaierror as exc:
        raise HTTPException(status_code=400, detail=f"DNS resolution failed: {exc}") from exc
    return raw_url


@app.get("/health")
async def health():
    return {"status": "ok", "service": "lot-ai-crawl4ai-worker"}


@app.post("/scrape")
async def scrape_markdown(req: ScrapeRequest):
    safe_url = validate_public_url(req.url)
    try:
        from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig  # type: ignore
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail="crawl4ai package not installed. Run pip install -r worker-automation/requirements.txt",
        ) from exc

    browser_cfg = BrowserConfig(headless=True, verbose=False)
    run_cfg = CrawlerRunConfig(word_count_threshold=10, remove_overlay_elements=True)
    async with AsyncWebCrawler(config=browser_cfg) as crawler:
        result = await crawler.arun(url=safe_url, config=run_cfg)
        if not result.success:
            raise HTTPException(status_code=502, detail=f"Crawl failed: {result.error_message}")
        md_obj = result.markdown
        raw_md = getattr(md_obj, "fit_markdown", None) or getattr(md_obj, "raw_markdown", None) or str(md_obj or "")
        return {
            "url": safe_url,
            "markdown": raw_md[: req.max_chars],
            "truncated": len(raw_md) > req.max_chars,
        }
