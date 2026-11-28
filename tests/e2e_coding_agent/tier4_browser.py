#!/usr/bin/env python3
"""
LOT AI Coding Agent — Tier 4 Live Browser E2E Verification (Playwright Sync API)
Covers:
  - T4-08: Live /browser Startup, Matte Non-Glowing UI & Zero Watermarks Audit
  - T4-09: Live /browser Web Grounding Flow (who is + global ticker + clickable links)
  - T4-10: Live /browser Authenticated Coding Flow (LotCodeModal + LotAgentIDE + DiffViewer)

Usage:
  python tests/e2e_coding_agent/tier4_browser.py --base-url http://localhost:3000 --json [--test T4-08]
"""

import argparse
import json
import re
import sys
import time
from typing import Any, Dict, List, Tuple

from playwright.sync_api import Page, sync_playwright

FORBIDDEN_WATERMARKS = [
    "DeepSeek-R1",
    "NVIDIA NIM",
    "Llama-3.3-70B",
    "Groq",
    "Qwen-2.5-Coder",
    "Cursor Diff",
    "Nemotron",
    "MiniMax",
    "browser-use",
    "Whisper",
    "Durga prasadu padala",
    "meta/llama-3.1",
    "Pollinations",
]

INDIC_SCRIPT_RE = re.compile(r"[\u0900-\u0D7F]")
HINGLISH_RE = re.compile(
    r"\b(bhai|yaar|bilkul|mast|karo|dekho|kya hota|likho|samjhao|achha|theek hai)\b",
    re.IGNORECASE,
)


def assert_no_watermarks(text: str, label: str) -> None:
    lower = (text or "").lower()
    for wm in FORBIDDEN_WATERMARKS:
        if wm.lower() in lower:
            raise AssertionError(f"Forbidden watermark '{wm}' found in {label}")


def assert_english_only(text: str, label: str) -> None:
    if INDIC_SCRIPT_RE.search(text or ""):
        raise AssertionError(f"Non-English Indic script found in {label}")
    m = HINGLISH_RE.search(text or "")
    if m:
        raise AssertionError(f"Hinglish token '{m.group(0)}' found in {label}")


def attach_error_collectors(page: Page) -> Tuple[List[str], List[str], List[str]]:
    page_errors: List[str] = []
    console_errors: List[str] = []
    server_errors: List[str] = []

    page.on("pageerror", lambda exc: page_errors.append(str(exc)))
    page.on(
        "console",
        lambda msg: console_errors.append(msg.text)
        if msg.type == "error" and "favicon" not in msg.text.lower()
        else None,
    )
    page.on(
        "response",
        lambda resp: server_errors.append(f"HTTP {resp.status} on {resp.url}")
        if resp.status >= 500
        else None,
    )
    return page_errors, console_errors, server_errors


def assert_no_runtime_errors(
    page_errors: List[str],
    console_errors: List[str],
    server_errors: List[str],
) -> None:
    if page_errors:
        raise AssertionError(f"Uncaught page errors: {page_errors}")
    if server_errors:
        raise AssertionError(f"HTTP >= 500 server responses: {server_errors}")
    if console_errors:
        raise AssertionError(f"Browser console.error entries: {console_errors}")


def audit_matte_ui_and_no_pulse(page: Page) -> None:
    findings = page.evaluate(
        """() => {
            const issues = [];
            const pulsing = document.querySelectorAll('.animate-pulse, .animate-ping');
            if (pulsing.length > 0) {
                issues.push(`Found ${pulsing.length} element(s) with animate-pulse or animate-ping`);
            }

            const forbiddenClassTokens = [
                'shadow-[0_0_',
                'shadow-emerald-900/30',
                'shadow-rose-900/30',
                'shadow-red-600/30',
                'shadow-2xl',
            ];

            const elements = document.querySelectorAll(
                'div, section, article, aside, header, footer, main, button, textarea, input, a, span, [role="dialog"], [data-slot="streaming-text"]'
            );
            for (const el of elements) {
                const cls = typeof el.className === 'string' ? el.className : '';
                for (const tok of forbiddenClassTokens) {
                    if (cls.includes(tok)) {
                        issues.push(`Forbidden glow/heavy shadow class "${tok}" on <${el.tagName.toLowerCase()}>`);
                        break;
                    }
                }

                const style = window.getComputedStyle(el);
                const shadow = style.boxShadow || '';
                if (!shadow || shadow === 'none') continue;
                // Detect colored neon glow shadows: rgba(r, g, b, a) where channels differ noticeably
                const matches = shadow.matchAll(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/g);
                for (const m of matches) {
                    const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]);
                    const a = m[4] !== undefined ? Number(m[4]) : 1;
                    const maxCh = Math.max(r, g, b);
                    const minCh = Math.min(r, g, b);
                    if (a > 0.05 && (maxCh - minCh) >= 25) {
                        issues.push(`Colored box-shadow glow detected on <${el.tagName.toLowerCase()}>: ${shadow}`);
                        break;
                    }
                }
            }
            return issues;
        }"""
    )
    if findings:
        raise AssertionError("UI Matte/No-Glow audit failed: " + "; ".join(findings))


def run_t4_08(page: Page, base_url: str) -> None:
    page_errors, console_errors, server_errors = attach_error_collectors(page)

    resp = page.goto(base_url, wait_until="domcontentloaded", timeout=30000)
    if resp is None or resp.status >= 400:
        raise AssertionError(f"Failed to load {base_url}: status={resp.status if resp else None}")

    page.wait_for_selector('textarea[placeholder*="Ask LOT"]', timeout=15000)
    audit_matte_ui_and_no_pulse(page)

    body_text = page.locator("body").inner_text()
    assert_no_watermarks(body_text, "home page body")

    # Required: Open ChatInput '+' menu and inspect items
    plus_btn = page.locator('button[title="Options & Tools"]')
    if plus_btn.count() == 0:
        raise AssertionError("Required '+' button (button[title='Options & Tools']) is missing")
    plus_btn.first.wait_for(state="visible", timeout=5000)
    plus_btn.first.click()
    page.wait_for_selector("text=All Web Grounding", timeout=5000)
    menu_text = page.locator("body").inner_text()
    assert_no_watermarks(menu_text, "ChatInput + menu")
    audit_matte_ui_and_no_pulse(page)
    plus_btn.first.click()

    # Required: Open SettingsModal via sidebar and audit it
    settings_btn = page.locator('button[title="Settings"]')
    if settings_btn.count() == 0 or not settings_btn.first.is_visible():
        sidebar_toggle = page.locator('button[aria-label*="sidebar" i], button[title*="Sidebar" i]')
        if sidebar_toggle.count() == 0:
            raise AssertionError("Required Sidebar toggle button is missing to open SettingsModal")
        sidebar_toggle.first.click()
        settings_btn = page.locator('button[title="Settings"]')
    if settings_btn.count() == 0:
        raise AssertionError("Required Settings button (button[title='Settings']) is missing")
    settings_btn.first.wait_for(state="visible", timeout=5000)
    settings_btn.first.click()
    page.wait_for_selector("text=LOT Settings", timeout=5000)
    settings_text = page.locator("body").inner_text()
    assert_no_watermarks(settings_text, "SettingsModal")
    audit_matte_ui_and_no_pulse(page)
    cancel_btn = page.locator('button:has-text("Cancel")')
    if cancel_btn.count() > 0:
        cancel_btn.first.click()

    assert_no_runtime_errors(page_errors, console_errors, server_errors)


def run_t4_09(page: Page, base_url: str) -> None:
    page_errors, console_errors, server_errors = attach_error_collectors(page)

    resp = page.goto(base_url, wait_until="domcontentloaded", timeout=30000)
    if resp is None or resp.status >= 400:
        raise AssertionError(f"Failed to load {base_url}: status={resp.status if resp else None}")

    textarea = page.wait_for_selector('textarea[placeholder*="Ask LOT"]', timeout=15000)
    assert textarea is not None

    prompt = "Who is the CEO of NVIDIA and what is NVIDIA stock price today?"
    textarea.fill(prompt)
    page.locator('button[title="Send prompt"]').click()

    # Wait for assistant message container (.prose-dark inside assistant items-start wrapper) to appear
    assistant_containers = page.locator("div.items-start:has(.prose-dark)")
    deadline = time.time() + 45
    while time.time() < deadline:
        stop_count = page.locator('button[title="Stop generating"]').count()
        if assistant_containers.count() > 0 and stop_count == 0:
            prose_txt = assistant_containers.last.locator(".prose-dark").inner_text().strip()
            if len(prose_txt) >= 20:
                break
        page.wait_for_timeout(500)

    if assistant_containers.count() == 0:
        raise AssertionError("No assistant message container (.prose-dark) rendered after submitting prompt")

    assistant_container = assistant_containers.last
    reply_text = assistant_container.locator(".prose-dark").inner_text().strip()
    container_text = assistant_container.inner_text().strip()

    if len(reply_text) < 20 or reply_text.lower() == prompt.lower():
        raise AssertionError(f"Assistant reply did not produce a valid grounded response: {reply_text!r}")

    lower_reply = reply_text.lower()
    if "nvidia" not in lower_reply or not any(
        kw in lower_reply for kw in ("huang", "ceo", "stock", "nvda", "price")
    ):
        raise AssertionError(
            f"Assistant reply did not reference live NVIDIA/CEO/stock grounding: {reply_text[:240]!r}"
        )

    if "[LOT_SOURCES]" in container_text or "[/LOT_SOURCES]" in container_text:
        raise AssertionError("Raw [LOT_SOURCES] tag leaked into assistant message container")

    assert_no_watermarks(container_text, "grounded chat assistant container")
    assert_english_only(container_text, "grounded chat assistant container")

    # Verify clickable external source links rendered INSIDE the assistant message container / LiveSourceCards
    ext_links = assistant_container.locator('a[href^="https://"][target="_blank"]')
    if ext_links.count() < 1:
        raise AssertionError(
            "Expected at least 1 clickable external https:// target='_blank' link inside assistant reply / LiveSourceCards"
        )

    audit_matte_ui_and_no_pulse(page)
    assert_no_runtime_errors(page_errors, console_errors, server_errors)


def run_t4_10(page: Page, base_url: str) -> None:
    page_errors, console_errors, server_errors = attach_error_collectors(page)
    lot_code_responses: List[Dict[str, Any]] = []

    def handle_lot_code_resp(resp: Any) -> None:
        if "/api/agent/lot-code" in resp.url:
            lot_code_responses.append({"url": resp.url, "status": resp.status})

    page.on("response", handle_lot_code_resp)

    resp = page.goto(base_url, wait_until="domcontentloaded", timeout=30000)
    if resp is None or resp.status >= 400:
        raise AssertionError(f"Failed to load {base_url}: status={resp.status if resp else None}")

    # Authenticate browser context via /api/auth/signup so lot_session_token cookie is set
    unique_email = f"e2e_browser_{int(time.time() * 1000)}@lot.test"
    signup_res = page.request.post(
        f"{base_url}/api/auth/signup",
        data={
            "name": "LOT Browser E2E",
            "email": unique_email,
            "password": "LotE2e!Pass2026#",
        },
    )
    if not signup_res.ok:
        raise AssertionError(f"Browser /api/auth/signup failed: {signup_res.status} {signup_res.text()}")

    me_res = page.request.get(f"{base_url}/api/auth/me")
    me_json = me_res.json()
    if not me_json.get("authenticated"):
        raise AssertionError(f"Expected authenticated=true from /api/auth/me, got {me_json}")

    # Open '+' menu -> LOT CODE Agent
    page.wait_for_selector('button[title="Options & Tools"]', timeout=15000)
    page.locator('button[title="Options & Tools"]').click()
    lot_code_btn = page.locator('button:has-text("LOT CODE Agent")')
    if lot_code_btn.count() == 0:
        raise AssertionError("LOT CODE Agent menu item missing from ChatInput + menu")
    lot_code_btn.first.click()

    page.wait_for_timeout(500)
    modal_textarea = page.locator('textarea[placeholder*="Refactor authentication"]')
    ide_marker = page.locator('button:has-text("Diffs (")')

    if modal_textarea.count() == 0 and ide_marker.count() == 0:
        raise AssertionError(
            "Clicking LOT CODE Agent opened neither LotCodeModal nor LotAgentIDE"
        )

    diff_preview_verified = False

    if modal_textarea.count() > 0:
        page.wait_for_selector("text=LOT CODE", timeout=8000)
        audit_matte_ui_and_no_pulse(page)
        assert_no_watermarks(page.locator("body").inner_text(), "LotCodeModal initial")

        modal_textarea.first.fill(
            "Update src/auth.ts verifyToken to also require token.length >= 8 and return a verified diff."
        )
        page.locator('button:has-text("Run Agent")').click()

        deadline = time.time() + 45
        while time.time() < deadline:
            if page.locator('button:has-text("Executing...")').count() == 0:
                break
            page.wait_for_timeout(500)

        if not lot_code_responses:
            raise AssertionError("Expected /api/agent/lot-code network request when running LotCodeModal")
        bad_resps = [r for r in lot_code_responses if r["status"] >= 400]
        if bad_resps:
            raise AssertionError(f"/api/agent/lot-code returned error status: {bad_resps}")

        modal_text = page.locator("body").inner_text()
        for err_tok in ("[ERROR]", "Execution failed", "HTTP error"):
            if err_tok in modal_text:
                raise AssertionError(f"LotCodeModal execution reported error '{err_tok}': {modal_text[:300]}")

        assert_no_watermarks(modal_text, "LotCodeModal after execution")
        assert_english_only(modal_text, "LotCodeModal after execution")
        audit_matte_ui_and_no_pulse(page)

        # Require DiffViewer / verified diff preview output in modal
        has_diff_controls = (
            page.locator('button:has-text("Accept")').count() > 0
            or page.locator('button:has-text("Applied")').count() > 0
            or page.locator('button:has-text("1-Click Apply")').count() > 0
            or page.locator('button[title="Copy diff patch"]').count() > 0
        )
        if not has_diff_controls or "No patches synthesized yet" in modal_text:
            raise AssertionError("LotCodeModal did not render DiffViewer diff preview after agent execution")
        diff_preview_verified = True

    # Verify LotAgentIDE view/DOM in the browser when coding mode is triggered
    if ide_marker.count() == 0:
        # Close modal if open, then trigger coding mode in chat to mount LotAgentIDE
        close_modal_btn = page.locator('div.fixed button:has(svg.lucide-x)')
        if close_modal_btn.count() > 0:
            close_modal_btn.first.click()
            page.wait_for_timeout(300)

    chat_input = page.locator('textarea[placeholder*="Ask LOT"]')
    if chat_input.count() > 0 and chat_input.first.is_visible():
        chat_input.first.fill("Build a tiny counter app with an increment button and <lotDiff> patch.")
        page.locator('button[title="Send prompt"]').click()
        deadline = time.time() + 45
        while time.time() < deadline:
            if page.locator('button[title="Stop generating"]').count() == 0:
                break
            page.wait_for_timeout(500)

    # Verify LotAgentIDE DOM is present and matte/watermark-free
    if page.locator('button:has-text("Diffs (")').count() == 0:
        raise AssertionError("LotAgentIDE view/DOM did not render when coding mode was triggered")
    if page.locator('button:has-text("Code (")').count() == 0 or page.locator('button:has-text("Auto-Heal")').count() == 0:
        raise AssertionError("LotAgentIDE toolbar controls (Code / Auto-Heal) missing")

    ide_diffs_btn = page.locator('button:has-text("Diffs (")').first
    ide_diffs_btn.click()
    page.wait_for_timeout(300)
    body_after_ide = page.locator("body").inner_text()
    assert_no_watermarks(body_after_ide, "LotAgentIDE")
    audit_matte_ui_and_no_pulse(page)

    if not diff_preview_verified:
        has_ide_or_diffviewer = (
            page.locator('button:has-text("Accept")').count() > 0
            or page.locator('button:has-text("Accept All")').count() > 0
            or page.locator('button[title="Copy diff patch"]').count() > 0
            or "Surgical Diffs" in body_after_ide
        )
        if not has_ide_or_diffviewer:
            raise AssertionError("Expected DiffViewer or LotAgentIDE diff preview output")

    # Ensure /api/agent/lot-code is verified in authenticated browser context if not already triggered via LotCodeModal
    if not lot_code_responses:
        fetch_status = page.evaluate(
            """async () => {
                const res = await fetch('/api/agent/lot-code', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        prompt: 'Inspect src/index.ts and report version.',
                        mode: 'plan',
                        workspaceFiles: { 'src/index.ts': 'export const version = "1.0.0";\\n' }
                    })
                });
                const text = await res.text();
                return { status: res.status, text: text.slice(0, 1200) };
            }"""
        )
        if fetch_status["status"] >= 400:
            raise AssertionError(f"/api/agent/lot-code failed in browser: {fetch_status}")
        if '"type":"error"' in fetch_status["text"]:
            raise AssertionError(f"/api/agent/lot-code emitted SSE error: {fetch_status['text']}")

    bad_resps = [r for r in lot_code_responses if r["status"] >= 400]
    if bad_resps:
        raise AssertionError(f"/api/agent/lot-code returned HTTP >= 400: {bad_resps}")

    assert_no_runtime_errors(page_errors, console_errors, server_errors)


TESTS = {
    "T4-08": run_t4_08,
    "T4-09": run_t4_09,
    "T4-10": run_t4_10,
}


def main() -> int:
    parser = argparse.ArgumentParser(description="LOT AI Tier 4 Playwright Browser Suite")
    parser.add_argument("--base-url", default="http://localhost:3000")
    parser.add_argument("--test", choices=["T4-08", "T4-09", "T4-10", "all"], default="all")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    selected = list(TESTS.keys()) if args.test == "all" else [args.test]
    results: List[Dict[str, Any]] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            for test_id in selected:
                start = time.time()
                context = browser.new_context(viewport={"width": 1440, "height": 900})
                page = context.new_page()
                status = "PASSED"
                err_msg = None
                try:
                    TESTS[test_id](page, args.base_url.rstrip("/"))
                except Exception as exc:
                    status = "FAILED"
                    err_msg = str(exc)
                finally:
                    context.close()

                results.append(
                    {
                        "id": test_id,
                        "status": status,
                        "durationMs": int((time.time() - start) * 1000),
                        "error": err_msg,
                    }
                )
        finally:
            browser.close()

    if args.json:
        print(json.dumps({"results": results}, indent=2))
    else:
        for r in results:
            print(f"[{r['status']}] {r['id']} ({r['durationMs']}ms) {r['error'] or ''}")

    return 0 if all(r["status"] == "PASSED" for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
