import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
from visionflow import VisionBrowserMiddleware

SKIP_DIRS = {"visionflow", ".venv", "venv", "node_modules", "__pycache__", ".git", "dist", "build"}


def find_target_html(search_dir: Path) -> Path:
    html_files = [
        f for f in search_dir.rglob("*.html")
        if not any(part in SKIP_DIRS for part in f.parts)
    ]
    if not html_files:
        raise FileNotFoundError(f"No .html files found in {search_dir}")

    for f in html_files:
        if f.name.lower() == "index.html":
            return f

    return html_files[0]


def run_with_visionflow(target: str | None = None, timeout_ms: int | None = None):
    if target is None:
        path = find_target_html(Path.cwd())
        is_live_site = False
    elif target.startswith(("http://", "https://")):
        url = target
        is_live_site = True
    else:
        candidate = Path(target)
        path = candidate.resolve() if candidate.exists() else find_target_html(Path.cwd())
        is_live_site = False

    with VisionBrowserMiddleware() as env:
        if not is_live_site:
            base_url = env.serve_directory(str(path.parent))
            url = f"{base_url}/{path.name}"

        with tempfile.TemporaryDirectory() as user_data_dir, sync_playwright() as p:
            context = p.chromium.launch_persistent_context(
                user_data_dir,
                headless=False,
                ignore_default_args=["--disable-extensions"],
                args=env.playwright_launch_args(),
            )
            try:
                page = context.pages[0] if context.pages else context.new_page()
                page.goto(url)

                if is_live_site:
                    page.wait_for_timeout(timeout_ms if timeout_ms is not None else 300000)
                else:
                    try:
                        env.wait_for_completion(page, timeout_ms=timeout_ms)
                    except Exception as exc:
                        print(f"VisionFlow wait_for_completion timed out or stopped: {exc}")
            finally:
                context.close()


if __name__ == "__main__":
    run_with_visionflow()