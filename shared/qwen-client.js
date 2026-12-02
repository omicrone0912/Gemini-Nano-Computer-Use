import { ACTION_RESPONSE_SCHEMA, parseActionResponse } from './action-schema.js';
import { INFERENCE_ENGINES, MSG_TYPES, QWEN_USAGE_MODES } from './constants.js';
import {
  OPENVINO_DEFAULT_ENDPOINT,
  resolveInferenceExecution
} from './inference-device.js';
import { buildZipBytes } from './office-parser.js';
import { uint8ArrayToBase64 } from './pdf-parser.js';
import { ACTION_OUTPUT_INSTRUCTION, SYSTEM_PROMPT } from './prompt-builder.js';

export { OPENVINO_DEFAULT_ENDPOINT };
export const QWEN_DEFAULT_ENDPOINT = 'http://127.0.0.1:11434';
export const QWEN_DEFAULT_MODEL = 'qwen2.5vl:3b';
export const QWEN_INSTALLER_BAT_FILENAME = 'install-qwen25vl.bat';
export const QWEN_INSTALLER_ZIP_FILENAME = 'install-qwen25vl.zip';
export const OPENVINO_LAUNCHER_BAT_FILENAME = 'start-openvino-npu.bat';
export const OPENVINO_LAUNCHER_ZIP_FILENAME = 'start-openvino-npu.zip';
export const OPENVINO_NATIVE_HOST_NAME = 'com.nanocu.openvino_host';
export const OPENVINO_SETUP_BAT_FILENAME = 'setup-openvino-1click.bat';
export const OPENVINO_SETUP_ZIP_FILENAME = 'setup-openvino-1click.zip';
export const OPENVINO_MIN_SERVER_VERSION = 5;

export const QWEN_MODEL_OPTIONS = Object.freeze([
  { value: 'qwen2.5vl:3b', label: 'Qwen 2.5 VL 3B（軽量・推奨 約3.2GB）' },
  { value: 'qwen2.5vl:7b', label: 'Qwen 2.5 VL 7B（高精度 約6.0GB）' }
]);

export function resolveAiProvider({
  useQwenFallback = false,
  qwenUsageMode = QWEN_USAGE_MODES.FALLBACK,
  nanoStatus = 'unavailable',
  inferenceEngine = INFERENCE_ENGINES.AUTO,
  deviceDetection = null
} = {}) {
  const mode =
    qwenUsageMode === QWEN_USAGE_MODES.ALWAYS ? QWEN_USAGE_MODES.ALWAYS : QWEN_USAGE_MODES.FALLBACK;
  const isCpuOrNpu =
    inferenceEngine === INFERENCE_ENGINES.CPU ||
    inferenceEngine === INFERENCE_ENGINES.NPU;
  const isIgpu = inferenceEngine === INFERENCE_ENGINES.GPU_INTEGRATED;

  if (isIgpu) {
    const chromeRunsOnIgpu = Boolean(
      deviceDetection &&
        (deviceDetection.chromeActiveGpu?.kind === 'gpu_integrated' ||
          deviceDetection.devices?.gpu_pcie?.available === false)
    );
    if (!chromeRunsOnIgpu) {
      return {
        provider: 'qwen_local',
        useQwenNow: true,
        useQwenFallback: true,
        mode: useQwenFallback ? mode : 'engine_override',
        forcedByInferenceEngine: true
      };
    }
    if (!useQwenFallback) {
      return {
        provider: 'nano',
        useQwenNow: false,
        useQwenFallback: false,
        mode: 'disabled'
      };
    }
    return {
      provider: 'qwen_local',
      useQwenNow: true,
      useQwenFallback: true,
      mode,
      forcedByInferenceEngine: true
    };
  }

  if (isCpuOrNpu) {
    return {
      provider: 'qwen_local',
      useQwenNow: true,
      useQwenFallback: true,
      mode: useQwenFallback ? mode : 'engine_override',
      forcedByInferenceEngine: true
    };
  }

  if (!useQwenFallback) {
    return {
      provider: 'nano',
      useQwenNow: false,
      useQwenFallback: false,
      mode: 'disabled'
    };
  }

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

export function createStickyOffscreenClientAdapter({
  ensureOffscreen,
  sendMessage,
  defaultInit = {}
} = {}) {
  let stickyConfig = { ...defaultInit };
  let initialized = false;
  let cachedInit = null;

  const mergeDefined = (base, overrides = {}) => {
    const next = { ...base };
    for (const [k, v] of Object.entries(overrides || {})) {
      if (v !== undefined) {
        next[k] = v;
      }
    }
    return next;
  };

  const abortError = () => {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return err;
  };

  const sendInit = async () => {
    initialized = false;
    cachedInit = null;
    if (typeof ensureOffscreen === 'function') {
      await ensureOffscreen();
    }
    const res = await sendMessage({
      target: 'offscreen',
      type: MSG_TYPES.OFFSCREEN_NANO_INIT,
      useVision: Boolean(stickyConfig.useVision),
      systemPrompt: stickyConfig.systemPrompt || SYSTEM_PROMPT,
      provider: stickyConfig.provider || 'auto',
      useQwenFallback: Boolean(stickyConfig.useQwenFallback),
      qwenModel: stickyConfig.qwenModel,
      qwenEndpoint: stickyConfig.qwenEndpoint,
      inferenceEngine: stickyConfig.inferenceEngine,
      deviceDetection: stickyConfig.deviceDetection || null,
      systemHardware: stickyConfig.systemHardware || null
    });
    if (!res?.ok) {
      throw new Error(res?.error || 'Offscreen AI の初期化に失敗しました。');
    }
    initialized = true;
    cachedInit = {
      multimodal: Boolean(res.multimodal),
      apiVariant: res.apiVariant,
      backend: res.backend || null,
      activeDevice: res.activeDevice || null,
      inferenceEngine: res.inferenceEngine || stickyConfig.inferenceEngine || null,
      model: res.model || stickyConfig.qwenModel || null
    };
    return cachedInit;
  };

  return {
    async initialize(overrides = {}) {
      const nextProvider = overrides.provider;
      const nextEngine = overrides.inferenceEngine;
      const nextModel = overrides.qwenModel;
      const configChanged =
        (nextProvider !== undefined && nextProvider !== stickyConfig.provider) ||
        (nextEngine !== undefined && nextEngine !== stickyConfig.inferenceEngine) ||
        (nextModel !== undefined && nextModel !== stickyConfig.qwenModel);

      stickyConfig = mergeDefined(stickyConfig, overrides);

      if (initialized && cachedInit && !configChanged) {
        return cachedInit;
      }
      return sendInit();
    },

    async decideAction({ promptText, image, referenceImages = [], elementHints = null, signal } = {}) {
      if (signal?.aborted) {
        throw abortError();
      }
      const onAbort = () => {
        Promise.resolve(
          sendMessage({ target: 'offscreen', type: MSG_TYPES.OFFSCREEN_NANO_ABORT })
        ).catch(() => {});
      };
      signal?.addEventListener?.('abort', onAbort, { once: true });
      const decideMessage = {
        target: 'offscreen',
        type: MSG_TYPES.OFFSCREEN_NANO_DECIDE,
        provider: stickyConfig.provider || 'auto',
        promptText,
        rawScreenshotDataUrl: image?.rawScreenshotDataUrl || null,
        snapshot: image?.snapshot || null,
        maxImageWidth: image?.maxImageWidth || 1024,
        referenceImages: Array.isArray(referenceImages) ? referenceImages : [],
        elementHints: Array.isArray(elementHints) ? elementHints : null
      };
      try {
        if (typeof ensureOffscreen === 'function') {
          await ensureOffscreen();
        }
        let res = await sendMessage(decideMessage);
        if (res?.needsInit) {
          // The offscreen document lost its client (recreated / destroyed). Re-initialize with the
          // sticky provider instead of letting it silently fall back to Gemini Nano.
          await sendInit();
          if (signal?.aborted) {
            throw abortError();
          }
          res = await sendMessage(decideMessage);
        }
        if (!res?.ok) {
          if (res?.aborted) {
            throw abortError();
          }
          throw new Error(res?.error || 'Offscreen 推論に失敗しました。');
        }
        return {
          action: res.action,
          usage: res.usage,
          previewDataUrl: res.previewDataUrl || null
        };
      } finally {
        signal?.removeEventListener?.('abort', onAbort);
      }
    }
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
    mimeType: 'application/octet-stream',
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
    mimeType: 'application/zip',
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
SERVER_VERSION = 5
ROOT = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "NanoCU-OpenVINO"
MODELS_DIR = ROOT / "models"
CACHE_DIR = ROOT / "cache"

NPU_MAX_PROMPT = 4096
NPU_MIN_RESP = 256
NPU_DEFAULT_PROMPT = 1024
_core = None
_lock = threading.Lock()
_pipes = {}
_limits = {}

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
        if any(d.glob("*.xml")):
            out.append({"name": t, "model": t, "path": str(d)})
    return out

def resolve_dev(req, avail):
    r = (req or "NPU").upper()
    if r == "GPU":
        c = get_core()
        cands = [d for d in avail if d.upper().startswith("GPU")]
        for d in cands:
            try:
                dt = str(c.get_property(d, "DEVICE_TYPE")).upper()
                fn = str(c.get_property(d, "FULL_DEVICE_NAME")).upper()
                if "INTEGRATED" in dt and not any(x in fn for x in ("NVIDIA", "GEFORCE", "RTX", "GTX", "RADEON RX")):
                    return d
            except Exception:
                pass
        for d in cands:
            try:
                fn = str(c.get_property(d, "FULL_DEVICE_NAME")).upper()
                if not any(x in fn for x in ("NVIDIA", "GEFORCE", "RTX", "GTX", "RADEON RX")):
                    return d
            except Exception:
                return d
        raise RuntimeError(f"Integrated GPU not available in OpenVINO (detected: {avail}).")
    if r in ("NPU", "CPU"):
        if r in avail:
            return r
        for d in avail:
            if d.upper().startswith(r):
                return d
    raise RuntimeError(f"Requested OpenVINO device '{r}' is not available (detected: {avail}).")

def get_pipe(tag, dev):
    d = model_dir(tag)
    if not d.exists() or not any(d.glob("*.xml")):
        raise FileNotFoundError(f"Model '{tag}' not downloaded at {d}")
    with _lock:
        if (tag, dev) in _pipes:
            return _pipes[(tag, dev)]
        import openvino_genai as ov_genai
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        npu = dev.upper().startswith("NPU")
        cfgs = []
        if npu:
            props = {"MAX_PROMPT_LEN": NPU_MAX_PROMPT, "MIN_RESPONSE_LEN": NPU_MIN_RESP}
            cfgs += [("npu+cache", {**props, "CACHE_DIR": str(CACHE_DIR)}, NPU_MAX_PROMPT)]
        cfgs += [("cache", {"CACHE_DIR": str(CACHE_DIR)}, NPU_DEFAULT_PROMPT if npu else None), ("default", {}, NPU_DEFAULT_PROMPT if npu else None)]
        p, lim, errs = None, None, []
        for label, cfg, cl in cfgs:
            try:
                p = ov_genai.VLMPipeline(str(d), dev, **cfg)
                lim = cl
                break
            except Exception as e:
                errs.append(f"{label}: {e}")
                print(f"[OpenVINO] {label}@{dev} failed: {e}", flush=True)
        if p is None:
            raise RuntimeError(f"VLMPipeline load failed on {dev}: " + " | ".join(errs))
        _pipes[(tag, dev)] = p
        _limits[(tag, dev)] = {"max_prompt_len": lim, "max_new_tokens": NPU_MIN_RESP if npu else None}
        return p

def decode_img(b64, max_edge=512):
    import numpy as np, openvino as ov
    from PIL import Image
    cleaned = re.sub(r"^data:[^;]+;base64,", "", str(b64 or "").strip(), flags=re.IGNORECASE)
    img = Image.open(io.BytesIO(base64.b64decode(cleaned))).convert("RGB")
    if max(img.size) > max_edge:
        img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    return ov.Tensor(np.expand_dims(np.ascontiguousarray(img, dtype=np.uint8), 0))

def img_tokens(t):
    s = list(t.get_shape())
    return -(-int(s[-3]) // 28) * -(-int(s[-2]) // 28) + 2

def fmt_prompt(msgs):
    return "\\n\\n".join(f"[{(m.get('role') or 'user').upper()}]\\n{str(m.get('content') or '').strip()}" for m in msgs if str(m.get("content") or "").strip())

def count_tokens(pipe, prompt):
    try:
        return int(pipe.get_tokenizer().encode(prompt).input_ids.data.shape[-1])
    except Exception:
        return int(len(prompt) / 1.3)

def fit_prompt(pipe, msgs, budget):
    msgs = [dict(m) for m in (msgs or [])]
    prompt = fmt_prompt(msgs)
    n = count_tokens(pipe, prompt)
    if n <= budget:
        return prompt, n, False, msgs
    idx = [i for i, m in enumerate(msgs) if str(m.get("role") or "user").lower() != "system"] or list(range(len(msgs)))
    t = max(idx, key=lambda i: len(str(msgs[i].get("content") or "")))
    mark = "\\n…(省略)…\\n"
    for _ in range(6):
        c = str(msgs[t].get("content") or "")
        keep = max(200, int(len(c) * budget / max(1, n) * 0.92) - len(mark))
        if keep >= len(c):
            keep = int(len(c) * 0.85)
        head = int(keep * 0.7)
        tail = keep - head
        msgs[t]["content"] = c[:head] + mark + (c[-tail:] if tail > 0 else "")
        prompt = fmt_prompt(msgs)
        n = count_tokens(pipe, prompt)
        if n <= budget:
            break
    return prompt, n, True, msgs

def gen(pipe, text, ts, mt):
    if ts:
        try: return pipe.generate(text, images=ts, max_new_tokens=mt)
        except TypeError: return pipe.generate(text, image=ts[0], max_new_tokens=mt)
    return pipe.generate(text, max_new_tokens=mt)

def gen_roles(pipe, msgs, flat, ts, mt):
    j = lambda sys_: "\\n\\n".join(str(m.get("content") or "").strip() for m in msgs if (str(m.get("role") or "user").lower() == "system") == sys_ and str(m.get("content") or "").strip())
    s, u = j(True), j(False)
    if s and u and hasattr(pipe, "start_chat"):
        try:
            pipe.start_chat(s)
            try: return gen(pipe, u, ts, mt)
            finally: pipe.finish_chat()
        except Exception as e:
            print(f"[OpenVINO] chat mode failed: {e}", flush=True)
    return gen(pipe, flat, ts, mt)

def pull_repo(tag):
    from huggingface_hub import snapshot_download
    repo = MODEL_REPO_MAP.get(tag) or MODEL_REPO_MAP["qwen2.5vl:3b"]
    dest = model_dir(tag)
    dest.mkdir(parents=True, exist_ok=True)
    snapshot_download(repo_id=repo, local_dir=str(dest))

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
                self._json(200, {"ok": True, "serverVersion": SERVER_VERSION, "backend": "openvino_genai", "devices": devs, "deviceNames": names, "defaultDevice": self.server.default_device, "models": installed_models()})
            except Exception as e:
                self._json(500, {"ok": False, "error": str(e)})
            return
        self._json(404, {"error": "Not found"})
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or "0")
        body = json.loads((self.rfile.read(n) if n > 0 else b"{}").decode("utf-8"))
        if self.path == "/api/shutdown":
            ip = (self.client_address[0] if self.client_address else "")
            orig = self.headers.get("Origin") or ""
            orig_ok = (not orig) or orig.startswith(("chrome-extension://", "http://127.0.0.1", "http://localhost"))
            if ip not in ("127.0.0.1", "::1") or not orig_ok:
                self._json(403, {"error": "Loopback only"})
                return
            self._json(200, {"ok": True, "status": "stopping"})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        if self.path == "/api/pull":
            tag = str(body.get("name") or "qwen2.5vl:3b")
            self.send_response(200); self._cors()
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8"); self.end_headers()
            def emit(o): self.wfile.write((json.dumps(o, ensure_ascii=False) + "\\n").encode("utf-8")); self.wfile.flush()
            try:
                emit({"status": "pulling manifest", "completed": 0, "total": 100})
                pull_repo(tag)
                emit({"status": "success", "completed": 100, "total": 100})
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
                lim = _limits.get((tag, dev)) or {}
                edge = 672 if dev.upper().startswith("NPU") else 1024
                tensors = [decode_img(b, edge) for m in msgs for b in (m.get("images") or [])]
                mp = lim.get("max_prompt_len")
                if mp:
                    it = sum(img_tokens(t) for t in tensors)
                    prompt, pt, trimmed, msgs = fit_prompt(pipe, msgs, max(256, mp - it - 96))
                    if trimmed:
                        print(f"[OpenVINO] prompt trimmed ~{pt}+{it}/{mp}", flush=True)
                else:
                    prompt = fmt_prompt(msgs)
                mt = int(opts.get("num_predict") or 384)
                if lim.get("max_new_tokens"):
                    mt = min(mt, int(lim["max_new_tokens"]))
                with _lock:
                    res = gen_roles(pipe, msgs, prompt, tensors, mt)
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

const OPENVINO_NATIVE_HOST_PY_SOURCE = `import argparse, base64, json, os, re, shutil, struct, subprocess, sys, time, urllib.request
from pathlib import Path

HOST_PORT = 11435
MODEL_REPO_MAP = {
    "qwen2.5vl:3b": "llmware/Qwen2.5-VL-3B-Instruct-ov-int4-npu",
    "qwen2.5vl:7b": "OpenVINO/Qwen2.5-VL-7B-Instruct-int4-ov",
}
ROOT = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "NanoCU-OpenVINO"
VENV_DIR = ROOT / "venv"
MODELS_DIR = ROOT / "models"
SERVER_PY = ROOT / "openvino-vlm-server.py"
PID_FILE = ROOT / "server.pid"
LOG_FILE = ROOT / "server.log"
WIN_DETACHED = 0x00000008 | 0x08000000 | 0x00000200
WIN_NO_WINDOW = 0x08000000

def sanitize_device(d):
    u = str(d or "").strip().upper()
    if u in ("CPU", "GPU", "NPU"):
        return u
    return "NPU"

def sanitize_model(m):
    return "qwen2.5vl:7b" if str(m or "").strip() == "qwen2.5vl:7b" else "qwen2.5vl:3b"

def model_dir(tag):
    return MODELS_DIR / re.sub(r"[^a-zA-Z0-9._-]+", "_", tag or "qwen2.5vl:3b")

def venv_py():
    return VENV_DIR / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")

def find_server():
    if SERVER_PY.exists():
        return SERVER_PY
    sib = Path(__file__).resolve().parent / "openvino-vlm-server.py"
    return sib if sib.exists() else SERVER_PY

def probe_health(timeout=1.2):
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{HOST_PORT}/api/health", method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as r:
            if r.status == 200:
                return json.loads(r.read().decode("utf-8"))
    except Exception:
        pass
    return None

def read_pid():
    if not PID_FILE.exists():
        return None
    try:
        d = json.loads(PID_FILE.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else None
    except Exception:
        return None

def write_pid(info):
    ROOT.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")

def pid_alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    if sys.platform == "win32":
        try:
            r = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], capture_output=True, text=True, stdin=subprocess.DEVNULL, creationflags=WIN_NO_WINDOW, timeout=3)
            out = (r.stdout or "").strip()
            return bool(out) and "INFO:" not in out and str(pid) in out
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False

def log_tail(n=10):
    if not LOG_FILE.exists():
        return ""
    try:
        lines = [ln.strip() for ln in LOG_FILE.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()]
        return "\\n".join(lines[-n:])
    except Exception:
        return ""

def ready_direct(tag):
    vp = venv_py()
    sv = find_server()
    md = model_dir(tag)
    has_m = md.exists() and (any(md.glob("*.xml")) or (md / "openvino_model.xml").exists())
    if not (vp.exists() and sv.exists() and has_m):
        return False
    if sys.platform == "win32":
        return (VENV_DIR / "Lib/site-packages/openvino_genai").exists()
    return True

def spawn_detached(cmd, device, tag):
    ROOT.mkdir(parents=True, exist_ok=True)
    lf = open(LOG_FILE, "a", encoding="utf-8")
    try:
        kw = {"stdin": subprocess.DEVNULL, "stdout": lf, "stderr": subprocess.STDOUT, "close_fds": True, "cwd": str(ROOT)}
        if sys.platform == "win32":
            kw["creationflags"] = WIN_DETACHED
        else:
            kw["start_new_session"] = True
        p = subprocess.Popen(cmd, **kw)
    finally:
        lf.close()
    write_pid({"pid": p.pid, "device": device, "model": tag, "port": HOST_PORT})
    return p.pid

def start_detached(device, tag):
    h = probe_health(1.2)
    if h and h.get("ok"):
        return {"ok": True, "status": "already_running", "port": HOST_PORT, "device": device, "model": tag, "health": h}
    pi = read_pid()
    if pi and pid_alive(pi.get("pid")):
        return {"ok": True, "status": "starting", "pid": pi.get("pid"), "port": HOST_PORT, "device": device, "model": tag, "logPath": str(LOG_FILE)}
    if ready_direct(tag):
        cmd = [str(venv_py()), str(find_server()), "--port", str(HOST_PORT), "--device", device]
    else:
        cmd = [sys.executable, str(Path(__file__).resolve()), "--bootstrap", "--port", str(HOST_PORT), "--device", device, "--model", tag]
    pid = spawn_detached(cmd, device, tag)
    return {"ok": True, "status": "starting", "pid": pid, "port": HOST_PORT, "device": device, "model": tag, "logPath": str(LOG_FILE)}

def kill_pid_tree(pid):
    if not isinstance(pid, int) or pid <= 0:
        return
    try:
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=WIN_NO_WINDOW, timeout=5)
        else:
            os.kill(pid, 15)
    except Exception:
        pass

def kill_port_listener(port):
    if sys.platform != "win32":
        return
    try:
        r = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True, stdin=subprocess.DEVNULL, creationflags=WIN_NO_WINDOW, timeout=5)
        pids = set()
        pat = re.compile(rf"(?:127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1?\\]):{port}\\b.*\\bLISTENING\\s+(\\d+)\\s*$", re.IGNORECASE)
        for ln in (r.stdout or "").splitlines():
            m = pat.search(ln.strip())
            if m:
                pv = int(m.group(1))
                if pv > 0 and pv != os.getpid():
                    pids.add(pv)
        for pv in pids:
            kill_pid_tree(pv)
    except Exception:
        pass

def stop_runtime():
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{HOST_PORT}/api/shutdown", data=b"{}", headers={"Content-Type": "application/json"}, method="POST")
        urllib.request.urlopen(req, timeout=1.5).close()
    except Exception:
        pass
    pi = read_pid()
    pid = pi.get("pid") if pi else None
    if isinstance(pid, int) and pid > 0 and pid_alive(pid):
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

def upgrade_runtime(device, tag, server_b64="", host_b64=""):
    ROOT.mkdir(parents=True, exist_ok=True)
    if server_b64:
        SERVER_PY.write_bytes(base64.b64decode(server_b64))
    if host_b64:
        hb = base64.b64decode(host_b64)
        (ROOT / "openvino-native-host.py").write_bytes(hb)
        cur = Path(__file__).resolve()
        if cur != (ROOT / "openvino-native-host.py"):
            try:
                cur.write_bytes(hb)
            except Exception:
                pass
    stop_runtime()
    res = start_detached(device, tag)
    if isinstance(res, dict):
        res["upgraded"] = True
    return res

def status_runtime():
    h = probe_health(1.2)
    running = bool(h and h.get("ok"))
    pi = read_pid()
    pid = pi.get("pid") if pi else None
    alive = pid_alive(pid) if pid else False
    return {"ok": True, "action": "status", "running": running, "starting": bool(not running and alive), "pid": pid, "port": HOST_PORT, "health": h, "logTail": log_tail(10), "logPath": str(LOG_FILE)}

def handle_msg(msg):
    act = str((msg or {}).get("action") or "start").strip().lower()
    dev = sanitize_device((msg or {}).get("device"))
    tag = sanitize_model((msg or {}).get("model"))
    if act in ("ping", "status"):
        return status_runtime()
    if act == "start":
        return start_detached(dev, tag)
    if act == "stop":
        return stop_runtime()
    if act == "upgrade":
        return upgrade_runtime(dev, tag, str((msg or {}).get("serverSourceB64") or ""), str((msg or {}).get("hostSourceB64") or ""))
    return {"ok": False, "error": f"Unknown action: {act}"}

def run_stdio():
    if sys.platform == "win32":
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    try:
        raw_len = sys.stdin.buffer.read(4)
        if not raw_len or len(raw_len) < 4:
            return
        n = struct.unpack("<I", raw_len)[0]
        if n <= 0 or n > 1048576:
            raise ValueError(f"Invalid message length: {n}")
        msg = json.loads(sys.stdin.buffer.read(n).decode("utf-8"))
        rep = handle_msg(msg)
    except Exception as exc:
        rep = {"ok": False, "error": str(exc)}
    b = json.dumps(rep, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(b)))
    sys.stdout.buffer.write(b)
    sys.stdout.buffer.flush()

def run_bootstrap(device, tag):
    ROOT.mkdir(parents=True, exist_ok=True)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    uv = shutil.which("uv")
    vp = venv_py()
    if not vp.exists():
        if uv:
            subprocess.run([uv, "venv", str(VENV_DIR), "--python", "3.12"], check=True)
        else:
            subprocess.run([sys.executable, "-m", "venv", str(VENV_DIR)], check=True)
    if subprocess.run([str(vp), "-c", "import openvino_genai, PIL, huggingface_hub"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode != 0:
        pkgs = ["openvino", "openvino-genai", "pillow", "huggingface_hub"]
        if uv:
            subprocess.run([uv, "pip", "install", "--python", str(vp), "--upgrade", *pkgs], check=True)
        else:
            subprocess.run([str(vp), "-m", "pip", "install", "--upgrade", "pip", *pkgs], check=True)
    md = model_dir(tag)
    if not (md.exists() and (any(md.glob("*.xml")) or (md / "openvino_model.xml").exists())):
        repo = MODEL_REPO_MAP[tag]
        md.mkdir(parents=True, exist_ok=True)
        subprocess.run([str(vp), "-c", f"from huggingface_hub import snapshot_download; snapshot_download(repo_id={repo!r}, local_dir={str(md)!r})"], check=True)
    sv = find_server()
    p = subprocess.Popen([str(vp), str(sv), "--port", str(HOST_PORT), "--device", device], cwd=str(ROOT))
    write_pid({"pid": p.pid, "device": device, "model": tag, "port": HOST_PORT})
    return p.wait()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bootstrap", action="store_true")
    ap.add_argument("--start-detached", action="store_true")
    ap.add_argument("--restart", action="store_true")
    ap.add_argument("--port", type=int, default=HOST_PORT)
    ap.add_argument("--device", default="NPU")
    ap.add_argument("--model", default="qwen2.5vl:3b")
    a, _ = ap.parse_known_args()
    dev = sanitize_device(a.device)
    tag = sanitize_model(a.model)
    if a.bootstrap:
        try:
            sys.exit(run_bootstrap(dev, tag))
        except Exception as exc:
            print(f"[Bootstrap ERROR] {exc}", flush=True)
            sys.exit(1)
    if a.start_detached:
        if a.restart:
            stop_runtime()
        r = start_detached(dev, tag)
        print(json.dumps(r, ensure_ascii=False), flush=True)
        sys.exit(0 if r.get("ok") else 1)
    run_stdio()

if __name__ == "__main__":
    main()
`;

const OPENVINO_NATIVE_HOST_BAT_SOURCE = [
  '@echo off',
  'if exist "%~dp0venv\\Scripts\\python.exe" (',
  '  "%~dp0venv\\Scripts\\python.exe" -u "%~dp0openvino-native-host.py" %*',
  ') else (',
  '  python -u "%~dp0openvino-native-host.py" %*',
  ')'
].join('\r\n') + '\r\n';

function sanitizeExtensionId(extensionId = '') {
  const clean = String(extensionId || '').trim().toLowerCase();
  return /^[a-z0-9]{16,64}$/.test(clean) ? clean : '';
}

export function getOpenVinoUpgradePayloads() {
  return {
    serverSourceB64: uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_SERVER_PY_SOURCE)),
    hostSourceB64: uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_NATIVE_HOST_PY_SOURCE))
  };
}

export async function sendOpenVinoNativeHostCommand({
  runtimeApi,
  action = 'start',
  model = QWEN_DEFAULT_MODEL,
  device = 'NPU',
  port = 11435,
  serverSourceB64 = '',
  hostSourceB64 = ''
} = {}) {
  if (typeof runtimeApi?.sendNativeMessage !== 'function') {
    return {
      ok: false,
      registered: false,
      reason: 'api_unavailable',
      error: 'chrome.runtime.sendNativeMessage が利用できません。'
    };
  }
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  const upperDev = String(device || 'NPU').toUpperCase();
  const safeDevice = upperDev === 'GPU' ? 'GPU' : upperDev === 'CPU' ? 'CPU' : 'NPU';
  const safeAction = ['start', 'stop', 'status', 'ping', 'upgrade'].includes(String(action).toLowerCase())
    ? String(action).toLowerCase()
    : 'start';
  const safePort = Number(port) === 11435 ? 11435 : 11435;

  const messagePayload = {
    action: safeAction,
    model: safeModel,
    device: safeDevice,
    port: safePort
  };
  if (safeAction === 'upgrade') {
    if (serverSourceB64) messagePayload.serverSourceB64 = serverSourceB64;
    if (hostSourceB64) messagePayload.hostSourceB64 = hostSourceB64;
  }

  try {
    const response = await runtimeApi.sendNativeMessage(OPENVINO_NATIVE_HOST_NAME, messagePayload);
    if (response && response.ok) {
      return {
        ok: true,
        registered: true,
        ...response
      };
    }
    return {
      ok: false,
      registered: true,
      reason: 'host_error',
      error: response?.error || 'Native host returned an error.',
      response: response || null
    };
  } catch (err) {
    const errMsg = err?.message || String(err || 'Native messaging error');
    const notRegistered = /not found|forbidden|specified native messaging host/i.test(errMsg);
    return {
      ok: false,
      registered: !notRegistered,
      reason: notRegistered ? 'not_registered' : 'host_error',
      error: errMsg
    };
  }
}

function wrapBase64Lines(b64 = '', width = 76) {
  const chunks = [];
  for (let i = 0; i < b64.length; i += width) {
    chunks.push(b64.slice(i, i + width));
  }
  return chunks.join('\r\n');
}

export function generateOpenVinoNpuLauncherBat(
  model = QWEN_DEFAULT_MODEL,
  device = 'NPU',
  { extensionId = '' } = {}
) {
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  const safeDevice = String(device || 'NPU').toUpperCase() === 'GPU' ? 'GPU' : 'NPU';
  const safeExtId = sanitizeExtensionId(extensionId);
  const hfRepo =
    safeModel === 'qwen2.5vl:7b'
      ? 'OpenVINO/Qwen2.5-VL-7B-Instruct-int4-ov'
      : 'llmware/Qwen2.5-VL-3B-Instruct-ov-int4-npu';
  const modelDirName = safeModel === 'qwen2.5vl:7b' ? 'qwen2.5vl_7b' : 'qwen2.5vl_3b';
  const serverB64 = uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_SERVER_PY_SOURCE));
  const hostPyB64 = uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_NATIVE_HOST_PY_SOURCE));
  const hostBatB64 = uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_NATIVE_HOST_BAT_SOURCE));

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
    'set "BAT_SELF=%~f0"',
    'set "OV_ROOT=%LocalAppData%\\NanoCU-OpenVINO"',
    'set "VENV_DIR=%OV_ROOT%\\venv"',
    'set "SERVER_PY=%OV_ROOT%\\openvino-vlm-server.py"',
    'set "HOST_PY=%OV_ROOT%\\openvino-native-host.py"',
    'set "HOST_BAT=%OV_ROOT%\\openvino-native-host.bat"',
    'set "HOST_MANIFEST=%OV_ROOT%\\com.nanocu.openvino_host.json"',
    `set "MODEL_DIR=%OV_ROOT%\\models\\${modelDirName}"`,
    'if not exist "%OV_ROOT%" mkdir "%OV_ROOT%"',
    'echo [1/4] Writing local OpenVINO server & Native Messaging host scripts...',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:BAT_SELF,[Text.Encoding]::UTF8);$m=@{SERVER_PY=$env:SERVER_PY;HOST_PY=$env:HOST_PY;HOST_BAT=$env:HOST_BAT};foreach($k in $m.Keys){if($t -match ('(?s):::BEGIN_'+$k+':::(.*?):::END_'+$k+':::')){[IO.File]::WriteAllBytes($m[$k],[Convert]::FromBase64String(($matches[1]-replace '\\s','')))}else{throw ('Missing block '+$k)}}"`,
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
    ')'
  ];

  if (safeExtId) {
    lines.push(
      'echo [4/4] Registering Chrome Native Messaging Host for 1-click UI launch...',
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "$obj = @{ name = '${OPENVINO_NATIVE_HOST_NAME}'; description = 'Gemini Nano Computer Use - Local OpenVINO NPU/iGPU Launcher'; path = $env:HOST_BAT; type = 'stdio'; allowed_origins = @('chrome-extension://${safeExtId}/') } | ConvertTo-Json -Depth 4; [IO.File]::WriteAllText($env:HOST_MANIFEST, $obj, [Text.UTF8Encoding]::new($false))"`,
      `reg add "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${OPENVINO_NATIVE_HOST_NAME}" /ve /t REG_SZ /d "%HOST_MANIFEST%" /f >nul`,
      `echo Starting OpenVINO server in background on http://127.0.0.1:11435 (device=${safeDevice})...`,
      `"%VENV_DIR%\\Scripts\\python.exe" "%HOST_PY%" --start-detached --restart --port 11435 --device ${safeDevice} --model ${safeModel}`,
      'if errorlevel 1 (',
      '  echo [ERROR] Failed to start OpenVINO server. Check "%OV_ROOT%\\server.log".',
      '  pause',
      '  exit /b 1',
      ')',
      'echo.',
      'echo ============================================================',
      'echo  1-Click Setup ^& Launch Complete!',
      'echo  このウィンドウを閉じてもバックグラウンドで稼働します。',
      'echo  次回からは Chrome 拡張 UI のボタンだけで起動・停止・更新できます。',
      'echo ============================================================',
      'pause',
      'exit /b 0'
    );
  } else {
    lines.push(
      `echo [4/4] Starting OpenVINO server on http://127.0.0.1:11435 (device=${safeDevice})...`,
      `"%VENV_DIR%\\Scripts\\python.exe" "%SERVER_PY%" --port 11435 --device ${safeDevice}`,
      'pause',
      'exit /b 0'
    );
  }

  lines.push(
    '',
    ':::BEGIN_SERVER_PY:::',
    wrapBase64Lines(serverB64),
    ':::END_SERVER_PY:::',
    ':::BEGIN_HOST_PY:::',
    wrapBase64Lines(hostPyB64),
    ':::END_HOST_PY:::',
    ':::BEGIN_HOST_BAT:::',
    wrapBase64Lines(hostBatB64),
    ':::END_HOST_BAT:::'
  );
  return lines.join('\r\n') + '\r\n';
}

export function generateOpenVinoPowerShellOneLiner(
  model = QWEN_DEFAULT_MODEL,
  device = 'NPU',
  { extensionId = '' } = {}
) {
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  const safeDevice = String(device || 'NPU').toUpperCase() === 'GPU' ? 'GPU' : 'NPU';
  const safeExtId = sanitizeExtensionId(extensionId);
  const hfRepo =
    safeModel === 'qwen2.5vl:7b'
      ? 'OpenVINO/Qwen2.5-VL-7B-Instruct-int4-ov'
      : 'llmware/Qwen2.5-VL-3B-Instruct-ov-int4-npu';
  const modelDirName = safeModel === 'qwen2.5vl:7b' ? 'qwen2.5vl_7b' : 'qwen2.5vl_3b';
  const serverB64 = uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_SERVER_PY_SOURCE));
  const hostPyB64 = uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_NATIVE_HOST_PY_SOURCE));
  const hostBatB64 = uint8ArrayToBase64(new TextEncoder().encode(OPENVINO_NATIVE_HOST_BAT_SOURCE));

  const cmds = [
    '$r="$env:LocalAppData\\NanoCU-OpenVINO"; New-Item -ItemType Directory -Force $r | Out-Null;',
    `$sp="$r\\openvino-vlm-server.py"; [IO.File]::WriteAllBytes($sp,[Convert]::FromBase64String('${serverB64}'));`,
    `$hp="$r\\openvino-native-host.py"; [IO.File]::WriteAllBytes($hp,[Convert]::FromBase64String('${hostPyB64}'));`,
    `$hb="$r\\openvino-native-host.bat"; [IO.File]::WriteAllBytes($hb,[Convert]::FromBase64String('${hostBatB64}'));`,
    '$v="$r\\venv"; if(!(Test-Path "$v\\Scripts\\python.exe")){ if(Get-Command uv -ErrorAction SilentlyContinue){ uv venv $v --python 3.12 } else { python -m venv $v } };',
    '& "$v\\Scripts\\python.exe" -m pip install --upgrade openvino openvino-genai pillow huggingface_hub;',
    `$md="$r\\models\\${modelDirName}"; if(!(Test-Path "$md\\openvino_language_model.xml")){ & "$v\\Scripts\\python.exe" -c "from huggingface_hub import snapshot_download; snapshot_download(repo_id='${hfRepo}', local_dir=r'$md')" };`
  ];

  if (safeExtId) {
    cmds.push(
      `$hm="$r\\${OPENVINO_NATIVE_HOST_NAME}.json"; $obj=@{name='${OPENVINO_NATIVE_HOST_NAME}';description='Gemini Nano Computer Use - Local OpenVINO NPU/iGPU Launcher';path=$hb;type='stdio';allowed_origins=@('chrome-extension://${safeExtId}/')}|ConvertTo-Json -Depth 4; [IO.File]::WriteAllText($hm,$obj,[Text.UTF8Encoding]::new($false));`,
      `$rk="HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\${OPENVINO_NATIVE_HOST_NAME}"; New-Item -Path $rk -Force | Out-Null; Set-ItemProperty -Path $rk -Name "(Default)" -Value $hm;`,
      `& "$v\\Scripts\\python.exe" $hp --start-detached --restart --port 11435 --device ${safeDevice} --model ${safeModel}`
    );
  } else {
    cmds.push(`& "$v\\Scripts\\python.exe" $sp --port 11435 --device ${safeDevice}`);
  }

  return cmds.join(' ');
}

export function buildOpenVinoLauncherBatPayload(
  model = QWEN_DEFAULT_MODEL,
  device = 'NPU',
  { extensionId = '', oneClickSetup = false } = {}
) {
  const batSource = generateOpenVinoNpuLauncherBat(model, device, { extensionId });
  const bytes = new TextEncoder().encode(batSource);
  const dataUrl = `data:application/octet-stream;base64,${uint8ArrayToBase64(bytes)}`;
  return {
    filename: oneClickSetup ? OPENVINO_SETUP_BAT_FILENAME : OPENVINO_LAUNCHER_BAT_FILENAME,
    mimeType: 'application/octet-stream',
    batSource,
    bytes,
    dataUrl
  };
}

export function buildOpenVinoLauncherZipPayload(
  model = QWEN_DEFAULT_MODEL,
  device = 'NPU',
  { extensionId = '', oneClickSetup = false } = {}
) {
  const safeModel = QWEN_MODEL_OPTIONS.some((m) => m.value === model) ? model : QWEN_DEFAULT_MODEL;
  const safeDevice = String(device || 'NPU').toUpperCase() === 'GPU' ? 'GPU' : 'NPU';
  const batFilename = oneClickSetup ? OPENVINO_SETUP_BAT_FILENAME : OPENVINO_LAUNCHER_BAT_FILENAME;
  const zipFilename = oneClickSetup ? OPENVINO_SETUP_ZIP_FILENAME : OPENVINO_LAUNCHER_ZIP_FILENAME;
  const batSource = generateOpenVinoNpuLauncherBat(safeModel, safeDevice, { extensionId });
  const readme = [
    `Gemini Nano Computer Use - OpenVINO ${safeDevice} 1-Step Launcher`,
    '',
    '手順:',
    '1. この ZIP ファイルをすべて展開（解凍）してください。',
    `2. 展開したフォルダ内の「${batFilename}」をダブルクリックして実行してください。`,
    oneClickSetup
      ? '3. 初回登録が完了すると、次回以降は Chrome UI 内のボタンからワンクリックで起動・停止できます。'
      : `3. ローカル (127.0.0.1:11435) で OpenVINO GenAI (${safeDevice}) が起動すると、外部 GPU を使わずに Qwen 2.5 VL を実行できます。`
  ].join('\r\n') + '\r\n';

  const bytes = buildZipBytes([
    { name: batFilename, data: batSource },
    { name: 'README.txt', data: readme }
  ]);
  const dataUrl = `data:application/zip;base64,${uint8ArrayToBase64(bytes)}`;
  return {
    filename: zipFilename,
    mimeType: 'application/zip',
    bytes,
    dataUrl
  };
}

export function hasExpectedFileExtension(savedPath = '', expectedFilename = '') {
  const expectedMatch = String(expectedFilename || '').trim().match(/(\.[a-z0-9]{1,10})$/i);
  if (!expectedMatch) return true;
  const actual = String(savedPath || '').trim();
  if (!actual) return true;
  return actual.toLowerCase().endsWith(expectedMatch[1].toLowerCase());
}

export function resolveDeterminingDownloadSuggestion({
  item,
  pendingMap,
  ownExtensionId = ''
} = {}) {
  if (!item) {
    return { handled: true, suggestion: null };
  }

  const candidates = [item.url, item.finalUrl].filter((u) => typeof u === 'string' && u.length > 0);
  if (pendingMap && typeof pendingMap.get === 'function') {
    for (const key of candidates) {
      const entry = pendingMap.get(key);
      const expected = typeof entry === 'string' ? entry : entry?.filename;
      if (expected) {
        return {
          handled: true,
          suggestion: {
            filename: expected,
            conflictAction: 'uniquify'
          }
        };
      }
    }
  }

  if (ownExtensionId && item.byExtensionId === ownExtensionId) {
    return { handled: true, suggestion: null };
  }

  return { handled: false, suggestion: null };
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
    this._useOpenVinoForCpu = false;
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
      this._useOpenVinoForCpu = false;
    }
    if (deviceDetection !== undefined) {
      this.deviceDetection = deviceDetection;
    }
  }

  async ensureOllamaCpuUnloaded(signal) {
    if (!this.fetch) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener?.('abort', onExternalAbort, { once: true });
    try {
      const resp = await this.fetch(`${this.endpoint}/api/ps`, {
        method: 'GET',
        signal: controller.signal
      });
      if (!resp.ok) return false;
      const data = await resp.json().catch(() => null);
      const running = Array.isArray(data?.models) ? data.models : [];
      const loadedOnGpu = running.some(
        (m) => modelMatchesTag(m?.name || m?.model, this.model) && Number(m?.size_vram || 0) > 0
      );
      if (!loadedOnGpu) return false;
      await this.fetch(`${this.endpoint}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: this.model, keep_alive: 0 }),
        signal: controller.signal
      }).catch(() => {});
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onExternalAbort);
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
      const serverVersion = Number(data?.serverVersion || 1);
      const devices = Array.isArray(data?.devices) ? data.devices : [];
      const hasTargetDevice = devices.some((d) => String(d).toUpperCase().startsWith(targetDevice.toUpperCase()));
      const models = Array.isArray(data?.models) ? data.models : [];
      const modelInstalled = models.some((m) => modelMatchesTag(m?.name || m?.model, this.model));

      if (serverVersion < OPENVINO_MIN_SERVER_VERSION) {
        return {
          supported: true,
          reachable: true,
          hasTargetDevice,
          modelInstalled,
          serverVersion,
          needsServerUpdate: true,
          devices,
          deviceNames: data?.deviceNames || {},
          status: 'needs_server_update',
          backend: 'openvino',
          activeDevice: targetDevice,
          multimodal: false,
          model: this.model,
          message: `OpenVINO ランタイムが旧バージョン (v${serverVersion}) のまま起動しています。「ランタイムを最新版へ更新」を押して更新・再起動してください（NPU の入力長設定・GPU/CPU の MAX_PROMPT_LEN エラー修正済み）。`
        };
      }

      if (!hasTargetDevice) {
        return {
          supported: true,
          reachable: true,
          hasTargetDevice: false,
          modelInstalled,
          serverVersion,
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
          serverVersion,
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
        serverVersion,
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
        message: `${devLabel} 用の OpenVINO ランタイム (127.0.0.1:11435) が未起動です。「ワンクリックで ${devLabel} 起動」から起動してください（外部 GPU は使用しません）。`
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

    if (resolved.effectiveEngine === INFERENCE_ENGINES.CPU) {
      const ovRes = await this.checkOpenVinoAvailability({ targetDevice: 'CPU', signal });
      if (ovRes.reachable && ovRes.hasTargetDevice && ovRes.modelInstalled) {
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
      status.status === 'device_missing' ||
      status.status === 'needs_server_update'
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
    this._useOpenVinoForCpu = Boolean(
      resolvedInference.effectiveEngine === INFERENCE_ENGINES.CPU && status.backend === 'openvino'
    );
    if (resolvedInference.effectiveEngine === INFERENCE_ENGINES.CPU && status.backend !== 'openvino') {
      await this.ensureOllamaCpuUnloaded(signal);
    }
    this.apiVariant = status.backend === 'openvino' ? 'OpenVinoQwen25VL' : 'OllamaQwen25VL';

    return {
      multimodal: this.multimodalEnabled,
      apiVariant: this.apiVariant,
      model: this.model,
      backend: status.backend || 'ollama',
      activeDevice:
        status.activeDevice || (resolvedInference.effectiveEngine === INFERENCE_ENGINES.CPU ? 'CPU' : null),
      inferenceEngine: resolvedInference.effectiveEngine
    };
  }

  async decideAction({ promptText, image = null, referenceImages = [], elementHints = null, signal } = {}) {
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
    if (!useOpenVino && resolvedInference.effectiveEngine === INFERENCE_ENGINES.CPU && this._useOpenVinoForCpu) {
      useOpenVino = true;
      activeDevice = 'CPU';
    }

    const buildBody = ({ includeMain, includeRefs, format, retry }) => {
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
      if (retry) {
        const correction = `【出力形式の再指定】\n${ACTION_OUTPUT_INSTRUCTION}`;
        if (useOpenVino) {
          content = [
            correction,
            '表示情報を報告して完了する場合の書式例 {"observation":"検索結果ページに見本ページの情報が表示されている","thought":"必要な情報を確認できた","action":"done","message":"ページのタイトルは見本ページです。"}',
            '指定されたボタンを押す場合の書式例 {"observation":"フォームが表示され、送信ボタン[123]が有効","thought":"指定ボタンを押す","action":"click","elementId":123}',
            '入力欄に文字を入力する場合の書式例 {"observation":"トップページで検索欄[45]が空のまま","thought":"検索欄に入力する","action":"type","elementId":45,"text":"入力する文字列"}',
            '以下の観察結果と目標に基づいて、実際のアクションと値を決めてください。',
            '',
            content
          ].join('\n');
        } else {
          content = `${content}\n\n${correction}`;
        }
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
        format: useOpenVino ? undefined : format,
        options,
        messages: [
          { role: 'system', content: this.systemPrompt },
          userMsg
        ]
      };
    };

    const targetEndpoint = useOpenVino ? this.openvinoEndpoint : this.endpoint;

    const callChat = async (body) => {
      signal?.throwIfAborted();
      controller.signal.throwIfAborted();
      const resp = await this.fetch(`${targetEndpoint}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        const label = useOpenVino ? `OpenVINO (${activeDevice})` : 'Ollama API';
        const hint =
          useOpenVino && errText.includes('MAX_PROMPT_LEN')
            ? '（※ OpenVINO サーバーが旧バージョンです。設定または上部バナーの「ランタイムを最新版へ更新」で再起動してください）'
            : '';
        const err = new Error(`${label} エラー (${resp.status}): ${errText || resp.statusText}${hint}`);
        err.status = resp.status;
        throw err;
      }
      const data = await resp.json();
      controller.signal.throwIfAborted();
      return String(data?.message?.content || data?.response || '');
    };

    try {
      const includeMain = Boolean(mainImgBase64);
      const includeRefs = refImgList.length > 0;
      const attempts = [
        { includeMain, includeRefs, format: ACTION_RESPONSE_SCHEMA },
        { includeMain, includeRefs, format: 'json', retry: true }
      ];
      if (includeMain && includeRefs) {
        attempts.push({ includeMain: true, includeRefs: false, format: 'json', retry: true });
      }
      if (includeMain || includeRefs) {
        attempts.push({ includeMain: false, includeRefs: false, format: 'json', retry: true });
      }

      let lastError;
      for (const attempt of attempts) {
        let rawText;
        try {
          rawText = await callChat(buildBody(attempt));
        } catch (error) {
          if (error?.name === 'AbortError' || signal?.aborted || controller.signal.aborted) throw error;
          lastError = error;
          continue;
        }

        let action;
        try {
          action = parseActionResponse(rawText, { elements: elementHints });
        } catch (error) {
          // Invalid output gets a format correction with the same visual context.
          if (attempt.retry) throw error;
          lastError = error;
          continue;
        }

        return {
          action,
          rawText,
          usage: {
            inputUsage: null,
            inputQuota: null,
            usedConstraint: !useOpenVino && attempt.format === ACTION_RESPONSE_SCHEMA,
            usedVision: attempt.includeMain || attempt.includeRefs,
            provider: 'qwen2.5-vl',
            backend: useOpenVino ? 'openvino' : 'ollama',
            activeDevice: useOpenVino ? activeDevice : null,
            inferenceEngine: resolvedInference.effectiveEngine
          }
        };
      }
      throw lastError;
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
