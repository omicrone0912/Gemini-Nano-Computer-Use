import { ACTION_TYPES } from './constants.js';

/**
 * Flat JSON Schema for Chrome Prompt API `responseConstraint`.
 * Avoids `oneOf`/`anyOf` for reliable constrained decoding in Gemini Nano.
 */
export const ACTION_RESPONSE_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    observation: {
      type: 'string',
      description:
        'スクリーンショットで確認した現在の画面の状態（表示中のページ・ポップアップ・エラー・直前の操作の結果）を80文字以内で（日本語）'
    },
    thought: {
      type: 'string',
      description: '現在の画面状況の認識と、次にこの操作を選ぶ簡潔な理由（日本語）'
    },
    action: {
      type: 'string',
      enum: [...ACTION_TYPES],
      description: '次に実行するアクション種別'
    },
    elementId: {
      type: 'integer',
      description: 'click / double_click / right_click / hover / type / select / drag(ドラッグ元) / press_key・scroll(任意) で操作対象にする要素番号ID'
    },
    targetElementId: {
      type: 'integer',
      description: 'drag のドロップ先の要素番号ID'
    },
    text: {
      type: 'string',
      description: 'type で入力する文字列、select の選択肢、find_text の検索語、prompt ダイアログへの入力値'
    },
    key: {
      type: 'string',
      description: 'press_key で押すキー（例: Enter, Tab, Escape, ArrowDown, Control+A, Shift+Tab）'
    },
    direction: {
      type: 'string',
      enum: ['up', 'down', 'top', 'bottom', 'left', 'right'],
      description: 'scroll の方向'
    },
    url: {
      type: 'string',
      description: 'navigate で遷移する http/https URL'
    },
    ms: {
      type: 'integer',
      description: 'wait の待機時間（ミリ秒: 200〜5000）'
    },
    submit: {
      type: 'boolean',
      description: 'type 実行後に Enter / 送信を行うかどうか'
    },
    clear: {
      type: 'boolean',
      description: 'type 実行前に既存の入力値を消去するかどうか'
    },
    filename: {
      type: 'string',
      description: 'download_page_pdf で保存する PDF ファイル名（任意）'
    },
    page: {
      type: 'integer',
      description: 'read_pdf / read_page で読み込むページ番号（1始まり）'
    },
    accept: {
      type: 'boolean',
      description: 'handle_dialog で OK (true) / キャンセル (false) のどちらを押すか'
    },
    tabIndex: {
      type: 'integer',
      description: 'switch_tab / close_tab で対象にするワークスペース内タブ番号（1始まり）'
    },
    message: {
      type: 'string',
      description: 'done または ask_user 時にユーザーへ伝えるメッセージ'
    }
  },
  // observation first: the model must describe what it sees before choosing the action
  required: ['observation', 'thought', 'action']
});

const ACTION_ALIASES = Object.freeze({
  input: 'type',
  fill: 'type',
  write: 'type',
  enter_text: 'type',
  goto: 'navigate',
  open: 'navigate',
  open_url: 'navigate',
  back: 'go_back',
  forward: 'go_forward',
  finish: 'done',
  complete: 'done',
  stop: 'done',
  key: 'press_key',
  keypress: 'press_key',
  press: 'press_key',
  ask: 'ask_user',
  save_pdf: 'download_page_pdf',
  print_pdf: 'download_page_pdf',
  export_pdf: 'download_page_pdf',
  inspect_pdf: 'read_pdf',
  pdf_read: 'read_pdf',
  mouseover: 'hover',
  mouse_over: 'hover',
  hover_over: 'hover',
  move_mouse: 'hover',
  dblclick: 'double_click',
  doubleclick: 'double_click',
  rightclick: 'right_click',
  contextmenu: 'right_click',
  context_menu: 'right_click',
  drag_and_drop: 'drag',
  drag_drop: 'drag',
  dnd: 'drag',
  refresh: 'reload',
  reload_page: 'reload',
  read: 'read_page',
  read_text: 'read_page',
  get_text: 'read_page',
  extract_text: 'read_page',
  get_page_text: 'read_page',
  find: 'find_text',
  find_in_page: 'find_text',
  search_text: 'find_text',
  search_page: 'find_text',
  accept_dialog: 'handle_dialog',
  dismiss_dialog: 'handle_dialog',
  cancel_dialog: 'handle_dialog',
  dialog: 'handle_dialog',
  new_tab: 'open_tab',
  create_tab: 'open_tab',
  select_tab: 'switch_tab',
  focus_tab: 'switch_tab'
});

const VALID_DIRECTIONS = new Set(['up', 'down', 'top', 'bottom', 'left', 'right']);

/**
 * Extract the outermost JSON object from raw model output,
 * stripping markdown fences or stray prefix/suffix commentary.
 */
export function extractJsonObjectString(rawText) {
  if (typeof rawText !== 'string') {
    throw new Error('モデル出力が文字列ではありません。');
  }

  let trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    trimmed = fenceMatch[1].trim();
  }

  const startIndex = trimmed.indexOf('{');
  if (startIndex === -1) {
    throw new Error('JSON オブジェクトが見つかりませんでした。');
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIndex; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return trimmed.slice(startIndex, i + 1);
      }
    }
  }

  throw new Error('JSON オブジェクトの終端が閉じていません。');
}

const QUOTE_PAIRS = Object.freeze({ '"': '"', "'": "'", '“': '”', '”': '”' });
const BARE_LITERALS = Object.freeze({ true: true, false: false, null: null, True: true, False: false, None: null });

/**
 * Tolerant JSON reader for small-model output. Handles unescaped quotes inside strings
 * ("thought":"「"検索"」を押す"), single quotes / unquoted keys, missing ':' or ',',
 * trailing commas and output that was cut off mid-object (closed implicitly).
 * Returns { value, end } where end is the index just after the parsed value.
 */
export function parseLenientJson(text, start = 0) {
  const src = String(text ?? '');
  const n = src.length;
  let i = start;

  const skipWs = () => {
    while (i < n && /\s/.test(src[i])) i += 1;
  };

  const isKeyStartAt = (pos) => {
    let j = pos;
    while (j < n && /\s/.test(src[j])) j += 1;
    if (j >= n || src[j] === '}' || src[j] === ']') return true;
    const close = QUOTE_PAIRS[src[j]];
    if (close) {
      const end = src.indexOf(close, j + 1);
      if (end === -1) return true;
      let k = end + 1;
      while (k < n && /\s/.test(src[k])) k += 1;
      // `"key":` or a value-less trailing key such as `"submit"}`
      return src[k] === ':' || src[k] === '：' || src[k] === '}';
    }
    const m = /^[A-Za-z_][\w-]*\s*[:：]/.exec(src.slice(j, j + 64));
    return Boolean(m);
  };

  const readString = (isKey) => {
    const close = QUOTE_PAIRS[src[i]];
    i += 1;
    let out = '';
    while (i < n) {
      const ch = src[i];
      if (ch === '\\' && i + 1 < n) {
        const nx = src[i + 1];
        const map = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };
        if (nx === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
          out += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
          i += 6;
        } else {
          out += map[nx] ?? nx;
          i += 2;
        }
        continue;
      }
      if (ch === close || (close === '”' && ch === '"')) {
        let j = i + 1;
        while (j < n && /\s/.test(src[j])) j += 1;
        const next = src[j];
        // A quote only closes the string when what follows is structural; otherwise it is an
        // unescaped quote inside the text (e.g. "thought":"「"検索"」ボタンを押す").
        const ends = isKey
          ? next === ':' || next === '：' || next === '}' || next === ',' || j >= n
          : j >= n ||
            next === '}' ||
            next === ']' ||
            (next === ',' && isKeyStartAt(j + 1)) ||
            (Boolean(QUOTE_PAIRS[next]) && isKeyStartAt(j)); // missing comma before next key
        if (ends) {
          i += 1;
          return out;
        }
      }
      out += ch;
      i += 1;
    }
    return out; // truncated output: close the string implicitly
  };

  const readBare = (stopChars) => {
    const begin = i;
    while (i < n && !stopChars.includes(src[i]) && src[i] !== '\n') i += 1;
    const token = src.slice(begin, i).trim();
    if (token in BARE_LITERALS) return BARE_LITERALS[token];
    if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(token)) return Number(token);
    return token;
  };

  const readValue = () => {
    skipWs();
    if (i >= n) return undefined;
    const ch = src[i];
    if (ch === '{') return readObject();
    if (ch === '[') return readArray();
    if (QUOTE_PAIRS[ch]) return readString(false);
    return readBare(',}]');
  };

  const readArray = () => {
    i += 1;
    const arr = [];
    while (i < n) {
      skipWs();
      if (i >= n) break;
      if (src[i] === ']') {
        i += 1;
        return arr;
      }
      if (src[i] === ',') {
        i += 1;
        continue;
      }
      const before = i;
      arr.push(readValue());
      if (i === before) i += 1;
    }
    return arr;
  };

  const readObject = () => {
    i += 1;
    const obj = {};
    while (i < n) {
      skipWs();
      if (i >= n) break;
      const ch = src[i];
      if (ch === '}') {
        i += 1;
        return obj;
      }
      if (ch === ',') {
        i += 1;
        continue;
      }
      const key = QUOTE_PAIRS[ch] ? readString(true) : String(readBare(':：,}'));
      skipWs();
      if (src[i] === ':' || src[i] === '：') {
        i += 1;
        const before = i;
        const value = readValue();
        if (key) obj[key] = value;
        if (i === before && i < n && !',}'.includes(src[i])) i += 1;
      } else if (key) {
        obj[key] = true; // `"submit"` without a value
      } else {
        i += 1;
      }
    }
    return obj; // truncated output: close the object implicitly
  };

  while (i < n && src[i] !== '{' && src[i] !== '[') i += 1;
  if (i >= n) return { value: undefined, end: n };
  const value = readValue();
  return { value, end: i };
}

/** Every JSON-like object in the output (strict parse first, tolerant fallback). */
function collectCandidateObjects(rawText) {
  let text = String(rawText ?? '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)(```|$)/i);
  if (fence && fence[1] && fence[1].includes('{')) {
    text = fence[1].trim();
  }
  const out = [];
  let pos = 0;
  while (out.length < 6) {
    const brace = text.indexOf('{', pos);
    const bracket = text.indexOf('[', pos);
    const start =
      bracket !== -1 && (brace === -1 || bracket < brace) && /^\[\s*\{/.test(text.slice(bracket)) ? bracket : brace;
    if (start === -1) break;
    let value;
    let end;
    try {
      const strict = extractJsonObjectString(text.slice(start));
      value = JSON.parse(strict);
      end = start + strict.length;
    } catch {
      const lenient = parseLenientJson(text, start);
      value = lenient.value;
      end = Math.max(lenient.end, start + 1);
    }
    if (value && typeof value === 'object') out.push(value);
    pos = end;
  }
  if (out.length === 0) {
    // "action: click\nelementId: 12" style output without braces
    const obj = {};
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*["']?([A-Za-z_][\w-]*)["']?\s*[:：=]\s*(.+?)\s*,?\s*$/.exec(line);
      if (m) obj[m[1]] = m[2].replace(/^["'“]|["'”]$/g, '');
    }
    if (Object.keys(obj).length > 0) out.push(obj);
  }
  return out;
}

const ACTION_KEY_ALIASES = Object.freeze([
  'action',
  'action_type',
  'actiontype',
  'action_name',
  'actionname',
  'next_action',
  'nextaction',
  'command',
  'operation',
  'op',
  'tool',
  'function',
  'name',
  'type'
]);
const NESTED_CONTAINER_KEYS = Object.freeze([
  'action',
  'next_action',
  'nextaction',
  'actions',
  'response',
  'output',
  'result',
  'answer',
  'step',
  'arguments',
  'args',
  'parameters',
  'params',
  'input'
]);

function normalizeActionName(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const name = ACTION_ALIASES[raw] ?? raw;
  return ACTION_TYPES.includes(name) ? name : '';
}

function lowerKeyed(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const lk = k.toLowerCase();
    if (!(lk in out)) out[lk] = v;
  }
  return out;
}

/**
 * Find the action object inside whatever shape the model produced and flatten it to
 * { action, elementId, text, ... }. Returns { obj, rawAction } (rawAction '' when absent).
 */
function locateAction(value, depth = 0) {
  if (depth > 3 || !value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = locateAction(item, depth + 1);
      if (found?.rawAction) return found;
    }
    return null;
  }
  const lk = lowerKeyed(value);

  for (const key of ACTION_KEY_ALIASES) {
    const v = lk[key];
    if (typeof v === 'string' && v.trim()) {
      const name = normalizeActionName(v);
      if (name || key === 'action') {
        return { obj: { ...value, action: v }, rawAction: v.trim().toLowerCase() };
      }
    }
  }

  // {"action": {"type": "click", "elementId": 3}} / {"next_action": {...}} / {"actions": [...]}
  for (const key of NESTED_CONTAINER_KEYS) {
    const inner = lk[key];
    if (inner && typeof inner === 'object') {
      const found = locateAction(inner, depth + 1);
      if (found?.rawAction) {
        const merged = { ...value, ...found.obj };
        if (merged.thought === undefined && typeof value.thought === 'string') merged.thought = value.thought;
        return { obj: merged, rawAction: found.rawAction };
      }
    }
  }

  // {"click": {"elementId": 3}} / {"navigate": "https://..."} / {"click": 3}
  for (const [k, v] of Object.entries(value)) {
    const name = k.trim().toLowerCase();
    if (!ACTION_TYPES.includes(name) || v === false || v === null || v === undefined) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return { obj: { ...value, ...v, action: name }, rawAction: name };
    }
    const extra = {};
    if (typeof v === 'number' || /^\s*\[?#?\d+\]?\s*$/.test(String(v))) extra.elementId = v;
    else if (name === 'navigate' || name === 'open_tab') extra.url = v;
    else if (name === 'done' || name === 'ask_user') extra.message = v;
    else if (name === 'press_key') extra.key = v;
    else if (name === 'scroll') extra.direction = v;
    else if (name === 'wait') extra.ms = v;
    else if (v !== true && v !== null && v !== undefined) extra.text = v;
    return { obj: { ...value, ...extra, action: name }, rawAction: name };
  }
  return { obj: value, rawAction: '' };
}

function outputSnippet(rawText) {
  const s = String(rawText ?? '').replace(/\s+/g, ' ').trim();
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

function toOptionalPositiveInt(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return undefined;
  }
  if (typeof value === 'object') {
    // e.g. {"element": {"id": 12}}
    return Array.isArray(value)
      ? toOptionalPositiveInt(value[0])
      : toOptionalPositiveInt(value.elementId ?? value.id ?? value.index);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined;
  }
  // "12", "#12", "[12]", "[12] 検索ボックス", "要素12", "id=12"
  const match = String(value).match(/\d+/);
  if (!match) return undefined;
  const num = Number(match[0]);
  return num > 0 ? num : undefined;
}

const ELEMENT_ID_KEYS = Object.freeze([
  'elementId',
  'element_id',
  'elementID',
  'ElementId',
  'element-id',
  'element',
  'elementIndex',
  'element_index',
  'targetId',
  'target_id',
  'target',
  'index',
  'ref',
  'id'
]);

const ELEMENTS_REQUIRING_ID = new Set(['click', 'double_click', 'right_click', 'hover', 'type', 'select']);

const DRAG_SOURCE_KEYS = Object.freeze(['elementId', 'element_id', 'elementID', 'source', 'sourceId', 'source_id', 'from', 'fromElementId', 'from_element_id', 'element']);
const DRAG_TARGET_KEYS = Object.freeze(['targetElementId', 'target_element_id', 'targetId', 'target_id', 'target', 'to', 'toElementId', 'to_element_id', 'destination', 'dropTarget', 'drop_target']);

function pickFromKeys(parsed, keys) {
  for (const key of keys) {
    if (parsed[key] === undefined || parsed[key] === null || parsed[key] === '') continue;
    const id = toOptionalPositiveInt(parsed[key]);
    if (id !== undefined) return id;
  }
  return undefined;
}

function toOptionalBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase();
  if (['true', 'ok', 'yes', 'accept', 'confirm', 'はい', 'ok を押す'].includes(v)) return true;
  if (['false', 'cancel', 'no', 'dismiss', 'reject', 'いいえ', 'キャンセル'].includes(v)) return false;
  return undefined;
}

function pickElementId(parsed) {
  for (const key of ELEMENT_ID_KEYS) {
    if (parsed[key] === undefined || parsed[key] === null || parsed[key] === '') continue;
    const id = toOptionalPositiveInt(parsed[key]);
    if (id !== undefined) return id;
  }
  return undefined;
}

/** Element IDs explicitly referenced in free text such as thought: "[12]", "#12", "要素12", "elementId 12". */
function findReferencedElementIds(text) {
  const ids = new Set();
  const source = String(text || '');
  const patterns = [
    /\[(\d+)\]/g,
    /#(\d+)/g,
    /要素\s*(?:番号|ID)?\s*[:：]?\s*(\d+)/gi,
    /element\s*_?(?:id)?\s*[:=]?\s*(\d+)/gi
  ];
  for (const re of patterns) {
    for (const m of source.matchAll(re)) {
      const n = Number(m[1]);
      if (n > 0) ids.add(n);
    }
  }
  return [...ids];
}

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);
const TEXT_ROLES = new Set(['textbox', 'searchbox', 'combobox']);

function isTextEditableElement(el) {
  if (!el || el.disabled) return false;
  if (el.tag === 'textarea' || el.editable) return true;
  if (el.tag === 'input') return TEXT_INPUT_TYPES.has(String(el.inputType || '').toLowerCase());
  return TEXT_ROLES.has(String(el.role || '').toLowerCase());
}

/**
 * Fill in a missing elementId only when the target is unambiguous:
 * one ID referenced in thought/message, a single matching control on the page,
 * or a single control whose label/placeholder is mentioned in thought.
 */
function inferElementId(actionType, parsedText, elements) {
  const list = Array.isArray(elements) ? elements.filter((el) => Number(el?.id) > 0) : [];
  const knownIds = new Set(list.map((el) => Number(el.id)));

  const referenced = findReferencedElementIds(parsedText).filter(
    (id) => knownIds.size === 0 || knownIds.has(id)
  );
  if (referenced.length === 1) return referenced[0];
  if (list.length === 0) return undefined;

  let candidates;
  if (actionType === 'type') {
    candidates = list.filter(isTextEditableElement);
  } else if (actionType === 'select') {
    candidates = list.filter((el) => el.tag === 'select' && !el.disabled);
  } else {
    return undefined;
  }
  if (referenced.length > 1) {
    const narrowed = candidates.filter((el) => referenced.includes(Number(el.id)));
    if (narrowed.length === 1) return Number(narrowed[0].id);
  }
  if (candidates.length === 1) return Number(candidates[0].id);

  const text = String(parsedText || '');
  const byLabel = candidates.filter((el) =>
    [el.label, el.placeholder, el.ariaLabel].some((s) => typeof s === 'string' && s.trim().length >= 2 && text.includes(s.trim()))
  );
  return byLabel.length === 1 ? Number(byLabel[0].id) : undefined;
}

/**
 * Parse and validate an action object returned by Gemini Nano / Qwen.
 * `context.elements` (the current snapshot's element list) lets a missing elementId be inferred
 * when the target is unambiguous.
 */
export function parseActionResponse(rawText, { elements = null } = {}) {
  if (typeof rawText !== 'string') {
    throw new Error('モデル出力が文字列ではありません。');
  }
  const candidates = collectCandidateObjects(rawText);
  if (candidates.length === 0) {
    throw new Error(`JSON オブジェクトが見つかりませんでした。（モデル出力: ${outputSnippet(rawText)}）`);
  }

  let located = null;
  for (const candidate of candidates) {
    const found = locateAction(candidate);
    if (found?.rawAction) {
      located = found;
      break;
    }
  }
  if (!located) {
    throw new Error(
      `モデルの応答にアクション種別 ("action") が指定されていません。（モデル出力: ${outputSnippet(rawText)}）`
    );
  }

  const parsed = located.obj;
  const rawAction = located.rawAction;
  const normalizedAction = normalizeActionName(rawAction) || (ACTION_ALIASES[rawAction] ?? rawAction);

  if (!ACTION_TYPES.includes(normalizedAction)) {
    throw new Error(`未対応のアクション種別です: "${rawAction}"`);
  }

  const thought =
    typeof parsed.thought === 'string' && parsed.thought.trim()
      ? parsed.thought.trim()
      : `${normalizedAction} を実行します。`;

  const action = {
    thought,
    action: normalizedAction
  };

  const observationRaw = parsed.observation ?? parsed.screen ?? parsed.screen_state ?? parsed.observe;
  if (typeof observationRaw === 'string' && observationRaw.trim()) {
    action.observation = observationRaw.trim().slice(0, 300);
  }

  let elementId =
    normalizedAction === 'drag' ? pickFromKeys(parsed, DRAG_SOURCE_KEYS) : pickElementId(parsed);
  if (normalizedAction === 'drag') {
    const targetElementId = pickFromKeys(parsed, DRAG_TARGET_KEYS);
    if (targetElementId !== undefined) action.targetElementId = targetElementId;
  }
  if (elementId === undefined && ELEMENTS_REQUIRING_ID.has(normalizedAction)) {
    elementId = inferElementId(
      normalizedAction,
      [parsed.thought, parsed.message, parsed.reason].filter((s) => typeof s === 'string').join('\n'),
      elements
    );
  }
  if (elementId !== undefined) {
    action.elementId = elementId;
  }

  const textValue = parsed.text ?? parsed.value ?? parsed.input ?? parsed.content ?? parsed.query ?? parsed.search;
  if (textValue !== undefined && textValue !== null && typeof textValue !== 'object') {
    action.text = String(textValue);
  }

  if (parsed.key !== undefined && parsed.key !== null && String(parsed.key).trim()) {
    action.key = String(parsed.key).trim();
  }

  if (parsed.direction !== undefined && parsed.direction !== null) {
    const dir = String(parsed.direction).trim().toLowerCase();
    action.direction = VALID_DIRECTIONS.has(dir) ? dir : 'down';
  }

  if (parsed.url !== undefined && parsed.url !== null && String(parsed.url).trim()) {
    action.url = String(parsed.url).trim();
  }

  if (parsed.ms !== undefined && parsed.ms !== null) {
    const msNum = Number(parsed.ms);
    if (Number.isFinite(msNum)) {
      action.ms = Math.min(5000, Math.max(200, Math.round(msNum)));
    }
  }

  if (normalizedAction === 'handle_dialog') {
    const explicit = toOptionalBoolean(parsed.accept ?? parsed.confirm ?? parsed.ok);
    action.accept =
      explicit !== undefined ? explicit : !['dismiss_dialog', 'cancel_dialog'].includes(rawAction);
  }

  if (typeof parsed.submit === 'boolean') {
    action.submit = parsed.submit;
  }

  if (typeof parsed.clear === 'boolean') {
    action.clear = parsed.clear;
  } else if (normalizedAction === 'type') {
    action.clear = true;
  }

  if (parsed.message !== undefined && parsed.message !== null && String(parsed.message).trim()) {
    action.message = String(parsed.message).trim();
  }

  if (parsed.filename !== undefined && parsed.filename !== null && String(parsed.filename).trim()) {
    action.filename = String(parsed.filename).trim();
  }

  const pageNum = toOptionalPositiveInt(parsed.page ?? parsed.pageNumber);
  if (pageNum !== undefined) {
    action.page = pageNum;
  }

  const tabIndex = toOptionalPositiveInt(parsed.tabIndex ?? parsed.tab_index ?? parsed.tabId);
  if (tabIndex !== undefined) {
    action.tabIndex = tabIndex;
  }

  // Action-specific required fields & sensible defaults
  switch (normalizedAction) {
    case 'click':
    case 'double_click':
    case 'right_click':
    case 'hover':
      if (!action.elementId) {
        throw new Error(`${normalizedAction} アクションには正の整数 elementId が必要です。`);
      }
      break;
    case 'drag':
      if (!action.elementId || !action.targetElementId) {
        throw new Error('drag アクションにはドラッグ元 elementId とドロップ先 targetElementId（どちらも正の整数）が必要です。');
      }
      break;
    case 'find_text':
      if (!action.text || !action.text.trim()) {
        throw new Error('find_text アクションには検索する text が必要です。');
      }
      break;
    case 'read_page':
      if (!action.page) {
        action.page = 1;
      }
      break;
    case 'type':
      if (!action.elementId) {
        throw new Error(
          'type アクションには正の整数 elementId が必要です（入力先を「操作可能な要素一覧」の [番号] で指定してください）。'
        );
      }
      if (action.text === undefined) {
        throw new Error('type アクションには text が必要です。');
      }
      break;
    case 'select':
      if (!action.elementId) {
        throw new Error('select アクションには正の整数 elementId が必要です。');
      }
      if (action.text === undefined || !action.text.trim()) {
        throw new Error('select アクションには選択肢の text が必要です。');
      }
      break;
    case 'press_key':
      if (!action.key) {
        action.key = 'Enter';
      }
      break;
    case 'scroll':
      if (!action.direction) {
        action.direction = 'down';
      }
      break;
    case 'navigate':
      if (!action.url) {
        throw new Error('navigate アクションには url が必要です。');
      }
      break;
    case 'wait':
      if (!action.ms) {
        action.ms = 1000;
      }
      break;
    case 'read_pdf':
      if (!action.page) {
        action.page = 1;
      }
      break;
    case 'open_tab':
      if (!action.url) {
        action.url = 'https://www.google.com';
      }
      break;
    case 'switch_tab':
      if (!action.tabIndex) {
        throw new Error('switch_tab アクションには正の整数 tabIndex が必要です。');
      }
      break;
    case 'done':
      if (!action.message) {
        action.message = action.thought;
      }
      break;
    case 'ask_user':
      if (!action.message) {
        action.message = 'ユーザーの確認または追加指示が必要です。';
      }
      break;
    default:
      break;
  }

  return action;
}
