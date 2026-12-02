/**
 * Trusted browser input via the Chrome DevTools Protocol (chrome.debugger).
 *
 * Synthetic DOM events (isTrusted=false) cannot trigger CSS :hover, native drag & drop,
 * default key actions (Tab focus move, arrow keys in native controls, shortcuts) or
 * typing into editors that ignore untrusted input. CDP Input.* events are real input.
 * Everything here is dependency-injected so it can be unit tested without Chrome.
 */

export const CDP_PROTOCOL_VERSION = '1.3';

const MODIFIER_BITS = Object.freeze({ Alt: 1, Control: 2, Meta: 4, Shift: 8 });

const MODIFIER_DEFS = Object.freeze({
  Alt: { key: 'Alt', code: 'AltLeft', keyCode: 18 },
  Control: { key: 'Control', code: 'ControlLeft', keyCode: 17 },
  Meta: { key: 'Meta', code: 'MetaLeft', keyCode: 91 },
  Shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 }
});

const KEY_DEFS = Object.freeze({
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  Insert: { key: 'Insert', code: 'Insert', keyCode: 45 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' }
});

const KEY_ALIASES = Object.freeze({
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  bs: 'Backspace',
  del: 'Delete',
  delete: 'Delete',
  insert: 'Insert',
  ins: 'Insert',
  up: 'ArrowUp',
  arrowup: 'ArrowUp',
  down: 'ArrowDown',
  arrowdown: 'ArrowDown',
  left: 'ArrowLeft',
  arrowleft: 'ArrowLeft',
  right: 'ArrowRight',
  arrowright: 'ArrowRight',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pgup: 'PageUp',
  pagedown: 'PageDown',
  pgdn: 'PageDown',
  space: 'Space',
  spacebar: 'Space',
  ' ': 'Space',
  ctrl: 'Control',
  control: 'Control',
  ctl: 'Control',
  shift: 'Shift',
  alt: 'Alt',
  option: 'Alt',
  opt: 'Alt',
  meta: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  win: 'Meta',
  windows: 'Meta',
  super: 'Meta'
});

function resolveKeyName(raw) {
  const s = String(raw ?? '');
  if (s.length === 1) return s === ' ' ? 'Space' : s;
  const alias = KEY_ALIASES[s.trim().toLowerCase()];
  if (alias) return alias;
  const fn = /^f([1-9]|1[0-2])$/i.exec(s.trim());
  if (fn) return `F${fn[1]}`;
  return s.trim();
}

function describeMainKey(name, shift) {
  if (KEY_DEFS[name]) return { ...KEY_DEFS[name] };
  if (MODIFIER_DEFS[name]) return { ...MODIFIER_DEFS[name] };
  const fn = /^F([1-9]|1[0-2])$/.exec(name);
  if (fn) return { key: name, code: name, keyCode: 111 + Number(fn[1]) };
  if (name.length === 1) {
    if (/[a-z]/i.test(name)) {
      const upper = name.toUpperCase();
      const key = shift ? upper : name.toLowerCase();
      return { key, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: key };
    }
    if (/[0-9]/.test(name)) {
      return { key: name, code: `Digit${name}`, keyCode: name.charCodeAt(0), text: name };
    }
    return { key: name, code: '', keyCode: 0, text: name };
  }
  // Unknown named key: send as-is without text
  return { key: name, code: name, keyCode: 0 };
}

/**
 * Parse "Control+Shift+Tab", "ctrl+a", "Enter", "+" into { modifiers: ['Control','Shift'], main, bits }.
 */
export function parseKeyCombo(input) {
  const raw = String(input ?? '').trim() || 'Enter';
  let parts;
  if (raw === '+') {
    parts = ['+'];
  } else if (raw.endsWith('++')) {
    parts = [...raw.slice(0, -2).split('+'), '+'];
  } else {
    parts = raw.split('+');
  }
  parts = parts.map((p) => (p === '+' ? p : p.trim())).filter((p) => p !== '');
  const names = parts.map(resolveKeyName);
  const modifiers = [];
  let mainName = null;
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i];
    const isLast = i === names.length - 1;
    if (MODIFIER_BITS[name] && !isLast) {
      if (!modifiers.includes(name)) modifiers.push(name);
    } else if (isLast) {
      mainName = name;
    }
  }
  if (!mainName) mainName = 'Enter';
  const bits = modifiers.reduce((acc, m) => acc | MODIFIER_BITS[m], 0);
  const main = describeMainKey(mainName, modifiers.includes('Shift'));
  return { modifiers, main, bits, label: [...modifiers, main.key === ' ' ? 'Space' : main.key].join('+') };
}

/** CDP Input.dispatchKeyEvent parameter list for a key combo (modifiers down → key → modifiers up). */
export function buildKeyEvents(input) {
  const { modifiers, main, bits } = parseKeyCombo(input);
  const events = [];
  let mods = 0;
  for (const m of modifiers) {
    mods |= MODIFIER_BITS[m];
    const d = MODIFIER_DEFS[m];
    events.push({
      type: 'rawKeyDown',
      key: d.key,
      code: d.code,
      windowsVirtualKeyCode: d.keyCode,
      nativeVirtualKeyCode: d.keyCode,
      modifiers: mods
    });
  }
  // Text is only produced when no command modifier is held (Ctrl+A selects, it does not type "a").
  const producesText = Boolean(main.text) && (bits & (MODIFIER_BITS.Alt | MODIFIER_BITS.Control | MODIFIER_BITS.Meta)) === 0;
  const base = {
    key: main.key,
    code: main.code,
    windowsVirtualKeyCode: main.keyCode,
    nativeVirtualKeyCode: main.keyCode,
    modifiers: bits
  };
  events.push(
    producesText
      ? { type: 'keyDown', ...base, text: main.text, unmodifiedText: main.text }
      : { type: 'rawKeyDown', ...base }
  );
  events.push({ type: 'keyUp', ...base });
  for (const m of [...modifiers].reverse()) {
    mods &= ~MODIFIER_BITS[m];
    const d = MODIFIER_DEFS[m];
    events.push({
      type: 'keyUp',
      key: d.key,
      code: d.code,
      windowsVirtualKeyCode: d.keyCode,
      nativeVirtualKeyCode: d.keyCode,
      modifiers: mods
    });
  }
  return events;
}

const BUTTON_MASK = Object.freeze({ left: 1, right: 2, middle: 4 });

/** CDP Input.dispatchMouseEvent parameter list for a (double / right) click at viewport CSS pixels. */
export function buildClickEvents(x, y, { button = 'left', clickCount = 1 } = {}) {
  const px = Math.round(Number(x) || 0);
  const py = Math.round(Number(y) || 0);
  const events = [{ type: 'mouseMoved', x: px, y: py, button: 'none', buttons: 0 }];
  for (let n = 1; n <= clickCount; n += 1) {
    events.push({ type: 'mousePressed', x: px, y: py, button, buttons: BUTTON_MASK[button] || 1, clickCount: n });
    events.push({ type: 'mouseReleased', x: px, y: py, button, buttons: 0, clickCount: n });
  }
  return events;
}

/** Intermediate pointer positions so drag libraries see real movement. */
export function interpolatePoints(from, to, steps = 6) {
  const out = [];
  for (let i = 1; i <= steps; i += 1) {
    out.push({
      x: Math.round(from.x + ((to.x - from.x) * i) / steps),
      y: Math.round(from.y + ((to.y - from.y) * i) / steps)
    });
  }
  return out;
}

/**
 * Manages chrome.debugger sessions per tab: lazy attach, idle detach (hides the
 * "debugging this browser" bar again), JavaScript dialog tracking and event waiting.
 */
export function createCdpSessionManager({
  debuggerApi,
  idleMs = 30000,
  refuseMs = 10 * 60 * 1000,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t)
} = {}) {
  const sessions = new Map(); // tabId -> { timer, dialog }
  const refusedUntil = new Map(); // tabId -> timestamp (user pressed "Cancel" on the debugging bar)
  const waiters = new Set(); // { tabId, method, resolve }

  const available = Boolean(debuggerApi && typeof debuggerApi.attach === 'function');

  function armIdle(tabId) {
    const s = sessions.get(tabId);
    if (!s) return;
    if (s.timer) clearTimer(s.timer);
    s.timer = setTimer(() => {
      const cur = sessions.get(tabId);
      if (!cur) return;
      if (cur.dialog) {
        armIdle(tabId); // keep the session while a page dialog waits for an answer
        return;
      }
      detach(tabId).catch(() => {});
    }, idleMs);
  }

  async function attachRaw(tabId) {
    await debuggerApi.attach({ tabId }, CDP_PROTOCOL_VERSION);
  }

  async function ensure(tabId) {
    if (!available) throw new Error('chrome.debugger API が利用できません。');
    if (sessions.has(tabId)) {
      armIdle(tabId);
      return;
    }
    const until = refusedUntil.get(tabId);
    if (until && until > now()) {
      throw new Error('ユーザーがデバッグ通知バーでキャンセルしたため、高信頼入力を一時停止しています。');
    }
    try {
      await attachRaw(tabId);
    } catch (error) {
      const msg = String(error?.message || error).toLowerCase();
      if (!msg.includes('already attached')) throw error;
      // A stale session of our own (e.g. service worker restarted) – detach and retry once.
      await debuggerApi.detach({ tabId }).catch(() => {});
      await attachRaw(tabId);
    }
    sessions.set(tabId, { timer: null, dialog: null });
    try {
      await debuggerApi.sendCommand({ tabId }, 'Page.enable', {});
    } catch {
      // Dialog tracking unavailable on this target; input still works
    }
    armIdle(tabId);
  }

  async function send(tabId, method, params = {}) {
    await ensure(tabId);
    armIdle(tabId);
    return debuggerApi.sendCommand({ tabId }, method, params);
  }

  async function detach(tabId) {
    const s = sessions.get(tabId);
    if (!s) return;
    if (s.timer) clearTimer(s.timer);
    sessions.delete(tabId);
    try {
      await debuggerApi.detach({ tabId });
    } catch {
      // Already detached
    }
  }

  async function detachAll() {
    await Promise.all([...sessions.keys()].map((id) => detach(id)));
  }

  function handleEvent(source, method, params = {}) {
    const tabId = source?.tabId;
    if (typeof tabId !== 'number') return;
    const s = sessions.get(tabId);
    if (s && method === 'Page.javascriptDialogOpening') {
      s.dialog = {
        type: params.type || 'alert',
        message: String(params.message || ''),
        defaultPrompt: params.defaultPrompt || '',
        url: params.url || '',
        openedAt: now()
      };
    } else if (s && method === 'Page.javascriptDialogClosed') {
      s.dialog = null;
    }
    for (const w of [...waiters]) {
      if (w.tabId === tabId && w.method === method) {
        waiters.delete(w);
        w.resolve(params);
      }
    }
  }

  function handleDetach(source, reason) {
    const tabId = source?.tabId;
    if (typeof tabId !== 'number') return;
    const s = sessions.get(tabId);
    if (s?.timer) clearTimer(s.timer);
    sessions.delete(tabId);
    if (reason === 'canceled_by_user') {
      refusedUntil.set(tabId, now() + refuseMs);
    }
  }

  /** Resolves with the event params, or null on timeout / cancel(). timeoutMs = null waits indefinitely. */
  function waitForEvent(tabId, method, timeoutMs = 500) {
    let waiter;
    const promise = new Promise((resolve) => {
      waiter = { tabId, method, resolve };
      waiters.add(waiter);
      if (timeoutMs !== null && Number.isFinite(timeoutMs)) {
        setTimer(() => {
          if (waiters.delete(waiter)) resolve(null);
        }, timeoutMs);
      }
    });
    promise.cancel = () => {
      if (waiters.delete(waiter)) waiter.resolve(null);
    };
    return promise;
  }

  function getDialog(tabId) {
    return sessions.get(tabId)?.dialog || null;
  }

  async function handleDialog(tabId, accept, promptText) {
    const dialog = getDialog(tabId);
    if (!dialog) return null;
    const params = { accept: Boolean(accept) };
    if (promptText !== undefined && promptText !== null) params.promptText = String(promptText);
    await debuggerApi.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', params);
    const s = sessions.get(tabId);
    if (s) s.dialog = null;
    armIdle(tabId);
    return dialog;
  }

  return {
    available,
    ensure,
    send,
    detach,
    detachAll,
    handleEvent,
    handleDetach,
    waitForEvent,
    getDialog,
    handleDialog,
    isAttached: (tabId) => sessions.has(tabId)
  };
}

const DIALOG_LABELS = Object.freeze({
  alert: '通知 (alert)',
  confirm: '確認 (confirm: OK / キャンセル)',
  prompt: '入力 (prompt)',
  beforeunload: 'ページ離脱の確認 (beforeunload)'
});

export function describeDialog(dialog) {
  if (!dialog) return '';
  return `${DIALOG_LABELS[dialog.type] || dialog.type}「${String(dialog.message || '').slice(0, 200)}」`;
}

function sleepMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Executes page-level actions for one tab. Uses CDP trusted input when enabled and
 * attachable; otherwise (or if attaching fails) falls back to the content script's
 * synthetic DOM implementation. Input is never sent twice: fallback only happens
 * before any trusted event was dispatched.
 *
 * deps:
 *  - cdp: session manager from createCdpSessionManager (optional)
 *  - sendToContent(tabId, message) -> Promise<response>
 *  - reloadTab(tabId) -> Promise
 *  - waitForLoad(tabId, ms) -> Promise
 *  - msg: { EXECUTE_DOM_ACTION, RESOLVE_ELEMENT_POINT, PREPARE_TYPE, FOCUS_ELEMENT }
 */
export function createPageActionExecutor({ cdp = null, sendToContent, reloadTab, waitForLoad, msg, sleep = sleepMs }) {
  const domAction = (tabId, action) => sendToContent(tabId, { type: msg.EXECUTE_DOM_ACTION, action });

  /**
   * Chrome does not answer an Input.* command until a JavaScript dialog it opened
   * (alert/confirm/prompt) is closed. Stop waiting as soon as a dialog appears so the
   * agent can observe it and answer with handle_dialog instead of hanging forever.
   * Returns false when a dialog interrupted the input.
   */
  async function sendInput(tabId, method, params) {
    if (cdp.getDialog(tabId)) return false;
    const dialogWait =
      typeof cdp.waitForEvent === 'function' ? cdp.waitForEvent(tabId, 'Page.javascriptDialogOpening', null) : null;
    try {
      const sent = cdp.send(tabId, method, params);
      sent.catch(() => {}); // may settle after the dialog closes
      if (!dialogWait) {
        await sent;
        return true;
      }
      const opened = dialogWait.then((ev) => (ev ? 'dialog' : new Promise(() => {})));
      const winner = await Promise.race([sent.then(() => 'sent'), opened]);
      return winner === 'sent';
    } finally {
      dialogWait?.cancel?.();
    }
  }

  async function dispatchMouse(tabId, events) {
    for (const ev of events) {
      if (!(await sendInput(tabId, 'Input.dispatchMouseEvent', ev))) return false;
    }
    return true;
  }

  async function dispatchKeys(tabId, combo) {
    for (const ev of buildKeyEvents(combo)) {
      if (!(await sendInput(tabId, 'Input.dispatchKeyEvent', ev))) return false;
    }
    return true;
  }

  async function resolvePoint(tabId, elementId, label) {
    const res = await sendToContent(tabId, { type: msg.RESOLVE_ELEMENT_POINT, elementId, label });
    if (!res?.ok) {
      throw Object.assign(new Error(res?.error || `要素 #${elementId} の位置を取得できませんでした。`), { notFound: true });
    }
    return { x: res.x, y: res.y };
  }

  /** Attach first; null means "use the DOM fallback" (nothing has been dispatched yet). */
  async function canUseTrusted(tabId, trusted) {
    if (!trusted || !cdp?.available) return false;
    try {
      await cdp.ensure(tabId);
      return true;
    } catch {
      return false;
    }
  }

  async function noteDialogAfterInput(tabId, result) {
    if (!cdp) return result;
    await sleep(150);
    const dialog = cdp.getDialog(tabId);
    if (!dialog) return result;
    const note = `操作後にページのダイアログ ${describeDialog(dialog)} が表示されました。handle_dialog で応答してください。`;
    return { ...result, dialog, promptNote: result.promptNote ? `${result.promptNote} ${note}` : note };
  }

  const MOUSE_ACTIONS = {
    click: { button: 'left', clickCount: 1, label: 'Click', verb: 'クリック' },
    double_click: { button: 'left', clickCount: 2, label: 'Double click', verb: 'ダブルクリック' },
    right_click: { button: 'right', clickCount: 1, label: 'Right click', verb: '右クリック' }
  };

  async function execute(tabId, action, { trusted = true, useViewer = true } = {}) {
    const type = action?.action;

    if (type !== 'handle_dialog' && cdp?.getDialog(tabId)) {
      return {
        ok: false,
        error: `ページにダイアログ ${describeDialog(cdp.getDialog(tabId))} が表示中です。先に handle_dialog で応答してください。`
      };
    }

    switch (type) {
      case 'reload': {
        await reloadTab(tabId);
        await waitForLoad(tabId, 12000);
        return { ok: true, detail: 'ページを再読み込みしました。' };
      }

      case 'handle_dialog': {
        const dialog = cdp?.getDialog(tabId);
        if (!dialog) {
          return { ok: false, error: '応答待ちのダイアログはありません。' };
        }
        const accept = action.accept !== false;
        await cdp.handleDialog(tabId, accept, dialog.type === 'prompt' ? action.text ?? '' : undefined);
        await sleep(200);
        return {
          ok: true,
          detail: `ダイアログ ${describeDialog(dialog)} に「${accept ? 'OK' : 'キャンセル'}」で応答しました。`
        };
      }

      case 'click':
      case 'double_click':
      case 'right_click':
      case 'hover': {
        if (type === 'click' && useViewer) {
          const viewerRes = await domAction(tabId, { ...action, viewerOnly: true, useBuiltInViewer: true });
          if (viewerRes?.handledByViewer) return viewerRes;
        }
        if (!(await canUseTrusted(tabId, trusted))) {
          return domAction(tabId, { ...action, useBuiltInViewer: false });
        }
        let point;
        try {
          point = await resolvePoint(tabId, action.elementId, type === 'hover' ? 'Hover' : MOUSE_ACTIONS[type].label);
        } catch (error) {
          return { ok: false, error: error.message };
        }
        if (type === 'hover') {
          await dispatchMouse(tabId, [{ type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 }]);
          return { ok: true, detail: `要素 #${action.elementId} にマウスを重ねました（ホバー）。`, trusted: true };
        }
        const spec = MOUSE_ACTIONS[type];
        await dispatchMouse(tabId, buildClickEvents(point.x, point.y, spec));
        return noteDialogAfterInput(tabId, {
          ok: true,
          detail: `要素 #${action.elementId} を${spec.verb}しました。`,
          trusted: true
        });
      }

      case 'type': {
        if (!(await canUseTrusted(tabId, trusted))) return domAction(tabId, action);
        let point;
        try {
          point = await resolvePoint(tabId, action.elementId, 'Type');
        } catch (error) {
          return { ok: false, error: error.message };
        }
        const prep = await sendToContent(tabId, {
          type: msg.PREPARE_TYPE,
          elementId: action.elementId,
          clear: action.clear !== false,
          probeOnly: true
        });
        if (!prep?.ok) return { ok: false, error: prep?.error || `入力要素 #${action.elementId} を準備できません。` };
        if (prep.mode === 'dom') return domAction(tabId, action); // date/color/range etc.

        // Real click focuses the field the way a user would (activates custom widgets), then select + replace.
        if (!(await dispatchMouse(tabId, buildClickEvents(point.x, point.y)))) {
          return noteDialogAfterInput(tabId, {
            ok: false,
            error: `入力欄 #${action.elementId} をクリックした時点でダイアログが表示されたため、入力を中断しました。`
          });
        }
        const focused = await sendToContent(tabId, {
          type: msg.PREPARE_TYPE,
          elementId: action.elementId,
          clear: action.clear !== false
        });
        if (!focused?.ok) return { ok: false, error: focused?.error || `入力要素 #${action.elementId} にフォーカスできません。` };
        const text = String(action.text ?? '');
        let uninterrupted = true;
        if (text) {
          uninterrupted = await sendInput(tabId, 'Input.insertText', { text });
        } else if (action.clear !== false) {
          uninterrupted = await dispatchKeys(tabId, 'Backspace');
        }
        if (action.submit && uninterrupted) {
          await dispatchKeys(tabId, 'Enter');
        }
        return noteDialogAfterInput(tabId, {
          ok: true,
          detail: `要素 #${action.elementId} に${text ? 'テキストを入力' : '入力内容を消去'}しました${action.submit ? '（Enter で送信）' : ''}。`,
          trusted: true
        });
      }

      case 'press_key': {
        const combo = action.key || 'Enter';
        if (!(await canUseTrusted(tabId, trusted))) return domAction(tabId, action);
        if (action.elementId) {
          const f = await sendToContent(tabId, { type: msg.FOCUS_ELEMENT, elementId: action.elementId });
          if (!f?.ok) return { ok: false, error: f?.error || `要素 #${action.elementId} にフォーカスできません。` };
        }
        await dispatchKeys(tabId, combo);
        return noteDialogAfterInput(tabId, {
          ok: true,
          detail: `キー "${parseKeyCombo(combo).label}" を押下しました。`,
          trusted: true
        });
      }

      case 'drag': {
        if (!(await canUseTrusted(tabId, trusted))) return domAction(tabId, action);
        let from;
        let to;
        try {
          from = await resolvePoint(tabId, action.elementId, 'Drag');
          to = await resolvePoint(tabId, action.targetElementId, 'Drop');
          // Re-read the source: scrolling the target into view may have moved it.
          from = await resolvePoint(tabId, action.elementId, 'Drag');
        } catch (error) {
          return { ok: false, error: error.message };
        }
        await cdp.send(tabId, 'Input.setInterceptDrags', { enabled: true }).catch(() => {});
        try {
          const intercepted = cdp.waitForEvent(tabId, 'Input.dragIntercepted', 600);
          const moves = interpolatePoints(from, to, 8).map((p) => ({
            type: 'mouseMoved',
            x: p.x,
            y: p.y,
            button: 'left',
            buttons: 1
          }));
          let ok = await dispatchMouse(tabId, [
            { type: 'mouseMoved', x: from.x, y: from.y, button: 'none', buttons: 0 },
            { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 }
          ]);
          for (const move of moves) {
            if (!ok) break;
            ok = await dispatchMouse(tabId, [move]);
            await sleep(16);
          }
          const drag = await intercepted;
          if (ok && drag?.data) {
            // Native HTML5 drag & drop
            for (const t of ['dragEnter', 'dragOver', 'drop']) {
              if (!(await sendInput(tabId, 'Input.dispatchDragEvent', { type: t, x: to.x, y: to.y, data: drag.data }))) {
                ok = false;
                break;
              }
            }
          }
          if (ok) {
            await dispatchMouse(tabId, [
              { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 }
            ]);
          }
        } finally {
          await cdp.send(tabId, 'Input.setInterceptDrags', { enabled: false }).catch(() => {});
        }
        return {
          ok: true,
          detail: `要素 #${action.elementId} を要素 #${action.targetElementId} へドラッグ＆ドロップしました。`,
          trusted: true
        };
      }

      default:
        // select / scroll / read_page / find_text and anything else handled by the content script
        return domAction(tabId, action);
    }
  }

  return { execute };
}
