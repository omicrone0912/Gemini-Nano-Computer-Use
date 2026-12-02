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

SERVER_VERSION = 5
DEFAULT_ROOT = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "NanoCU-OpenVINO"
MODELS_DIR = DEFAULT_ROOT / "models"
CACHE_DIR = DEFAULT_ROOT / "cache"


def _env_int(name: str, default: int) -> int:
    try:
        return max(256, int(os.environ.get(name) or default))
    except ValueError:
        return default


# NPU compiles the language model with static shapes: the prompt (text + image tokens) must fit
# MAX_PROMPT_LEN and the KV cache leaves MIN_RESPONSE_LEN tokens for the answer.
# OpenVINO GenAI's built-in default is only 1024, which the agent prompt always exceeds.
NPU_MAX_PROMPT_LEN = _env_int("NANOCU_NPU_MAX_PROMPT_LEN", 4096)
NPU_MIN_RESPONSE_LEN = _env_int("NANOCU_NPU_MIN_RESPONSE_LEN", 256)
NPU_DEFAULT_PROMPT_LEN = 1024
NPU_IMAGE_MAX_EDGE = 672
DEFAULT_IMAGE_MAX_EDGE = 1024
PROMPT_TEMPLATE_MARGIN = 96

_core = None
_pipe_lock = threading.Lock()
_pipelines = {}
_pipeline_limits = {}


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
        is_npu = target_device.upper().startswith("NPU")
        # (label, kwargs, max_prompt_len or None when no static prompt limit applies)
        configs = []
        if is_npu:
            # NPU pipeline options must be top-level properties; nesting them under
            # DEVICE_PROPERTIES leaves GenAI at its 1024-token default prompt length.
            npu_props = {
                "MAX_PROMPT_LEN": NPU_MAX_PROMPT_LEN,
                "MIN_RESPONSE_LEN": NPU_MIN_RESPONSE_LEN,
            }
            configs.append(("npu+cache", {**npu_props, "CACHE_DIR": str(CACHE_DIR)}, NPU_MAX_PROMPT_LEN))
            configs.append(("npu", dict(npu_props), NPU_MAX_PROMPT_LEN))
        configs.append(("cache", {"CACHE_DIR": str(CACHE_DIR)}, NPU_DEFAULT_PROMPT_LEN if is_npu else None))
        configs.append(("default", {}, NPU_DEFAULT_PROMPT_LEN if is_npu else None))

        pipe = None
        limit = None
        errors = []
        for label, cfg, cfg_limit in configs:
            try:
                print(f"[OpenVINO] Loading {model_tag} on {target_device} ({label})...", flush=True)
                pipe = ov_genai.VLMPipeline(str(mdir), target_device, **cfg)
                limit = cfg_limit
                break
            except Exception as exc:
                errors.append(f"{label}: {exc}")
                print(f"[OpenVINO] Pipeline config '{label}' failed on {target_device}: {exc}", flush=True)
        if pipe is None:
            raise RuntimeError(
                f"Failed to load VLMPipeline on {target_device}: " + " | ".join(errors)
            )
        if is_npu and limit == NPU_DEFAULT_PROMPT_LEN:
            print(
                f"[OpenVINO] WARNING: NPU pipeline loaded without MAX_PROMPT_LEN; prompts are limited to "
                f"{NPU_DEFAULT_PROMPT_LEN} tokens and will be shortened.",
                flush=True,
            )

        _pipelines[cache_key] = pipe
        _pipeline_limits[cache_key] = {
            "max_prompt_len": limit,
            "max_new_tokens": NPU_MIN_RESPONSE_LEN if is_npu else None,
        }
        return pipe


def get_pipeline_limits(model_tag: str, target_device: str) -> dict:
    return _pipeline_limits.get((model_tag, target_device)) or {}


def estimate_image_tokens(tensor) -> int:
    """Qwen2.5-VL: one visual token per 28x28 patch after resize to multiples of 28."""
    try:
        shape = list(tensor.get_shape())
        height, width = int(shape[-3]), int(shape[-2])
    except Exception:
        return 400
    return -(-height // 28) * -(-width // 28) + 2


def count_prompt_tokens(pipe, prompt: str):
    try:
        ids = pipe.get_tokenizer().encode(prompt).input_ids
        return int(ids.data.shape[-1])
    except Exception:
        return None


def fit_messages_to_budget(pipe, messages: list, budget_tokens: int):
    """
    Shorten the longest non-system message (head + tail kept) until the prompt fits the
    NPU's static prompt length. Returns (prompt, token_count, was_trimmed, messages).
    """
    msgs = [dict(m) for m in (messages or [])]
    prompt = format_chat_prompt(msgs)
    tokens = count_prompt_tokens(pipe, prompt)
    if tokens is None:
        # No tokenizer access: rough Japanese/English estimate (~1.3 chars per token).
        tokens = int(len(prompt) / 1.3)
    if tokens <= budget_tokens:
        return prompt, tokens, False, msgs

    candidates = [i for i, m in enumerate(msgs) if str(m.get("role") or "user").lower() != "system"]
    if not candidates:
        candidates = list(range(len(msgs)))
    target = max(candidates, key=lambda i: len(str(msgs[i].get("content") or "")))
    marker = "\n…（NPU の入力長上限に合わせて一部省略）…\n"
    for _ in range(6):
        content = str(msgs[target].get("content") or "")
        overflow_ratio = budget_tokens / max(1, tokens)
        keep = max(200, int(len(content) * overflow_ratio * 0.92) - len(marker))
        if keep >= len(content):
            keep = int(len(content) * 0.85)
        head = int(keep * 0.7)
        tail = keep - head
        msgs[target]["content"] = content[:head] + marker + (content[-tail:] if tail > 0 else "")
        prompt = format_chat_prompt(msgs)
        counted = count_prompt_tokens(pipe, prompt)
        tokens = counted if counted is not None else int(len(prompt) / 1.3)
        if tokens <= budget_tokens:
            break
    return prompt, tokens, True, msgs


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


def format_chat_prompt(messages: list) -> str:
    # Images are not tagged here: OpenVINO GenAI inserts the model's own vision tokens for
    # each image when the prompt has no image tags (a literal "<image>" is just wasted text).
    parts = []
    for msg in messages or []:
        role = str(msg.get("role") or "user").upper()
        content = str(msg.get("content") or "").strip()
        if content:
            parts.append(f"[{role}]\n{content}")
    return "\n\n".join(parts)


def _generate(pipe, text: str, tensors: list, max_tokens: int):
    if tensors:
        try:
            return pipe.generate(text, images=tensors, max_new_tokens=max_tokens)
        except TypeError:
            return pipe.generate(text, image=tensors[0], max_new_tokens=max_tokens)
    return pipe.generate(text, max_new_tokens=max_tokens)


def generate_with_roles(pipe, messages: list, flat_prompt: str, tensors: list, max_tokens: int):
    """
    Send the system prompt as a real system turn (start_chat) so the model's chat template
    gives it system priority; flattening it into the user text weakens instruction following.
    Falls back to the flat prompt when chat mode is unavailable on this device/version.
    """
    system = "\n\n".join(
        str(m.get("content") or "").strip()
        for m in messages or []
        if str(m.get("role") or "").lower() == "system" and str(m.get("content") or "").strip()
    )
    user = "\n\n".join(
        str(m.get("content") or "").strip()
        for m in messages or []
        if str(m.get("role") or "user").lower() != "system" and str(m.get("content") or "").strip()
    )
    if system and user and hasattr(pipe, "start_chat"):
        try:
            pipe.start_chat(system)
            try:
                return _generate(pipe, user, tensors, max_tokens)
            finally:
                pipe.finish_chat()
        except Exception as exc:
            print(f"[OpenVINO] chat mode failed, using flat prompt: {exc}", flush=True)
    return _generate(pipe, flat_prompt, tensors, max_tokens)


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
                limits = get_pipeline_limits(model_tag, target_device)
                is_npu = target_device.upper().startswith("NPU")

                max_edge = NPU_IMAGE_MAX_EDGE if is_npu else DEFAULT_IMAGE_MAX_EDGE
                tensors = []
                for msg in messages:
                    for b64 in msg.get("images") or []:
                        tensors.append(decode_base64_image_tensor(b64, max_edge=max_edge))

                max_prompt_len = limits.get("max_prompt_len")
                if max_prompt_len:
                    image_tokens = sum(estimate_image_tokens(t) for t in tensors)
                    # Drop images (last first) if they alone would leave too little room for text.
                    while tensors and image_tokens > max_prompt_len // 2:
                        tensors.pop()
                        image_tokens = sum(estimate_image_tokens(t) for t in tensors)
                    budget = max(256, max_prompt_len - image_tokens - PROMPT_TEMPLATE_MARGIN)
                    prompt, prompt_tokens, trimmed, messages = fit_messages_to_budget(pipe, messages, budget)
                    if trimmed:
                        print(
                            f"[OpenVINO] Prompt shortened to ~{prompt_tokens} tokens "
                            f"(+{image_tokens} image tokens) for {target_device} limit {max_prompt_len}.",
                            flush=True,
                        )
                else:
                    prompt = format_chat_prompt(messages)

                max_tokens = int(options.get("num_predict") or 384)
                if limits.get("max_new_tokens"):
                    max_tokens = min(max_tokens, int(limits["max_new_tokens"]))

                with _pipe_lock:
                    res = generate_with_roles(pipe, messages, prompt, tensors, max_tokens)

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
