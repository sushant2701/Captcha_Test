from playwright.sync_api import sync_playwright

CHALLENGE_TYPES = ["checkbox", "text", "math", "grid", "slider", "rotate", "hold", "audio", "pow", "invisible"]


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=False)
        context = browser.new_context()
        try:
            page = context.new_page()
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
            browser.close()


if __name__ == "__main__":
    main()
