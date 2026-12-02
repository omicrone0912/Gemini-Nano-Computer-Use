import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClickEvents,
  buildKeyEvents,
  createCdpSessionManager,
  createPageActionExecutor,
  parseKeyCombo
} from '../shared/browser-input.js';
import { MSG_TYPES } from '../shared/constants.js';

test('parseKeyCombo normalizes modifiers, aliases and single characters', () => {
  assert.deepEqual(parseKeyCombo('ctrl+a').modifiers, ['Control']);
  assert.equal(parseKeyCombo('ctrl+a').main.code, 'KeyA');
  assert.equal(parseKeyCombo('Control+Shift+Tab').bits, 2 | 8);
  assert.equal(parseKeyCombo('Shift+Tab').label, 'Shift+Tab');
  assert.equal(parseKeyCombo('esc').main.key, 'Escape');
  assert.equal(parseKeyCombo('down').main.key, 'ArrowDown');
  assert.equal(parseKeyCombo('F5').main.keyCode, 116);
  assert.equal(parseKeyCombo('Shift').main.key, 'Shift');
  assert.equal(parseKeyCombo('Control++').main.key, '+');
  assert.equal(parseKeyCombo('').main.key, 'Enter');
});

test('buildKeyEvents wraps the key in modifier down/up and only types text without command modifiers', () => {
  const selectAll = buildKeyEvents('Control+A');
  assert.deepEqual(
    selectAll.map((e) => [e.type, e.key, e.modifiers]),
    [
      ['rawKeyDown', 'Control', 2],
      ['rawKeyDown', 'a', 2],
      ['keyUp', 'a', 2],
      ['keyUp', 'Control', 0]
    ]
  );
  assert.equal(selectAll[1].text, undefined);

  const enter = buildKeyEvents('Enter');
  assert.equal(enter[0].type, 'keyDown');
  assert.equal(enter[0].text, '\r');
  assert.equal(enter[0].windowsVirtualKeyCode, 13);

  const shiftA = buildKeyEvents('Shift+a');
  assert.equal(shiftA[1].text, 'A');
});

test('buildClickEvents produces move + press/release pairs with increasing clickCount', () => {
  const dbl = buildClickEvents(10.4, 20.6, { clickCount: 2 });
  assert.deepEqual(
    dbl.map((e) => [e.type, e.clickCount ?? 0, e.x, e.y]),
    [
      ['mouseMoved', 0, 10, 21],
      ['mousePressed', 1, 10, 21],
      ['mouseReleased', 1, 10, 21],
      ['mousePressed', 2, 10, 21],
      ['mouseReleased', 2, 10, 21]
    ]
  );
  const right = buildClickEvents(1, 1, { button: 'right' });
  assert.equal(right[1].button, 'right');
  assert.equal(right[1].buttons, 2);
});

function createMockDebugger({ attachError = null } = {}) {
  const calls = [];
  let attached = new Set();
  return {
    calls,
    api: {
      async attach(target) {
        calls.push(['attach', target.tabId]);
        if (attachError) throw new Error(attachError);
        if (attached.has(target.tabId)) throw new Error('Another debugger is already attached to the tab');
        attached.add(target.tabId);
      },
      async detach(target) {
        calls.push(['detach', target.tabId]);
        attached.delete(target.tabId);
      },
      async sendCommand(target, method, params) {
        calls.push(['send', target.tabId, method, params]);
        return {};
      }
    },
    markStaleAttached(tabId) {
      attached.add(tabId);
    }
  };
}

function manualTimers() {
  const timers = new Map();
  let seq = 0;
  return {
    setTimer: (fn) => {
      seq += 1;
      timers.set(seq, fn);
      return seq;
    },
    clearTimer: (id) => timers.delete(id),
    fireAll: () => {
      const fns = [...timers.values()];
      timers.clear();
      fns.forEach((fn) => fn());
    }
  };
}

test('CDP session manager attaches once, enables Page, recovers stale sessions and detaches when idle', async () => {
  const dbg = createMockDebugger();
  const timers = manualTimers();
  const cdp = createCdpSessionManager({ debuggerApi: dbg.api, ...timers });

  await cdp.send(5, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  await cdp.send(5, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
  assert.equal(dbg.calls.filter((c) => c[0] === 'attach').length, 1);
  assert.ok(dbg.calls.some((c) => c[2] === 'Page.enable'));
  assert.equal(cdp.isAttached(5), true);

  timers.fireAll();
  await Promise.resolve();
  assert.equal(cdp.isAttached(5), false);

  // Stale attachment left over by a restarted service worker
  dbg.markStaleAttached(9);
  await cdp.ensure(9);
  assert.equal(cdp.isAttached(9), true);
});

test('CDP session manager tracks JavaScript dialogs, keeps the session while one is open, and answers it', async () => {
  const dbg = createMockDebugger();
  const timers = manualTimers();
  const cdp = createCdpSessionManager({ debuggerApi: dbg.api, ...timers });
  await cdp.ensure(3);

  cdp.handleEvent({ tabId: 3 }, 'Page.javascriptDialogOpening', { type: 'confirm', message: '削除しますか？' });
  assert.equal(cdp.getDialog(3).type, 'confirm');

  timers.fireAll(); // idle timeout must not detach while the dialog is pending
  assert.equal(cdp.isAttached(3), true);

  const answered = await cdp.handleDialog(3, false);
  assert.equal(answered.message, '削除しますか？');
  assert.deepEqual(dbg.calls.at(-1), ['send', 3, 'Page.handleJavaScriptDialog', { accept: false }]);
  assert.equal(cdp.getDialog(3), null);
});

test('CDP session manager stops re-attaching after the user cancels the debugging bar', async () => {
  const dbg = createMockDebugger();
  const cdp = createCdpSessionManager({ debuggerApi: dbg.api, ...manualTimers() });
  await cdp.ensure(4);
  cdp.handleDetach({ tabId: 4 }, 'canceled_by_user');
  await assert.rejects(() => cdp.ensure(4), /キャンセル/);
});

function createExecutorHarness({ trustedAvailable = true, contentResponses = {} } = {}) {
  const contentCalls = [];
  const cdpCalls = [];
  let dialog = null;
  const cdp = {
    available: true,
    async ensure() {
      if (!trustedAvailable) throw new Error('Another debugger is already attached');
    },
    async send(tabId, method, params) {
      cdpCalls.push([method, params]);
      return {};
    },
    getDialog: () => dialog,
    async handleDialog(tabId, accept, text) {
      const d = dialog;
      dialog = null;
      cdpCalls.push(['handleDialog', { accept, text }]);
      return d;
    },
    waitForEvent: async () => null
  };
  const executor = createPageActionExecutor({
    cdp,
    msg: MSG_TYPES,
    sleep: async () => {},
    reloadTab: async () => {
      contentCalls.push({ type: 'reload' });
    },
    waitForLoad: async () => {},
    sendToContent: async (tabId, message) => {
      contentCalls.push(message);
      const handler = contentResponses[message.type];
      if (handler) return handler(message);
      if (message.type === MSG_TYPES.RESOLVE_ELEMENT_POINT) return { ok: true, x: 100 + message.elementId, y: 50 };
      if (message.type === MSG_TYPES.PREPARE_TYPE) return { ok: true, mode: 'trusted' };
      if (message.type === MSG_TYPES.FOCUS_ELEMENT) return { ok: true };
      return { ok: true, detail: `dom:${message.action?.action}`, viaDom: true };
    }
  });
  return {
    executor,
    contentCalls,
    cdpCalls,
    openDialog: (d) => {
      dialog = d;
    }
  };
}

test('page executor sends trusted mouse input for click / double_click / right_click / hover', async () => {
  const h = createExecutorHarness();
  const click = await h.executor.execute(1, { action: 'click', elementId: 3 }, { useViewer: false });
  assert.equal(click.ok, true);
  assert.equal(click.trusted, true);
  const pressed = h.cdpCalls.filter(([m, p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed');
  assert.deepEqual(pressed.map(([, p]) => [p.x, p.y, p.button]), [[103, 50, 'left']]);

  h.cdpCalls.length = 0;
  await h.executor.execute(1, { action: 'double_click', elementId: 2 }, { useViewer: false });
  assert.equal(h.cdpCalls.filter(([, p]) => p.type === 'mousePressed').length, 2);

  h.cdpCalls.length = 0;
  await h.executor.execute(1, { action: 'right_click', elementId: 2 });
  assert.equal(h.cdpCalls.find(([, p]) => p.type === 'mousePressed')[1].button, 'right');

  h.cdpCalls.length = 0;
  await h.executor.execute(1, { action: 'hover', elementId: 2 });
  assert.deepEqual(h.cdpCalls.map(([, p]) => p.type), ['mouseMoved']);
});

test('page executor falls back to DOM events when the debugger cannot attach', async () => {
  const h = createExecutorHarness({ trustedAvailable: false });
  const res = await h.executor.execute(1, { action: 'click', elementId: 3 }, { useViewer: false });
  assert.equal(res.viaDom, true);
  assert.equal(h.cdpCalls.length, 0);
  const domCall = h.contentCalls.find((m) => m.type === MSG_TYPES.EXECUTE_DOM_ACTION);
  assert.equal(domCall.action.action, 'click');

  const off = createExecutorHarness();
  const res2 = await off.executor.execute(1, { action: 'press_key', key: 'Tab' }, { trusted: false });
  assert.equal(res2.viaDom, true);
  assert.equal(off.cdpCalls.length, 0);
});

test('page executor types with a real click, select-all and Input.insertText, then Enter on submit', async () => {
  const h = createExecutorHarness();
  const res = await h.executor.execute(1, { action: 'type', elementId: 4, text: '東京', clear: true, submit: true });
  assert.equal(res.ok, true);
  const methods = h.cdpCalls.map(([m, p]) => (m === 'Input.dispatchMouseEvent' ? p.type : m === 'Input.dispatchKeyEvent' ? `key:${p.type}:${p.key}` : m));
  assert.deepEqual(methods, [
    'mouseMoved',
    'mousePressed',
    'mouseReleased',
    'Input.insertText',
    'key:keyDown:Enter',
    'key:keyUp:Enter'
  ]);
  assert.equal(h.cdpCalls[3][1].text, '東京');
  const prepare = h.contentCalls.filter((m) => m.type === MSG_TYPES.PREPARE_TYPE);
  assert.equal(prepare.length, 2);
  assert.equal(prepare[0].probeOnly, true);
  assert.equal(prepare[1].clear, true);
});

test('page executor uses the DOM path for date/select-like inputs', async () => {
  const h = createExecutorHarness({
    contentResponses: { [MSG_TYPES.PREPARE_TYPE]: () => ({ ok: true, mode: 'dom' }) }
  });
  const res = await h.executor.execute(1, { action: 'type', elementId: 4, text: '2026-12-02' });
  assert.equal(res.viaDom, true);
  assert.equal(h.cdpCalls.filter(([m]) => m === 'Input.insertText').length, 0);
});

test('page executor sends key combos after focusing the optional element', async () => {
  const h = createExecutorHarness();
  const res = await h.executor.execute(1, { action: 'press_key', key: 'Control+A', elementId: 6 });
  assert.match(res.detail, /Control\+a/i);
  assert.equal(h.contentCalls.find((m) => m.type === MSG_TYPES.FOCUS_ELEMENT).elementId, 6);
  assert.deepEqual(
    h.cdpCalls.map(([, p]) => `${p.type}:${p.key}`),
    ['rawKeyDown:Control', 'rawKeyDown:a', 'keyUp:a', 'keyUp:Control']
  );
});

test('page executor drags with intermediate mouse moves and releases on the target', async () => {
  const h = createExecutorHarness();
  const res = await h.executor.execute(1, { action: 'drag', elementId: 2, targetElementId: 9 });
  assert.equal(res.ok, true);
  const mouse = h.cdpCalls.filter(([m]) => m === 'Input.dispatchMouseEvent').map(([, p]) => p);
  assert.equal(mouse[1].type, 'mousePressed');
  assert.equal(mouse[1].x, 102);
  const release = mouse.at(-1);
  assert.equal(release.type, 'mouseReleased');
  assert.equal(release.x, 109);
  assert.ok(mouse.filter((p) => p.type === 'mouseMoved').length >= 8);
  assert.deepEqual(
    h.cdpCalls.filter(([m]) => m === 'Input.setInterceptDrags').map(([, p]) => p.enabled),
    [true, false]
  );
});

test('page executor blocks page actions while a dialog is open and answers it with handle_dialog', async () => {
  const h = createExecutorHarness();
  h.openDialog({ type: 'confirm', message: '保存しますか？' });
  const blocked = await h.executor.execute(1, { action: 'click', elementId: 1 }, { useViewer: false });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /handle_dialog/);

  const answered = await h.executor.execute(1, { action: 'handle_dialog', accept: false });
  assert.equal(answered.ok, true);
  assert.match(answered.detail, /キャンセル/);
  assert.deepEqual(h.cdpCalls.at(-1), ['handleDialog', { accept: false, text: undefined }]);

  const none = await h.executor.execute(1, { action: 'handle_dialog', accept: true });
  assert.equal(none.ok, false);
});

test('page executor routes reload, read_page and find_text correctly', async () => {
  const h = createExecutorHarness();
  const reload = await h.executor.execute(1, { action: 'reload' });
  assert.equal(reload.ok, true);
  assert.equal(h.contentCalls[0].type, 'reload');

  await h.executor.execute(1, { action: 'read_page', page: 2 });
  await h.executor.execute(1, { action: 'find_text', text: '料金' });
  const domActions = h.contentCalls.filter((m) => m.type === MSG_TYPES.EXECUTE_DOM_ACTION).map((m) => m.action.action);
  assert.deepEqual(domActions, ['read_page', 'find_text']);
});

test('page executor lets the built-in viewer intercept media link clicks before trusted input', async () => {
  const h = createExecutorHarness({
    contentResponses: {
      [MSG_TYPES.EXECUTE_DOM_ACTION]: (m) =>
        m.action.viewerOnly ? { ok: true, handledByViewer: true, detail: 'viewer' } : { ok: true }
    }
  });
  const res = await h.executor.execute(1, { action: 'click', elementId: 3 }, { useViewer: true });
  assert.equal(res.detail, 'viewer');
  assert.equal(h.cdpCalls.length, 0);
});

test('page executor stops waiting for input when the click opens a dialog (Chrome blocks the CDP reply)', async () => {
  let dialog = null;
  let dialogWaiter = null;
  const sent = [];
  const cdp = {
    available: true,
    async ensure() {},
    send(tabId, method, params) {
      sent.push(params.type);
      if (params.type === 'mouseReleased') {
        // The page calls confirm(): Chrome only answers after the dialog closes.
        dialog = { type: 'confirm', message: '削除しますか？' };
        setTimeout(() => dialogWaiter?.({ type: 'confirm', message: '削除しますか？' }), 5);
        return new Promise(() => {});
      }
      return Promise.resolve({});
    },
    getDialog: () => dialog,
    waitForEvent(tabId, method) {
      const p = new Promise((resolve) => {
        dialogWaiter = method === 'Page.javascriptDialogOpening' ? resolve : null;
      });
      p.cancel = () => {};
      return p;
    }
  };
  const executor = createPageActionExecutor({
    cdp,
    msg: MSG_TYPES,
    sleep: async () => {},
    reloadTab: async () => {},
    waitForLoad: async () => {},
    sendToContent: async (tabId, message) =>
      message.type === MSG_TYPES.RESOLVE_ELEMENT_POINT ? { ok: true, x: 1, y: 1 } : { ok: true }
  });
  const res = await executor.execute(1, { action: 'click', elementId: 1 }, { useViewer: false });
  assert.equal(res.ok, true);
  assert.match(res.promptNote, /削除しますか/);
  assert.deepEqual(sent, ['mouseMoved', 'mousePressed', 'mouseReleased']);
});
