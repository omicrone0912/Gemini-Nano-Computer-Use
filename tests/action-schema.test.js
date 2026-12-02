import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJsonObjectString, parseActionResponse } from '../shared/action-schema.js';

test('parseActionResponse parses valid click action JSON', () => {
  const raw = JSON.stringify({
    thought: '検索ボタンをクリックします',
    action: 'click',
    elementId: 4
  });

  const parsed = parseActionResponse(raw);
  assert.equal(parsed.action, 'click');
  assert.equal(parsed.elementId, 4);
  assert.equal(parsed.thought, '検索ボタンをクリックします');
  assert.equal(parseActionResponse('{"action":"click","elementId":"[4]"}').elementId, 4);
});

test('parseActionResponse extracts JSON wrapped in markdown fences and extra text', () => {
  const raw = `以下が次の操作です。
\`\`\`json
{
  "thought": "検索語を入力します",
  "action": "input",
  "element_id": "#12",
  "text": "Gemini Nano",
  "submit": true
}
\`\`\`
よろしくお願いします。`;

  const parsed = parseActionResponse(raw);
  assert.equal(parsed.action, 'type');
  assert.equal(parsed.elementId, 12);
  assert.equal(parsed.text, 'Gemini Nano');
  assert.equal(parsed.submit, true);
  assert.equal(parsed.clear, true);
});

test('parseActionResponse clamps wait duration and defaults scroll direction', () => {
  const waitAction = parseActionResponse('{"thought":"待機","action":"wait","ms":99999}');
  assert.equal(waitAction.ms, 5000);

  const scrollAction = parseActionResponse('{"thought":"下へ","action":"scroll"}');
  assert.equal(scrollAction.direction, 'down');
});

test('parseActionResponse rejects unsupported actions or missing elementId', () => {
  assert.throws(() => parseActionResponse('{"thought":"x","action":"hack"}'), /未対応のアクション/);
  assert.throws(() => parseActionResponse('{"thought":"x","action":"click"}'), /elementId/);
  assert.throws(() => extractJsonObjectString('no json here'), /JSON オブジェクトが見つかりません/);
});

test('parseActionResponse normalizes download_page_pdf and read_pdf actions', () => {
  const dl = parseActionResponse('{"thought":"PDF保存","action":"save_pdf","filename":"summary.pdf"}');
  assert.equal(dl.action, 'download_page_pdf');
  assert.equal(dl.filename, 'summary.pdf');

  const rdDefault = parseActionResponse('{"thought":"PDF読込","action":"read_pdf"}');
  assert.equal(rdDefault.action, 'read_pdf');
  assert.equal(rdDefault.page, 1);

  const rdPage = parseActionResponse('{"thought":"3ページ目","action":"inspect_pdf","page":"3"}');
  assert.equal(rdPage.action, 'read_pdf');
  assert.equal(rdPage.page, 3);
});

test('parseActionResponse normalizes open_tab, switch_tab, and close_tab actions', () => {
  const openTab = parseActionResponse('{"thought":"新タブ","action":"new_tab","url":"https://example.com"}');
  assert.equal(openTab.action, 'open_tab');
  assert.equal(openTab.url, 'https://example.com');

  const switchTab = parseActionResponse('{"thought":"タブ切替","action":"select_tab","tabIndex":"2"}');
  assert.equal(switchTab.action, 'switch_tab');
  assert.equal(switchTab.tabIndex, 2);

  assert.throws(() => parseActionResponse('{"thought":"切替","action":"switch_tab"}'), /tabIndex/);

  const closeTab = parseActionResponse('{"thought":"閉じる","action":"close_tab"}');
  assert.equal(closeTab.action, 'close_tab');
});

test('parseActionResponse accepts elementId written with alternate keys or decorated strings', () => {
  const cases = [
    { elementId: '[12] 検索ボックス' },
    { elementId: '要素12' },
    { element: 12 },
    { element: { id: 12 } },
    { target: '#12' },
    { element_index: '12' },
    { elementID: 12 }
  ];
  for (const extra of cases) {
    const action = parseActionResponse(JSON.stringify({ thought: '入力', action: 'type', text: 'hello', ...extra }));
    assert.equal(action.elementId, 12, JSON.stringify(extra));
  }
});

test('parseActionResponse infers a missing type elementId only when unambiguous', () => {
  const elements = [
    { id: 1, tag: 'a', label: 'ホーム' },
    { id: 2, tag: 'input', inputType: 'search', placeholder: 'サイト内検索' },
    { id: 3, tag: 'button', inputType: 'submit', label: '検索' }
  ];
  // Single text field on the page
  const single = parseActionResponse('{"thought":"検索する","action":"type","text":"東京"}', { elements });
  assert.equal(single.elementId, 2);

  // ID mentioned only in thought
  const fromThought = parseActionResponse('{"thought":"[7] の入力欄に入力","action":"type","text":"x"}');
  assert.equal(fromThought.elementId, 7);

  // Label match picks one of several fields
  const many = [
    { id: 4, tag: 'input', inputType: 'text', label: '氏名' },
    { id: 5, tag: 'input', inputType: 'email', label: 'メールアドレス' }
  ];
  const byLabel = parseActionResponse('{"thought":"メールアドレス欄に入力","action":"type","value":"a@b.jp"}', { elements: many });
  assert.equal(byLabel.elementId, 5);
  assert.equal(byLabel.text, 'a@b.jp');

  // Ambiguous: still an error (no guessing)
  assert.throws(
    () => parseActionResponse('{"thought":"入力する","action":"type","text":"x"}', { elements: many }),
    /type アクションには正の整数 elementId が必要です/
  );
});

test('parseActionResponse tolerates malformed JSON from small local models', () => {
  const cases = [
    ['unescaped inner quotes', '{"thought":"「"検索"」ボタンを押す","action":"click","elementId":3}', { action: 'click', elementId: 3 }],
    ['inner quote followed by comma', '{"thought":"欄 "氏名", "住所" がある","action":"type","elementId":4,"text":"山田"}', { action: 'type', elementId: 4, text: '山田' }],
    ['unquoted keys', '{thought: "x", action: "click", elementId: 5}', { action: 'click', elementId: 5 }],
    ['single quotes', "{'thought': 'x', 'action': 'navigate', 'url': 'https://example.com'}", { action: 'navigate', url: 'https://example.com' }],
    ['value-less key', '{"thought":"x","action":"type","elementId":2,"text":"a","submit"}', { action: 'type', text: 'a', submit: true }],
    ['trailing comma', '{"thought":"x","action":"scroll","direction":"down",}', { action: 'scroll', direction: 'down' }],
    ['missing commas', '{"thought":"x" "action":"click" "elementId":3}', { action: 'click', elementId: 3 }],
    ['full-width colon', '{"thought"："x","action"："click","elementId"：3}', { action: 'click', elementId: 3 }],
    ['truncated output', '{"action":"type","elementId":7,"text":"東京都","thought":"検索欄に入力して', { action: 'type', elementId: 7, text: '東京都' }],
    ['Python literals', "{'thought':'x','action':'type','elementId':3,'text':'a','submit':True}", { action: 'type', submit: true }]
  ];
  for (const [label, raw, expected] of cases) {
    const action = parseActionResponse(raw);
    for (const [k, v] of Object.entries(expected)) {
      assert.equal(action[k], v, `${label}: ${k}`);
    }
  }
});

test('parseActionResponse finds the action in alternate output shapes', () => {
  const cases = [
    ['nested action object', '{"thought":"x","action":{"type":"click","elementId":3}}', 'click', 3],
    ['action_type key', '{"thought":"x","action_type":"CLICK","element_id":"[8]"}', 'click', 8],
    ['type key holds action', '{"type":"click","elementId":2}', 'click', 2],
    ['action name as key', '{"thought":"x","click":{"elementId":6}}', 'click', 6],
    ['top-level array', '[{"thought":"x","action":"click","elementId":1}]', 'click', 1],
    ['thought and action split in two objects', '{"thought":"画面を確認"} {"action":"click","elementId":9}', 'click', 9],
    ['key: value lines', 'action: click\nelementId: 4', 'click', 4]
  ];
  for (const [label, raw, action, elementId] of cases) {
    const parsed = parseActionResponse(raw);
    assert.equal(parsed.action, action, label);
    assert.equal(parsed.elementId, elementId, label);
  }
  const nav = parseActionResponse('{"navigate":"https://example.com"}');
  assert.equal(nav.url, 'https://example.com');
});

test('parseActionResponse still rejects output without an action and quotes the model output', () => {
  assert.throws(() => parseActionResponse('{"thought":"考え中です'), /"action".*指定されていません.*モデル出力: \{"thought":"考え中です/);
  assert.throws(() => parseActionResponse('{"complete": false, "thought":"x"}'), /"action".*指定されていません/);
  assert.throws(() => parseActionResponse('{}'), /"action".*指定されていません/);
});

test('parseActionResponse supports the extended browser actions', () => {
  assert.deepEqual(
    pick(parseActionResponse('{"thought":"x","action":"dblclick","elementId":3}'), ['action', 'elementId']),
    { action: 'double_click', elementId: 3 }
  );
  assert.equal(parseActionResponse('{"thought":"x","action":"right-click","elementId":3}').action, 'right_click');
  assert.equal(parseActionResponse('{"thought":"x","action":"mouseover","elementId":3}').action, 'hover');
  assert.equal(parseActionResponse('{"thought":"x","action":"refresh"}').action, 'reload');

  const drag = parseActionResponse('{"thought":"x","action":"drag_and_drop","from":4,"to":"[9]"}');
  assert.deepEqual(pick(drag, ['action', 'elementId', 'targetElementId']), { action: 'drag', elementId: 4, targetElementId: 9 });
  const drag2 = parseActionResponse('{"thought":"x","action":"drag","elementId":4,"target":7}');
  assert.equal(drag2.targetElementId, 7);
  assert.throws(() => parseActionResponse('{"thought":"x","action":"drag","elementId":4}'), /targetElementId/);

  const read = parseActionResponse('{"thought":"x","action":"read_page"}');
  assert.equal(read.page, 1);
  const find = parseActionResponse('{"thought":"x","action":"find","query":"料金"}');
  assert.deepEqual(pick(find, ['action', 'text']), { action: 'find_text', text: '料金' });
  assert.throws(() => parseActionResponse('{"thought":"x","action":"find_text"}'), /text/);

  assert.equal(parseActionResponse('{"thought":"x","action":"handle_dialog","accept":false}').accept, false);
  assert.equal(parseActionResponse('{"thought":"x","action":"handle_dialog","accept":"OK"}').accept, true);
  assert.equal(parseActionResponse('{"thought":"x","action":"dismiss_dialog"}').accept, false);
  assert.equal(parseActionResponse('{"thought":"x","action":"accept_dialog"}').accept, true);

  const key = parseActionResponse('{"thought":"x","action":"press_key","key":"Control+A","elementId":5}');
  assert.deepEqual(pick(key, ['key', 'elementId']), { key: 'Control+A', elementId: 5 });
  assert.equal(parseActionResponse('{"thought":"x","action":"scroll","direction":"right","elementId":2}').direction, 'right');
  assert.throws(() => parseActionResponse('{"thought":"x","action":"hover"}'), /hover アクションには正の整数 elementId/);
});

function pick(obj, keys) {
  return Object.fromEntries(keys.map((k) => [k, obj[k]]));
}

test('action schema requires an observation before thought and the parser keeps it', async () => {
  const { ACTION_RESPONSE_SCHEMA } = await import('../shared/action-schema.js');
  assert.deepEqual(ACTION_RESPONSE_SCHEMA.required, ['observation', 'thought', 'action']);
  assert.equal(Object.keys(ACTION_RESPONSE_SCHEMA.properties)[0], 'observation');

  const action = parseActionResponse(
    '{"observation":"検索結果が10件表示されている","thought":"1件目を開く","action":"click","elementId":4}'
  );
  assert.equal(action.observation, '検索結果が10件表示されている');

  // Missing observation is still accepted (unconstrained local models)
  assert.equal(parseActionResponse('{"thought":"x","action":"click","elementId":4}').observation, undefined);
});
