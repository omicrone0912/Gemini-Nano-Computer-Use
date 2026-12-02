import { ACTION_TYPES } from './constants.js';

/**
 * Flat JSON Schema for Chrome Prompt API `responseConstraint`.
 * Avoids `oneOf`/`anyOf` for reliable constrained decoding in Gemini Nano.
 */
export const ACTION_RESPONSE_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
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
      description: 'click / type / select で操作対象にする要素番号ID'
    },
    text: {
      type: 'string',
      description: 'type で入力する文字列、または select で選択する選択肢の値/表示ラベル'
    },
    key: {
      type: 'string',
      description: 'press_key で押すキー名（例: Enter, Tab, Escape, ArrowDown）'
    },
    direction: {
      type: 'string',
      enum: ['up', 'down', 'top', 'bottom'],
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
      description: 'read_pdf で読み込むページ番号（1始まり）'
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
  required: ['thought', 'action']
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
  new_tab: 'open_tab',
  create_tab: 'open_tab',
  select_tab: 'switch_tab',
  focus_tab: 'switch_tab'
});

const VALID_DIRECTIONS = new Set(['up', 'down', 'top', 'bottom']);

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

const ELEMENTS_REQUIRING_ID = new Set(['click', 'type', 'select']);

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
  const jsonText = extractJsonObjectString(rawText);
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    throw new Error(`JSON のパースに失敗しました: ${error.message}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('アクション出力は JSON オブジェクトである必要があります。');
  }

  const rawAction = String(parsed.action ?? '').trim().toLowerCase();
  if (!rawAction) {
    throw new Error('モデルの応答にアクション種別 ("action") が指定されていません。');
  }
  const normalizedAction = ACTION_ALIASES[rawAction] ?? rawAction;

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

  let elementId = pickElementId(parsed);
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

  const textValue = parsed.text ?? parsed.value ?? parsed.input ?? parsed.content;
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
      if (!action.elementId) {
        throw new Error('click アクションには正の整数 elementId が必要です。');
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
