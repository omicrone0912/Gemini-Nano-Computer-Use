#!/usr/bin/env python3
"""
Local OpenVINO GenAI VLM Server for Chrome Extension (127.0.0.1:11435 only).
Runs Qwen 2.5 VL directly on Intel NPU (AI Boost) or Intel integrated GPU without using external CUDA GPUs.
"""

import argparse
import base64
import io
import json
import os
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MODEL_REPO_MAP = {
    "qwen2.5vl:3b": "llmware/Qwen2.5-VL-3B-Instruct-ov-int4-npu",
    "qwen2.5vl:7b": "OpenVINO/Qwen2.5-VL-7B-Instruct-int4-ov",
}

SERVER_VERSION = 2
DEFAULT_ROOT = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "NanoCU-OpenVINO"
MODELS_DIR = DEFAULT_ROOT / "models"
CACHE_DIR = DEFAULT_ROOT / "cache"

_core = None
_pipe_lock = threading.Lock()
_pipelines = {}


def get_core():
    global _core
    if _core is None:
        import openvino as ov
        _core = ov.Core()
    return _core


def get_device_inventory():
    core = get_core()
    devices = list(core.available_devices)
    names = {}
    for dev in devices:
        try:
            names[dev] = str(core.get_property(dev, "FULL_DEVICE_NAME"))
        except Exception:
            names[dev] = dev
    return devices, names


def model_local_dir(model_tag: str) -> Path:
    safe_key = re.sub(r"[^a-zA-Z0-9._-]+", "_", model_tag or "qwen2.5vl:3b")
    return MODELS_DIR / safe_key


def list_installed_models():
    installed = []
    for tag in MODEL_REPO_MAP:
        mdir = model_local_dir(tag)
        if mdir.exists() and (any(mdir.glob("*.xml")) or (mdir / "openvino_model.xml").exists()):
            installed.append({"name": tag, "model": tag, "path": str(mdir)})
    return installed


def resolve_target_device(requested_device: str, available_devices: list) -> str:
    req = (requested_device or "NPU").upper()
    if req == "GPU":
        core = get_core()
        candidates = [d for d in available_devices if d.upper().startswith("GPU")]
        for d in candidates:
            try:
                dev_type = str(core.get_property(d, "DEVICE_TYPE")).upper()
                full_name = str(core.get_property(d, "FULL_DEVICE_NAME")).upper()
                if "INTEGRATED" in dev_type and not any(
                    k in full_name for k in ("NVIDIA", "GEFORCE", "RTX", "GTX", "RADEON RX")
                ):
                    return d
            except Exception:
                pass
        for d in candidates:
            try:
                full_name = str(core.get_property(d, "FULL_DEVICE_NAME")).upper()
                if not any(k in full_name for k in ("NVIDIA", "GEFORCE", "RTX", "GTX", "RADEON RX")):
                    return d
            except Exception:
                return d
        raise RuntimeError(
            f"Integrated GPU is not available in OpenVINO (detected: {available_devices}). "
            "External PCIe GPUs are intentionally excluded for CPU内蔵GPU mode."
        )
    if req in ("NPU", "CPU"):
        if req in available_devices:
            return req
        for d in available_devices:
            if d.upper().startswith(req):
                return d
    raise RuntimeError(
        f"Requested OpenVINO device '{req}' is not available (detected: {available_devices}). "
        "External CUDA GPUs are intentionally never used for NPU/iGPU mode."
    )


def get_or_load_pipeline(model_tag: str, target_device: str):
    mdir = model_local_dir(model_tag)
    if not mdir.exists() or not any(mdir.glob("*.xml")):
        raise FileNotFoundError(
            f"Model '{model_tag}' is not downloaded yet at {mdir}. Run /api/pull first."
        )

    cache_key = (model_tag, target_device)
    with _pipe_lock:
        if cache_key in _pipelines:
            return _pipelines[cache_key]

        import openvino_genai as ov_genai

        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        configs = []
        if target_device.upper().startswith("NPU"):
            configs.append(
                {
                    "CACHE_DIR": str(CACHE_DIR),
                    "DEVICE_PROPERTIES": {
                        "NPU": {
                            "MAX_PROMPT_LEN": 4096,
                            "MIN_RESPONSE_LEN": 256,
                        }
                    },
                }
            )
        configs.append({"CACHE_DIR": str(CACHE_DIR)})

        pipe = None
        last_exc = None
        for cfg in configs:
            try:
                pipe = ov_genai.VLMPipeline(str(mdir), target_device, **cfg)
                break
            except Exception as exc:
                last_exc = exc
        if pipe is None:
            pipe = ov_genai.VLMPipeline(str(mdir), target_device)

        _pipelines[cache_key] = pipe
        return pipe


def decode_base64_image_tensor(b64_data: str, max_edge: int = 512):
    import numpy as np
    import openvino as ov
    from PIL import Image

    cleaned = re.sub(r"^data:[^;]+;base64,", "", str(b64_data or "").strip(), flags=re.IGNORECASE)
    raw = base64.b64decode(cleaned)
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    if max(img.size) > max_edge:
        img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    arr = np.ascontiguousarray(img, dtype=np.uint8)
    if arr.ndim == 3:
        arr = np.expand_dims(arr, axis=0)
    return ov.Tensor(arr)


def format_chat_prompt(messages: list, image_count: int) -> str:
    parts = []
    for msg in messages or []:
        role = str(msg.get("role") or "user").upper()
        content = str(msg.get("content") or "").strip()
        if content:
            parts.append(f"[{role}]\n{content}")
    prompt = "\n\n".join(parts)
    if image_count > 0 and "<image>" not in prompt:
        tags = "\n".join(["<image>"] * image_count)
        prompt = f"{tags}\n{prompt}"
    return prompt


def pull_model_repo(model_tag: str, progress_cb=None):
    from huggingface_hub import snapshot_download

    repo_id = MODEL_REPO_MAP.get(model_tag) or MODEL_REPO_MAP["qwen2.5vl:3b"]
    dest = model_local_dir(model_tag)
    dest.mkdir(parents=True, exist_ok=True)
    if progress_cb:
        progress_cb({"status": f"downloading {repo_id}", "completed": 10, "total": 100})
    snapshot_download(repo_id=repo_id, local_dir=str(dest))
    if progress_cb:
        progress_cb({"status": "success", "completed": 100, "total": 100})
    return dest


class OpenVinoHandler(BaseHTTPRequestHandler):
    server_version = "NanoCU-OpenVINO/1.0"

    def _send_cors_headers(self):
        origin = self.headers.get("Origin") or "*"
        if origin.startswith(("chrome-extension://", "http://localhost:", "http://127.0.0.1:", "http://localhost", "http://127.0.0.1")):
            self.send_header("Access-Control-Allow-Origin", origin)
        else:
            self.send_header("Access-Control-Allow-Origin", "http://127.0.0.1")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, status_code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self):
        if self.path in ("/api/tags", "/api/health"):
            try:
                devices, device_names = get_device_inventory()
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "serverVersion": SERVER_VERSION,
                        "backend": "openvino_genai",
                        "devices": devices,
                        "deviceNames": device_names,
                        "defaultDevice": self.server.default_device,
                        "models": list_installed_models(),
                    },
                )
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or "0")
        raw_body = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw_body.decode("utf-8"))
        except Exception:
            self._send_json(400, {"error": "Invalid JSON body"})
            return

        if self.path == "/api/shutdown":
            client_ip = (self.client_address[0] if self.client_address else "")
            origin = self.headers.get("Origin") or ""
            origin_ok = (not origin) or origin.startswith(
                ("chrome-extension://", "http://127.0.0.1", "http://localhost")
            )
            if client_ip not in ("127.0.0.1", "::1") or not origin_ok:
                self._send_json(403, {"error": "Loopback only"})
                return
            self._send_json(200, {"ok": True, "status": "stopping"})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return

        if self.path == "/api/pull":
            model_tag = str(body.get("name") or "qwen2.5vl:3b")
            stream = bool(body.get("stream", True))
            try:
                if stream:
                    self.send_response(200)
                    self._send_cors_headers()
                    self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
                    self.end_headers()

                    def emit(obj):
                        self.wfile.write((json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8"))
                        self.wfile.flush()

                    emit({"status": "pulling manifest", "completed": 0, "total": 100})
                    pull_model_repo(model_tag, progress_cb=emit)
                else:
                    pull_model_repo(model_tag)
                    self._send_json(200, {"status": "success", "model": model_tag})
            except Exception as exc:
                if stream:
                    try:
                        self.wfile.write((json.dumps({"error": str(exc)}) + "\n").encode("utf-8"))
                    except Exception:
                        pass
                else:
                    self._send_json(500, {"error": str(exc)})
            return

        if self.path == "/api/chat":
            model_tag = str(body.get("model") or "qwen2.5vl:3b")
            options = body.get("options") or {}
            requested_device = str(options.get("device") or self.server.default_device or "NPU")
            messages = body.get("messages") or []

            try:
                devices, _ = get_device_inventory()
                target_device = resolve_target_device(requested_device, devices)
                pipe = get_or_load_pipeline(model_tag, target_device)

                tensors = []
                for msg in messages:
                    for b64 in msg.get("images") or []:
                        tensors.append(decode_base64_image_tensor(b64))

                prompt = format_chat_prompt(messages, len(tensors))
                max_tokens = int(options.get("num_predict") or 384)

                with _pipe_lock:
                    if tensors:
                        try:
                            res = pipe.generate(prompt, images=tensors, max_new_tokens=max_tokens)
                        except TypeError:
                            res = pipe.generate(prompt, image=tensors[0], max_new_tokens=max_tokens)
                    else:
                        res = pipe.generate(prompt, max_new_tokens=max_tokens)

                text = res.texts[0] if hasattr(res, "texts") and res.texts else str(res)
                self._send_json(
                    200,
                    {
                        "model": model_tag,
                        "backend": "openvino_genai",
                        "device": target_device,
                        "message": {"role": "assistant", "content": text},
                        "done": True,
                    },
                )
            except Exception as exc:
                status_code = 400 if "not available" in str(exc).lower() else 500
                self._send_json(status_code, {"error": str(exc)})
            return

        self._send_json(404, {"error": "Not found"})

    def log_message(self, format, *args):
        print(f"[OpenVINO-NPU] {format % args}", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Local OpenVINO GenAI VLM Server (127.0.0.1)")
    parser.add_argument("--port", type=int, default=11435)
    parser.add_argument("--device", default="NPU")
    args = parser.parse_args()

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    devices, names = get_device_inventory()
    print("============================================================", flush=True)
    print(f" NanoCU OpenVINO VLM Server listening on http://127.0.0.1:{args.port}", flush=True)
    print(f" Default Device: {args.device} | Available: {devices}", flush=True)
    for d, n in names.items():
        print(f"   - {d}: {n}", flush=True)
    print("============================================================", flush=True)

    server = ThreadingHTTPServer(("127.0.0.1", args.port), OpenVinoHandler)
    server.default_device = args.device.upper()
    server.serve_forever()


if __name__ == "__main__":
    main()
