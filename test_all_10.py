import os
import tempfile
from playwright.sync_api import sync_playwright
from visionflow import VisionBrowserMiddleware

CHALLENGE_TYPES = ["checkbox", "text", "math", "grid", "slider", "rotate", "hold", "audio", "pow", "invisible"]


def main() -> None:
    host = os.getenv("VLM_HOST", "127.0.0.1")
    port = int(os.getenv("VLM_PORT", "8765"))
    api_key = os.getenv("VLM_API_KEY", "team-secret-key")

    with VisionBrowserMiddleware(
        host=host,
        port=port,
        api_key=api_key,
        auto_submit=True,
    ) as browser_env:
        with tempfile.TemporaryDirectory() as user_data_dir:
            with sync_playwright() as p:
                context = p.chromium.launch_persistent_context(
                    user_data_dir,
                    headless=False,
                    ignore_default_args=["--disable-extensions"],
                    args=browser_env.playwright_launch_args(),
                )
                try:
                    page = context.pages[0] if context.pages else context.new_page()
                    for ctype in CHALLENGE_TYPES:
                        page.goto("about:blank")
                        page.goto(f"http://localhost:8000/all_10_suite.html?type={ctype}", wait_until="domcontentloaded")
                        try:
                            page.wait_for_function(
                                "expected => { const el = document.getElementById('status'); return el && el.classList.contains('ok') && el.textContent.includes(expected); }",
                                arg=f"PASSED: {ctype}",
                                timeout=25000,
                            )
                            outcome = page.locator("#status").inner_text()
                        except Exception as exc:
                            outcome = f"FAILED ({exc})"
                        print(f"[{ctype.upper():9s}] -> {outcome}")
                finally:
                    context.close()


if __name__ == "__main__":
    main()
