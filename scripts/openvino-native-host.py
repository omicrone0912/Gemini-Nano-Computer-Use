#!/usr/bin/env python3
"""
Chrome Native Messaging Host (com.nanocu.openvino_host) & Bootstrapper
for Gemini Nano Computer Use local OpenVINO NPU / iGPU runtime (127.0.0.1:11435).
"""

import argparse
import base64
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HOST_PORT = 11435
MODEL_REPO_MAP = {
    "qwen2.5vl:3b": "llmware/Qwen2.5-VL-3B-Instruct-ov-int4-npu",
    "qwen2.5vl:7b": "OpenVINO/Qwen2.5-VL-7B-Instruct-int4-ov",
}

DEFAULT_ROOT = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "NanoCU-OpenVINO"
VENV_DIR = DEFAULT_ROOT / "venv"
MODELS_DIR = DEFAULT_ROOT / "models"
SERVER_PY = DEFAULT_ROOT / "openvino-vlm-server.py"
PID_FILE = DEFAULT_ROOT / "server.pid"
LOG_FILE = DEFAULT_ROOT / "server.log"

WIN_DETACHED_FLAGS = 0x00000008 | 0x08000000 | 0x00000200  # DETACHED_PROCESS | CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
WIN_NO_WINDOW = 0x08000000


def sanitize_device(raw_device) -> str:
    upper = str(raw_device or "").strip().upper()
    if upper in ("CPU", "GPU", "NPU"):
        return upper
    return "NPU"


def sanitize_model(raw_model) -> str:
    return "qwen2.5vl:7b" if str(raw_model or "").strip() == "qwen2.5vl:7b" else "qwen2.5vl:3b"


def model_local_dir(model_tag: str) -> Path:
    safe_key = re.sub(r"[^a-zA-Z0-9._-]+", "_", model_tag or "qwen2.5vl:3b")
    return MODELS_DIR / safe_key


def venv_python_path() -> Path:
    if sys.platform == "win32":
        return VENV_DIR / "Scripts" / "python.exe"
    return VENV_DIR / "bin" / "python"


def find_server_script() -> Path:
    if SERVER_PY.exists():
        return SERVER_PY
    sibling = Path(__file__).resolve().parent / "openvino-vlm-server.py"
    if sibling.exists():
        return sibling
    return SERVER_PY


def probe_health(timeout: float = 1.5):
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{HOST_PORT}/api/health", method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8"))
    except Exception:
        pass
    return None


def read_pid_info():
    if not PID_FILE.exists():
        return None
    try:
        data = json.loads(PID_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def write_pid_info(info: dict):
    DEFAULT_ROOT.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")


def is_pid_alive(pid) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    if sys.platform == "win32":
        try:
            res = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                capture_output=True,
                text=True,
                stdin=subprocess.DEVNULL,
                creationflags=WIN_NO_WINDOW,
                timeout=3,
            )
            out = (res.stdout or "").strip()
            return bool(out) and "INFO:" not in out and str(pid) in out
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def read_log_tail(max_lines: int = 10) -> str:
    if not LOG_FILE.exists():
        return ""
    try:
        lines = [ln.strip() for ln in LOG_FILE.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()]
        return "\n".join(lines[-max_lines:])
    except Exception:
        return ""


def is_ready_for_direct_start(model_tag: str) -> bool:
    vpy = venv_python_path()
    srv = find_server_script()
    mdir = model_local_dir(model_tag)
    has_model = mdir.exists() and (any(mdir.glob("*.xml")) or (mdir / "openvino_model.xml").exists())
    if not (vpy.exists() and srv.exists() and has_model):
        return False
    # Ensure site-packages has openvino_genai before skipping bootstrap
    site_pkg = VENV_DIR / ("Lib/site-packages" if sys.platform == "win32" else "lib")
    if sys.platform == "win32":
        return (site_pkg / "openvino_genai").exists()
    return True


def spawn_detached_process(cmd: list, device: str, model_tag: str) -> int:
    DEFAULT_ROOT.mkdir(parents=True, exist_ok=True)
    log_fh = open(LOG_FILE, "a", encoding="utf-8")
    try:
        kwargs = {
            "stdin": subprocess.DEVNULL,
            "stdout": log_fh,
            "stderr": subprocess.STDOUT,
            "close_fds": True,
            "cwd": str(DEFAULT_ROOT),
        }
        if sys.platform == "win32":
            kwargs["creationflags"] = WIN_DETACHED_FLAGS
        else:
            kwargs["start_new_session"] = True
        proc = subprocess.Popen(cmd, **kwargs)
    finally:
        log_fh.close()

    write_pid_info({
        "pid": proc.pid,
        "device": device,
        "model": model_tag,
        "port": HOST_PORT,
    })
    return proc.pid


def start_runtime_detached(device: str, model_tag: str) -> dict:
    health = probe_health(1.2)
    if health and health.get("ok"):
        return {
            "ok": True,
            "status": "already_running",
            "port": HOST_PORT,
            "device": device,
            "model": model_tag,
            "health": health,
        }

    pid_info = read_pid_info()
    if pid_info and is_pid_alive(pid_info.get("pid")):
        return {
            "ok": True,
            "status": "starting",
            "pid": pid_info.get("pid"),
            "port": HOST_PORT,
            "device": device,
            "model": model_tag,
            "logPath": str(LOG_FILE),
        }

    if is_ready_for_direct_start(model_tag):
        cmd = [str(venv_python_path()), str(find_server_script()), "--port", str(HOST_PORT), "--device", device]
    else:
        cmd = [
            sys.executable,
            str(Path(__file__).resolve()),
            "--bootstrap",
            "--port",
            str(HOST_PORT),
            "--device",
            device,
            "--model",
            model_tag,
        ]

    pid = spawn_detached_process(cmd, device, model_tag)
    return {
        "ok": True,
        "status": "starting",
        "pid": pid,
        "port": HOST_PORT,
        "device": device,
        "model": model_tag,
        "logPath": str(LOG_FILE),
    }


def kill_pid_tree(pid: int):
    if not isinstance(pid, int) or pid <= 0:
        return
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=WIN_NO_WINDOW,
                timeout=5,
            )
        else:
            os.kill(pid, 15)
    except Exception:
        pass


def kill_port_listener(port: int):
    if sys.platform != "win32":
        return
    try:
        res = subprocess.run(
            ["netstat", "-ano", "-p", "TCP"],
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
            creationflags=WIN_NO_WINDOW,
            timeout=5,
        )
        pids = set()
        pattern = re.compile(rf"(?:127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):{port}\b.*\bLISTENING\s+(\d+)\s*$", re.IGNORECASE)
        for line in (res.stdout or "").splitlines():
            m = pattern.search(line.strip())
            if m:
                pid_val = int(m.group(1))
                if pid_val > 0 and pid_val != os.getpid():
                    pids.add(pid_val)
        for pid_val in pids:
            kill_pid_tree(pid_val)
    except Exception:
        pass


def stop_runtime() -> dict:
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{HOST_PORT}/api/shutdown",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=1.5):
            pass
    except Exception:
        pass

    pid_info = read_pid_info()
    pid = pid_info.get("pid") if pid_info else None
    if isinstance(pid, int) and pid > 0 and is_pid_alive(pid):
        kill_pid_tree(pid)

    if probe_health(0.5):
        kill_port_listener(HOST_PORT)

    for _ in range(12):
        if not probe_health(0.4):
            break
        time.sleep(0.25)

    try:
        if PID_FILE.exists():
            PID_FILE.unlink()
    except Exception:
        pass

    return {"ok": True, "status": "stopped", "port": HOST_PORT}


def upgrade_runtime(device: str, model_tag: str, server_b64: str = "", host_b64: str = "") -> dict:
    DEFAULT_ROOT.mkdir(parents=True, exist_ok=True)
    if server_b64:
        SERVER_PY.write_bytes(base64.b64decode(server_b64))
    if host_b64:
        host_bytes = base64.b64decode(host_b64)
        (DEFAULT_ROOT / "openvino-native-host.py").write_bytes(host_bytes)
        cur_host = Path(__file__).resolve()
        if cur_host != (DEFAULT_ROOT / "openvino-native-host.py"):
            try:
                cur_host.write_bytes(host_bytes)
            except Exception:
                pass
    stop_runtime()
    res = start_runtime_detached(device, model_tag)
    if isinstance(res, dict):
        res["upgraded"] = True
    return res


def status_runtime() -> dict:
    health = probe_health(1.2)
    running = bool(health and health.get("ok"))
    pid_info = read_pid_info()
    pid = pid_info.get("pid") if pid_info else None
    alive = is_pid_alive(pid) if pid else False
    return {
        "ok": True,
        "action": "status",
        "running": running,
        "starting": bool(not running and alive),
        "pid": pid,
        "port": HOST_PORT,
        "health": health,
        "logTail": read_log_tail(10),
        "logPath": str(LOG_FILE),
    }


def handle_native_message(msg: dict) -> dict:
    action = str((msg or {}).get("action") or "start").strip().lower()
    device = sanitize_device((msg or {}).get("device"))
    model_tag = sanitize_model((msg or {}).get("model"))

    if action in ("ping", "status"):
        return status_runtime()
    if action == "start":
        return start_runtime_detached(device, model_tag)
    if action == "stop":
        return stop_runtime()
    if action == "upgrade":
        return upgrade_runtime(
            device,
            model_tag,
            str((msg or {}).get("serverSourceB64") or ""),
            str((msg or {}).get("hostSourceB64") or ""),
        )
    return {"ok": False, "error": f"Unknown action: {action}"}


def read_native_message():
    raw_length = sys.stdin.buffer.read(4)
    if not raw_length or len(raw_length) < 4:
        return None
    msg_length = struct.unpack("<I", raw_length)[0]
    if msg_length <= 0 or msg_length > 1024 * 1024:
        raise ValueError(f"Invalid native message length: {msg_length}")
    payload = sys.stdin.buffer.read(msg_length)
    return json.loads(payload.decode("utf-8"))


def write_native_message(obj: dict):
    encoded = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def run_native_messaging_loop():
    if sys.platform == "win32":
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)

    try:
        msg = read_native_message()
        if msg is None:
            return
        reply = handle_native_message(msg)
    except Exception as exc:
        reply = {"ok": False, "error": str(exc)}
    write_native_message(reply)


def run_bootstrap(device: str, model_tag: str) -> int:
    DEFAULT_ROOT.mkdir(parents=True, exist_ok=True)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    print(f"[Bootstrap] Preparing OpenVINO ({device}) + {model_tag} in {DEFAULT_ROOT}", flush=True)

    uv_exe = shutil.which("uv")
    vpy = venv_python_path()
    if not vpy.exists():
        print("[Bootstrap 1/3] Creating Python virtual environment...", flush=True)
        if uv_exe:
            subprocess.run([uv_exe, "venv", str(VENV_DIR), "--python", "3.12"], check=True)
        else:
            subprocess.run([sys.executable, "-m", "venv", str(VENV_DIR)], check=True)

    check_deps = subprocess.run(
        [str(vpy), "-c", "import openvino_genai, PIL, huggingface_hub"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if check_deps.returncode != 0:
        print("[Bootstrap 2/3] Installing openvino-genai, pillow, huggingface_hub...", flush=True)
        pkgs = ["openvino", "openvino-genai", "pillow", "huggingface_hub"]
        if uv_exe:
            subprocess.run([uv_exe, "pip", "install", "--python", str(vpy), "--upgrade", *pkgs], check=True)
        else:
            subprocess.run([str(vpy), "-m", "pip", "install", "--upgrade", "pip", *pkgs], check=True)

    mdir = model_local_dir(model_tag)
    if not (mdir.exists() and (any(mdir.glob("*.xml")) or (mdir / "openvino_model.xml").exists())):
        repo_id = MODEL_REPO_MAP[model_tag]
        mdir.mkdir(parents=True, exist_ok=True)
        print(f"[Bootstrap 3/3] Downloading model {repo_id} -> {mdir}...", flush=True)
        subprocess.run(
            [
                str(vpy),
                "-c",
                f"from huggingface_hub import snapshot_download; snapshot_download(repo_id={repo_id!r}, local_dir={str(mdir)!r})",
            ],
            check=True,
        )

    srv = find_server_script()
    if not srv.exists():
        raise FileNotFoundError(f"OpenVINO server script not found: {srv}")

    print(f"[Bootstrap] Launching {srv} on http://127.0.0.1:{HOST_PORT} (device={device})...", flush=True)
    proc = subprocess.Popen([str(vpy), str(srv), "--port", str(HOST_PORT), "--device", device], cwd=str(DEFAULT_ROOT))
    write_pid_info({"pid": proc.pid, "device": device, "model": model_tag, "port": HOST_PORT})
    return proc.wait()


def main():
    parser = argparse.ArgumentParser(add_help=True)
    parser.add_argument("--bootstrap", action="store_true")
    parser.add_argument("--start-detached", action="store_true")
    parser.add_argument("--restart", action="store_true")
    parser.add_argument("--port", type=int, default=HOST_PORT)
    parser.add_argument("--device", default="NPU")
    parser.add_argument("--model", default="qwen2.5vl:3b")
    args, _unknown = parser.parse_known_args()

    device = sanitize_device(args.device)
    model_tag = sanitize_model(args.model)

    if args.bootstrap:
        try:
            sys.exit(run_bootstrap(device, model_tag))
        except Exception as exc:
            print(f"[Bootstrap ERROR] {exc}", flush=True)
            sys.exit(1)

    if args.start_detached:
        if args.restart:
            stop_runtime()
        res = start_runtime_detached(device, model_tag)
        print(json.dumps(res, ensure_ascii=False), flush=True)
        sys.exit(0 if res.get("ok") else 1)

    run_native_messaging_loop()


if __name__ == "__main__":
    main()
