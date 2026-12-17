import asyncio
import base64
import json
import math
import operator
import os
import re
import cv2
import numpy as np
import requests
import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

OLLAMA_HOST = os.getenv("OLLAMA_HOST", "127.0.0.1")
OLLAMA_PORT = int(os.getenv("OLLAMA_PORT", "11434"))
OLLAMA_URL = f"http://{OLLAMA_HOST}:{OLLAMA_PORT}/api/chat"
OLLAMA_TAGS_URL = f"http://{OLLAMA_HOST}:{OLLAMA_PORT}/api/tags"
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "gemma4:12b")

BRIDGE_HOST = os.getenv("BRIDGE_HOST", "0.0.0.0")
BRIDGE_PORT = int(os.getenv("BRIDGE_PORT", "8765"))
API_SECRET = os.getenv("VLM_API_KEY", "vlm-local-secret-key")

SESSION = requests.Session()
app = FastAPI(title="VLM UiElement Inference Server", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


def verify_key(x_api_key: str = Header(default="")):
    if API_SECRET and x_api_key != API_SECRET:
        raise HTTPException(status_code=401, detail="Invalid or missing X-API-Key")


class SingleImageReq(BaseModel):
    image_b64: str


class GridReq(BaseModel):
    image_b64: str
    instruction: str
    count: int = 16


class SliderReq(BaseModel):
    img0_b64: str
    img1_b64: str


class RotateReq(BaseModel):
    frames_b64: list[str]


def decode_data_url(b64_str: str) -> np.ndarray:
    clean = b64_str.split(",", 1)[-1].strip()
    if not clean:
        raise ValueError("Empty image payload")
    arr = np.frombuffer(base64.b64decode(clean), np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Invalid image payload")
    return img


def encode_png(img: np.ndarray) -> str:
    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise ValueError("PNG encoding failed")
    return base64.b64encode(buf.tobytes()).decode("utf-8")


def extract_json(raw_text: str) -> dict:
    cleaned = re.sub(r"```(?:json)?|```", "", raw_text).strip()
    matches = re.findall(r"\{[^{}]*\}", cleaned, re.DOTALL)
    if not matches:
        raise ValueError(f"No JSON found: {raw_text[-160:]!r}")
    for candidate in reversed(matches):
        try:
            return json.loads(candidate)
        except json.JSONDecodeError:
            fixed = re.sub(r",\s*([\]}])", r"\1", candidate)
            try:
                return json.loads(fixed)
            except json.JSONDecodeError:
                continue
    raise ValueError(f"Malformed JSON: {matches[-1]!r}")


def ask_ollama_sync(image_b64: str, prompt: str, max_tokens: int = 256) -> dict:
    clean = image_b64.split(",", 1)[-1].strip()
    payload = {
        "model": OLLAMA_MODEL,
        "stream": False,
        "think": False,
        "format": "json",
        "keep_alive": -1,
        "options": {"temperature": 0, "num_predict": max_tokens},
        "messages": [{"role": "user", "content": prompt, "images": [clean]}],
    }
    resp = SESSION.post(OLLAMA_URL, json=payload, timeout=(3.0, 45.0))
    resp.raise_for_status()
    msg = resp.json().get("message", {})
    raw = (msg.get("content") or msg.get("thinking") or "").strip()
    if not raw:
        raise ValueError("Empty response from Ollama")
    return extract_json(raw)


def eval_simple_math(text: str) -> str:
    m = re.search(r"(\d+)\s*([+\-*/x×÷])\s*(\d+)", text)
    if not m:
        return re.sub(r"\s+", "", text)
    a, op, b = int(m.group(1)), m.group(2), int(m.group(3))
    ops = {
        "+": operator.add,
        "-": operator.sub,
        "*": operator.mul,
        "x": operator.mul,
        "×": operator.mul,
        "/": operator.floordiv,
        "÷": operator.floordiv,
    }
    if op in ops and not (op in ("/", "÷") and b == 0):
        return str(ops[op](a, b))
    return re.sub(r"\s+", "", text)


def compute_grid_sync(req: GridReq) -> dict:
    img = decode_data_url(req.image_b64)
    cols = 3 if req.count == 9 else 4
    rows = 3 if req.count == 9 else 4
    unified = cv2.resize(img, (480, 480), interpolation=cv2.INTER_LINEAR)
    cell_w = 480.0 / cols
    cell_h = 480.0 / rows

    annotated = unified.copy()
    for idx in range(cols * rows):
        r, c = divmod(idx, cols)
        x1 = int(round(c * cell_w))
        y1 = int(round(r * cell_h))
        x2 = int(round((c + 1) * cell_w))
        y2 = int(round((r + 1) * cell_h))
        cv2.rectangle(annotated, (x1, y1), (x2 - 1, y2 - 1), (0, 255, 255), 1)
        badge_w = 26 if idx >= 10 else 18
        overlay = annotated.copy()
        cv2.rectangle(overlay, (x1 + 2, y1 + 2), (x1 + 2 + badge_w, y1 + 19), (15, 23, 42), -1)
        cv2.addWeighted(overlay, 0.72, annotated, 0.28, 0, annotated)
        cv2.putText(annotated, str(idx), (x1 + 5, y1 + 15), cv2.FONT_HERSHEY_SIMPLEX, 0.46, (0, 255, 255), 1, cv2.LINE_AA)

    prompt = (
        f"Task: '{req.instruction}'. "
        f"This image is a unified {cols}x{rows} scene divided by yellow grid lines into {cols * rows} squares numbered 0 to {cols * rows - 1} in the top-left corner of each square. "
        "First identify the full target object(s) in the scene, then trace EVERY grid square that the object touches or crosses into—including poles, support pillars, roofs, wheels, or edges that partially enter an adjacent square. "
        'Return strictly valid JSON: {"indices": [0, 1]}'
    )
    pred = ask_ollama_sync(encode_png(annotated), prompt, max_tokens=256)
    indices = [int(i) for i in pred.get("indices", []) if str(i).isdigit() and 0 <= int(i) < cols * rows]
    return {"indices": sorted(set(indices)), "engine": f"Ollama:{OLLAMA_MODEL}"}


def compute_slider_sync(req: SliderReq) -> dict:
    img0 = decode_data_url(req.img0_b64)
    img1 = decode_data_url(req.img1_b64)
    h, w, _ = img0.shape
    diff = cv2.cvtColor(cv2.absdiff(img0, img1), cv2.COLOR_BGR2GRAY)
    _, motion_mask = cv2.threshold(diff, 18, 255, cv2.THRESH_BINARY)
    ys, xs = np.where(motion_mask > 0)

    if len(xs) < 20:
        y1, y2 = int(h * 0.15), int(h * 0.85)
        pw_actual = max(18, int(round(w * (44.0 / 320.0))))
    else:
        y1, y2 = max(0, int(ys.min())), min(h, int(ys.max()) + 1)
        x_span = int(xs.max()) - int(xs.min()) + 1
        delta_est = max(4, int(round(w * 0.08)))
        pw_actual = max(18, min(w // 3, x_span - delta_est))

    y1_core = min(h - 10, y1 + 2)
    y2_core = max(y1_core + 10, y2 - 2)

    gray0 = cv2.cvtColor(img0, cv2.COLOR_BGR2GRAY).astype(np.float32)
    gx = cv2.Sobel(gray0, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray0, cv2.CV_32F, 0, 1, ksize=3)
    grad = cv2.magnitude(gx, gy)

    piece_grad = grad[y1_core:y2_core, :pw_actual]
    ph, _ = piece_grad.shape
    search_start_x = min(w - pw_actual - 2, pw_actual + 6)
    search_band = grad[y1_core:y2_core, search_start_x:]

    if search_band.shape[1] > pw_actual and ph > 8:
        res = cv2.matchTemplate(search_band, piece_grad, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if piece_grad.std() >= 5.0 and max_val >= 0.35:
            target_left_x = search_start_x + max_loc[0]
        else:
            band_gray = gray0[y1_core:y2_core, search_start_x:]
            col_means = band_gray.mean(axis=0)
            smoothed = np.convolve(col_means, np.ones(pw_actual) / float(pw_actual), mode='valid')
            target_left_x = search_start_x + int(np.argmin(smoothed))
    else:
        band_gray = gray0[y1_core:y2_core, search_start_x:]
        col_means = band_gray.mean(axis=0)
        smoothed = np.convolve(col_means, np.ones(pw_actual) / float(pw_actual), mode='valid')
        target_left_x = search_start_x + int(np.argmin(smoothed))

    max_travel_px = max(1.0, float(w - pw_actual))
    ratio = max(0.02, min(0.98, target_left_x / max_travel_px))
    return {'ratio': ratio, 'engine': 'OpenCV-Motion-Diff-Sobel'}


def compute_rotate_sync(req: RotateReq) -> dict:
    total_steps = len(req.frames_b64)
    if total_steps == 0:
        raise ValueError("No rotation frames provided")

    thumb_sz = 160
    thumbs = []
    for idx, f_b64 in enumerate(req.frames_b64):
        img = decode_data_url(f_b64)
        thumb = cv2.resize(img, (thumb_sz, thumb_sz), interpolation=cv2.INTER_LINEAR)
        mid = thumb_sz // 2
        cv2.line(thumb, (mid, 0), (mid, thumb_sz), (180, 180, 180), 1)
        cv2.line(thumb, (0, mid), (thumb_sz, mid), (180, 180, 180), 1)
        cv2.rectangle(thumb, (0, 0), (42, 24), (15, 23, 42), -1)
        cv2.putText(thumb, str(idx), (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 255, 255), 2, cv2.LINE_AA)
        cv2.rectangle(thumb, (0, 0), (thumb_sz - 1, thumb_sz - 1), (100, 116, 139), 2)
        thumbs.append(thumb)

    cols = 4
    rows_n = math.ceil(total_steps / cols)
    while len(thumbs) < rows_n * cols:
        thumbs.append(np.zeros((thumb_sz, thumb_sz, 3), dtype=np.uint8))

    rows = [np.hstack(thumbs[r * cols : (r + 1) * cols]) for r in range(rows_n)]
    sheet = np.vstack(rows)

    pred = ask_ollama_sync(
        encode_png(sheet),
        f"This contact sheet shows {total_steps} rotated views of the same scene, numbered 0 to {total_steps - 1} in yellow at the top-left of each cell. "
        "Each cell has thin grey horizontal and vertical reference lines. "
        "Find the ONE thumbnail where the horizon is completely level (horizontal), the blue sky is at the top, the green ground is at the bottom, and the subject is strictly upright (0 degrees tilt, not tilted left or right). "
        'Return strictly valid JSON: {"clicks": 0}',
        max_tokens=128,
    )
    clicks = int(pred.get("clicks", 0)) % total_steps
    return {"clicks": clicks, "engine": f"Ollama:{OLLAMA_MODEL} ({total_steps}-Angle-Sheet)"}


@app.get("/health")
async def health():
    def _ping():
        r = SESSION.get(OLLAMA_TAGS_URL, timeout=(2.0, 4.0))
        r.raise_for_status()
        return {"status": "ok", "model": OLLAMA_MODEL, "ollama": OLLAMA_TAGS_URL}

    try:
        return await asyncio.to_thread(_ping)
    except Exception as err:
        raise HTTPException(status_code=503, detail=f"Ollama unreachable: {err}")


@app.post("/infer/text", dependencies=[Depends(verify_key)])
async def infer_text(req: SingleImageReq):
    def _run():
        pred = ask_ollama_sync(
            req.image_b64,
            'Read ONLY the distorted alphanumeric characters inside the box, ignoring strike-through lines. Return JSON: {"answer": "EXACT_TEXT"}',
            max_tokens=128,
        )
        raw = str(pred.get("answer", "")).splitlines()[0]
        return {"answer": re.sub(r"[^A-Za-z0-9]", "", raw), "engine": f"Ollama:{OLLAMA_MODEL}"}

    try:
        return await asyncio.to_thread(_run)
    except Exception as err:
        raise HTTPException(status_code=500, detail=str(err))


@app.post("/infer/math", dependencies=[Depends(verify_key)])
async def infer_math(req: SingleImageReq):
    def _run():
        pred = ask_ollama_sync(
            req.image_b64,
            'Solve the math or word problem shown in the image. Return JSON: {"answer": "RESULT"}',
            max_tokens=128,
        )
        return {"answer": eval_simple_math(str(pred.get("answer", ""))), "engine": f"Ollama:{OLLAMA_MODEL}"}

    try:
        return await asyncio.to_thread(_run)
    except Exception as err:
        raise HTTPException(status_code=500, detail=str(err))


@app.post("/infer/grid", dependencies=[Depends(verify_key)])
async def infer_grid(req: GridReq):
    try:
        return await asyncio.to_thread(compute_grid_sync, req)
    except Exception as err:
        raise HTTPException(status_code=500, detail=str(err))


@app.post("/infer/slider", dependencies=[Depends(verify_key)])
async def infer_slider(req: SliderReq):
    try:
        return await asyncio.to_thread(compute_slider_sync, req)
    except Exception as err:
        raise HTTPException(status_code=500, detail=str(err))


@app.post("/infer/rotate", dependencies=[Depends(verify_key)])
async def infer_rotate(req: RotateReq):
    try:
        return await asyncio.to_thread(compute_rotate_sync, req)
    except Exception as err:
        raise HTTPException(status_code=500, detail=str(err))


def start_server(
    host: str = BRIDGE_HOST,
    port: int = BRIDGE_PORT,
    ollama_host: str = OLLAMA_HOST,
    ollama_port: int = OLLAMA_PORT,
    model: str = OLLAMA_MODEL,
    api_key: str = API_SECRET,
):
    global OLLAMA_URL, OLLAMA_TAGS_URL, OLLAMA_MODEL, API_SECRET
    OLLAMA_URL = f"http://{ollama_host}:{ollama_port}/api/chat"
    OLLAMA_TAGS_URL = f"http://{ollama_host}:{ollama_port}/api/tags"
    OLLAMA_MODEL = model
    API_SECRET = api_key
    uvicorn.run(app, host=host, port=port, timeout_keep_alive=30)


if __name__ == "__main__":
    start_server()