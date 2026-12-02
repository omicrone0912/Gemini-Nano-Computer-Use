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
