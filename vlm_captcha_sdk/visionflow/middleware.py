import functools
import http.server
import json
import os
import shutil
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path


class VisionBrowserMiddleware:
    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 8765,
        api_key: str = "vlm-local-secret-key",
        auto_submit: bool = True,
        auto_start: bool = True,
        model: str = "gemma4:12b",
    ):
        self.host = host
        self.api_key = api_key
        self.auto_submit = auto_submit
        self.model = model
        self._server_proc = None
        self._http_servers: list[tuple[socketserver.TCPServer, threading.Thread]] = []
        if auto_start and host in ("127.0.0.1", "localhost"):
            self._ensure_ollama_model()
        self.port = self._ensure_server(host, port, auto_start)
        self.server_url = f"http://{host}:{self.port}"
        self._temp_dir = Path(tempfile.mkdtemp(prefix="vlm_ext_"))
        self.extension_path = self._build_configured_extension()

    def _ensure_ollama_model(self):
        try:
            with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=2) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                models = [m.get("name", "") for m in data.get("models", [])]
                if any(self.model in m for m in models):
                    return
        except Exception:
            try:
                subprocess.Popen(
                    ["ollama", "serve"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                time.sleep(2.0)
            except Exception:
                return
        try:
            subprocess.run(["ollama", "pull", self.model], check=False)
        except Exception:
            pass

    def _is_port_open(self, host: str, port: int) -> bool:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.3)
            return s.connect_ex((host, port)) == 0

    def _find_free_port(self) -> int:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            return s.getsockname()[1]

    def _ensure_server(self, host: str, port: int, auto_start: bool) -> int:
        if not auto_start or host not in ("127.0.0.1", "localhost"):
            return port
        if self._is_port_open(host, port):
            return port
        target_port = port
        env = os.environ.copy()
        env["VLMS_API_KEY"] = self.api_key
        self._server_proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "visionflow.server:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(target_port),
            ],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        deadline = time.time() + 10.0
        while time.time() < deadline:
            if self._is_port_open("127.0.0.1", target_port):
                return target_port
            if self._server_proc.poll() is not None:
                target_port = self._find_free_port()
                self._server_proc = subprocess.Popen(
                    [
                        sys.executable,
                        "-m",
                        "uvicorn",
                        "visionflow.server:app",
                        "--host",
                        "127.0.0.1",
                        "--port",
                        str(target_port),
                    ],
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            time.sleep(0.2)
        return target_port

    def _build_configured_extension(self) -> Path:
        src_dir = Path(__file__).resolve().parent / "extension"
        dst_dir = self._temp_dir / "ext"
        shutil.copytree(src_dir, dst_dir)

        cfg = {
            "serverUrl": self.server_url,
            "apiKey": self.api_key,
            "autoSubmit": self.auto_submit,
        }
        (dst_dir / "runtime_config.json").write_text(json.dumps(cfg), encoding="utf-8")
        return dst_dir

    def playwright_launch_args(self) -> list[str]:
        ext = str(self.extension_path)
        return [
            f"--disable-extensions-except={ext}",
            f"--load-extension={ext}",
        ]

    def selenium_chrome_options(self):
        from selenium.webdriver.chrome.options import Options

        opts = Options()
        opts.add_argument(f"--disable-extensions-except={self.extension_path}")
        opts.add_argument(f"--load-extension={self.extension_path}")
        return opts

    def serve_directory(self, directory: str) -> str:
        target_dir = str(Path(directory).resolve())
        handler = functools.partial(
            http.server.SimpleHTTPRequestHandler,
            directory=target_dir,
        )
        server = socketserver.TCPServer(("127.0.0.1", 0), handler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self._http_servers.append((server, thread))
        return f"http://127.0.0.1:{port}"

    def wait_for_completion(self, page, timeout_ms: int = 90000):
        page.wait_for_function(
            """() => {
                const container = document.querySelector('#captcha-container');
                const containerActive = container && container.offsetParent !== null;
                const visibleForm = Array.from(document.querySelectorAll('form')).some(
                    f => f.offsetParent !== null && f.dataset.completed !== 'true'
                );
                if (containerActive || visibleForm) return false;
                const text = document.body ? (document.body.innerText || '') : '';
                return /all\\s+\\d+\\s+(challenges|steps)\\s+(completed|passed)|verification\\s+complete|10\\s+of\\s+10\\s+(completed|passed)/i.test(text);
            }""",
            timeout=timeout_ms,
        )

    def cleanup(self):
        for server, thread in self._http_servers:
            try:
                server.shutdown()
                server.server_close()
                thread.join(timeout=2)
            except Exception:
                pass
        self._http_servers.clear()
        if self._server_proc is not None:
            try:
                self._server_proc.terminate()
                self._server_proc.wait(timeout=3)
            except Exception:
                pass
            self._server_proc = None
        shutil.rmtree(self._temp_dir, ignore_errors=True)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.cleanup()