import { INFERENCE_ENGINES } from './constants.js';

export const OPENVINO_DEFAULT_ENDPOINT = 'http://127.0.0.1:11435';

export const INFERENCE_ENGINE_LABELS = Object.freeze({
  [INFERENCE_ENGINES.AUTO]: '自動選択',
  [INFERENCE_ENGINES.CPU]: 'CPU',
  [INFERENCE_ENGINES.GPU_INTEGRATED]: 'GPU（CPU内蔵）',
  [INFERENCE_ENGINES.GPU_PCIE]: 'GPU（PCIe）',
  [INFERENCE_ENGINES.NPU]: 'NPU'
});

const SOFTWARE_GPU_PATTERN = /swiftshader|llvmpipe|microsoft basic render|software|warp/i;
const NVIDIA_DISCRETE_PATTERN = /nvidia|geforce|rtx|gtx|quadro|tesla|titan/i;
const AMD_DISCRETE_PATTERN = /radeon\s*rx|radeon\s*pro|firepro|instinct|radeon\s*vii|\brx\s*[45679]\d{2,3}|\br[79]\s*\d{3}/i;
const INTEL_DISCRETE_PATTERN = /arc(?:\s*\(tm\)|™|®)?\s*(?:a[357]\d{2}|b[57]\d{2}|pro)|\bdg[12]\b|alchemist|battlemage/i;
const INTEL_INTEGRATED_PATTERN = /uhd\s*graphics|iris|hd\s*graphics|arc\(tm\)\s*graphics|arc\s*graphics|arc\s*1[34]0v|\bintel\b/i;
const AMD_INTEGRATED_PATTERN = /radeon(?:\s*\(tm\)|™|®)?\s*(?:graphics|(?:610|660|680|740|760|780|880|890)m)|vega\s*\d+|renoir|cezanne|rembrandt|phoenix|hawk\s*point|strix/i;
const APPLE_ARM_INTEGRATED_PATTERN = /apple\s*m\d|apple\s*gpu|adreno|mali/i;

export function inferSoCHardwareFromCpuModel(modelName = '') {
  const model = String(modelName || '').trim();
  if (!model) {
    return { integratedGpu: null, npu: null };
  }

  let integratedGpu = null;
  let npu = null;

  // Intel Core Ultra (Meteor Lake / Arrow Lake / Lunar Lake etc.): always has Intel AI Boost NPU; iGPU unless F/KF SKU
  if (/intel.*core(?:\(tm\))?\s*ultra/i.test(model)) {
    npu = { available: true, name: 'Intel(R) AI Boost (NPU)' };
    if (!/\b\d{3,4}k?f\b/i.test(model)) {
      integratedGpu = { available: true, name: 'Intel(R) Graphics / Arc 内蔵 GPU' };
    }
    return { integratedGpu, npu };
  }

  // Intel Core i3/i5/i7/i9, Core 3/5/7, Pentium, Celeron, Processor N-series: iGPU unless F/KF/X/XE SKU
  if (
    /intel.*(?:core(?:\(tm\))?\s*(?:i[3579]|[357])\b|pentium|celeron|processor\s*n\d{2,3})/i.test(model)
  ) {
    if (!/\b\d{4,5}(?:kf|f|xe|x)\b/i.test(model)) {
      integratedGpu = { available: true, name: 'Intel(R) 内蔵 GPU (UHD / Iris Xe)' };
    }
    return { integratedGpu, npu };
  }

  // AMD Ryzen / Ryzen AI
  if (/amd\s+ryzen/i.test(model)) {
    const isRyzenAiModel =
      /amd\s+ryzen(?:\(tm\))?\s+ai\b/i.test(model) ||
      /(?:7[6789]40|8[6789]4[05]|8[67]00g|2[56789]0)\b/i.test(model);
    if (isRyzenAiModel) {
      npu = { available: true, name: 'AMD Ryzen AI (XDNA NPU)' };
    }

    const isFSeries = /\b[789]\d{3}f\b/i.test(model);
    const hasApuOrMobileIgpu = /\b\d{4}(?:ge|g|hx|hs|h|u)\b/i.test(model);
    const isRyzen7000PlusNonF = /\b[789]\d{3}[a-z0-9]*\b/i.test(model) && !isFSeries;
    if (isRyzenAiModel || hasApuOrMobileIgpu || isRyzen7000PlusNonF) {
      integratedGpu = { available: true, name: 'AMD Radeon(TM) 内蔵 GPU' };
    }
    return { integratedGpu, npu };
  }

  // Qualcomm Snapdragon X
  if (/snapdragon.*x\b/i.test(model)) {
    return {
      integratedGpu: { available: true, name: 'Qualcomm Adreno 内蔵 GPU' },
      npu: { available: true, name: 'Qualcomm Hexagon NPU' }
    };
  }

  // Apple Silicon (M1/M2/M3/M4...)
  if (/apple\s*m[1-9]/i.test(model)) {
    return {
      integratedGpu: { available: true, name: 'Apple Silicon 内蔵 GPU' },
      npu: { available: true, name: 'Apple Neural Engine (NPU)' }
    };
  }

  return { integratedGpu, npu };
}

export function classifyGpuAdapter({
  type = '',
  vendor = '',
  architecture = '',
  device = '',
  description = '',
  isFallbackAdapter = false
} = {}) {
  const normalizedType = String(type || '').toLowerCase();
  const combined = [vendor, architecture, device, description].filter(Boolean).join(' ');

  if (isFallbackAdapter || normalizedType === 'cpu' || SOFTWARE_GPU_PATTERN.test(combined)) {
    return 'software';
  }
  if (normalizedType.includes('discrete')) {
    return 'gpu_pcie';
  }
  if (normalizedType.includes('integrated')) {
    return 'gpu_integrated';
  }
  if (
    NVIDIA_DISCRETE_PATTERN.test(combined) ||
    AMD_DISCRETE_PATTERN.test(combined) ||
    INTEL_DISCRETE_PATTERN.test(combined)
  ) {
    return 'gpu_pcie';
  }
  if (
    AMD_INTEGRATED_PATTERN.test(combined) ||
    INTEL_INTEGRATED_PATTERN.test(combined) ||
    APPLE_ARM_INTEGRATED_PATTERN.test(combined)
  ) {
    return 'gpu_integrated';
  }
  return 'unknown';
}

function buildGpuDisplayName(info = {}) {
  const desc = String(info?.description || '').trim();
  if (desc) return desc;
  return [info?.vendor, info?.device || info?.architecture]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' ');
}

async function readWebGpuAdapterEntry(gpuApi, powerPreference) {
  try {
    const adapter = await gpuApi.requestAdapter(powerPreference ? { powerPreference } : {});
    if (!adapter) return null;
    let info = adapter.info || null;
    if (!info && typeof adapter.requestAdapterInfo === 'function') {
      info = await adapter.requestAdapterInfo().catch(() => null);
    }
    const safeInfo = info || {};
    const isFallbackAdapter = Boolean(adapter.isFallbackAdapter || safeInfo.isFallbackAdapter);
    const kind = classifyGpuAdapter({
      type: safeInfo.type,
      vendor: safeInfo.vendor,
      architecture: safeInfo.architecture,
      device: safeInfo.device,
      description: safeInfo.description,
      isFallbackAdapter
    });
    return {
      powerPreference,
      kind,
      name: buildGpuDisplayName(safeInfo),
      vendor: String(safeInfo.vendor || '').trim(),
      type: String(safeInfo.type || '').trim()
    };
  } catch {
    return null;
  }
}

function readSingleWebGlRendererInfo(doc, powerPreference) {
  try {
    const canvas = doc.createElement('canvas');
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    const opts = powerPreference ? { powerPreference } : undefined;
    const gl = canvas.getContext('webgl2', opts) || canvas.getContext('webgl', opts);
    if (!gl) return null;

    let renderer = '';
    let vendor = '';
    try {
      const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugExt) {
        renderer = String(gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) || '').trim();
        vendor = String(gl.getParameter(debugExt.UNMASKED_VENDOR_WEBGL) || '').trim();
      }
      if (!renderer && typeof gl.getParameter === 'function' && gl.RENDERER !== undefined) {
        renderer = String(gl.getParameter(gl.RENDERER) || '').trim();
      }
    } finally {
      try {
        gl.getExtension('WEBGL_lose_context')?.loseContext?.();
      } catch {
        // Ignore cleanup errors
      }
    }

    if (!renderer && !vendor) return null;
    return {
      powerPreference: powerPreference || 'default',
      kind: classifyGpuAdapter({ vendor, description: renderer }),
      name: renderer || vendor,
      vendor
    };
  } catch {
    return null;
  }
}

function readWebGlRendererEntries(doc) {
  const entries = [];
  const lowPower = readSingleWebGlRendererInfo(doc, 'low-power');
  if (lowPower) entries.push(lowPower);
  const highPerf = readSingleWebGlRendererInfo(doc, 'high-performance');
  if (highPerf && highPerf.name !== lowPower?.name) {
    entries.push(highPerf);
  }
  return entries;
}

export async function detectInferenceDevices(
  env = globalThis,
  { systemCpuInfo = null, systemMemoryInfo = null } = {}
) {
  const nav = env?.navigator || {};
  const chromeApi = env?.chrome || globalThis.chrome;

  let cpuSys = systemCpuInfo;
  if (!cpuSys && typeof chromeApi?.system?.cpu?.getInfo === 'function') {
    try {
      cpuSys = await chromeApi.system.cpu.getInfo();
    } catch {
      cpuSys = null;
    }
  }

  let memSys = systemMemoryInfo;
  if (!memSys && typeof chromeApi?.system?.memory?.getInfo === 'function') {
    try {
      memSys = await chromeApi.system.memory.getInfo();
    } catch {
      memSys = null;
    }
  }

  const cpuModelName = String(cpuSys?.modelName || '').trim();
  const rawCores = Number(cpuSys?.numOfProcessors || nav.hardwareConcurrency);
  const cores = Number.isFinite(rawCores) && rawCores > 0 ? Math.round(rawCores) : null;
  const sysMemGb =
    Number.isFinite(Number(memSys?.capacity)) && Number(memSys.capacity) > 0
      ? Math.round(Number(memSys.capacity) / (1024 ** 3))
      : null;
  const rawNavMem = Number(nav.deviceMemory);
  const memoryGb = sysMemGb || (Number.isFinite(rawNavMem) && rawNavMem > 0 ? rawNavMem : null);

  const cpuSpecParts = [];
  if (cores) cpuSpecParts.push(`${cores} スレッド`);
  if (memoryGb) cpuSpecParts.push(`${memoryGb}GB RAM`);
  const cpuDisplayName = cpuModelName
    ? `${cpuModelName}${cpuSpecParts.length > 0 ? ` (${cpuSpecParts.join(' / ')})` : ''}`
    : cpuSpecParts.length > 0
      ? cpuSpecParts.join(' / ')
      : '標準 CPU';

  const devices = {
    cpu: {
      available: true,
      cores,
      memoryGb,
      modelName: cpuModelName,
      name: cpuDisplayName,
      detail: 'すべての環境で利用可能'
    },
    gpu_integrated: {
      available: false,
      name: '',
      detail: 'CPU内蔵 GPU は検出されませんでした'
    },
    gpu_pcie: {
      available: false,
      name: '',
      detail: 'PCIe (外付け) GPU は検出されませんでした'
    },
    npu: {
      available: false,
      name: '',
      detail: 'WebNN API 未有効（chrome://flags/#web-machine-learning-neural-network）または未対応'
    }
  };

  let chromeActiveGpu = { kind: 'unknown', name: '' };
  let webgpuDefault = null;

  if (typeof nav?.gpu?.requestAdapter === 'function') {
    const [lowPower, highPerf, defaultAdapter] = await Promise.all([
      readWebGpuAdapterEntry(nav.gpu, 'low-power'),
      readWebGpuAdapterEntry(nav.gpu, 'high-performance'),
      readWebGpuAdapterEntry(nav.gpu, undefined)
    ]);
    webgpuDefault = defaultAdapter;

    const applyEntry = (entry, fallbackSlot = null) => {
      if (!entry || entry.kind === 'software') return;
      const slot = entry.kind === 'gpu_pcie' || entry.kind === 'gpu_integrated' ? entry.kind : fallbackSlot;
      if (!slot) return;
      if (!devices[slot].available) {
        devices[slot] = {
          available: true,
          name: entry.name || (slot === 'gpu_pcie' ? 'PCIe GPU (WebGPU)' : 'CPU内蔵 GPU (WebGPU)'),
          detail: 'WebGPU により検出'
        };
      } else if (!devices[slot].name && entry.name) {
        devices[slot].name = entry.name;
      }
    };

    const nonSoftEntries = [lowPower, highPerf].filter((e) => e && e.kind !== 'software');
    if (nonSoftEntries.length === 2) {
      applyEntry(lowPower, 'gpu_integrated');
      applyEntry(highPerf, 'gpu_pcie');
    } else if (nonSoftEntries.length === 1) {
      const only = nonSoftEntries[0];
      const fallbackSlot = only.powerPreference === 'low-power' ? 'gpu_integrated' : 'gpu_pcie';
      applyEntry(only, fallbackSlot);
    }
    if (defaultAdapter && defaultAdapter.kind !== 'software') {
      chromeActiveGpu = { kind: defaultAdapter.kind, name: defaultAdapter.name || '' };
    } else if (lowPower && highPerf && lowPower.kind === highPerf.kind && lowPower.kind !== 'software') {
      chromeActiveGpu = { kind: lowPower.kind, name: lowPower.name || '' };
    } else if (nonSoftEntries.length === 1 && !env?.document?.createElement) {
      chromeActiveGpu = { kind: nonSoftEntries[0].kind, name: nonSoftEntries[0].name || '' };
    }
  }

  if (typeof env?.document?.createElement === 'function') {
    const defaultGl = readSingleWebGlRendererInfo(env.document, undefined);
    if (defaultGl && defaultGl.kind !== 'software' && defaultGl.kind !== 'unknown') {
      chromeActiveGpu = { kind: defaultGl.kind, name: defaultGl.name || '' };
    }
    const glEntries = readWebGlRendererEntries(env.document);
    for (const glInfo of glEntries) {
      if (!glInfo || glInfo.kind === 'software') continue;
      const slot =
        glInfo.kind === 'gpu_pcie' || glInfo.kind === 'gpu_integrated'
          ? glInfo.kind
          : glInfo.powerPreference === 'low-power' && !devices.gpu_integrated.available
            ? 'gpu_integrated'
            : !devices.gpu_pcie.available && !devices.gpu_integrated.available
              ? 'gpu_integrated'
              : null;
      if (slot) {
        if (!devices[slot].available) {
          devices[slot] = {
            available: true,
            name: glInfo.name || (slot === 'gpu_pcie' ? 'PCIe GPU (WebGL)' : 'CPU内蔵 GPU (WebGL)'),
            detail: 'WebGL レンダラーから検出'
          };
        } else if (!devices[slot].name && glInfo.name) {
          devices[slot].name = glInfo.name;
        }
        if (chromeActiveGpu.kind === 'unknown') {
          chromeActiveGpu = { kind: slot, name: glInfo.name || '' };
        }
      }
    }
  }

  if (chromeActiveGpu.kind === 'unknown') {
    if (webgpuDefault?.kind && webgpuDefault.kind !== 'software') {
      chromeActiveGpu = { kind: webgpuDefault.kind, name: webgpuDefault.name || '' };
    } else if (devices.gpu_pcie.available) {
      chromeActiveGpu = { kind: 'gpu_pcie', name: devices.gpu_pcie.name || '' };
    } else if (devices.gpu_integrated.available) {
      chromeActiveGpu = { kind: 'gpu_integrated', name: devices.gpu_integrated.name || '' };
    }
  }

  let webnnNpuAvailable = false;
  if (typeof nav?.ml?.createContext === 'function') {
    try {
      const ctx = await nav.ml.createContext({ deviceType: 'npu' });
      try {
        ctx?.destroy?.();
      } catch {
        // Ignore context destroy errors
      }
      webnnNpuAvailable = true;
      devices.npu = {
        available: true,
        name: 'WebNN NPU',
        detail: 'WebNN API 経由で NPU を検出しました'
      };
    } catch {
      devices.npu = {
        available: false,
        name: '',
        detail: 'NPU ハードウェアまたは対応ドライバが検出されませんでした'
      };
    }
  }

  const socHardware = inferSoCHardwareFromCpuModel(cpuModelName);
  if (socHardware.integratedGpu?.available && !devices.gpu_integrated.available) {
    devices.gpu_integrated = {
      available: true,
      name: socHardware.integratedGpu.name,
      detail: 'CPU 搭載内蔵 GPU を検出（Windows の主GPU設定によりブラウザ描画は別GPU優先の場合あり）'
    };
  }
  if (socHardware.npu?.available) {
    if (webnnNpuAvailable) {
      devices.npu = {
        available: true,
        name: socHardware.npu.name,
        detail: 'ハードウェア検出済み（WebNN NPU API も利用可能）'
      };
    } else {
      devices.npu = {
        available: true,
        name: socHardware.npu.name,
        detail: 'CPU 搭載 NPU を検出（WebNN API を使う場合は chrome://flags/#web-machine-learning-neural-network を有効化）'
      };
    }
  }

  let recommendedEngine = INFERENCE_ENGINES.CPU;
  if (devices.gpu_pcie.available) {
    recommendedEngine = INFERENCE_ENGINES.GPU_PCIE;
  } else if (devices.gpu_integrated.available) {
    recommendedEngine = INFERENCE_ENGINES.GPU_INTEGRATED;
  } else if (devices.npu.available) {
    recommendedEngine = INFERENCE_ENGINES.NPU;
  }

  return {
    detectedAt: Date.now(),
    recommendedEngine,
    chromeActiveGpu,
    devices
  };
}

export function computeOptimalCpuThreads(cores) {
  const n = Number(cores);
  if (!Number.isFinite(n) || n <= 0) return 4;
  return Math.max(1, n <= 4 ? Math.round(n) : Math.min(16, Math.ceil(n / 2)));
}

export function resolveInferenceExecution({
  requestedEngine = INFERENCE_ENGINES.AUTO,
  detection = null
} = {}) {
  const validEngines = Object.values(INFERENCE_ENGINES);
  const requested = validEngines.includes(requestedEngine) ? requestedEngine : INFERENCE_ENGINES.AUTO;
  const effectiveEngine =
    requested === INFERENCE_ENGINES.AUTO
      ? detection?.recommendedEngine || INFERENCE_ENGINES.CPU
      : requested;

  const cpuThreads = computeOptimalCpuThreads(detection?.devices?.cpu?.cores);
  const hasDiscreteGpu = Boolean(detection?.devices?.gpu_pcie?.available);

  switch (effectiveEngine) {
    case INFERENCE_ENGINES.CPU:
      return {
        requestedEngine: requested,
        effectiveEngine,
        backend: 'ollama',
        openvinoDevice: 'CPU',
        requiresOpenVino: false,
        ollamaOptions: { num_gpu: 0, num_thread: cpuThreads },
        note: `Qwen 2.5 VL (Ollama) を CPU 専用 (num_gpu=0 / ${cpuThreads} スレッド) で推論します（外部 GPU は使用しません）。`,
        warning: ''
      };
    case INFERENCE_ENGINES.GPU_PCIE:
      return {
        requestedEngine: requested,
        effectiveEngine,
        backend: 'ollama',
        openvinoDevice: null,
        requiresOpenVino: false,
        ollamaOptions: { num_gpu: -1 },
        note: 'Qwen 2.5 VL (Ollama) で PCIe 外部 GPU へのフルオフロード (num_gpu=-1) を使用します。',
        warning:
          detection && !detection.devices?.gpu_pcie?.available
            ? 'ブラウザから PCIe GPU が未検出です。Ollama 側で認識できない場合は CPU または内蔵 GPU にフォールバックします。'
            : ''
      };
    case INFERENCE_ENGINES.GPU_INTEGRATED: {
      const confirmedNoDiscreteGpu = Boolean(
        detection && detection.devices?.gpu_pcie?.available === false
      );
      if (!confirmedNoDiscreteGpu) {
        return {
          requestedEngine: requested,
          effectiveEngine,
          backend: 'openvino',
          openvinoDevice: 'GPU',
          requiresOpenVino: true,
          ollamaOptions: { num_gpu: 0, num_thread: cpuThreads },
          note: hasDiscreteGpu
            ? '外部 GPU (PCIe) との併用環境で CPU内蔵 GPU を明示的に使うため、OpenVINO ローカルランタイム (127.0.0.1:11435 / device=GPU) を使用します（外部 GPU は使用しません）。'
            : 'CPU内蔵 GPU 専用ランタイム (OpenVINO / 127.0.0.1:11435 / device=GPU) を使用します（外部 GPU は使用しません）。',
          warning:
            detection && !detection.devices?.gpu_integrated?.available
              ? 'CPU内蔵 GPU が未検出のため、OpenVINO ランタイムで実行できない場合があります。'
              : ''
        };
      }
      return {
        requestedEngine: requested,
        effectiveEngine,
        backend: 'ollama',
        openvinoDevice: 'GPU',
        requiresOpenVino: false,
        ollamaOptions: { num_gpu: -1 },
        note: 'Qwen 2.5 VL で CPU内蔵 GPU（OpenVINO 起動時は OpenVINO GPU、未起動時は Ollama GPU オフロード）を使用します。',
        warning:
          detection && !detection.devices?.gpu_integrated?.available
            ? 'ブラウザから CPU内蔵 GPU が未検出です。対応バックエンドが見つからない場合は CPU で実行されます。'
            : ''
      };
    }
    case INFERENCE_ENGINES.NPU:
      return {
        requestedEngine: requested,
        effectiveEngine,
        backend: 'openvino',
        openvinoDevice: 'NPU',
        requiresOpenVino: true,
        ollamaOptions: { num_gpu: 0, num_thread: cpuThreads },
        note: 'NPU 専用ランタイム (OpenVINO GenAI / 127.0.0.1:11435 / device=NPU) を使用して Intel AI Boost 等の NPU で推論します（外部 GPU は使用しません）。',
        warning:
          detection && !detection.devices?.npu?.available
            ? 'NPU が未検出です（Intel AI Boost / Ryzen AI 非搭載またはドライバ未導入の可能性があります）。'
            : ''
      };
    default:
      return {
        requestedEngine: requested,
        effectiveEngine: INFERENCE_ENGINES.CPU,
        backend: 'ollama',
        openvinoDevice: 'CPU',
        requiresOpenVino: false,
        ollamaOptions: { num_gpu: 0, num_thread: cpuThreads },
        note: `Qwen 2.5 VL (Ollama) を CPU モード (num_gpu=0 / ${cpuThreads} スレッド) で推論します。`,
        warning: ''
      };
  }
}
