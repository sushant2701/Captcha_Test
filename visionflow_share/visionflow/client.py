import base64
import requests


class VLMInferenceClient:
    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 8765,
        api_key: str = "vlm-local-secret-key",
        timeout: float = 45.0,
    ):
        self.server_url = f"http://{host}:{port}"
        self.timeout = timeout
        self.session = requests.Session()
        self.session.headers.update({"Content-Type": "application/json", "X-API-Key": api_key})

    def health(self) -> dict:
        r = self.session.get(f"{self.server_url}/health", timeout=4.0)
        r.raise_for_status()
        return r.json()

    def solve_text(self, image_b64: str) -> str:
        r = self.session.post(f"{self.server_url}/infer/text", json={"image_b64": image_b64}, timeout=self.timeout)
        r.raise_for_status()
        return r.json()["answer"]

    def solve_math(self, image_b64: str) -> str:
        r = self.session.post(f"{self.server_url}/infer/math", json={"image_b64": image_b64}, timeout=self.timeout)
        r.raise_for_status()
        return r.json()["answer"]

    def solve_grid(self, image_b64: str, instruction: str, count: int = 16) -> list[int]:
        payload = {"image_b64": image_b64, "instruction": instruction, "count": count}
        r = self.session.post(f"{self.server_url}/infer/grid", json=payload, timeout=self.timeout)
        r.raise_for_status()
        return r.json()["indices"]

    def solve_slider(self, img0_b64: str, img1_b64: str) -> float:
        payload = {"img0_b64": img0_b64, "img1_b64": img1_b64}
        r = self.session.post(f"{self.server_url}/infer/slider", json=payload, timeout=self.timeout)
        r.raise_for_status()
        return float(r.json()["ratio"])

    def solve_rotate(self, frames_b64: list[str]) -> int:
        r = self.session.post(f"{self.server_url}/infer/rotate", json={"frames_b64": frames_b64}, timeout=self.timeout)
        r.raise_for_status()
        return int(r.json()["clicks"])

    @staticmethod
    def file_to_b64(path: str) -> str:
        with open(path, "rb") as f:
            return base64.b64encode(f.read()).decode("utf-8")