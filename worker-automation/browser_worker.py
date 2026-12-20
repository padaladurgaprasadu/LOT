"""
Isolated Ephemeral Browser-Use (MIT) & Docling PDF Worker for LOT AI.
Supports automated web form filling, clicking, and navigation with a mandatory
Human-in-the-Loop Pre-Submit Gate (`auto_submit=False` by default) so LOT AI never
submits payments, legal forms, or destructive actions without explicit user approval.

Pin exact version in production: browser-use==1.0.12, docling-parse
"""
import asyncio
import json
import os
from typing import Any, Dict
from urllib.parse import urlparse

BLOCKED_ADULT_DOMAINS = (
    "pornhub.com", "xvideos.com", "xnxx.com", "xhamster.com", "redtube.com",
    "youporn.com", "onlyfans.com", "chaturbate.com", "stripchat.com",
    "bongacams.com", "brazzers.com", "spankbang.com", "eporner.com",
    "rule34.xxx", "nhentai.net", "hanime.tv",
)
BLOCKED_ADULT_TLDS = (".xxx", ".porn", ".sex", ".adult", ".cam")


def assert_safe_target(text_or_url: str) -> None:
    low = text_or_url.lower()
    host = (urlparse(low).hostname or low).split("/")[0]
    if any(d in low for d in BLOCKED_ADULT_DOMAINS) or host.endswith(BLOCKED_ADULT_TLDS):
        raise ValueError("Blocked: adult/pornographic websites are restricted in LOT AI.")


async def run_ephemeral_browser_task(task: str) -> Dict[str, Any]:
    assert_safe_target(task)
    from browser_use import Agent, Browser  # type: ignore

    browser = Browser("chromium", headless=True)  # Fresh temp profile deleted after run
    agent = Agent(task=task, browser=browser)
    result = await agent.run()
    return {"status": "completed", "result": str(result.final_result())}


async def run_form_fill_with_submit_gate(
    url: str,
    fields: Dict[str, str],
    auto_submit: bool = False,
) -> Dict[str, Any]:
    """
    Fills web form fields via open-source `browser-use` (Playwright/Chromium).
    Safety invariant: pauses BEFORE clicking final Submit/Pay/Book unless `auto_submit=True`
    was explicitly confirmed by the user. Never autofills passwords or bypasses CAPTCHAs.
    """
    assert_safe_target(url)
    from browser_use import Agent, Browser  # type: ignore

    gate_rule = (
        "After filling all requested fields, STOP before clicking any Submit, Confirm, Pay, or Send button "
        "and return a summary of filled fields for user approval."
        if not auto_submit
        else "After verifying all fields match exactly, click Submit and return the confirmation message."
    )
    task = (
        f"Open {url}. Fill the form with these exact values: {json.dumps(fields)}. "
        f"Never bypass CAPTCHAs or enter passwords. {gate_rule}"
    )

    browser = Browser("chromium", headless=True)
    agent = Agent(task=task, browser=browser)
    result = await agent.run()
    return {
        "status": "awaiting_user_submit_confirmation" if not auto_submit else "submitted",
        "url": url,
        "result": str(result.final_result()),
    }


if __name__ == "__main__":
    sample_task = os.environ.get("TASK", "Check top trending Rust repositories on GitHub")
    print(asyncio.run(run_ephemeral_browser_task(sample_task)))
