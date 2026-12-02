import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentController } from '../shared/agent-controller.js';
import { INFERENCE_ENGINES, MSG_TYPES, QWEN_USAGE_MODES } from '../shared/constants.js';
import { readZipEntries } from '../shared/office-parser.js';
import { base64ToUint8Array } from '../shared/pdf-parser.js';
import {
  OPENVINO_DEFAULT_ENDPOINT,
  OPENVINO_LAUNCHER_BAT_FILENAME,
  OPENVINO_LAUNCHER_ZIP_FILENAME,
  OPENVINO_NATIVE_HOST_NAME,
  OPENVINO_SETUP_BAT_FILENAME,
  OPENVINO_SETUP_ZIP_FILENAME,
  QWEN_DEFAULT_ENDPOINT,
  QWEN_DEFAULT_MODEL,
  QWEN_INSTALLER_BAT_FILENAME,
  QWEN_INSTALLER_ZIP_FILENAME,
  QwenLocalClient,
  buildOpenVinoLauncherBatPayload,
  buildOpenVinoLauncherZipPayload,
  buildQwenInstallerBatPayload,
  buildQwenInstallerZipPayload,
  createStickyOffscreenClientAdapter,
  generateOpenVinoPowerShellOneLiner,
  generateQwenPowerShellOneLiner,
  generateQwenWindowsInstallerBat,
  getOpenVinoUpgradePayloads,
  hasExpectedFileExtension,
  isPendingDownloadDanger,
  resolveAiProvider,
  resolveDeterminingDownloadSuggestion,
  sendOpenVinoNativeHostCommand,
  startMonitoredChromeDownload,
  validateLocalOllamaEndpoint
} from '../shared/qwen-client.js';

test('validateLocalOllamaEndpoint permits loopback hosts only and rejects external hosts', () => {
  assert.equal(validateLocalOllamaEndpoint('http://127.0.0.1:11434/'), 'http://127.0.0.1:11434');
  assert.equal(validateLocalOllamaEndpoint('http://localhost:11434'), 'http://localhost:11434');
  assert.throws(() => validateLocalOllamaEndpoint('https://api.example.com'), /ローカル/);
  assert.throws(() => validateLocalOllamaEndpoint('http://192.168.1.50:11434'), /ローカル/);
});

test('QwenLocalClient.checkAvailability detects available, downloadable, cors_blocked, and needs_ollama states', async () => {
  const clientAvail = new QwenLocalClient({
    model: 'qwen2.5vl:3b',
    fetchImpl: async () =>
      new Response(JSON.stringify({ models: [{ name: 'qwen2.5vl:3b' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
  });
  assert.equal((await clientAvail.checkAvailability()).status, 'available');

  const clientDownloadable = new QwenLocalClient({
    model: 'qwen2.5vl:7b',
    fetchImpl: async () =>
      new Response(JSON.stringify({ models: [{ name: 'qwen2.5vl:3b' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
  });
  assert.equal((await clientDownloadable.checkAvailability()).status, 'downloadable');

  const clientCors = new QwenLocalClient({
    fetchImpl: async () => new Response('Forbidden', { status: 403 })
  });
  assert.equal((await clientCors.checkAvailability()).status, 'cors_blocked');

  const clientDown = new QwenLocalClient({
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    }
  });
  assert.equal((await clientDown.checkAvailability()).status, 'needs_ollama');
});

test('QwenLocalClient.installModel parses streamed NDJSON progress and emits percentage', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('{"status":"pulling manifest"}\n'));
      controller.enqueue(encoder.encode('{"status":"downloading","completed":50,"total":200}\n'));
      controller.enqueue(encoder.encode('{"status":"downloading","completed":180,"total":200}\n'));
      controller.enqueue(encoder.encode('{"status":"success"}\n'));
      controller.close();
    }
  });

  const percents = [];
  const client = new QwenLocalClient({
    fetchImpl: async () => new Response(stream, { status: 200 })
  });

  const res = await client.installModel({
    model: 'qwen2.5vl:3b',
    onDownloadProgress: (pct) => percents.push(pct)
  });

  assert.equal(res.ok, true);
  assert.ok(percents.includes(25));
  assert.ok(percents.includes(90));
  assert.equal(percents.at(-1), 100);
});

test('QwenLocalClient.decideAction strips dataUrl prefix, attaches base64 images, and falls back to json format', async () => {
  const requests = [];
  const client = new QwenLocalClient({
    model: 'qwen2.5vl:3b',
    fetchImpl: async (_url, init) => {
      const parsed = JSON.parse(init.body);
      requests.push(parsed);
      if (typeof parsed.format === 'object') {
        return new Response('schema unsupported', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              thought: '検索ボタンをクリックします',
              action: 'click',
              elementId: 4
            })
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
  });

  const result = await client.decideAction({
    promptText: '検索を押してください',
    image: new Uint8Array([1, 2, 3, 4]),
    referenceImages: [{ index: 1, name: 'ref.png', dataUrl: 'data:image/png;base64,QUJDRA==' }]
  });

  assert.equal(requests.length, 2);
  assert.equal(typeof requests[0].format, 'object');
  assert.equal(requests[1].format, 'json');
  assert.deepEqual(requests[1].messages[1].images, ['AQIDBA==', 'QUJDRA==']);
  assert.equal(result.action.action, 'click');
  assert.equal(result.action.elementId, 4);
  assert.equal(result.usage.usedConstraint, false);
  assert.equal(result.usage.usedVision, true);
});

test('installer generators emit valid CRLF batch file and PowerShell one-liner with OLLAMA_ORIGINS', () => {
  assert.equal(QWEN_DEFAULT_ENDPOINT, 'http://127.0.0.1:11434');
  assert.equal(QWEN_DEFAULT_MODEL, 'qwen2.5vl:3b');

  const bat = generateQwenWindowsInstallerBat('qwen2.5vl:7b');
  assert.ok(bat.includes('\r\n'));
  assert.match(bat, /chcp 65001 >nul/);
  assert.match(bat, /setx OLLAMA_ORIGINS "chrome-extension:\/\/\*,http:\/\/localhost:\*,http:\/\/127\.0\.0\.1:\*"/);
  assert.match(bat, /"%OLLAMA_EXE%" pull qwen2\.5vl:7b/);

  const ps = generateQwenPowerShellOneLiner('qwen2.5vl:3b');
  assert.match(ps, /OLLAMA_ORIGINS/);
  assert.match(ps, /pull qwen2\.5vl:3b/);
});

test('buildQwenInstallerBatPayload and buildQwenInstallerZipPayload build self-contained base64 data URLs', async () => {
  const batPayload = buildQwenInstallerBatPayload('qwen2.5vl:7b');
  assert.equal(batPayload.filename, QWEN_INSTALLER_BAT_FILENAME);
  assert.ok(batPayload.dataUrl.startsWith('data:application/octet-stream;base64,'));
  const decodedBat = new TextDecoder().decode(
    base64ToUint8Array(batPayload.dataUrl.replace('data:application/octet-stream;base64,', ''))
  );
  assert.equal(decodedBat, batPayload.batSource);
  assert.ok(decodedBat.includes('\r\n'));
  assert.match(decodedBat, /chcp 65001 >nul/);
  assert.match(decodedBat, /"%OLLAMA_EXE%" pull qwen2\.5vl:7b/);

  const zipPayload = buildQwenInstallerZipPayload('qwen2.5vl:3b');
  assert.equal(zipPayload.filename, QWEN_INSTALLER_ZIP_FILENAME);
  assert.ok(zipPayload.dataUrl.startsWith('data:application/zip;base64,'));
  const entries = await readZipEntries(zipPayload.bytes);
  assert.ok(entries.has('install-qwen25vl.bat'));
  assert.ok(entries.has('README.txt'));
  const zippedBat = new TextDecoder().decode(entries.get('install-qwen25vl.bat'));
  assert.match(zippedBat, /"%OLLAMA_EXE%" pull qwen2\.5vl:3b/);
});

test('isPendingDownloadDanger classifies only active danger states as pending', () => {
  assert.equal(isPendingDownloadDanger(''), false);
  assert.equal(isPendingDownloadDanger(null), false);
  assert.equal(isPendingDownloadDanger('safe'), false);
  assert.equal(isPendingDownloadDanger('accepted'), false);
  assert.equal(isPendingDownloadDanger('deepScannedSafe'), false);
  assert.equal(isPendingDownloadDanger('file'), true);
  assert.equal(isPendingDownloadDanger('uncommon'), true);
  assert.equal(isPendingDownloadDanger('content'), true);
});

function createMockDownloadsApi() {
  const listeners = new Set();
  const state = {
    nextId: 10,
    searchItems: [],
    acceptCalls: [],
    acceptShouldReject: false
  };

  return {
    state,
    listeners,
    api: {
      onChanged: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn)
      },
      download: async (opts) => {
        state.lastOpts = opts;
        return state.nextId;
      },
      acceptDanger: async (id) => {
        state.acceptCalls.push(id);
        if (state.acceptShouldReject) {
          throw new Error('Requires visible window');
        }
      },
      search: async ({ id }) => state.searchItems.filter((i) => i.id === id)
    },
    emit: (delta) => {
      for (const fn of [...listeners]) {
        fn(delta);
      }
    }
  };
}

test('startMonitoredChromeDownload handles normal completion and cleans up listener', async () => {
  const mock = createMockDownloadsApi();
  const events = [];

  await startMonitoredChromeDownload({
    downloadsApi: mock.api,
    url: 'data:application/octet-stream;base64,QQ==',
    filename: 'install-qwen25vl.bat',
    saveAs: true,
    onStarted: (e) => events.push(['started', e]),
    onDanger: (e) => events.push(['danger', e]),
    onComplete: (e) => events.push(['complete', e]),
    onInterrupted: (e) => events.push(['interrupted', e])
  });

  assert.equal(mock.state.lastOpts.saveAs, true);
  assert.equal(mock.listeners.size, 1);

  mock.emit({ id: 10, state: { current: 'complete' }, filename: { current: 'C:\\Downloads\\install-qwen25vl.bat' } });
  await Promise.resolve();

  assert.equal(mock.listeners.size, 0);
  assert.deepEqual(events.map((e) => e[0]), ['started', 'complete']);
  assert.equal(events[1][1].filename, 'C:\\Downloads\\install-qwen25vl.bat');
});

test('startMonitoredChromeDownload prompts acceptDanger once for .bat danger state and handles rejection gracefully', async () => {
  const mock = createMockDownloadsApi();
  const events = [];

  await startMonitoredChromeDownload({
    downloadsApi: mock.api,
    url: 'data:application/octet-stream;base64,QQ==',
    filename: 'install-qwen25vl.bat',
    onDanger: (e) => events.push(['danger', e]),
    onComplete: (e) => events.push(['complete', e])
  });

  mock.emit({ id: 10, danger: { current: 'file' } });
  mock.emit({ id: 10, danger: { current: 'file' } });
  await Promise.resolve();
  await Promise.resolve();
  mock.emit({ id: 10, danger: { current: 'accepted' } });
  mock.emit({ id: 10, state: { current: 'complete' } });
  await Promise.resolve();

  assert.deepEqual(mock.state.acceptCalls, [10]);
  assert.equal(events.length, 2);
  assert.equal(events[0][0], 'danger');
  assert.equal(events[0][1].acceptPromptShown, true);
  assert.equal(events[1][0], 'complete');

  const mockReject = createMockDownloadsApi();
  mockReject.state.nextId = 22;
  mockReject.state.acceptShouldReject = true;
  mockReject.state.searchItems = [{ id: 22, state: 'in_progress', danger: 'file', filename: 'install-qwen25vl.bat' }];
  const rejectEvents = [];

  const mon = await startMonitoredChromeDownload({
    downloadsApi: mockReject.api,
    url: 'data:application/octet-stream;base64,QQ==',
    filename: 'install-qwen25vl.bat',
    onDanger: (e) => rejectEvents.push(e)
  });

  await new Promise((r) => setTimeout(r, 10));
  mon.cancelMonitor();

  assert.deepEqual(mockReject.state.acceptCalls, [22]);
  assert.equal(rejectEvents.length, 1);
  assert.equal(rejectEvents[0].acceptPromptShown, false);
  assert.match(rejectEvents[0].acceptError, /visible window/);
});

test('startMonitoredChromeDownload distinguishes USER_CANCELED and FILE_BLOCKED interruptions', async () => {
  const mock1 = createMockDownloadsApi();
  const interrupted1 = [];
  await startMonitoredChromeDownload({
    downloadsApi: mock1.api,
    url: 'data:application/octet-stream;base64,QQ==',
    filename: 'install-qwen25vl.bat',
    onInterrupted: (e) => interrupted1.push(e)
  });
  mock1.emit({ id: 10, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } });
  assert.equal(mock1.listeners.size, 0);
  assert.deepEqual(interrupted1, [{ downloadId: 10, error: 'USER_CANCELED', canceled: true }]);

  const mock2 = createMockDownloadsApi();
  mock2.state.nextId = 11;
  const interrupted2 = [];
  await startMonitoredChromeDownload({
    downloadsApi: mock2.api,
    url: 'data:application/octet-stream;base64,QQ==',
    filename: 'install-qwen25vl.bat',
    onInterrupted: (e) => interrupted2.push(e)
  });
  mock2.emit({ id: 11, state: { current: 'interrupted' }, error: { current: 'FILE_BLOCKED' } });
  assert.equal(mock2.listeners.size, 0);
  assert.deepEqual(interrupted2, [{ downloadId: 11, error: 'FILE_BLOCKED', canceled: false }]);
});

test('resolveAiProvider respects disabled, fallback, and always-prioritize Qwen modes', () => {
  assert.deepEqual(
    resolveAiProvider({ useQwenFallback: false, qwenUsageMode: QWEN_USAGE_MODES.FALLBACK, nanoStatus: 'available' }),
    { provider: 'nano', useQwenNow: false, useQwenFallback: false, mode: 'disabled' }
  );
  assert.deepEqual(
    resolveAiProvider({ useQwenFallback: false, qwenUsageMode: QWEN_USAGE_MODES.ALWAYS, nanoStatus: 'unavailable' }),
    { provider: 'nano', useQwenNow: false, useQwenFallback: false, mode: 'disabled' }
  );
  assert.deepEqual(
    resolveAiProvider({ useQwenFallback: true, qwenUsageMode: QWEN_USAGE_MODES.FALLBACK, nanoStatus: 'available' }),
    { provider: 'auto', useQwenNow: false, useQwenFallback: true, mode: QWEN_USAGE_MODES.FALLBACK }
  );
  assert.deepEqual(
    resolveAiProvider({ useQwenFallback: true, qwenUsageMode: QWEN_USAGE_MODES.FALLBACK, nanoStatus: 'unavailable' }),
    { provider: 'qwen_local', useQwenNow: true, useQwenFallback: true, mode: QWEN_USAGE_MODES.FALLBACK }
  );
  assert.deepEqual(
    resolveAiProvider({ useQwenFallback: true, qwenUsageMode: QWEN_USAGE_MODES.ALWAYS, nanoStatus: 'available' }),
    { provider: 'qwen_local', useQwenNow: true, useQwenFallback: true, mode: QWEN_USAGE_MODES.ALWAYS }
  );
  assert.deepEqual(
    resolveAiProvider({ useQwenFallback: true, qwenUsageMode: QWEN_USAGE_MODES.ALWAYS, nanoStatus: 'unavailable' }),
    { provider: 'qwen_local', useQwenNow: true, useQwenFallback: true, mode: QWEN_USAGE_MODES.ALWAYS }
  );
});

test('QwenLocalClient applies inferenceEngine Ollama options (num_gpu / num_thread)', async () => {
  const bodies = [];
  const client = new QwenLocalClient({
    model: 'qwen2.5vl:3b',
    inferenceEngine: INFERENCE_ENGINES.CPU,
    deviceDetection: {
      recommendedEngine: INFERENCE_ENGINES.GPU_PCIE,
      devices: {
        cpu: { available: true, cores: 16 },
        gpu_integrated: { available: true },
        gpu_pcie: { available: true },
        npu: { available: false }
      }
    },
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response(
        JSON.stringify({
          message: { content: JSON.stringify({ thought: 'ok', action: 'done', message: '完了' }) }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
  });

  const cpuRes = await client.decideAction({ promptText: 'test' });
  assert.equal(bodies[0].options.num_gpu, 0);
  assert.equal(bodies[0].options.num_thread, 8);
  assert.equal(cpuRes.usage.inferenceEngine, INFERENCE_ENGINES.CPU);

  client.configure({ inferenceEngine: INFERENCE_ENGINES.GPU_PCIE });
  const gpuRes = await client.decideAction({ promptText: 'test' });
  assert.equal(bodies[1].options.num_gpu, -1);
  assert.equal(gpuRes.usage.inferenceEngine, INFERENCE_ENGINES.GPU_PCIE);
});

test('QwenLocalClient routes NPU and dual-GPU iGPU exclusively to OpenVINO runtime and never falls back to external GPU', async () => {
  const dualGpuDetection = {
    recommendedEngine: INFERENCE_ENGINES.GPU_PCIE,
    devices: {
      cpu: { available: true, cores: 20 },
      gpu_integrated: { available: true, name: 'Intel(R) Graphics' },
      gpu_pcie: { available: true, name: 'NVIDIA GeForce RTX 5070' },
      npu: { available: true, name: 'Intel(R) AI Boost (NPU)' }
    }
  };

  // Case 1: OpenVINO runtime down -> returns needs_npu_runtime and initialize throws instead of calling 11434
  const calledUrlsWhenDown = [];
  const downClient = new QwenLocalClient({
    model: 'qwen2.5vl:3b',
    inferenceEngine: INFERENCE_ENGINES.NPU,
    deviceDetection: dualGpuDetection,
    fetchImpl: async (url) => {
      calledUrlsWhenDown.push(url);
      throw new Error('ECONNREFUSED');
    }
  });
  const downAvail = await downClient.checkAvailability();
  assert.equal(downAvail.status, 'needs_npu_runtime');
  assert.equal(downAvail.backend, 'openvino');
  assert.equal(downAvail.activeDevice, 'NPU');
  assert.ok(calledUrlsWhenDown.every((u) => u.startsWith(OPENVINO_DEFAULT_ENDPOINT)));
  await assert.rejects(() => downClient.initialize({ useVision: true }), /OpenVINO/);

  // Case 2: OpenVINO runtime active with NPU & GPU -> routes /api/tags and /api/chat strictly to 127.0.0.1:11435
  const requests = [];
  const ovClient = new QwenLocalClient({
    model: 'qwen2.5vl:3b',
    inferenceEngine: INFERENCE_ENGINES.NPU,
    deviceDetection: dualGpuDetection,
    fetchImpl: async (url, init = {}) => {
      requests.push({ url, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({
            ok: true,
            serverVersion: 5,
            backend: 'openvino_genai',
            devices: ['CPU', 'GPU', 'NPU'],
            models: [{ name: 'qwen2.5vl:3b' }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          backend: 'openvino_genai',
          device: requests.at(-1).body.options.device,
          message: { content: JSON.stringify({ thought: 'NPUで実行', action: 'done', message: '完了' }) }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
  });

  const avail = await ovClient.checkAvailability();
  assert.equal(avail.status, 'available');
  assert.equal(avail.backend, 'openvino');
  assert.equal(avail.activeDevice, 'NPU');

  const initRes = await ovClient.initialize({ useVision: true });
  assert.equal(initRes.backend, 'openvino');
  assert.equal(initRes.activeDevice, 'NPU');
  assert.equal(initRes.apiVariant, 'OpenVinoQwen25VL');

  const npuAction = await ovClient.decideAction({ promptText: 'NPUテスト' });
  const chatReq = requests.find((r) => r.url.endsWith('/api/chat'));
  assert.ok(chatReq.url.startsWith(OPENVINO_DEFAULT_ENDPOINT));
  assert.equal(chatReq.body.options.device, 'NPU');
  assert.equal(chatReq.body.options.num_gpu, undefined);
  assert.equal(npuAction.usage.backend, 'openvino');
  assert.equal(npuAction.usage.activeDevice, 'NPU');

  // Case 3: Dual-GPU iGPU also routes to OpenVINO with device=GPU (never Ollama CUDA)
  ovClient.configure({ inferenceEngine: INFERENCE_ENGINES.GPU_INTEGRATED });
  const igpuAction = await ovClient.decideAction({ promptText: 'iGPUテスト' });
  const igpuReq = requests.at(-1);
  assert.ok(igpuReq.url.startsWith(OPENVINO_DEFAULT_ENDPOINT));
  assert.equal(igpuReq.body.options.device, 'GPU');
  assert.equal(igpuAction.usage.activeDevice, 'GPU');
});

test('OpenVINO iGPU retries a successful HTTP response with an empty action on the same device', async () => {
  const chatRequests = [];
  const client = new QwenLocalClient({
    inferenceEngine: INFERENCE_ENGINES.GPU_INTEGRATED,
    deviceDetection: {
      devices: {
        gpu_integrated: { available: true },
        gpu_pcie: { available: true }
      }
    },
    fetchImpl: async (url, init) => {
      if (url === `${OPENVINO_DEFAULT_ENDPOINT}/api/tags`) {
        return Response.json({
          serverVersion: 5,
          devices: ['GPU'],
          models: [{ name: QWEN_DEFAULT_MODEL }]
        });
      }
      assert.equal(url, `${OPENVINO_DEFAULT_ENDPOINT}/api/chat`);
      chatRequests.push(JSON.parse(init.body));
      const output = chatRequests.length === 1
        ? { thought: '次の操作を検討', action: '' }
        : { thought: '対象をクリック', action: 'click', elementId: 2 };
      return Response.json({ message: { content: JSON.stringify(output) } });
    }
  });

  await client.initialize({ useVision: true });
  const result = await client.decideAction({
    promptText: '画面の対象をクリック',
    image: new Uint8Array([1, 2, 3]),
    referenceImages: [{ name: 'ref.png', dataUrl: 'data:image/png;base64,BAUG' }]
  });

  assert.equal(chatRequests.length, 2);
  for (const body of chatRequests) {
    assert.equal(body.options.device, 'GPU');
    assert.equal(body.format, undefined);
    assert.deepEqual(body.messages[1].images, ['AQID', 'BAUG']);
  }
  assert.match(chatRequests[1].messages[1].content, /出力形式の再指定[\s\S]*"observation"[\s\S]*"action" には使用可能なアクション名/);
  assert.equal(result.action.action, 'click');
  assert.equal(result.action.elementId, 2);
  assert.equal(result.usage.activeDevice, 'GPU');
  assert.equal(result.usage.usedConstraint, false);
  assert.equal(result.usage.usedVision, true);
});

test('QwenLocalClient rejects repeated missing actions without dropping the screenshot', async () => {
  const chatRequests = [];
  const client = new QwenLocalClient({
    inferenceEngine: INFERENCE_ENGINES.GPU_INTEGRATED,
    deviceDetection: {
      devices: {
        gpu_integrated: { available: true },
        gpu_pcie: { available: true }
      }
    },
    fetchImpl: async (_url, init) => {
      chatRequests.push(JSON.parse(init.body));
      return Response.json({ message: { content: '{}' } });
    }
  });

  await assert.rejects(
    () => client.decideAction({ promptText: '画面を確認', image: new Uint8Array([1, 2, 3]) }),
    /"action".*指定されていません/
  );
  assert.deepEqual(chatRequests.map((body) => body.messages[1].images), [['AQID'], ['AQID']]);
});

test('buildOpenVinoLauncherBatPayload and buildOpenVinoLauncherZipPayload emit valid NPU runtime assets', async () => {
  const batPayload = buildOpenVinoLauncherBatPayload('qwen2.5vl:3b', 'NPU');
  assert.equal(batPayload.filename, OPENVINO_LAUNCHER_BAT_FILENAME);
  assert.ok(batPayload.batSource.includes('\r\n'));
  assert.match(batPayload.batSource, /--device NPU/);
  assert.match(batPayload.batSource, /openvino-genai/);

  const zipPayload = buildOpenVinoLauncherZipPayload('qwen2.5vl:3b', 'NPU');
  assert.equal(zipPayload.filename, OPENVINO_LAUNCHER_ZIP_FILENAME);
  const entries = await readZipEntries(zipPayload.bytes);
  assert.ok(entries.has(OPENVINO_LAUNCHER_BAT_FILENAME));
  assert.ok(entries.has('README.txt'));
});

test('sendOpenVinoNativeHostCommand handles start, already_running, stop, not_registered, and unavailable API', async () => {
  const unavail = await sendOpenVinoNativeHostCommand({ runtimeApi: null, action: 'start' });
  assert.equal(unavail.ok, false);
  assert.equal(unavail.reason, 'api_unavailable');

  const sentPayloads = [];
  const runtimeStart = {
    sendNativeMessage: async (hostName, payload) => {
      sentPayloads.push({ hostName, payload });
      if (payload.action === 'start') {
        return { ok: true, status: 'starting', pid: 4321, port: 11435, device: payload.device };
      }
      if (payload.action === 'stop') {
        return { ok: true, status: 'stopped', port: 11435 };
      }
      return { ok: true, status: 'already_running', port: 11435 };
    }
  };

  const startRes = await sendOpenVinoNativeHostCommand({
    runtimeApi: runtimeStart,
    action: 'start',
    model: 'qwen2.5vl:3b',
    device: 'GPU'
  });
  assert.equal(startRes.ok, true);
  assert.equal(startRes.status, 'starting');
  assert.equal(startRes.pid, 4321);
  assert.equal(sentPayloads[0].hostName, OPENVINO_NATIVE_HOST_NAME);
  assert.equal(sentPayloads[0].payload.device, 'GPU');

  const stopRes = await sendOpenVinoNativeHostCommand({
    runtimeApi: runtimeStart,
    action: 'stop'
  });
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.status, 'stopped');

  const runtimeNotFound = {
    sendNativeMessage: async () => {
      throw new Error('Specified native messaging host not found.');
    }
  };
  const notRegRes = await sendOpenVinoNativeHostCommand({
    runtimeApi: runtimeNotFound,
    action: 'start'
  });
  assert.equal(notRegRes.ok, false);
  assert.equal(notRegRes.registered, false);
  assert.equal(notRegRes.reason, 'not_registered');

  const runtimeForbidden = {
    sendNativeMessage: async () => {
      throw new Error('Access to the specified native messaging host is forbidden.');
    }
  };
  const forbiddenRes = await sendOpenVinoNativeHostCommand({
    runtimeApi: runtimeForbidden,
    action: 'start'
  });
  assert.equal(forbiddenRes.ok, false);
  assert.equal(forbiddenRes.registered, false);
  assert.equal(forbiddenRes.reason, 'not_registered');
});

test('1-click OpenVINO setup builders embed Native Messaging host registration and extension ID', async () => {
  const extId = 'abcdefghijklmnopabcdefghijklmnop';
  const setupBat = buildOpenVinoLauncherBatPayload('qwen2.5vl:3b', 'NPU', {
    extensionId: extId,
    oneClickSetup: true
  });
  assert.equal(setupBat.filename, OPENVINO_SETUP_BAT_FILENAME);
  assert.match(
    setupBat.batSource,
    /reg add "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com\.nanocu\.openvino_host"/
  );
  assert.match(setupBat.batSource, new RegExp(`chrome-extension://${extId}/`));
  assert.match(setupBat.batSource, /openvino-native-host\.py/);
  assert.match(setupBat.batSource, /openvino-native-host\.bat/);
  assert.match(setupBat.batSource, /--start-detached --restart --port 11435 --device NPU/);

  const setupZip = buildOpenVinoLauncherZipPayload('qwen2.5vl:3b', 'GPU', {
    extensionId: extId,
    oneClickSetup: true
  });
  assert.equal(setupZip.filename, OPENVINO_SETUP_ZIP_FILENAME);
  const entries = await readZipEntries(setupZip.bytes);
  assert.ok(entries.has(OPENVINO_SETUP_BAT_FILENAME));
  assert.ok(entries.has('README.txt'));

  const psCmd = generateOpenVinoPowerShellOneLiner('qwen2.5vl:3b', 'NPU', { extensionId: extId });
  assert.match(psCmd, /HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com\.nanocu\.openvino_host/);
  assert.match(psCmd, new RegExp(`chrome-extension://${extId}/`));
  assert.match(psCmd, /--start-detached/);
});

test('resolveDeterminingDownloadSuggestion preserves .bat/.zip filenames and hasExpectedFileExtension detects stripped extensions', () => {
  const pendingMap = new Map([
    [
      'blob:chrome-extension://abcdefghijklmnop/1234',
      { filename: 'setup-openvino-1click.bat', createdAt: Date.now() }
    ]
  ]);

  // Even when Chrome passes a stripped filename like "download", onDeterminingFilename restores .bat
  const restored = resolveDeterminingDownloadSuggestion({
    item: {
      url: 'blob:chrome-extension://abcdefghijklmnop/1234',
      filename: 'download',
      byExtensionId: 'abcdefghijklmnop'
    },
    pendingMap,
    ownExtensionId: 'abcdefghijklmnop'
  });
  assert.equal(restored.handled, true);
  assert.deepEqual(restored.suggestion, {
    filename: 'setup-openvino-1click.bat',
    conflictAction: 'uniquify'
  });

  // Own downloads without pending registration still bypass media viewer interception cleanly
  const ownUnlisted = resolveDeterminingDownloadSuggestion({
    item: {
      url: 'https://example.com/other.pdf',
      filename: 'other.pdf',
      byExtensionId: 'abcdefghijklmnop'
    },
    pendingMap,
    ownExtensionId: 'abcdefghijklmnop'
  });
  assert.equal(ownUnlisted.handled, true);
  assert.equal(ownUnlisted.suggestion, null);

  // External website downloads remain unhandled so media viewer interceptor runs
  const external = resolveDeterminingDownloadSuggestion({
    item: {
      url: 'https://example.com/video.mp4',
      filename: 'video.mp4',
      byExtensionId: ''
    },
    pendingMap,
    ownExtensionId: 'abcdefghijklmnop'
  });
  assert.equal(external.handled, false);

  assert.equal(hasExpectedFileExtension('C:\\Users\\user\\Downloads\\setup-openvino-1click.bat', 'setup-openvino-1click.bat'), true);
  assert.equal(hasExpectedFileExtension('C:\\Users\\user\\Downloads\\setup-openvino-1click (1).bat', 'setup-openvino-1click.bat'), true);
  assert.equal(hasExpectedFileExtension('C:\\Users\\user\\Downloads\\setup-openvino-1click', 'setup-openvino-1click.bat'), false);
  assert.equal(hasExpectedFileExtension('C:\\Users\\user\\Downloads\\download', 'install-qwen25vl.bat'), false);
});

test('resolveAiProvider enforces local CPU/NPU/iGPU routing safely without leaking to PCIe GPU Nano', () => {
  const dualGpuDetection = {
    chromeActiveGpu: { kind: 'gpu_pcie', name: 'NVIDIA GeForce RTX 5070' },
    devices: {
      cpu: { available: true },
      gpu_integrated: { available: true, name: 'Intel(R) Graphics' },
      gpu_pcie: { available: true, name: 'NVIDIA GeForce RTX 5070' },
      npu: { available: true }
    }
  };
  const igpuOnlyDetection = {
    chromeActiveGpu: { kind: 'gpu_integrated', name: 'Intel(R) Iris(R) Xe Graphics' },
    devices: {
      cpu: { available: true },
      gpu_integrated: { available: true, name: 'Intel(R) Iris(R) Xe Graphics' },
      gpu_pcie: { available: false, name: '' },
      npu: { available: false }
    }
  };

  for (const engine of [INFERENCE_ENGINES.CPU, INFERENCE_ENGINES.NPU, INFERENCE_ENGINES.GPU_INTEGRATED]) {
    const forced = resolveAiProvider({
      useQwenFallback: true,
      qwenUsageMode: QWEN_USAGE_MODES.FALLBACK,
      nanoStatus: 'available',
      inferenceEngine: engine,
      deviceDetection: dualGpuDetection
    });
    assert.equal(forced.provider, 'qwen_local');
    assert.equal(forced.useQwenNow, true);
    assert.equal(forced.forcedByInferenceEngine, true);
  }

  // Even when Qwen toggle is OFF, CPU / NPU / dual-GPU iGPU auto-route to local runtime so Nano never runs on RTX PCIe GPU
  for (const engine of [INFERENCE_ENGINES.CPU, INFERENCE_ENGINES.NPU, INFERENCE_ENGINES.GPU_INTEGRATED]) {
    const overridden = resolveAiProvider({
      useQwenFallback: false,
      qwenUsageMode: QWEN_USAGE_MODES.FALLBACK,
      nanoStatus: 'available',
      inferenceEngine: engine,
      deviceDetection: dualGpuDetection
    });
    assert.equal(overridden.provider, 'qwen_local');
    assert.equal(overridden.useQwenNow, true);
    assert.equal(overridden.useQwenFallback, true);
    assert.equal(overridden.forcedByInferenceEngine, true);
  }

  // When Chrome itself runs on CPU-integrated GPU and Qwen is OFF, allow Gemini Nano directly
  const igpuNano = resolveAiProvider({
    useQwenFallback: false,
    qwenUsageMode: QWEN_USAGE_MODES.FALLBACK,
    nanoStatus: 'available',
    inferenceEngine: INFERENCE_ENGINES.GPU_INTEGRATED,
    deviceDetection: igpuOnlyDetection
  });
  assert.deepEqual(igpuNano, {
    provider: 'nano',
    useQwenNow: false,
    useQwenFallback: false,
    mode: 'disabled'
  });
});

test('createStickyOffscreenClientAdapter prevents AgentController.run double-initialize from resetting CPU/NPU to Nano GPU', async () => {
  const initMessages = [];
  const emitted = [];
  const adapter = createStickyOffscreenClientAdapter({
    ensureOffscreen: async () => {},
    sendMessage: async (msg) => {
      if (msg.type === MSG_TYPES.OFFSCREEN_NANO_INIT) {
        initMessages.push(msg);
        return {
          ok: true,
          multimodal: true,
          apiVariant: 'OpenVinoQwen25VL',
          backend: 'openvino',
          activeDevice: 'NPU',
          inferenceEngine: msg.inferenceEngine,
          model: msg.qwenModel
        };
      }
      if (msg.type === MSG_TYPES.OFFSCREEN_NANO_DECIDE) {
        return {
          ok: true,
          action: { thought: '完了', action: 'done', message: 'NPUで完了しました' },
          usage: { backend: 'openvino', activeDevice: 'NPU' }
        };
      }
      return { ok: true };
    },
    defaultInit: {
      useVision: true,
      provider: 'qwen_local',
      useQwenFallback: true,
      qwenModel: 'qwen2.5vl:3b',
      qwenEndpoint: QWEN_DEFAULT_ENDPOINT,
      inferenceEngine: INFERENCE_ENGINES.NPU,
      deviceDetection: {
        devices: {
          cpu: { available: true, cores: 20 },
          gpu_integrated: { available: true },
          gpu_pcie: { available: true },
          npu: { available: true }
        }
      }
    }
  });

  // First initialize from background runner
  await adapter.initialize();

  // Second initialize comes from AgentController.run without provider/qwen flags
  const controller = new AgentController({
    nanoClient: adapter,
    async observe() {
      return {
        snapshot: { restricted: false, url: 'https://example.com', title: 'Test', elements: [] },
        image: null
      };
    },
    async executeAction() {
      return { ok: true };
    },
    onEvent(ev) {
      emitted.push(ev);
    }
  });

  const outcome = await controller.run({
    goal: 'NPUテスト',
    settings: {
      inferenceEngine: INFERENCE_ENGINES.NPU,
      useVision: true,
      actionDelayMs: 0
    }
  });

  assert.equal(outcome.status, 'completed');
  assert.equal(initMessages.length, 1);
  assert.equal(initMessages[0].provider, 'qwen_local');
  assert.equal(initMessages[0].inferenceEngine, INFERENCE_ENGINES.NPU);
  const readyEv = emitted.find((e) => e.type === 'session_ready');
  assert.equal(readyEv.backend, 'openvino');
  assert.equal(readyEv.activeDevice, 'NPU');
});

test('QwenLocalClient.initialize in CPU mode evicts GPU-cached Ollama model and uses OpenVINO CPU if available', async () => {
  // Case 1: Ollama has qwen2.5vl:3b lingering in VRAM -> evict via keep_alive: 0 before CPU run
  const ollamaCalls = [];
  const ollamaCpuClient = new QwenLocalClient({
    model: 'qwen2.5vl:3b',
    inferenceEngine: INFERENCE_ENGINES.CPU,
    fetchImpl: async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      ollamaCalls.push({ url, method: init.method || 'GET', body });
      if (url === `${OPENVINO_DEFAULT_ENDPOINT}/api/tags`) {
        throw new Error('OpenVINO not running');
      }
      if (url === `${QWEN_DEFAULT_ENDPOINT}/api/tags`) {
        return new Response(JSON.stringify({ models: [{ name: 'qwen2.5vl:3b' }] }), { status: 200 });
      }
      if (url === `${QWEN_DEFAULT_ENDPOINT}/api/ps`) {
        return new Response(
          JSON.stringify({ models: [{ name: 'qwen2.5vl:3b', size_vram: 2500000000 }] }),
          { status: 200 }
        );
      }
      if (url === `${QWEN_DEFAULT_ENDPOINT}/api/generate`) {
        return new Response(JSON.stringify({ done: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }
  });

  const cpuInit = await ollamaCpuClient.initialize({ useVision: true });
  assert.equal(cpuInit.backend, 'ollama');
  assert.equal(cpuInit.activeDevice, 'CPU');
  const unloadCall = ollamaCalls.find((c) => c.url === `${QWEN_DEFAULT_ENDPOINT}/api/generate`);
  assert.ok(unloadCall);
  assert.equal(unloadCall.body.model, 'qwen2.5vl:3b');
  assert.equal(unloadCall.body.keep_alive, 0);

  // Case 2: OpenVINO runtime is running with CPU & model -> CPU mode uses OpenVINO (zero CUDA GPU)
  const ovCalls = [];
  const ovCpuClient = new QwenLocalClient({
    model: 'qwen2.5vl:3b',
    inferenceEngine: INFERENCE_ENGINES.CPU,
    fetchImpl: async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      ovCalls.push({ url, body });
      if (url === `${OPENVINO_DEFAULT_ENDPOINT}/api/tags`) {
        return new Response(
          JSON.stringify({ ok: true, serverVersion: 5, devices: ['CPU', 'NPU'], models: [{ name: 'qwen2.5vl:3b' }] }),
          { status: 200 }
        );
      }
      if (url === `${OPENVINO_DEFAULT_ENDPOINT}/api/chat`) {
        return new Response(
          JSON.stringify({
            backend: 'openvino_genai',
            device: 'CPU',
            message: { content: JSON.stringify({ thought: 'CPU推論', action: 'done', message: '完了' }) }
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }
  });

  const ovInit = await ovCpuClient.initialize({ useVision: true });
  assert.equal(ovInit.backend, 'openvino');
  assert.equal(ovInit.activeDevice, 'CPU');
  const cpuRes = await ovCpuClient.decideAction({ promptText: 'CPUテスト' });
  const chatReq = ovCalls.find((c) => c.url === `${OPENVINO_DEFAULT_ENDPOINT}/api/chat`);
  assert.ok(chatReq);
  assert.equal(chatReq.body.options.device, 'CPU');
  assert.equal(cpuRes.usage.backend, 'openvino');
  assert.equal(cpuRes.usage.activeDevice, 'CPU');
});

test('OpenVINO v1 server detection returns needs_server_update and upgrade command forwards serverSourceB64/hostSourceB64', async () => {
  const legacyClient = new QwenLocalClient({
    model: 'qwen2.5vl:3b',
    inferenceEngine: INFERENCE_ENGINES.GPU_INTEGRATED,
    deviceDetection: {
      devices: {
        cpu: { available: true },
        gpu_integrated: { available: true },
        gpu_pcie: { available: true },
        npu: { available: true }
      }
    },
    fetchImpl: async (url) => {
      if (url.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({ ok: true, backend: 'openvino_genai', devices: ['CPU', 'GPU', 'NPU'], models: [{ name: 'qwen2.5vl:3b' }] }),
          { status: 200 }
        );
      }
      throw new Error(`Should not call ${url} on v1 server`);
    }
  });

  const avail = await legacyClient.checkAvailability();
  assert.equal(avail.status, 'needs_server_update');
  assert.equal(avail.needsServerUpdate, true);
  assert.equal(avail.serverVersion, 1);
  await assert.rejects(() => legacyClient.initialize({ useVision: true }), /最新版へ更新/);

  const sent = [];
  const payloads = getOpenVinoUpgradePayloads();
  assert.ok(payloads.serverSourceB64.length > 100);
  assert.ok(payloads.hostSourceB64.length > 100);

  const upg = await sendOpenVinoNativeHostCommand({
    runtimeApi: {
      sendNativeMessage: async (hostName, payload) => {
        sent.push({ hostName, payload });
        return { ok: true, status: 'starting', upgraded: true, port: 11435 };
      }
    },
    action: 'upgrade',
    model: 'qwen2.5vl:3b',
    device: 'GPU',
    ...payloads
  });
  assert.equal(upg.ok, true);
  assert.equal(sent[0].payload.action, 'upgrade');
  assert.equal(sent[0].payload.serverSourceB64, payloads.serverSourceB64);
  assert.equal(sent[0].payload.hostSourceB64, payloads.hostSourceB64);

  const setupBat = buildOpenVinoLauncherBatPayload('qwen2.5vl:3b', 'GPU', {
    extensionId: 'abcdefghijklmnopabcdefghijklmnop',
    oneClickSetup: true
  });
  assert.match(setupBat.batSource, /--start-detached --restart --port 11435 --device GPU/);

  // Windows cmd.exe enforces an 8191-character limit per command line: every line must stay well below it
  const batLines = setupBat.batSource.split(/\r\n/);
  const maxLineLen = Math.max(...batLines.map((l) => l.length));
  assert.ok(maxLineLen < 1000, `Expected max .bat line length < 1000 chars for cmd.exe safety, got ${maxLineLen}`);

  const extractBlock = (name) => {
    const m = setupBat.batSource.match(new RegExp(`:::BEGIN_${name}:::([\\s\\S]*?):::END_${name}:::`));
    assert.ok(m, `Expected ${name} block in generated .bat`);
    return Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8');
  };
  const decodedServer = extractBlock('SERVER_PY');
  const decodedHost = extractBlock('HOST_PY');
  const decodedBat = extractBlock('HOST_BAT');
  assert.match(decodedServer, /SERVER_VERSION\s*=\s*5/);
  assert.match(decodedHost, /def upgrade_runtime/);
  assert.ok(decodedBat.startsWith('@echo off'));
});

test('sticky offscreen adapter re-initializes instead of falling back to Gemini Nano when offscreen lost its client', async () => {
  const sent = [];
  let offscreenReady = false;
  const adapter = createStickyOffscreenClientAdapter({
    ensureOffscreen: async () => {},
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === MSG_TYPES.OFFSCREEN_NANO_INIT) {
        offscreenReady = true;
        return { ok: true, multimodal: true, backend: 'openvino', activeDevice: 'NPU' };
      }
      if (msg.type === MSG_TYPES.OFFSCREEN_NANO_DECIDE) {
        if (!offscreenReady) {
          return { ok: false, needsInit: true, error: 'not initialized' };
        }
        return { ok: true, action: { action: 'done', message: 'ok' }, usage: { activeDevice: 'NPU' } };
      }
      return { ok: true };
    },
    defaultInit: { provider: 'qwen_local', inferenceEngine: INFERENCE_ENGINES.NPU, qwenModel: 'qwen2.5vl:3b' }
  });

  await adapter.initialize();
  // Simulate the offscreen document being recreated (module state reset to Gemini Nano default)
  offscreenReady = false;
  const res = await adapter.decideAction({ promptText: 'test' });

  assert.equal(res.action.action, 'done');
  const types = sent.map((m) => m.type);
  assert.deepEqual(types, [
    MSG_TYPES.OFFSCREEN_NANO_INIT,
    MSG_TYPES.OFFSCREEN_NANO_DECIDE,
    MSG_TYPES.OFFSCREEN_NANO_INIT,
    MSG_TYPES.OFFSCREEN_NANO_DECIDE
  ]);
  assert.ok(sent.filter((m) => m.type === MSG_TYPES.OFFSCREEN_NANO_DECIDE).every((m) => m.provider === 'qwen_local'));
  assert.equal(sent[2].provider, 'qwen_local');
  assert.equal(sent[2].inferenceEngine, INFERENCE_ENGINES.NPU);
});

test('embedded OpenVINO server passes NPU MAX_PROMPT_LEN as top-level property and matches scripts/ server version', async () => {
  const { readFile } = await import('node:fs/promises');
  const { serverSourceB64 } = getOpenVinoUpgradePayloads();
  const embedded = new TextDecoder().decode(base64ToUint8Array(serverSourceB64));
  const scriptSource = await readFile(new URL('../scripts/openvino-vlm-server.py', import.meta.url), 'utf8');

  for (const [label, src] of [['embedded', embedded], ['scripts', scriptSource]]) {
    assert.match(src, /SERVER_VERSION = 5\b/, label);
    assert.match(src, /start_chat\(/, label);
    assert.match(src, /"MAX_PROMPT_LEN": NPU_MAX_PROMPT/, label);
    assert.doesNotMatch(src, /"DEVICE_PROPERTIES"/, label);
    assert.doesNotMatch(src, /\["<image>"\]/, label);
  }
  assert.match(embedded, /def fit_prompt\(/);
  assert.match(scriptSource, /def fit_messages_to_budget\(/);
});

test('OpenVINO v2/v3 runtimes (pre NPU prompt-length / system-role fixes) are reported as needs_server_update', async () => {
  for (const serverVersion of [2, 3, 4]) {
    const client = new QwenLocalClient({
      model: 'qwen2.5vl:3b',
      inferenceEngine: INFERENCE_ENGINES.NPU,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ ok: true, serverVersion, devices: ['CPU', 'NPU'], models: [{ name: 'qwen2.5vl:3b' }] }),
          { status: 200 }
        )
    });
    const avail = await client.checkAvailability();
    assert.equal(avail.status, 'needs_server_update');
    assert.equal(avail.serverVersion, serverVersion);
  }
});

test('OpenVINO PowerShell one-liner stays within the 32,767-character command limit', () => {
  for (const model of ['qwen2.5vl:3b', 'qwen2.5vl:7b']) {
    for (const device of ['NPU', 'GPU']) {
      const cmd = generateOpenVinoPowerShellOneLiner(model, device, { extensionId: 'abcdefghijklmnopabcdefghijklmnop' });
      assert.ok(cmd.length < 32767, `${model}/${device}: ${cmd.length}`);
    }
  }
});

test('QwenLocalClient recovers an action from malformed OpenVINO output without an extra request', async () => {
  const chatRequests = [];
  const client = new QwenLocalClient({
    inferenceEngine: INFERENCE_ENGINES.NPU,
    fetchImpl: async (_url, init) => {
      chatRequests.push(JSON.parse(init.body));
      // unescaped inner quotes + output cut off before the closing brace
      return Response.json({
        message: { content: '{"thought":"「"検索"」欄に入力","action":"type","elementId":4,"text":"東京' }
      });
    }
  });
  const res = await client.decideAction({ promptText: 'x' });
  assert.equal(chatRequests.length, 1);
  assert.equal(res.action.action, 'type');
  assert.equal(res.action.elementId, 4);
  assert.equal(res.action.text, '東京');
});
