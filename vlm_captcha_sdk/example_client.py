from playwright.sync_api import sync_playwright
from visionflow import VisionBrowserMiddleware

with VisionBrowserMiddleware(
    host="127.0.0.1",
    port=8765,
    api_key="team-secret-key",
) as solver:
    with sync_playwright() as p:
        context = p.chromium.launch_persistent_context(
            user_data_dir="./browser_profile",
            headless=False,
            ignore_default_args=["--disable-extensions"],
            args=solver.playwright_launch_args(),
        )
        page = context.new_page()
        page.goto("http://127.0.0.1:8080")
        page.wait_for_timeout(5000)
        context.close()