import { ACTION_RESPONSE_SCHEMA, parseActionResponse } from './action-schema.js';
import { INFERENCE_ENGINES, QWEN_USAGE_MODES } from './constants.js';
import {
  OPENVINO_DEFAULT_ENDPOINT,
  resolveInferenceExecution
} from './inference-device.js';
import { buildZipBytes } from './office-parser.js';
import { uint8ArrayToBase64 } from './pdf-parser.js';
import { SYSTEM_PROMPT } from './prompt-builder.js';

export { OPENVINO_DEFAULT_ENDPOINT };
export const QWEN_DEFAULT_ENDPOINT = 'http://127.0.0.1:11434';
export const QWEN_DEFAULT_MODEL = 'qwen2.5vl:3b';
export const QWEN_INSTALLER_BAT_FILENAME = 'install-qwen25vl.bat';
export const QWEN_INSTALLER_ZIP_FILENAME = 'install-qwen25vl.zip';
export const OPENVINO_LAUNCHER_BAT_FILENAME = 'start-openvino-npu.bat';
export const OPENVINO_LAUNCHER_ZIP_FILENAME = 'start-openvino-npu.zip';

export const QWEN_MODEL_OPTIONS = Object.freeze([
  { value: 'qwen2.5vl:3b', label: 'Qwen 2.5 VL 3B（軽量・推奨 約3.2GB）' },
  { value: 'qwen2.5vl:7b', label: 'Qwen 2.5 VL 7B（高精度 約6.0GB）' }
]);

export function resolveAiProvider({
  useQwenFallback = false,
  qwenUsageMode = QWEN_USAGE_MODES.FALLBACK,
  nanoStatus = 'unavailable'
} = {}) {
  if (!useQwenFallback) {
    return {
      provider: 'nano',
      useQwenNow: false,
      useQwenFallback: false,
      mode: 'disabled'
    };
  }
  const mode =
    qwenUsageMode === QWEN_USAGE_MODES.ALWAYS ? QWEN_USAGE_MODES.ALWAYS : QWEN_USAGE_MODES.FALLBACK;
  if (mode === QWEN_USAGE_MODES.ALWAYS) {
    return {
      provider: 'qwen_local',
      useQwenNow: true,
      useQwenFallback: true,
      mode
    };
  }
  const useQwenNow = nanoStatus !== 'available';
  return {
    provider: useQwenNow ? 'qwen_local' : 'auto',
    useQwenNow,
    useQwenFallback: true,
    mode
  };
}

export function validateLocalOllamaEndpoint(rawUrl = QWEN_DEFAULT_ENDPOINT) {
  const input = String(rawUrl || '').trim() || QWEN_DEFAULT_ENDPOINT;
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('有効なローカル接続先 URL を指定してください。');
  }
  if (parsed.protocol !== 'http:') {
    throw new Error('ローカル Ollama 接続は http://127.0.0.1 または http://localhost のみ許可されています。');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error('セキュリティのため、外部サーバーではなくローカル (127.0.0.1 / localhost) のみ接続できます。');
  }
  return `${parsed.protocol}//${parsed.host}`;
}

export function generateQwenWindowsInstallerBat(model = QWEN_DEFAULT_MODEL) {
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  const lines = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal EnableExtensions',
    'title Gemini Nano Computer Use - Qwen 2.5 VL 1-Step Installer',
    'echo ============================================================',
    'echo  Qwen 2.5 VL (Ollama) 1-Step Setup for Chrome Extension',
    `echo  Target Model: ${safeModel}`,
    'echo ============================================================',
    'echo.',
    'set "OLLAMA_EXE=ollama"',
    'where ollama >nul 2>&1',
    'if errorlevel 1 (',
    '  if exist "%LocalAppData%\\Programs\\Ollama\\ollama.exe" (',
    '    set "OLLAMA_EXE=%LocalAppData%\\Programs\\Ollama\\ollama.exe"',
    '  )',
    ')',
    'if "%OLLAMA_EXE%"=="ollama" (',
    '  where ollama >nul 2>&1',
    '  if errorlevel 1 (',
    '    echo [1/4] Installing Ollama locally...',
    '    where winget >nul 2>&1',
    '    if not errorlevel 1 (',
    '      winget install -e --id Ollama.Ollama --accept-package-agreements --accept-source-agreements --silent',
    '    )',
    '    if exist "%LocalAppData%\\Programs\\Ollama\\ollama.exe" (',
    '      set "OLLAMA_EXE=%LocalAppData%\\Programs\\Ollama\\ollama.exe"',
    '    ) else (',
    '      echo Downloading official OllamaSetup.exe...',
    '      powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -Uri https://ollama.com/download/OllamaSetup.exe -OutFile ($env:TEMP + \'\\OllamaSetup.exe\')"',
    '      "%TEMP%\\OllamaSetup.exe" /VERYSILENT /NORESTART',
    '      if exist "%LocalAppData%\\Programs\\Ollama\\ollama.exe" set "OLLAMA_EXE=%LocalAppData%\\Programs\\Ollama\\ollama.exe"',
    '    )',
    '  ) else (',
    '    echo [1/4] Ollama is already installed.',
    '  )',
    ') else (',
    '  echo [1/4] Ollama is already installed.',
    ')',
    'echo [2/4] Allowing Chrome extension origin (OLLAMA_ORIGINS)...',
    'setx OLLAMA_ORIGINS "chrome-extension://*,http://localhost:*,http://127.0.0.1:*" >nul',
    'set "OLLAMA_ORIGINS=chrome-extension://*,http://localhost:*,http://127.0.0.1:*"',
    'echo [3/4] Restarting local Ollama service...',
    'taskkill /IM ollama.exe /F >nul 2>&1',
    'taskkill /IM "ollama app.exe" /F >nul 2>&1',
    'timeout /t 2 /nobreak >nul',
    'start "" "%OLLAMA_EXE%" serve',
    'timeout /t 4 /nobreak >nul',
    `echo [4/4] Downloading ${safeModel} (this may take a few minutes)...`,
    `"%OLLAMA_EXE%" pull ${safeModel}`,
    'if errorlevel 1 (',
    '  echo.',
    '  echo [ERROR] Model download failed. Make sure internet connection is active and try again.',
    '  pause',
    '  exit /b 1',
    ')',
    'echo.',
    'echo ============================================================',
    `echo  Setup Complete! ${safeModel} is ready.`,
    'echo  Return to Chrome side panel and click "再確認" (or wait 4s).',
    'echo ============================================================',
    'pause'
  ];
  return lines.join('\r\n') + '\r\n';
}

export function generateQwenPowerShellOneLiner(model = QWEN_DEFAULT_MODEL) {
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  return [
    'if (!(Get-Command ollama -ErrorAction SilentlyContinue)) {',
    '  winget install -e --id Ollama.Ollama --accept-package-agreements --accept-source-agreements --silent',
    '};',
    '$env:OLLAMA_ORIGINS="chrome-extension://*,http://localhost:*,http://127.0.0.1:*";',
    '[Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS",$env:OLLAMA_ORIGINS,"User");',
    'Get-Process ollama* -ErrorAction SilentlyContinue | Stop-Process -Force;',
    'Start-Sleep -Seconds 2;',
    '$exe=(Get-Command ollama -ErrorAction SilentlyContinue).Source; if(!$exe){$exe="$env:LocalAppData\\Programs\\Ollama\\ollama.exe"};',
    'Start-Process $exe -ArgumentList "serve" -WindowStyle Hidden;',
    'Start-Sleep -Seconds 3;',
    `& $exe pull ${safeModel}`
  ].join(' ');
}

export function buildQwenInstallerBatPayload(model = QWEN_DEFAULT_MODEL) {
  const batSource = generateQwenWindowsInstallerBat(model);
  const bytes = new TextEncoder().encode(batSource);
  const dataUrl = `data:application/octet-stream;base64,${uint8ArrayToBase64(bytes)}`;
  return {
    filename: QWEN_INSTALLER_BAT_FILENAME,
    batSource,
    bytes,
    dataUrl
  };
}

export function buildQwenInstallerZipPayload(model = QWEN_DEFAULT_MODEL) {
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  const batSource = generateQwenWindowsInstallerBat(safeModel);
  const readme = [
    'Gemini Nano Computer Use - Qwen 2.5 VL 1-Step Setup',
    '',
    '手順:',
    '1. この ZIP ファイルをすべて展開（解凍）してください。',
    `2. 展開したフォルダ内の「${QWEN_INSTALLER_BAT_FILENAME}」をダブルクリックして実行してください。`,
    `3. Ollama と「${safeModel}」の導入が完了すると、Chrome 拡張機能のサイドパネルが自動的に利用可能になります。`
  ].join('\r\n') + '\r\n';

  const bytes = buildZipBytes([
    { name: QWEN_INSTALLER_BAT_FILENAME, data: batSource },
    { name: 'README.txt', data: readme }
  ]);
  const dataUrl = `data:application/zip;base64,${uint8ArrayToBase64(bytes)}`;
  return {
    filename: QWEN_INSTALLER_ZIP_FILENAME,
    bytes,
    dataUrl
  };
}

const OPENVINO_SERVER_PY_SOURCE = `import argparse, base64, io, json, os, re, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MODEL_REPO_MAP = {
    "qwen2.5vl:3b": "llmware/Qwen2.5-VL-3B-Instruct-ov-int4-npu",
    "qwen2.5vl:7b": "OpenVINO/Qwen2.5-VL-7B-Instruct-int4-ov",
}
ROOT = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "NanoCU-OpenVINO"
MODELS_DIR = ROOT / "models"
CACHE_DIR = ROOT / "cache"
_core = None
_lock = threading.Lock()
_pipes = {}

def get_core():
    global _core
    if _core is None:
        import openvino as ov
        _core = ov.Core()
    return _core

def get_devices():
    c = get_core()
    devs = list(c.available_devices)
    names = {}
    for d in devs:
        try:
            names[d] = str(c.get_property(d, "FULL_DEVICE_NAME"))
        except Exception:
            names[d] = d
    return devs, names

def model_dir(tag):
    return MODELS_DIR / re.sub(r"[^a-zA-Z0-9._-]+", "_", tag or "qwen2.5vl:3b")

def installed_models():
    out = []
    for t in MODEL_REPO_MAP:
        d = model_dir(t)
        if d.exists() and (any(d.glob("*.xml")) or (d / "openvino_model.xml").exists()):
            out.append({"name": t, "model": t, "path": str(d)})
    return out

def resolve_dev(req, avail):
    r = (req or "NPU").upper()
    if r in ("NPU", "GPU", "CPU"):
        if r in avail:
            return r
        for d in avail:
            if d.upper().startswith(r):
                return d
    raise RuntimeError(f"Requested OpenVINO device '{r}' is not available (detected: {avail}). External CUDA GPUs are never used.")

def get_pipe(tag, dev):
    d = model_dir(tag)
    if not d.exists() or not any(d.glob("*.xml")):
        raise FileNotFoundError(f"Model '{tag}' not downloaded at {d}")
    with _lock:
        if (tag, dev) in _pipes:
            return _pipes[(tag, dev)]
        import openvino_genai as ov_genai
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        try:
            p = ov_genai.VLMPipeline(str(d), dev, CACHE_DIR=str(CACHE_DIR), MAX_PROMPT_LEN=4096, MIN_RESPONSE_LEN=256)
        except TypeError:
            p = ov_genai.VLMPipeline(str(d), dev)
        _pipes[(tag, dev)] = p
        return p

def decode_img(b64, max_edge=512):
    import numpy as np, openvino as ov
    from PIL import Image
    cleaned = re.sub(r"^data:[^;]+;base64,", "", str(b64 or "").strip(), flags=re.IGNORECASE)
    img = Image.open(io.BytesIO(base64.b64decode(cleaned))).convert("RGB")
    if max(img.size) > max_edge:
        img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    arr = np.asarray(img, dtype=np.uint8)
    if arr.ndim == 3:
        arr = np.expand_dims(arr, axis=0)
    return ov.Tensor(arr)

def pull_repo(tag, cb=None):
    from huggingface_hub import snapshot_download
    repo = MODEL_REPO_MAP.get(tag) or MODEL_REPO_MAP["qwen2.5vl:3b"]
    dest = model_dir(tag)
    dest.mkdir(parents=True, exist_ok=True)
    if cb: cb({"status": f"downloading {repo}", "completed": 10, "total": 100})
    snapshot_download(repo_id=repo, local_dir=str(dest))
    if cb: cb({"status": "success", "completed": 100, "total": 100})

class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        orig = self.headers.get("Origin") or "*"
        self.send_header("Access-Control-Allow-Origin", orig if orig.startswith(("chrome-extension://", "http://localhost", "http://127.0.0.1")) else "http://127.0.0.1")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
    def _json(self, code, data):
        b = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code); self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()
    def do_GET(self):
        if self.path in ("/api/tags", "/api/health"):
            try:
                devs, names = get_devices()
                self._json(200, {"ok": True, "backend": "openvino_genai", "devices": devs, "deviceNames": names, "defaultDevice": self.server.default_device, "models": installed_models()})
            except Exception as e:
                self._json(500, {"ok": False, "error": str(e)})
            return
        self._json(404, {"error": "Not found"})
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or "0")
        body = json.loads((self.rfile.read(n) if n > 0 else b"{}").decode("utf-8"))
        if self.path == "/api/pull":
            tag = str(body.get("name") or "qwen2.5vl:3b")
            self.send_response(200); self._cors()
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8"); self.end_headers()
            def emit(o): self.wfile.write((json.dumps(o, ensure_ascii=False) + "\\n").encode("utf-8")); self.wfile.flush()
            try:
                emit({"status": "pulling manifest", "completed": 0, "total": 100})
                pull_repo(tag, emit)
            except Exception as e:
                emit({"error": str(e)})
            return
        if self.path == "/api/chat":
            tag = str(body.get("model") or "qwen2.5vl:3b")
            opts = body.get("options") or {}
            req_dev = str(opts.get("device") or self.server.default_device or "NPU")
            msgs = body.get("messages") or []
            try:
                devs, _ = get_devices()
                dev = resolve_dev(req_dev, devs)
                pipe = get_pipe(tag, dev)
                tensors = [decode_img(b) for m in msgs for b in (m.get("images") or [])]
                parts = [f"[{(m.get('role') or 'user').upper()}]\\n{str(m.get('content') or '').strip()}" for m in msgs if str(m.get("content") or "").strip()]
                prompt = "\\n\\n".join(parts)
                if tensors and "<image>" not in prompt:
                    prompt = ("\\n".join(["<image>"] * len(tensors))) + "\\n" + prompt
                with _lock:
                    if tensors:
                        try: res = pipe.generate(prompt, images=tensors, max_new_tokens=int(opts.get("num_predict") or 384))
                        except TypeError: res = pipe.generate(prompt, image=tensors[0], max_new_tokens=int(opts.get("num_predict") or 384))
                    else:
                        res = pipe.generate(prompt, max_new_tokens=int(opts.get("num_predict") or 384))
                txt = res.texts[0] if hasattr(res, "texts") and res.texts else str(res)
                self._json(200, {"model": tag, "backend": "openvino_genai", "device": dev, "message": {"role": "assistant", "content": txt}, "done": True})
            except Exception as e:
                self._json(400 if "not available" in str(e).lower() else 500, {"error": str(e)})
            return
        self._json(404, {"error": "Not found"})

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=11435)
    ap.add_argument("--device", default="NPU")
    a = ap.parse_args()
    MODELS_DIR.mkdir(parents=True, exist_ok=True); CACHE_DIR.mkdir(parents=True, exist_ok=True)
    devs, names = get_devices()
    print(f"NanoCU OpenVINO listening on http://127.0.0.1:{a.port} | default={a.device} | devices={devs} | {names}", flush=True)
    s = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    s.default_device = a.device.upper()
    s.serve_forever()

if __name__ == "__main__":
    main()
`;

export function generateOpenVinoNpuLauncherBat(model = QWEN_DEFAULT_MODEL, device = 'NPU') {
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  const safeDevice = String(device || 'NPU').toUpperCase() === 'GPU' ? 'GPU' : 'NPU';
  const hfRepo =
    safeModel === 'qwen2.5vl:7b'
      ? 'OpenVINO/Qwen2.5-VL-7B-Instruct-int4-ov'
      : 'llmware/Qwen2.5-VL-3B-Instruct-ov-int4-npu';
  const modelDirName = safeModel === 'qwen2.5vl:7b' ? 'qwen2.5vl_7b' : 'qwen2.5vl_3b';
  const serverB64 = uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_SERVER_PY_SOURCE));

  const lines = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal EnableExtensions',
    `title Gemini Nano Computer Use - OpenVINO ${safeDevice} Runtime (${safeModel})`,
    'echo ============================================================',
    'echo  OpenVINO GenAI Local VLM Server (No External GPU Fallback)',
    `echo  Target Device: ${safeDevice}`,
    `echo  Target Model : ${safeModel}`,
    'echo ============================================================',
    'echo.',
    'set "OV_ROOT=%LocalAppData%\\NanoCU-OpenVINO"',
    'set "VENV_DIR=%OV_ROOT%\\venv"',
    'set "SERVER_PY=%OV_ROOT%\\openvino-vlm-server.py"',
    `set "MODEL_DIR=%OV_ROOT%\\models\\${modelDirName}"`,
    'if not exist "%OV_ROOT%" mkdir "%OV_ROOT%"',
    'echo [1/4] Writing local OpenVINO server script...',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "[IO.File]::WriteAllBytes('%SERVER_PY%', [Convert]::FromBase64String('${serverB64}'))"`,
    'if errorlevel 1 (',
    '  echo [ERROR] Failed to write server script.',
    '  pause',
    '  exit /b 1',
    ')',
    'if not exist "%VENV_DIR%\\Scripts\\python.exe" (',
    '  echo [2/4] Creating local Python virtual environment...',
    '  where uv >nul 2>&1',
    '  if not errorlevel 1 (',
    '    uv venv "%VENV_DIR%" --python 3.12',
    '  ) else (',
    '    python -m venv "%VENV_DIR%"',
    '  )',
    ')',
    'if not exist "%VENV_DIR%\\Scripts\\python.exe" (',
    '  echo [ERROR] Python 3.10+ (or uv) is required to run OpenVINO NPU runtime.',
    '  pause',
    '  exit /b 1',
    ')',
    'echo [3/4] Checking/Installing OpenVINO GenAI packages (no admin required)...',
    '"%VENV_DIR%\\Scripts\\python.exe" -c "import openvino_genai, PIL, huggingface_hub" >nul 2>&1',
    'if errorlevel 1 (',
    '  where uv >nul 2>&1',
    '  if not errorlevel 1 (',
    '    uv pip install --python "%VENV_DIR%\\Scripts\\python.exe" --upgrade openvino openvino-genai pillow huggingface_hub',
    '  ) else (',
    '    "%VENV_DIR%\\Scripts\\python.exe" -m pip install --upgrade pip openvino openvino-genai pillow huggingface_hub',
    '  )',
    ')',
    'if not exist "%MODEL_DIR%\\openvino_language_model.xml" (',
    `  echo Downloading NPU-optimized model (${hfRepo})...`,
    `  "%VENV_DIR%\\Scripts\\python.exe" -c "from huggingface_hub import snapshot_download; snapshot_download(repo_id='${hfRepo}', local_dir=r'%MODEL_DIR%')"`,
    '  if errorlevel 1 (',
    '    echo [ERROR] Model download failed.',
    '    pause',
    '    exit /b 1',
    '  )',
    ')',
    `echo [4/4] Starting OpenVINO server on http://127.0.0.1:11435 (device=${safeDevice})...`,
    `"%VENV_DIR%\\Scripts\\python.exe" "%SERVER_PY%" --port 11435 --device ${safeDevice}`,
    'pause'
  ];
  return lines.join('\r\n') + '\r\n';
}

export function generateOpenVinoPowerShellOneLiner(model = QWEN_DEFAULT_MODEL, device = 'NPU') {
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  const safeDevice = String(device || 'NPU').toUpperCase() === 'GPU' ? 'GPU' : 'NPU';
  const hfRepo =
    safeModel === 'qwen2.5vl:7b'
      ? 'OpenVINO/Qwen2.5-VL-7B-Instruct-int4-ov'
      : 'llmware/Qwen2.5-VL-3B-Instruct-ov-int4-npu';
  const modelDirName = safeModel === 'qwen2.5vl:7b' ? 'qwen2.5vl_7b' : 'qwen2.5vl_3b';
  const serverB64 = uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_SERVER_PY_SOURCE));

  return [
    '$r="$env:LocalAppData\\NanoCU-OpenVINO"; New-Item -ItemType Directory -Force $r | Out-Null;',
    `$sp="$r\\openvino-vlm-server.py"; [IO.File]::WriteAllBytes($sp,[Convert]::FromBase64String('${serverB64}'));`,
    '$v="$r\\venv"; if(!(Test-Path "$v\\Scripts\\python.exe")){ if(Get-Command uv -ErrorAction SilentlyContinue){ uv venv $v --python 3.12 } else { python -m venv $v } };',
    '& "$v\\Scripts\\python.exe" -m pip install --upgrade openvino openvino-genai pillow huggingface_hub;',
    `$md="$r\\models\\${modelDirName}"; if(!(Test-Path "$md\\openvino_language_model.xml")){ & "$v\\Scripts\\python.exe" -c "from huggingface_hub import snapshot_download; snapshot_download(repo_id='${hfRepo}', local_dir=r'$md')" };`,
    `& "$v\\Scripts\\python.exe" $sp --port 11435 --device ${safeDevice}`
  ].join(' ');
}

export function buildOpenVinoLauncherBatPayload(model = QWEN_DEFAULT_MODEL, device = 'NPU') {
  const batSource = generateOpenVinoNpuLauncherBat(model, device);
  const bytes = new TextEncoder().encode(batSource);
  const dataUrl = `data:application/octet-stream;base64,${uint8ArrayToBase64(bytes)}`;
  return {
    filename: OPENVINO_LAUNCHER_BAT_FILENAME,
    batSource,
    bytes,
    dataUrl
  };
}

export function buildOpenVinoLauncherZipPayload(model = QWEN_DEFAULT_MODEL, device = 'NPU') {
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  const safeDevice = String(device || 'NPU').toUpperCase() === 'GPU' ? 'GPU' : 'NPU';
  const batSource = generateOpenVinoNpuLauncherBat(safeModel, safeDevice);
  const readme = [
    `Gemini Nano Computer Use - OpenVINO ${safeDevice} 1-Step Launcher`,
    '',
    '手順:',
    '1. この ZIP ファイルをすべて展開（解凍）してください。',
    `2. 展開したフォルダ内の「${OPENVINO_LAUNCHER_BAT_FILENAME}」をダブルクリックして実行してください。`,
    `3. ローカル (127.0.0.1:11435) で OpenVINO GenAI (${safeDevice}) が起動すると、外部 GPU を使わずに Qwen 2.5 VL を実行できます。`
  ].join('\r\n') + '\r\n';

  const bytes = buildZipBytes([
    { name: OPENVINO_LAUNCHER_BAT_FILENAME, data: batSource },
    { name: 'README.txt', data: readme }
  ]);
  const dataUrl = `data:application/zip;base64,${uint8ArrayToBase64(bytes)}`;
  return {
    filename: OPENVINO_LAUNCHER_ZIP_FILENAME,
    bytes,
    dataUrl
  };
}

export function isPendingDownloadDanger(danger) {
  return Boolean(danger && danger !== 'safe' && danger !== 'accepted' && danger !== 'deepScannedSafe');
}

export async function startMonitoredChromeDownload({
  downloadsApi,
  url,
  filename,
  saveAs = true,
  conflictAction = 'uniquify',
  timeoutMs = 180000,
  onStarted,
  onDanger,
  onComplete,
  onInterrupted
} = {}) {
  if (typeof downloadsApi?.download !== 'function') {
    throw new Error('chrome.downloads.download API が利用できません。');
  }

  let downloadId = null;
  let settled = false;
  let dangerHandled = false;
  let latestFilename = filename || '';
  let timeoutId = null;
  const bufferedDeltas = [];

  const cleanup = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (typeof downloadsApi.onChanged?.removeListener === 'function') {
      downloadsApi.onChanged.removeListener(onChangedListener);
    }
  };

  const handleState = async ({ state, danger, error, filename: nextFilename }) => {
    if (nextFilename) {
      latestFilename = nextFilename;
    }
    if (settled) return;

    if (state === 'complete') {
      settled = true;
      cleanup();
      onComplete?.({ downloadId, filename: latestFilename });
      return;
    }

    if (state === 'interrupted') {
      settled = true;
      cleanup();
      const errCode = error || 'INTERRUPTED';
      onInterrupted?.({
        downloadId,
        error: errCode,
        canceled: errCode === 'USER_CANCELED'
      });
      return;
    }

    if (!dangerHandled && isPendingDownloadDanger(danger)) {
      dangerHandled = true;
      let acceptPromptShown = false;
      let acceptError = '';
      if (typeof downloadsApi.acceptDanger === 'function') {
        try {
          await downloadsApi.acceptDanger(downloadId);
          acceptPromptShown = true;
        } catch (err) {
          acceptError = err?.message || String(err);
        }
      }
      if (!settled) {
        onDanger?.({
          downloadId,
          danger,
          acceptPromptShown,
          acceptError
        });
      }
    }
  };

  const onChangedListener = (delta) => {
    if (!delta) return;
    if (downloadId === null) {
      bufferedDeltas.push(delta);
      return;
    }
    if (delta.id !== downloadId) return;
    handleState({
      state: delta.state?.current,
      danger: delta.danger?.current,
      error: delta.error?.current,
      filename: delta.filename?.current
    });
  };

  if (typeof downloadsApi.onChanged?.addListener === 'function') {
    downloadsApi.onChanged.addListener(onChangedListener);
  }

  try {
    downloadId = await downloadsApi.download({
      url,
      filename,
      conflictAction,
      saveAs
    });
  } catch (err) {
    cleanup();
    throw err;
  }

  if (typeof downloadId !== 'number') {
    cleanup();
    throw new Error('ダウンロードを開始できませんでした。');
  }

  if (timeoutMs > 0) {
    timeoutId = setTimeout(cleanup, timeoutMs);
  }

  onStarted?.({ downloadId, filename: latestFilename });

  for (const delta of bufferedDeltas) {
    if (delta.id === downloadId) {
      await handleState({
        state: delta.state?.current,
        danger: delta.danger?.current,
        error: delta.error?.current,
        filename: delta.filename?.current
      });
    }
  }

  if (!settled && typeof downloadsApi.search === 'function') {
    downloadsApi
      .search({ id: downloadId })
      .then((items) => {
        const item = Array.isArray(items) ? items[0] : null;
        if (item && !settled) {
          handleState({
            state: item.state,
            danger: item.danger,
            error: item.error,
            filename: item.filename
          });
        }
      })
      .catch(() => {});
  }

  return {
    downloadId,
    cancelMonitor: cleanup
  };
}

function stripDataUrlPrefix(dataUrl = '') {
  return String(dataUrl || '').replace(/^data:[^;]+;base64,/i, '');
}

async function imageInputToBase64(value) {
  if (!value) return '';
  if (typeof value === 'string') {
    return stripDataUrlPrefix(value);
  }
  if (value instanceof Uint8Array) {
    return uint8ArrayToBase64(value);
  }
  if (typeof value.arrayBuffer === 'function') {
    const buf = await value.arrayBuffer();
    return uint8ArrayToBase64(new Uint8Array(buf));
  }
  return '';
}

function modelMatchesTag(installedName = '', targetModel = '') {
  const installed = String(installedName || '').toLowerCase();
  const target = String(targetModel || '').toLowerCase();
  if (!installed || !target) return false;
  if (installed === target) return true;
  if (!target.includes(':') && installed === `${target}:latest`) return true;
  return false;
}

/**
 * Local Qwen 2.5 VL client backed by loopback Ollama (`http://127.0.0.1:11434`).
 * Mirrors NanoClient's interface (`checkAvailability`, `initialize`, `decideAction`, `destroy`).
 */
export class QwenLocalClient {
  constructor({
    endpoint = QWEN_DEFAULT_ENDPOINT,
    openvinoEndpoint = OPENVINO_DEFAULT_ENDPOINT,
    model = QWEN_DEFAULT_MODEL,
    inferenceEngine = INFERENCE_ENGINES.AUTO,
    deviceDetection = null,
    fetchImpl = globalThis.fetch
  } = {}) {
    this.endpoint = validateLocalOllamaEndpoint(endpoint);
    this.openvinoEndpoint = validateLocalOllamaEndpoint(openvinoEndpoint);
    this.model = String(model || QWEN_DEFAULT_MODEL);
    this.inferenceEngine = inferenceEngine || INFERENCE_ENGINES.AUTO;
    this.deviceDetection = deviceDetection || null;
    this.fetch = typeof fetchImpl === 'function' ? fetchImpl.bind(globalThis) : null;
    this.systemPrompt = SYSTEM_PROMPT;
    this.multimodalEnabled = true;
    this.apiVariant = 'OllamaQwen25VL';
    this.activeAbortController = null;
  }

  configure({ endpoint, openvinoEndpoint, model, inferenceEngine, deviceDetection } = {}) {
    if (endpoint !== undefined) {
      this.endpoint = validateLocalOllamaEndpoint(endpoint);
    }
    if (openvinoEndpoint !== undefined) {
      this.openvinoEndpoint = validateLocalOllamaEndpoint(openvinoEndpoint);
    }
    if (model !== undefined && model) {
      this.model = String(model);
    }
    if (inferenceEngine !== undefined && inferenceEngine) {
      this.inferenceEngine = String(inferenceEngine);
    }
    if (deviceDetection !== undefined) {
      this.deviceDetection = deviceDetection;
    }
  }

  _resolveExecutionPlan() {
    return resolveInferenceExecution({
      requestedEngine: this.inferenceEngine,
      detection: this.deviceDetection
    });
  }

  async checkOpenVinoAvailability({ targetDevice = 'NPU', signal } = {}) {
    const devLabel = targetDevice === 'GPU' ? 'CPU内蔵 GPU' : targetDevice;
    if (!this.fetch) {
      return {
        supported: false,
        reachable: false,
        hasTargetDevice: false,
        modelInstalled: false,
        status: 'needs_npu_runtime',
        backend: 'openvino',
        activeDevice: targetDevice,
        multimodal: false,
        model: this.model,
        message: 'この環境ではローカル通信 (fetch) が利用できません。'
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener?.('abort', onExternalAbort, { once: true });

    try {
      const resp = await this.fetch(`${this.openvinoEndpoint}/api/tags`, {
        method: 'GET',
        signal: controller.signal
      });
      if (!resp.ok) {
        return {
          supported: true,
          reachable: false,
          hasTargetDevice: false,
          modelInstalled: false,
          status: 'needs_npu_runtime',
          backend: 'openvino',
          activeDevice: targetDevice,
          multimodal: false,
          model: this.model,
          message: `OpenVINO ${devLabel} ランタイムからエラー (${resp.status}) が返りました。`
        };
      }
      const data = await resp.json();
      const devices = Array.isArray(data?.devices) ? data.devices : [];
      const hasTargetDevice = devices.some((d) => String(d).toUpperCase().startsWith(targetDevice.toUpperCase()));
      const models = Array.isArray(data?.models) ? data.models : [];
      const modelInstalled = models.some((m) => modelMatchesTag(m?.name || m?.model, this.model));

      if (!hasTargetDevice) {
        return {
          supported: true,
          reachable: true,
          hasTargetDevice: false,
          modelInstalled,
          devices,
          deviceNames: data?.deviceNames || {},
          status: 'device_missing',
          backend: 'openvino',
          activeDevice: targetDevice,
          multimodal: false,
          model: this.model,
          message: `OpenVINO ランタイムで ${devLabel} (${targetDevice}) が認識されていません（検出: ${devices.join(', ') || 'なし'}）。外部 GPU へはフォールバックしません。`
        };
      }

      if (modelInstalled) {
        return {
          supported: true,
          reachable: true,
          hasTargetDevice: true,
          modelInstalled: true,
          devices,
          deviceNames: data?.deviceNames || {},
          status: 'available',
          backend: 'openvino',
          activeDevice: targetDevice,
          multimodal: true,
          model: this.model,
          message: `Qwen 2.5 VL (${this.model} / OpenVINO ${targetDevice}) が利用可能です（外部 GPU 未使用）。`
        };
      }

      return {
        supported: true,
        reachable: true,
        hasTargetDevice: true,
        modelInstalled: false,
        devices,
        deviceNames: data?.deviceNames || {},
        status: 'downloadable',
        backend: 'openvino',
        activeDevice: targetDevice,
        multimodal: true,
        model: this.model,
        message: `OpenVINO (${targetDevice}) 起動中 — 「${this.model}」を取得して利用できます。`
      };
    } catch {
      return {
        supported: true,
        reachable: false,
        hasTargetDevice: false,
        modelInstalled: false,
        status: 'needs_npu_runtime',
        backend: 'openvino',
        activeDevice: targetDevice,
        multimodal: false,
        model: this.model,
        message: `${devLabel} 用の OpenVINO ランタイム (127.0.0.1:11435) が未起動です。「${devLabel} ランタイム (.bat)」から起動してください（外部 GPU は使用しません）。`
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onExternalAbort);
    }
  }

  async checkAvailability({ signal } = {}) {
    const resolved = this._resolveExecutionPlan();

    if (resolved.requiresOpenVino) {
      const ovRes = await this.checkOpenVinoAvailability({
        targetDevice: resolved.openvinoDevice || 'NPU',
        signal
      });
      return {
        ...ovRes,
        effectiveEngine: resolved.effectiveEngine
      };
    }

    if (resolved.effectiveEngine === INFERENCE_ENGINES.GPU_INTEGRATED) {
      const ovRes = await this.checkOpenVinoAvailability({ targetDevice: 'GPU', signal });
      if (ovRes.reachable && ovRes.hasTargetDevice) {
        return {
          ...ovRes,
          effectiveEngine: resolved.effectiveEngine
        };
      }
    }

    if (!this.fetch) {
      return {
        supported: false,
        status: 'needs_ollama',
        backend: 'ollama',
        effectiveEngine: resolved.effectiveEngine,
        multimodal: false,
        model: this.model,
        message: 'この環境ではローカル通信 (fetch) が利用できません。'
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener?.('abort', onExternalAbort, { once: true });

    try {
      const resp = await this.fetch(`${this.endpoint}/api/tags`, {
        method: 'GET',
        signal: controller.signal
      });

      if (resp.status === 403) {
        return {
          supported: true,
          status: 'cors_blocked',
          backend: 'ollama',
          effectiveEngine: resolved.effectiveEngine,
          multimodal: true,
          model: this.model,
          message: 'Ollama は起動していますが、Chrome 拡張からのアクセス許可 (OLLAMA_ORIGINS) が未設定です。「1ステップ導入」から設定してください。'
        };
      }

      if (!resp.ok) {
        return {
          supported: true,
          status: 'needs_ollama',
          backend: 'ollama',
          effectiveEngine: resolved.effectiveEngine,
          multimodal: false,
          model: this.model,
          message: `ローカル Ollama からエラー応答 (${resp.status}) が返りました。`
        };
      }

      const data = await resp.json();
      const models = Array.isArray(data?.models) ? data.models : [];
      const installed = models.some((m) => modelMatchesTag(m?.name || m?.model, this.model));

      if (installed) {
        return {
          supported: true,
          status: 'available',
          backend: 'ollama',
          effectiveEngine: resolved.effectiveEngine,
          multimodal: true,
          model: this.model,
          installedModels: models.map((m) => m?.name).filter(Boolean),
          message: `Qwen 2.5 VL (${this.model}) が利用可能です。`
        };
      }

      return {
        supported: true,
        status: 'downloadable',
        backend: 'ollama',
        effectiveEngine: resolved.effectiveEngine,
        multimodal: true,
        model: this.model,
        installedModels: models.map((m) => m?.name).filter(Boolean),
        message: `Ollama 起動中 — 「${this.model}」を1クリックでインストールできます。`
      };
    } catch {
      return {
        supported: true,
        status: 'needs_ollama',
        backend: 'ollama',
        effectiveEngine: resolved.effectiveEngine,
        multimodal: false,
        model: this.model,
        message: 'ローカル Ollama が見つかりません。「1ステップ導入」で Ollama と Qwen 2.5 VL をまとめて導入できます。'
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onExternalAbort);
    }
  }

  async installModel({ model = this.model, backend, onDownloadProgress, signal } = {}) {
    if (!this.fetch) {
      throw new Error('fetch が利用できないためモデルをインストールできません。');
    }
    const targetModel = String(model || this.model);
    this.model = targetModel;
    const resolved = this._resolveExecutionPlan();
    const useOpenVino = backend === 'openvino' || resolved.requiresOpenVino;
    const baseUrl = useOpenVino ? this.openvinoEndpoint : this.endpoint;

    const resp = await this.fetch(`${baseUrl}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: targetModel, stream: true }),
      signal
    });

    if (resp.status === 403) {
      throw new Error('Ollama が Chrome 拡張からの接続を拒否しました (403)。「1ステップ導入」または OLLAMA_ORIGINS の設定を行ってください。');
    }
    if (!resp.ok) {
      throw new Error(`モデルダウンロードに失敗しました (HTTP ${resp.status})。`);
    }

    if (!resp.body || typeof resp.body.getReader !== 'function') {
      const text = await resp.text();
      if (text.includes('"error"')) {
        throw new Error(text);
      }
      onDownloadProgress?.(100, 'インストール完了');
      return { ok: true, model: targetModel };
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let lastPercent = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (parsed.error) {
          throw new Error(parsed.error);
        }
        if (Number.isFinite(parsed.total) && parsed.total > 0 && Number.isFinite(parsed.completed)) {
          lastPercent = Math.max(0, Math.min(99, Math.round((parsed.completed / parsed.total) * 100)));
        } else if (parsed.status === 'success') {
          lastPercent = 100;
        }
        onDownloadProgress?.(lastPercent, parsed.status || '');
      }
    }

    if (buffer.trim()) {
      try {
        const last = JSON.parse(buffer.trim());
        if (last.error) throw new Error(last.error);
      } catch (err) {
        if (err instanceof Error && !err.message.includes('JSON')) throw err;
      }
    }

    onDownloadProgress?.(100, 'success');
    return { ok: true, model: targetModel };
  }

  async initialize({
    useVision = true,
    systemPrompt = SYSTEM_PROMPT,
    inferenceEngine,
    deviceDetection,
    onDownloadProgress,
    signal
  } = {}) {
    this.systemPrompt = systemPrompt || SYSTEM_PROMPT;
    this.multimodalEnabled = Boolean(useVision);
    this.configure({ inferenceEngine, deviceDetection });

    const status = await this.checkAvailability({ signal });
    if (
      status.status === 'needs_ollama' ||
      status.status === 'cors_blocked' ||
      status.status === 'needs_npu_runtime' ||
      status.status === 'device_missing'
    ) {
      throw new Error(status.message);
    }
    if (status.status === 'downloadable') {
      await this.installModel({
        model: this.model,
        backend: status.backend,
        onDownloadProgress,
        signal
      });
    }

    const resolvedInference = this._resolveExecutionPlan();
    this.apiVariant = status.backend === 'openvino' ? 'OpenVinoQwen25VL' : 'OllamaQwen25VL';

    return {
      multimodal: this.multimodalEnabled,
      apiVariant: this.apiVariant,
      model: this.model,
      backend: status.backend || 'ollama',
      activeDevice: status.activeDevice || null,
      inferenceEngine: resolvedInference.effectiveEngine
    };
  }

  async decideAction({ promptText, image = null, referenceImages = [], signal } = {}) {
    if (!this.fetch) {
      throw new Error('fetch が利用できません。');
    }

    this.activeAbortController?.abort();
    const controller = new AbortController();
    this.activeAbortController = controller;
    const onAbort = () => controller.abort();
    signal?.addEventListener?.('abort', onAbort, { once: true });

    const useImage = Boolean(image && this.multimodalEnabled);
    const mainImgBase64 = useImage ? await imageInputToBase64(image) : '';
    const refImgList = [];

    if (this.multimodalEnabled && Array.isArray(referenceImages)) {
      for (const ref of referenceImages) {
        const b64 = await imageInputToBase64(ref?.blob || ref?.value || ref?.dataUrl);
        if (b64) {
          refImgList.push({
            index: ref.index ?? refImgList.length + 1,
            name: ref.name || `image-${refImgList.length + 1}`,
            stepHint: ref.stepHint || '',
            base64: b64
          });
        }
      }
    }

    const resolvedInference = this._resolveExecutionPlan();
    let useOpenVino = resolvedInference.requiresOpenVino;
    let activeDevice = resolvedInference.openvinoDevice;

    if (!useOpenVino && resolvedInference.effectiveEngine === INFERENCE_ENGINES.GPU_INTEGRATED) {
      const ovProbe = await this.checkOpenVinoAvailability({ targetDevice: 'GPU', signal });
      if (ovProbe.reachable && ovProbe.hasTargetDevice) {
        useOpenVino = true;
        activeDevice = 'GPU';
      }
    }

    const buildBody = ({ includeMain, includeRefs, format }) => {
      const images = [];
      let content = promptText;
      if (includeMain && mainImgBase64) {
        images.push(mainImgBase64);
      }
      if (includeRefs && refImgList.length > 0) {
        const notes = refImgList
          .map((r) => `・画像#${images.push(r.base64)}: 手順書画像「${r.name}」${r.stepHint ? ` (${r.stepHint})` : ''}`)
          .join('\n');
        content = `${content}\n\n【添付画像対応表】\n${includeMain && mainImgBase64 ? '・画像#1: 現在のブラウザ画面スクリーンショット\n' : ''}${notes}`;
      }

      const userMsg = { role: 'user', content };
      if (images.length > 0) {
        userMsg.images = images;
      }

      const options = useOpenVino
        ? { temperature: 0.1, device: activeDevice || 'NPU' }
        : { temperature: 0.1, ...resolvedInference.ollamaOptions };

      return {
        model: this.model,
        stream: false,
        format,
        options,
        messages: [
          { role: 'system', content: this.systemPrompt },
          userMsg
        ]
      };
    };

    const targetEndpoint = useOpenVino ? this.openvinoEndpoint : this.endpoint;

    const callChat = async (body) => {
      const resp = await this.fetch(`${targetEndpoint}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        const label = useOpenVino ? `OpenVINO (${activeDevice})` : 'Ollama API';
        const err = new Error(`${label} エラー (${resp.status}): ${errText || resp.statusText}`);
        err.status = resp.status;
        throw err;
      }
      const data = await resp.json();
      return String(data?.message?.content || data?.response || '');
    };

    try {
      let rawText;
      let usedConstraint = true;
      let usedVision = Boolean(mainImgBase64 || refImgList.length > 0);

      try {
        rawText = await callChat(
          buildBody({
            includeMain: Boolean(mainImgBase64),
            includeRefs: refImgList.length > 0,
            format: ACTION_RESPONSE_SCHEMA
          })
        );
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        // Fallback 1: plain `format: "json"` instead of full JSON schema object
        try {
          usedConstraint = false;
          rawText = await callChat(
            buildBody({
              includeMain: Boolean(mainImgBase64),
              includeRefs: refImgList.length > 0,
              format: 'json'
            })
          );
        } catch (err2) {
          if (err2?.name === 'AbortError' || signal?.aborted) throw err2;
          // Fallback 2: drop reference images, keep main screenshot
          if (mainImgBase64 && refImgList.length > 0) {
            try {
              rawText = await callChat(
                buildBody({ includeMain: true, includeRefs: false, format: 'json' })
              );
              usedVision = true;
            } catch (err3) {
              if (err3?.name === 'AbortError' || signal?.aborted) throw err3;
              usedVision = false;
              rawText = await callChat(
                buildBody({ includeMain: false, includeRefs: false, format: 'json' })
              );
            }
          } else if (usedVision) {
            usedVision = false;
            rawText = await callChat(
              buildBody({ includeMain: false, includeRefs: false, format: 'json' })
            );
          } else {
            throw err2;
          }
        }
      }

      const action = parseActionResponse(rawText);
      return {
        action,
        rawText,
        usage: {
          inputUsage: null,
          inputQuota: null,
          usedConstraint,
          usedVision,
          provider: 'qwen2.5-vl',
          backend: useOpenVino ? 'openvino' : 'ollama',
          activeDevice: useOpenVino ? activeDevice : null,
          inferenceEngine: resolvedInference.effectiveEngine
        }
      };
    } finally {
      signal?.removeEventListener?.('abort', onAbort);
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  async destroy() {
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {
        // Ignore
      }
      this.activeAbortController = null;
    }
  }
}
