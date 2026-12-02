(function initNanoComputerUseInspector() {
  if (window.__NANO_CU_LOADED__) {
    return;
  }
  window.__NANO_CU_LOADED__ = true;

  const MSG = {
    PING: 'NANO_CU_PING',
    CAPTURE_SNAPSHOT: 'NANO_CU_CAPTURE_SNAPSHOT',
    EXECUTE_DOM_ACTION: 'NANO_CU_EXECUTE_DOM_ACTION',
    RESOLVE_ELEMENT_POINT: 'NANO_CU_RESOLVE_ELEMENT_POINT',
    PREPARE_TYPE: 'NANO_CU_PREPARE_TYPE',
    FOCUS_ELEMENT: 'NANO_CU_FOCUS_ELEMENT',
    OPEN_MEDIA_IN_VIEWER: 'NANO_CU_OPEN_MEDIA_IN_VIEWER'
  };

  const SUPPORTED_MEDIA_EXT_RE = /\.(?:jpg|jpeg|jpe|jfif|pjpeg|pjp|png|bmp|dib|ai|webp|gif|mp4|m4v|mov|qt|pdf)$/i;
  const MAX_CONTENT_FETCH_BYTES = 18 * 1024 * 1024;

  function uint8ToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function resolveSupportedMediaLink(el) {
    const anchor = el?.closest?.('a[href]');
    if (!anchor) return null;
    const rawHref = anchor.getAttribute('href');
    if (!rawHref || rawHref.startsWith('#')) return null;

    let resolvedUrl = '';
    try {
      resolvedUrl = new URL(rawHref, location.href).href;
    } catch {
      return null;
    }
    if (!/^(https?|blob):/i.test(resolvedUrl)) return null;

    const downloadAttr = cleanText(anchor.getAttribute('download') || '');
    if (downloadAttr && SUPPORTED_MEDIA_EXT_RE.test(downloadAttr)) {
      return { url: resolvedUrl, filename: downloadAttr };
    }

    try {
      const parsed = new URL(resolvedUrl.startsWith('blob:') ? resolvedUrl.slice(5) : resolvedUrl);
      const pathname = decodeURIComponent(parsed.pathname || '');
      const base = pathname.split('/').pop() || '';
      if (SUPPORTED_MEDIA_EXT_RE.test(base)) {
        return { url: resolvedUrl, filename: base };
      }
      for (const param of ['filename', 'file', 'name', 'download']) {
        const val = parsed.searchParams.get(param);
        if (val && SUPPORTED_MEDIA_EXT_RE.test(val)) {
          return { url: resolvedUrl, filename: val.split(/[\\/]/).pop() || val };
        }
      }
    } catch {
      // Ignore URL parse error
    }
    return null;
  }

  async function tryOpenMediaLinkInViewer(mediaLink) {
    try {
      const resp = await fetch(mediaLink.url, { credentials: 'include' });
      if (resp.ok) {
        const contentType = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
          return { intercepted: false, isHtml: true };
        }
        const buf = await resp.arrayBuffer();
        if (buf.byteLength > 0 && buf.byteLength <= MAX_CONTENT_FETCH_BYTES) {
          const bytesBase64 = uint8ToBase64(new Uint8Array(buf));
          const swRes = await chrome.runtime.sendMessage({
            type: MSG.OPEN_MEDIA_IN_VIEWER,
            url: mediaLink.url,
            filename: mediaLink.filename,
            mimeType: contentType,
            bytesBase64,
            inWorkspace: true
          });
          if (swRes?.ok) {
            return { intercepted: true, detail: swRes.detail, promptNote: swRes.promptNote };
          }
          if (swRes?.isHtml) {
            return { intercepted: false, isHtml: true };
          }
        }
      }
    } catch {
      // Likely CORS restriction; fall back to CDP Fetch in Service Worker for http(s)
    }

    if (/^https?:/i.test(mediaLink.url)) {
      const swRes = await chrome.runtime.sendMessage({
        type: MSG.OPEN_MEDIA_IN_VIEWER,
        url: mediaLink.url,
        filename: mediaLink.filename,
        fetchViaDebugger: true,
        inWorkspace: true
      });
      if (swRes?.ok) {
        return { intercepted: true, detail: swRes.detail, promptNote: swRes.promptNote };
      }
    }
    return { intercepted: false };
  }

  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="option"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="textbox"]',
    '[role="combobox"]',
    '[role="searchbox"]',
    '[role="treeitem"]',
    '[role="slider"]',
    '[role="spinbutton"]',
    '[aria-haspopup]:not([aria-haspopup="false"])',
    '[tabindex="0"]',
    '[draggable="true"]',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[onclick]'
  ].join(',');

  const OVERLAY_ID = '__nano_cu_action_overlay__';
  let elementMap = new Map();
  let overlayTimer = null;

  function cleanText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function clearActionOverlay() {
    if (overlayTimer) {
      clearTimeout(overlayTimer);
      overlayTimer = null;
    }
    const existing = document.getElementById(OVERLAY_ID);
    if (existing) {
      existing.remove();
    }
  }

  function showActionOverlay(el, labelText) {
    clearActionOverlay();
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const root = document.createElement('div');
    root.id = OVERLAY_ID;
    root.style.cssText = [
      'position: fixed',
      `left: ${Math.max(0, rect.left - 3)}px`,
      `top: ${Math.max(0, rect.top - 3)}px`,
      `width: ${Math.max(12, rect.width + 6)}px`,
      `height: ${Math.max(12, rect.height + 6)}px`,
      'border: 3px solid #2563eb',
      'background: rgba(37, 99, 235, 0.14)',
      'border-radius: 6px',
      'box-shadow: 0 0 0 2px rgba(255,255,255,0.85)',
      'pointer-events: none',
      'z-index: 2147483647',
      'transition: opacity 0.2s ease'
    ].join(';');

    if (labelText) {
      const badge = document.createElement('div');
      badge.textContent = labelText;
      const badgeTop = rect.top > 26 ? -24 : rect.height + 6;
      badge.style.cssText = [
        'position: absolute',
        'left: 0',
        `top: ${badgeTop}px`,
        'background: #1d4ed8',
        'color: #ffffff',
        'font: 600 11px/1.3 system-ui, -apple-system, sans-serif',
        'padding: 3px 7px',
        'border-radius: 4px',
        'white-space: nowrap',
        'box-shadow: 0 2px 6px rgba(0,0,0,0.25)'
      ].join(';');
      root.appendChild(badge);
    }

    (document.body || document.documentElement).appendChild(root);
    overlayTimer = setTimeout(clearActionOverlay, 950);
  }

  function viewOf(el) {
    return el?.ownerDocument?.defaultView || window;
  }

  /** Offset of an element's (same-origin) iframe chain relative to the top-level viewport. */
  function getFrameOffset(el) {
    let x = 0;
    let y = 0;
    let win = viewOf(el);
    while (win && win !== window) {
      const frameEl = win.frameElement;
      if (!frameEl) break;
      const r = frameEl.getBoundingClientRect();
      x += r.left + (frameEl.clientLeft || 0);
      y += r.top + (frameEl.clientTop || 0);
      win = viewOf(frameEl);
    }
    return { x, y };
  }

  /** Bounding rect in top-level viewport coordinates (iframe offsets applied). */
  function getTopRect(el) {
    const r = el.getBoundingClientRect();
    const off = getFrameOffset(el);
    return {
      left: r.left + off.x,
      top: r.top + off.y,
      right: r.right + off.x,
      bottom: r.bottom + off.y,
      width: r.width,
      height: r.height
    };
  }

  function isElementVisible(el) {
    if (!el || el.id === OVERLAY_ID || el.closest?.(`#${OVERLAY_ID}`)) {
      return false;
    }
    const win = viewOf(el);
    const style = win.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') === 0
    ) {
      return false;
    }

    const local = el.getBoundingClientRect();
    if (local.width < 4 || local.height < 4) {
      return false;
    }
    if (win !== window) {
      const fw = win.innerWidth || 0;
      const fh = win.innerHeight || 0;
      if (local.bottom <= 0 || local.right <= 0 || local.top >= fh || local.left >= fw) {
        return false;
      }
    }

    const rect = getTopRect(el);
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= vh || rect.left >= vw) {
      return false;
    }

    return true;
  }

  function collectCandidates(root, out, visitedRoots) {
    if (!root || visitedRoots.has(root)) return;
    visitedRoots.add(root);

    let matched = [];
    try {
      matched = root.querySelectorAll(INTERACTIVE_SELECTOR);
    } catch {
      matched = [];
    }

    for (const el of matched) {
      out.add(el);
    }

    // Traverse open Shadow DOMs
    let allNodes = [];
    try {
      allNodes = root.querySelectorAll('*');
    } catch {
      allNodes = [];
    }
    for (const node of allNodes) {
      if (node.shadowRoot) {
        collectCandidates(node.shadowRoot, out, visitedRoots);
      }
      // Same-origin iframes (cross-origin frames throw on contentDocument access and are skipped)
      if (node.tagName === 'IFRAME' || node.tagName === 'FRAME') {
        try {
          const doc = node.contentDocument;
          if (doc?.documentElement) {
            collectCandidates(doc, out, visitedRoots);
          }
        } catch {
          // Cross-origin frame
        }
      }
    }
  }

  function findLabelText(el) {
    const doc = el.ownerDocument || document;
    const aria = cleanText(el.getAttribute('aria-label'));
    if (aria) return aria;

    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => cleanText(doc.getElementById(id)?.innerText))
        .filter(Boolean);
      if (parts.length > 0) return parts.join(' ');
    }

    if (el.id && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
      try {
        const assocLabel = doc.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (assocLabel) {
          const text = cleanText(assocLabel.innerText);
          if (text) return text;
        }
      } catch {
        // Ignore CSS.escape failure
      }
    }

    const parentLabel = el.closest?.('label');
    if (parentLabel) {
      const text = cleanText(parentLabel.innerText);
      if (text) return text;
    }

    const titleAttr = cleanText(el.getAttribute('title'));
    const altAttr = cleanText(el.getAttribute('alt'));
    const inner = cleanText(el.innerText || el.textContent);

    if (el.tagName === 'INPUT') {
      const inputType = (el.type || '').toLowerCase();
      if (inputType === 'submit' || inputType === 'button' || inputType === 'reset') {
        return cleanText(el.value) || titleAttr || inputType;
      }
      return cleanText(el.placeholder) || titleAttr || cleanText(el.name);
    }

    if (el.tagName === 'TEXTAREA') {
      return cleanText(el.placeholder) || titleAttr || cleanText(el.name);
    }

    if (inner) return inner.slice(0, 80);
    if (altAttr) return altAttr;
    if (titleAttr) return titleAttr;

    const imgAlt = cleanText(el.querySelector?.('img[alt]')?.getAttribute('alt'));
    if (imgAlt) return imgAlt;

    return '';
  }

  function extractPageTextExcerpt(maxChars = 1200) {
    const raw = cleanText(document.body?.innerText || '');
    return raw.slice(0, maxChars);
  }

  /**
   * Wait until the page stops changing (no DOM mutations for quietMs, document loaded),
   * bounded by maxMs, so the screenshot and element list show the result of the last action
   * instead of a half-rendered transition.
   */
  function waitForPageSettle({ quietMs = 350, maxMs = 2500 } = {}) {
    if (document.visibilityState === 'hidden') {
      // Hidden tabs throttle chained timers (down to once per minute after a while):
      // use one non-nested timer instead of polling.
      return new Promise((resolve) => setTimeout(resolve, quietMs));
    }
    return new Promise((resolve) => {
      const started = Date.now();
      let lastChange = Date.now();
      let observer = null;
      try {
        observer = new MutationObserver(() => {
          lastChange = Date.now();
        });
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true
        });
      } catch {
        observer = null;
      }
      const finish = () => {
        observer?.disconnect();
        resolve();
      };
      const tick = () => {
        const now = Date.now();
        if (now - started >= maxMs) return finish();
        if (document.readyState === 'complete' && now - lastChange >= quietMs) return finish();
        setTimeout(tick, 80);
      };
      setTimeout(tick, 80);
    });
  }

  function isFocusedElement(el) {
    let active = document.activeElement;
    for (let i = 0; i < 6 && active; i += 1) {
      if (active === el) return true;
      if ((active.tagName === 'IFRAME' || active.tagName === 'FRAME') && active.contentDocument) {
        active = active.contentDocument.activeElement;
      } else if (active.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
      } else {
        break;
      }
    }
    return false;
  }

  function captureSnapshot(options = {}) {
    clearActionOverlay();
    const maxElements = Number(options.maxElements) > 0 ? Number(options.maxElements) : 60;

    const candidates = new Set();
    collectCandidates(document, candidates, new Set());

    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;

    const items = [];
    const nextMap = new Map();

    // Sort roughly top-to-bottom, left-to-right for natural reading order
    const visibleList = Array.from(candidates)
      .filter((el) => isElementVisible(el))
      .map((el) => ({ el, rect: getTopRect(el) }))
      .sort((a, b) => {
        const dy = Math.round(a.rect.top / 16) - Math.round(b.rect.top / 16);
        if (dy !== 0) return dy;
        return a.rect.left - b.rect.left;
      });

    let idCounter = 1;
    for (const { el, rect } of visibleList) {
      if (items.length >= maxElements) break;

      const tag = el.tagName.toLowerCase();
      const role = cleanText(el.getAttribute('role')) || undefined;
      const inputType =
        tag === 'input' || tag === 'button' ? cleanText(el.getAttribute('type') || el.type).toLowerCase() : undefined;
      const label = findLabelText(el);
      const placeholder = cleanText(el.getAttribute('placeholder')) || undefined;
      const ariaLabel = cleanText(el.getAttribute('aria-label')) || undefined;
      const href = tag === 'a' ? cleanText(el.getAttribute('href')) || undefined : undefined;
      const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');

      let value;
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        value = inputType === 'password' ? (el.value ? '***' : '') : String(el.value ?? '');
      } else if (el.isContentEditable) {
        value = cleanText(el.innerText).slice(0, 80);
      }

      const expandedAttr = el.getAttribute('aria-expanded');
      const expanded = expandedAttr === 'true' ? true : expandedAttr === 'false' ? false : undefined;
      const inFrame = viewOf(el) !== window || undefined;

      let checked;
      if (tag === 'input' && (inputType === 'checkbox' || inputType === 'radio')) {
        checked = Boolean(el.checked);
      } else if (el.hasAttribute('aria-checked')) {
        checked = el.getAttribute('aria-checked') === 'true';
      }

      let optionsList;
      if (tag === 'select') {
        optionsList = Array.from(el.options || [])
          .slice(0, 15)
          .map((opt) => ({
            value: String(opt.value),
            text: cleanText(opt.text)
          }));
      }

      const id = idCounter;
      idCounter += 1;
      nextMap.set(id, el);

      items.push({
        id,
        tag,
        role,
        inputType,
        label,
        placeholder,
        ariaLabel,
        value,
        checked,
        disabled,
        editable: el.isContentEditable || undefined,
        expanded,
        inFrame,
        focused: isFocusedElement(el) || undefined,
        href,
        options: optionsList,
        rect: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        }
      });
    }

    elementMap = nextMap;

    const docEl = document.documentElement;
    const maxY = Math.max(0, (docEl?.scrollHeight || document.body?.scrollHeight || 0) - vh);

    return {
      restricted: false,
      url: location.href,
      title: document.title || '',
      viewport: {
        width: vw,
        height: vh,
        devicePixelRatio: window.devicePixelRatio || 1
      },
      scroll: {
        x: window.scrollX || 0,
        y: window.scrollY || 0,
        maxY
      },
      elements: items,
      textExcerpt: extractPageTextExcerpt(1200)
    };
  }

  function setNativeInputValue(el, newValue) {
    const win = viewOf(el);
    const proto =
      el.tagName === 'TEXTAREA'
        ? win.HTMLTextAreaElement?.prototype
        : win.HTMLInputElement?.prototype;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, newValue);
    } else {
      el.value = newValue;
    }
  }

  function centerOf(el) {
    const rect = el.getBoundingClientRect();
    return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
  }

  function mouseInit(el, extra = {}) {
    return { bubbles: true, cancelable: true, composed: true, view: viewOf(el), ...centerOf(el), ...extra };
  }

  function dispatchMouseSequence(el, { button = 0, detail = 1 } = {}) {
    const init = mouseInit(el, { button, buttons: button === 2 ? 2 : 1, detail });
    try {
      el.dispatchEvent(new PointerEvent('pointerdown', init));
      el.dispatchEvent(new MouseEvent('mousedown', init));
      el.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
    } catch {
      // Fallback if PointerEvent constructor fails in older contexts
    }

    if (button !== 0) return;
    if (typeof el.click === 'function') {
      el.click();
    } else {
      el.dispatchEvent(new MouseEvent('click', init));
    }
  }

  function dispatchHover(el) {
    const init = mouseInit(el, { buttons: 0 });
    for (const t of ['pointerover', 'pointerenter', 'pointermove']) {
      try {
        el.dispatchEvent(new PointerEvent(t, { ...init, bubbles: t !== 'pointerenter' }));
      } catch {
        // Ignore
      }
    }
    for (const t of ['mouseover', 'mouseenter', 'mousemove']) {
      el.dispatchEvent(new MouseEvent(t, { ...init, bubbles: t !== 'mouseenter' }));
    }
  }

  const KEY_CODES = {
    Enter: 13,
    Tab: 9,
    Escape: 27,
    ArrowDown: 40,
    ArrowUp: 38,
    ArrowLeft: 37,
    ArrowRight: 39,
    Backspace: 8,
    Delete: 46,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
    ' ': 32
  };
  const KEY_ALIASES = {
    esc: 'Escape',
    return: 'Enter',
    del: 'Delete',
    up: 'ArrowUp',
    down: 'ArrowDown',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    pgup: 'PageUp',
    pgdn: 'PageDown',
    space: ' ',
    spacebar: ' ',
    ctrl: 'Control',
    control: 'Control',
    cmd: 'Meta',
    command: 'Meta',
    meta: 'Meta',
    win: 'Meta',
    option: 'Alt',
    alt: 'Alt',
    shift: 'Shift'
  };

  /** "Control+Shift+Tab" -> { key: 'Tab', ctrlKey, shiftKey, altKey, metaKey } */
  function parseCombo(input) {
    const raw = String(input || 'Enter').trim() || 'Enter';
    const parts = raw === '+' ? ['+'] : raw.split('+').map((p) => p.trim()).filter(Boolean);
    const mods = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
    let key = 'Enter';
    parts.forEach((part, i) => {
      const name = part.length === 1 ? part : KEY_ALIASES[part.toLowerCase()] || part.replace(/^arrow/i, 'Arrow');
      const isLast = i === parts.length - 1;
      if (!isLast && name === 'Control') mods.ctrlKey = true;
      else if (!isLast && name === 'Shift') mods.shiftKey = true;
      else if (!isLast && name === 'Alt') mods.altKey = true;
      else if (!isLast && name === 'Meta') mods.metaKey = true;
      else if (isLast) key = name.length === 1 && mods.shiftKey ? name.toUpperCase() : name;
    });
    return { key, ...mods };
  }

  function dispatchKeyPress(target, combo) {
    const { key, ...mods } = parseCombo(combo);
    const code = KEY_CODES[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    const init = {
      key,
      code: key === ' ' ? 'Space' : key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key,
      keyCode: code,
      which: code,
      bubbles: true,
      cancelable: true,
      composed: true,
      ...mods
    };
    const keydownOk = target.dispatchEvent(new KeyboardEvent('keydown', init));
    target.dispatchEvent(new KeyboardEvent('keypress', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));
    return { key, keydownOk, ...mods };
  }

  const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"], [contenteditable=""]';

  /** Synthetic Tab does not move focus; emulate it for the DOM fallback. */
  function moveFocus(from, backwards) {
    const doc = from?.ownerDocument || document;
    const list = Array.from(doc.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
    if (list.length === 0) return null;
    const idx = list.indexOf(from);
    const next = backwards
      ? list[(idx <= 0 ? list.length : idx) - 1]
      : list[(idx + 1) % list.length];
    next?.focus?.();
    return next;
  }

  function getActiveTarget() {
    let active = document.activeElement;
    // Descend into same-origin iframes / shadow roots holding focus
    for (let i = 0; i < 6 && active; i += 1) {
      if ((active.tagName === 'IFRAME' || active.tagName === 'FRAME') && active.contentDocument?.activeElement) {
        active = active.contentDocument.activeElement;
      } else if (active.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
      } else {
        break;
      }
    }
    return active && active !== document.body ? active : document.body || document.documentElement;
  }

  function getElement(elementId) {
    const el = elementMap.get(Number(elementId));
    return el && el.isConnected ? el : null;
  }

  function scrollToCenter(el) {
    el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  }

  function findScrollableAncestor(el, axis) {
    let node = el;
    while (node && node.nodeType === 1) {
      const win = viewOf(node);
      const style = win.getComputedStyle(node);
      const overflow = axis === 'x' ? style.overflowX : style.overflowY;
      const canScroll =
        axis === 'x' ? node.scrollWidth > node.clientWidth + 2 : node.scrollHeight > node.clientHeight + 2;
      if (canScroll && /(auto|scroll|overlay)/.test(overflow)) return node;
      node = node.parentElement || node.getRootNode?.()?.host || null;
    }
    return null;
  }

  function scrollByDirection(target, direction) {
    const isWindow = !target || target === window;
    const viewportW = isWindow ? window.innerWidth : target.clientWidth;
    const viewportH = isWindow ? window.innerHeight : target.clientHeight;
    const dy = Math.round((viewportH || 700) * 0.78);
    const dx = Math.round((viewportW || 1000) * 0.78);
    const scroller = isWindow ? window : target;
    const fullH = isWindow ? document.documentElement.scrollHeight || document.body.scrollHeight : target.scrollHeight;
    switch (direction) {
      case 'up':
        scroller.scrollBy({ top: -dy, behavior: 'smooth' });
        break;
      case 'top':
        scroller.scrollTo({ top: 0, behavior: 'smooth' });
        break;
      case 'bottom':
        scroller.scrollTo({ top: fullH, behavior: 'smooth' });
        break;
      case 'left':
        scroller.scrollBy({ left: -dx, behavior: 'smooth' });
        break;
      case 'right':
        scroller.scrollBy({ left: dx, behavior: 'smooth' });
        break;
      case 'down':
      default:
        scroller.scrollBy({ top: dy, behavior: 'smooth' });
        break;
    }
  }

  function syntheticDragAndDrop(source, target) {
    let dataTransfer = null;
    try {
      dataTransfer = new DataTransfer();
    } catch {
      dataTransfer = null;
    }
    const sInit = mouseInit(source, { dataTransfer, buttons: 1 });
    const tInit = mouseInit(target, { dataTransfer, buttons: 1 });
    try {
      source.dispatchEvent(new PointerEvent('pointerdown', sInit));
      source.dispatchEvent(new MouseEvent('mousedown', sInit));
      source.dispatchEvent(new DragEvent('dragstart', sInit));
      source.dispatchEvent(new DragEvent('drag', sInit));
      target.dispatchEvent(new PointerEvent('pointermove', tInit));
      target.dispatchEvent(new MouseEvent('mousemove', tInit));
      target.dispatchEvent(new DragEvent('dragenter', tInit));
      target.dispatchEvent(new DragEvent('dragover', tInit));
      target.dispatchEvent(new DragEvent('drop', tInit));
      source.dispatchEvent(new DragEvent('dragend', tInit));
      target.dispatchEvent(new PointerEvent('pointerup', { ...tInit, buttons: 0 }));
      target.dispatchEvent(new MouseEvent('mouseup', { ...tInit, buttons: 0 }));
    } catch (error) {
      return { ok: false, error: `ドラッグ操作を再現できませんでした: ${error?.message || error}` };
    }
    return { ok: true };
  }

  const READ_PAGE_CHUNK = 3000;

  function getReadableText() {
    const raw = String(document.body?.innerText || '');
    return raw
      .split(/\n+/)
      .map((line) => line.replace(/[ \t ]+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  }

  let lastFind = { query: '', index: -1 };
  const FIND_MARK_ID = '__nano_cu_find_mark__';

  function findTextMatches(query) {
    const needle = String(query || '').toLowerCase();
    const matches = [];
    if (!needle) return matches;
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) return NodeFilter.FILTER_REJECT;
        if (parent.closest?.(`#${OVERLAY_ID}`)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let node = walker.nextNode();
    while (node && matches.length < 500) {
      const text = node.nodeValue || '';
      const lower = text.toLowerCase();
      let from = 0;
      let idx = lower.indexOf(needle, from);
      while (idx !== -1 && matches.length < 500) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        const rect = range.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          matches.push({ node, idx, range, context: text });
        }
        from = idx + needle.length;
        idx = lower.indexOf(needle, from);
      }
      node = walker.nextNode();
    }
    return matches;
  }

  function markRange(range) {
    document.getElementById(FIND_MARK_ID)?.remove();
    const rect = range.getBoundingClientRect();
    const mark = document.createElement('div');
    mark.id = FIND_MARK_ID;
    mark.style.cssText = [
      'position: fixed',
      `left: ${rect.left - 2}px`,
      `top: ${rect.top - 2}px`,
      `width: ${rect.width + 4}px`,
      `height: ${rect.height + 4}px`,
      'background: rgba(250, 204, 21, 0.45)',
      'outline: 2px solid #f59e0b',
      'pointer-events: none',
      'z-index: 2147483646'
    ].join(';');
    (document.body || document.documentElement).appendChild(mark);
    setTimeout(() => mark.remove(), 2500);
  }

  const DOM_ONLY_INPUT_TYPES = new Set([
    'date',
    'datetime-local',
    'month',
    'week',
    'time',
    'color',
    'range',
    'file',
    'checkbox',
    'radio',
    'submit',
    'button',
    'reset',
    'image'
  ]);

  function prepareType(elementId, { clear = true, probeOnly = false } = {}) {
    const el = getElement(elementId);
    if (!el) return { ok: false, error: `入力要素 #${elementId} が見つかりません。` };
    const tag = el.tagName;
    const inputType = tag === 'INPUT' ? String(el.type || 'text').toLowerCase() : '';
    if (tag === 'SELECT' || (tag === 'INPUT' && DOM_ONLY_INPUT_TYPES.has(inputType))) {
      return { ok: true, mode: 'dom' };
    }
    const editable = tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
    if (probeOnly) return { ok: true, mode: editable ? 'trusted' : 'dom' };
    if (!editable) return { ok: true, mode: 'dom' };

    el.focus?.({ preventScroll: true });
    if (clear) {
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        try {
          el.select();
        } catch {
          // Some input types do not support selection
        }
      } else {
        const doc = el.ownerDocument;
        const sel = viewOf(el).getSelection();
        const range = doc.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } else if (tag === 'INPUT' || tag === 'TEXTAREA') {
      try {
        const end = String(el.value || '').length;
        el.setSelectionRange(end, end);
      } catch {
        // Ignore
      }
    }
    return { ok: true, mode: 'trusted' };
  }

  async function executeDomAction(action) {
    switch (action.action) {
      case 'click': {
        const el = getElement(action.elementId);
        if (!el) {
          return { ok: false, error: `要素 #${action.elementId} が見つからないか DOM から削除されています。` };
        }
        scrollToCenter(el);
        if (action.useBuiltInViewer !== false) {
          const mediaLink = resolveSupportedMediaLink(el);
          if (mediaLink) {
            showActionOverlay(el, `Nano: Viewer #${action.elementId}`);
            const opened = await tryOpenMediaLinkInViewer(mediaLink);
            if (opened.intercepted) {
              return {
                ok: true,
                handledByViewer: true,
                detail: opened.detail || `要素 #${action.elementId} を簡易ビュワーで開きました。`,
                promptNote: opened.promptNote
              };
            }
          }
        }
        if (action.viewerOnly) {
          return { ok: false, handledByViewer: false };
        }
        showActionOverlay(el, `Nano: Click #${action.elementId}`);
        el.focus?.({ preventScroll: true });
        dispatchMouseSequence(el);
        return { ok: true, detail: `要素 #${action.elementId} をクリックしました。` };
      }

      case 'double_click': {
        const el = getElement(action.elementId);
        if (!el) return { ok: false, error: `要素 #${action.elementId} が見つかりません。` };
        scrollToCenter(el);
        showActionOverlay(el, `Nano: Double click #${action.elementId}`);
        dispatchMouseSequence(el, { detail: 1 });
        dispatchMouseSequence(el, { detail: 2 });
        el.dispatchEvent(new MouseEvent('dblclick', mouseInit(el, { detail: 2 })));
        return { ok: true, detail: `要素 #${action.elementId} をダブルクリックしました。` };
      }

      case 'right_click': {
        const el = getElement(action.elementId);
        if (!el) return { ok: false, error: `要素 #${action.elementId} が見つかりません。` };
        scrollToCenter(el);
        showActionOverlay(el, `Nano: Right click #${action.elementId}`);
        dispatchMouseSequence(el, { button: 2 });
        el.dispatchEvent(new MouseEvent('contextmenu', mouseInit(el, { button: 2, buttons: 2 })));
        return { ok: true, detail: `要素 #${action.elementId} を右クリック（コンテキストメニュー）しました。` };
      }

      case 'hover': {
        const el = getElement(action.elementId);
        if (!el) return { ok: false, error: `要素 #${action.elementId} が見つかりません。` };
        scrollToCenter(el);
        showActionOverlay(el, `Nano: Hover #${action.elementId}`);
        dispatchHover(el);
        return {
          ok: true,
          detail: `要素 #${action.elementId} にマウスオーバーイベントを送りました（CSS :hover のみのメニューは高信頼入力が必要です）。`
        };
      }

      case 'drag': {
        const source = getElement(action.elementId);
        const target = getElement(action.targetElementId);
        if (!source) return { ok: false, error: `ドラッグ元の要素 #${action.elementId} が見つかりません。` };
        if (!target) return { ok: false, error: `ドロップ先の要素 #${action.targetElementId} が見つかりません。` };
        scrollToCenter(target);
        const res = syntheticDragAndDrop(source, target);
        if (!res.ok) return res;
        showActionOverlay(target, `Nano: Drop #${action.targetElementId}`);
        return { ok: true, detail: `要素 #${action.elementId} を要素 #${action.targetElementId} へドラッグ＆ドロップしました。` };
      }

      case 'type': {
        const el = getElement(action.elementId);
        if (!el) {
          return { ok: false, error: `入力要素 #${action.elementId} が見つかりません。` };
        }
        scrollToCenter(el);
        showActionOverlay(el, `Nano: Type #${action.elementId}`);
        el.focus?.({ preventScroll: true });

        const shouldClear = action.clear !== false;
        const textToType = String(action.text ?? '');

        if (el.isContentEditable) {
          el.textContent = shouldClear ? textToType : `${el.textContent || ''}${textToType}`;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: textToType, inputType: 'insertText' }));
        } else {
          const nextValue = shouldClear ? textToType : `${el.value ?? ''}${textToType}`;
          setNativeInputValue(el, nextValue);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }

        if (action.submit) {
          dispatchKeyPress(el, 'Enter');
          const form = el.closest?.('form');
          if (form) {
            if (typeof form.requestSubmit === 'function') {
              try {
                form.requestSubmit();
              } catch {
                form.submit?.();
              }
            } else {
              form.submit?.();
            }
          }
        }

        return { ok: true, detail: `要素 #${action.elementId} にテキストを入力しました。` };
      }

      case 'select': {
        const el = getElement(action.elementId);
        if (!el || el.tagName !== 'SELECT') {
          return { ok: false, error: `セレクト要素 #${action.elementId} が見つかりません。` };
        }
        scrollToCenter(el);
        showActionOverlay(el, `Nano: Select #${action.elementId}`);

        const targetText = cleanText(action.text).toLowerCase();
        const options = Array.from(el.options || []);
        const matched =
          options.find((opt) => cleanText(opt.value).toLowerCase() === targetText) ||
          options.find((opt) => cleanText(opt.text).toLowerCase() === targetText) ||
          options.find((opt) => cleanText(opt.text).toLowerCase().includes(targetText));

        if (!matched) {
          return { ok: false, error: `選択肢 "${action.text}" が見つかりません。` };
        }

        el.value = matched.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, detail: `選択肢 "${cleanText(matched.text)}" を選択しました。` };
      }

      case 'press_key': {
        if (action.elementId) {
          const el = getElement(action.elementId);
          if (!el) return { ok: false, error: `要素 #${action.elementId} が見つかりません。` };
          scrollToCenter(el);
          el.focus?.({ preventScroll: true });
        }
        const target = getActiveTarget();
        const pressed = dispatchKeyPress(target, action.key || 'Enter');
        const noMods = !pressed.ctrlKey && !pressed.altKey && !pressed.metaKey;
        if (pressed.key === 'Enter' && noMods && target?.closest?.('form')) {
          try {
            target.closest('form').requestSubmit?.();
          } catch {
            // Ignore submit restrictions
          }
        } else if (pressed.key === 'Tab' && noMods && pressed.keydownOk) {
          moveFocus(target, pressed.shiftKey);
        } else if (pressed.key.toLowerCase() === 'a' && (pressed.ctrlKey || pressed.metaKey)) {
          if (typeof target.select === 'function') target.select();
          else viewOf(target).getSelection?.().selectAllChildren?.(target.isContentEditable ? target : document.body);
        }
        return { ok: true, detail: `キー "${action.key || 'Enter'}" を押下しました。` };
      }

      case 'scroll': {
        let target = null;
        if (action.elementId) {
          const el = getElement(action.elementId);
          if (!el) return { ok: false, error: `要素 #${action.elementId} が見つかりません。` };
          const axis = action.direction === 'left' || action.direction === 'right' ? 'x' : 'y';
          target = findScrollableAncestor(el, axis);
          if (!target) {
            scrollToCenter(el);
            return { ok: true, detail: `要素 #${action.elementId} が表示されるようにスクロールしました。` };
          }
        }
        scrollByDirection(target, action.direction);
        return {
          ok: true,
          detail: `${action.direction || 'down'} 方向に${target ? `要素 #${action.elementId} の領域を` : ''}スクロールしました。`
        };
      }

      case 'read_page': {
        const text = getReadableText();
        const total = Math.max(1, Math.ceil(text.length / READ_PAGE_CHUNK));
        const page = Math.max(1, Math.min(total, Number(action.page) || 1));
        const chunk = text.slice((page - 1) * READ_PAGE_CHUNK, page * READ_PAGE_CHUNK);
        return {
          ok: true,
          detail: `ページ本文を読み取りました（${page} / ${total}、全 ${text.length} 文字）。`,
          promptNote: `本文 ${page}/${total}`,
          pageText: { page, total, text: chunk }
        };
      }

      case 'find_text': {
        const query = String(action.text || '').trim();
        if (!query) return { ok: false, error: 'find_text には検索する text が必要です。' };
        const matches = findTextMatches(query);
        if (matches.length === 0) {
          lastFind = { query, index: -1 };
          return { ok: true, detail: `「${query}」はページ内に見つかりませんでした。`, promptNote: `「${query}」: 0 件` };
        }
        const nextIndex = lastFind.query === query ? (lastFind.index + 1) % matches.length : 0;
        lastFind = { query, index: nextIndex };
        const m = matches[nextIndex];
        m.node.parentElement?.scrollIntoView({ behavior: 'instant', block: 'center' });
        markRange(m.range);
        const ctxStart = Math.max(0, m.idx - 40);
        const context = cleanText(m.context.slice(ctxStart, m.idx + query.length + 40));
        return {
          ok: true,
          detail: `「${query}」を ${matches.length} 件中 ${nextIndex + 1} 件目へスクロールしました。`,
          promptNote: `「${query}」${matches.length}件中${nextIndex + 1}件目: …${context}…`
        };
      }

      default:
        return { ok: false, error: `DOM スクリプト未対応のアクション: ${action.action}` };
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === MSG.PING) {
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.CAPTURE_SNAPSHOT) {
      waitForPageSettle(message.options?.settle)
        .then(() => {
          const snapshot = captureSnapshot(message.options);
          sendResponse({ ok: true, snapshot });
        })
        .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
      return true;
    }

    if (message.type === MSG.RESOLVE_ELEMENT_POINT) {
      const el = getElement(message.elementId);
      if (!el) {
        sendResponse({ ok: false, error: `要素 #${message.elementId} が見つからないか DOM から削除されています。` });
        return false;
      }
      scrollToCenter(el);
      const rect = getTopRect(el);
      const vw = window.innerWidth || document.documentElement.clientWidth;
      const vh = window.innerHeight || document.documentElement.clientHeight;
      // Clamp into the viewport so large elements still receive the pointer
      const x = Math.min(Math.max(rect.left + rect.width / 2, 1), vw - 2);
      const y = Math.min(Math.max(rect.top + rect.height / 2, 1), vh - 2);
      if (message.label) showActionOverlay(el, `Nano: ${message.label} #${message.elementId}`);
      sendResponse({ ok: true, x: Math.round(x), y: Math.round(y), tag: el.tagName.toLowerCase() });
      return false;
    }

    if (message.type === MSG.PREPARE_TYPE) {
      sendResponse(prepareType(message.elementId, { clear: message.clear !== false, probeOnly: Boolean(message.probeOnly) }));
      return false;
    }

    if (message.type === MSG.FOCUS_ELEMENT) {
      const el = getElement(message.elementId);
      if (!el) {
        sendResponse({ ok: false, error: `要素 #${message.elementId} が見つかりません。` });
        return false;
      }
      scrollToCenter(el);
      el.focus?.({ preventScroll: true });
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.EXECUTE_DOM_ACTION) {
      executeDomAction(message.action)
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
      return true;
    }

    return false;
  });
})();
