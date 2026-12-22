"""
Self-hosted `unclecode/crawl4ai` (Apache-2.0) + `microsoft/markitdown` (MIT)
Clean Web-to-Markdown & Document-to-Markdown Extraction Service for LOT AI.
Strips HTML/DOM noise and converts uploaded office/PDF files into compact Markdown
for token-efficient RAG, with built-in SSRF validation and strict stream-only parsing.
"""

import io
import ipaddress
import os
import socket
from urllib.parse import urlparse
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from pydantic import BaseModel

app = FastAPI(title="LOT AI Crawl4AI & MarkItDown Worker", version="2.1.0")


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

ALLOWED_DOC_EXTENSIONS = {
    ".pdf", ".docx", ".xlsx", ".pptx", ".csv", ".txt", ".md", ".html", ".htm", ".json", ".xml", ".rtf", ".epub"
}
MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MiB cap per uploaded file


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
    return {"status": "ok", "service": "lot-ai-crawl4ai-markitdown-worker"}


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


@app.post("/convert-document")
async def convert_document_to_markdown(
    file: UploadFile = File(...),
    max_chars: int = Query(default=24000, ge=500, le=200000),
):
    """
    Converts uploaded PDF/Office/text files to clean Markdown via `microsoft/markitdown`.
    Uses stream-only `convert_stream()` with `enable_plugins=False` so untrusted filenames
    or URIs can never trigger local file reads or SSRF.
    """
    safe_name = os.path.basename(file.filename or "upload.txt")
    _, ext = os.path.splitext(safe_name.lower())
    if ext not in ALLOWED_DOC_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file extension '{ext}'. Allowed: {sorted(ALLOWED_DOC_EXTENSIONS)}",
        )

    raw_bytes = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded file exceeds 15 MiB limit")
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    try:
        from markitdown import MarkItDown  # type: ignore
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail="markitdown package not installed. Run pip install -r worker-automation/requirements.txt",
        ) from exc

    try:
        md = MarkItDown(enable_plugins=False)
        result = md.convert_stream(io.BytesIO(raw_bytes), file_extension=ext)
        text = (getattr(result, "markdown", None) or getattr(result, "text_content", None) or "").strip()
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Document conversion failed: {exc}") from exc

    return {
        "filename": safe_name,
        "extension": ext,
        "markdown": text[:max_chars],
        "total_chars": len(text),
        "truncated": len(text) > max_chars,
    }


class BrowserTaskRequest(BaseModel):
    task: str


class FormFillRequest(BaseModel):
    url: str
    fields: dict[str, str]
    auto_submit: bool = False


@app.post("/browser/run")
async def browser_run(req: BrowserTaskRequest):
    """Autonomous headless Chromium agent (browser-use) for opening websites and extracting data."""
    import re
    for found_url in re.findall(r"https?://[^\s]+", req.task):
        validate_public_url(found_url.rstrip(".,);"))
    try:
        from browser_worker import run_ephemeral_browser_task  # type: ignore
        return await run_ephemeral_browser_task(req.task)
    except ValueError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail="browser-use package not installed. Run pip install -r worker-automation/requirements.txt",
        ) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Browser agent error: {exc}") from exc


@app.post("/browser/fill-form")
async def browser_fill_form(req: FormFillRequest):
    """Autonomous form filler with mandatory Human-in-the-Loop Pre-Submit Gate (auto_submit=False default)."""
    safe_url = validate_public_url(req.url)
    try:
        from browser_worker import run_form_fill_with_submit_gate  # type: ignore
        return await run_form_fill_with_submit_gate(
            url=safe_url,
            fields=req.fields,
            auto_submit=req.auto_submit,
        )
    except ValueError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail="browser-use package not installed. Run pip install -r worker-automation/requirements.txt",
        ) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Browser form-fill error: {exc}") from exc
