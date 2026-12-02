import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessActionRisk,
  detectActionLoop,
  validateNavigationUrl
} from '../shared/safety.js';

test('validateNavigationUrl permits http/https and normalizes bare domains', () => {
  const httpsRes = validateNavigationUrl('https://example.com/path');
  assert.equal(httpsRes.valid, true);
  assert.equal(httpsRes.url, 'https://example.com/path');

  const bareRes = validateNavigationUrl('ja.wikipedia.org');
  assert.equal(bareRes.valid, true);
  assert.equal(bareRes.url, 'https://ja.wikipedia.org/');
});

test('validateNavigationUrl blocks dangerous schemes', () => {
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings', 'data:text/html,hi']) {
    const res = validateNavigationUrl(bad);
    assert.equal(res.valid, false);
  }
});

test('assessActionRisk flags password inputs and purchase/delete buttons for confirmation', () => {
  const snapshot = {
    elements: [
      { id: 1, tag: 'input', inputType: 'password', label: 'パスワード' },
      { id: 2, tag: 'button', label: '注文を確定して購入する' },
      { id: 3, tag: 'a', label: '次の記事へ' }
    ]
  };

  assert.equal(assessActionRisk({ action: 'type', elementId: 1, text: 'secret' }, snapshot).level, 'confirm');
  assert.equal(assessActionRisk({ action: 'click', elementId: 2 }, snapshot).level, 'confirm');
  assert.equal(assessActionRisk({ action: 'click', elementId: 3 }, snapshot).level, 'safe');
  assert.equal(assessActionRisk({ action: 'navigate', url: 'javascript:void(0)' }, snapshot).level, 'blocked');
});

test('detectActionLoop detects 3 identical consecutive actions', () => {
  const history = [
    { step: 1, action: { action: 'click', elementId: 5 } },
    { step: 2, action: { action: 'click', elementId: 5 } }
  ];
  assert.equal(detectActionLoop(history, { action: 'click', elementId: 5 }, 3), true);
  assert.equal(detectActionLoop(history, { action: 'scroll', direction: 'down' }, 3), false);
});

test('assessActionRisk enforces allowMultiTab and validates open_tab URL', () => {
  const blocked = assessActionRisk(
    { action: 'open_tab', url: 'https://example.com' },
    { elements: [] },
    { allowMultiTab: false }
  );
  assert.equal(blocked.level, 'blocked');

  const allowed = assessActionRisk(
    { action: 'open_tab', url: 'example.com' },
    { elements: [] },
    { allowMultiTab: true }
  );
  assert.equal(allowed.level, 'safe');
  assert.equal(allowed.normalizedUrl, 'https://example.com/');

  const badScheme = assessActionRisk(
    { action: 'open_tab', url: 'javascript:alert(1)' },
    { elements: [] },
    { allowMultiTab: true }
  );
  assert.equal(badScheme.level, 'blocked');
});

test('assessActionRisk asks for confirmation before accepting sensitive or leave-page dialogs', async () => {
  const { assessActionRisk: assess } = await import('../shared/safety.js');
  const confirmSnap = { elements: [], dialog: { type: 'confirm', message: 'このデータを削除しますか？' } };
  assert.equal(assess({ action: 'handle_dialog', accept: true }, confirmSnap).level, 'confirm');
  assert.equal(assess({ action: 'handle_dialog', accept: false }, confirmSnap).level, 'safe');
  assert.equal(assess({ action: 'handle_dialog', accept: true }, { elements: [], dialog: { type: 'alert', message: '削除しました' } }).level, 'safe');
  assert.equal(assess({ action: 'handle_dialog', accept: true }, { elements: [], dialog: { type: 'beforeunload', message: '' } }).level, 'confirm');

  const snap = { elements: [{ id: 1, tag: 'button', label: '注文を確定する' }, { id: 2, tag: 'input', label: '注文メモ' }] };
  assert.equal(assess({ action: 'double_click', elementId: 1 }, snap).level, 'confirm');
  assert.equal(assess({ action: 'press_key', key: 'Enter', elementId: 2 }, snap).level, 'confirm');
  assert.equal(assess({ action: 'hover', elementId: 1 }, snap).level, 'safe');
});
