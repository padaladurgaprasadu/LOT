"""
Isolated Ephemeral Browser-Use & Docling PDF Worker for LOT AI.
Pin exact version in production: browser-use==1.0.12, docling-pdf
"""
import asyncio
import os
from typing import Any, Dict

async def run_ephemeral_browser_task(task: str) -> Dict[str, Any]:
    # Imports lazily so worker can run in environments where browser-use is installed
    from browser_use import Agent, Browser  # type: ignore
    browser = Browser("chromium", headless=True)  # Fresh temp profile deleted after run
    agent = Agent(task=task, browser=browser)
    result = await agent.run()
    return {"status": "completed", "result": str(result.final_result())}

if __name__ == "__main__":
    sample_task = os.environ.get("TASK", "Check top trending Rust repositories on GitHub")
    print(asyncio.run(run_ephemeral_browser_task(sample_task)))
