import test from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_PROMPT, buildStepPrompt } from '../shared/prompt-builder.js';

test('buildStepPrompt includes formatted elements, masked password, and image hint', () => {
  const prompt = buildStepPrompt({
    goal: '検索する',
    stepIndex: 2,
    hasImage: true,
    loopWarning: '同じ操作を繰り返さないでください',
    snapshot: {
      restricted: false,
      url: 'https://example.com',
      title: 'Example Page',
      scroll: { x: 0, y: 120, maxY: 800 },
      elements: [
        { id: 1, tag: 'input', inputType: 'text', label: '検索', value: 'AI' },
        { id: 2, tag: 'input', inputType: 'password', label: 'PW', value: 'hunter2' },
        { id: 3, tag: 'button', label: '送信' }
      ],
      textExcerpt: 'テストページ本文'
    },
    history: [
      { step: 1, action: { action: 'type', elementId: 1, text: 'AI' }, result: { ok: true } }
    ]
  });

  assert.match(prompt, /# 進行状況\nステップ 2/);
  assert.doesNotMatch(prompt, /ステップ 2 \/ \d+/);
  assert.match(prompt, /赤枠の番号バッジ/);
  assert.match(prompt, /\[1\] input type=text "検索" value="AI"/);
  assert.match(prompt, /\[2\] input type=password "PW" value="\*\*\*"/);
  assert.match(prompt, /同じ操作を繰り返さないでください/);
  assert.match(prompt, /Step 1: type #1/);
});

test('buildStepPrompt guides navigation on restricted pages', () => {
  const prompt = buildStepPrompt({
    goal: 'ニュースを見る',
    snapshot: { restricted: true, url: 'chrome://newtab/', title: '新しいタブ', elements: [] }
  });

  assert.match(prompt, /Chrome の保護領域/);
  assert.match(prompt, /navigate/);
});

test('buildStepPrompt guides blank workspace tab with optional referenceTab URL', () => {
  const prompt = buildStepPrompt({
    goal: '今のページを要約する',
    snapshot: { restricted: true, url: 'about:blank', title: '', elements: [] },
    workspaceContext: {
      multiTabEnabled: true,
      backgroundMode: true,
      groupTitle: 'Nano AI',
      referenceTab: { title: '元のページ', url: 'https://ref.example/article' },
      tabs: [{ index: 1, title: 'about:blank', url: 'about:blank', isCurrent: true }]
    }
  });

  assert.match(prompt, /新規作成された作業用タブグループ内の空きタブ/);
  assert.match(prompt, /元のページ/);
  assert.match(prompt, /https:\/\/ref\.example\/article/);
});

test('buildStepPrompt includes loaded PDF context when present', () => {
  const prompt = buildStepPrompt({
    goal: 'PDFを要約する',
    snapshot: { restricted: false, url: 'https://example.com', title: 'Example', elements: [] },
    pdfContext: {
      filename: 'spec.pdf',
      pageCount: 5,
      currentPage: 2,
      currentPageText: '第2章: ローカルPDF解析の仕様'
    }
  });

  assert.match(prompt, /# 読み込み中の PDF/);
  assert.match(prompt, /spec\.pdf/);
  assert.match(prompt, /ページ: 2 \/ 5/);
  assert.match(prompt, /ローカルPDF解析の仕様/);
});

test('buildStepPrompt includes workspace tab group context when multiTabEnabled', () => {
  const prompt = buildStepPrompt({
    goal: '2つのタブを比較する',
    snapshot: { restricted: false, url: 'https://b.example', title: 'Site B', elements: [] },
    workspaceContext: {
      multiTabEnabled: true,
      backgroundMode: true,
      groupTitle: 'Nano AI',
      tabs: [
        { index: 1, title: 'Site A', url: 'https://a.example', isCurrent: false },
        { index: 2, title: 'Site B', url: 'https://b.example', isCurrent: true }
      ]
    }
  });

  assert.match(prompt, /# ワークスペースのタブ一覧/);
  assert.match(prompt, /Nano AI/);
  assert.match(prompt, /\[2\] \(操作中\) Site B/);
});

test('buildStepPrompt includes uploaded playbook context when present', () => {
  const prompt = buildStepPrompt({
    goal: '手順書を実行',
    snapshot: { restricted: false, url: 'https://example.com', title: 'Top', elements: [] },
    playbookContext: {
      title: 'テスト手順書',
      filename: 'test-sop.md',
      rawText: '## 実行ステップ\n1. [click] ログインを押す'
    },
    referenceImages: [{ index: 1, name: 'login.png', stepHint: '1. [click]' }]
  });

  assert.match(prompt, /# 適用中の手順書 \(テスト手順書\)/);
  assert.match(prompt, /厳格手順書モード/);
  assert.match(prompt, /ask_user/);
  assert.match(prompt, /\[添付画像 #1: login\.png\]/);
  assert.match(prompt, /1\. \[click\] ログインを押す/);
});

test('buildStepPrompt restates the user goal in the final instruction section', () => {
  const prompt = buildStepPrompt({
    goal: 'Yahoo で「東京 天気」を検索する',
    snapshot: { url: 'https://www.yahoo.co.jp', title: 'Yahoo', elements: [] },
    history: []
  });
  const lastSection = prompt.slice(prompt.lastIndexOf('# 指示'));
  assert.match(lastSection, /ユーザーの目標:「Yahoo で「東京 天気」を検索する」/);
  assert.match(lastSection, /目標に書かれていない操作はせず/);
  assert.match(SYSTEM_PROMPT, /ユーザーの目標（指示）に忠実に従って/);
});

test('buildStepPrompt shows open dialogs, read_page text and element states', () => {
  const prompt = buildStepPrompt({
    goal: '設定を保存する',
    snapshot: {
      url: 'https://example.com',
      title: 'x',
      elements: [{ id: 1, tag: 'button', label: 'メニュー', expanded: false, inFrame: true }],
      dialog: { type: 'confirm', message: '変更を保存しますか？' }
    },
    history: [
      {
        step: 1,
        action: { action: 'read_page', page: 1 },
        result: { ok: true, promptNote: '本文 1/3', pageText: { page: 1, total: 3, text: '本文テキスト' } }
      }
    ]
  });
  assert.match(prompt, /# 表示中のダイアログ\n種類: 確認 \(OK \/ キャンセル\)\nメッセージ: 変更を保存しますか？/);
  assert.match(prompt, /# read_page で読み取ったページ本文 \(1 \/ 3\)\n本文テキスト\n（続きは read_page で page: 2 を指定）/);
  assert.match(prompt, /\[1\] button "メニュー" collapsed \(iframe内\)/);
  for (const name of ['double_click', 'right_click', 'hover', 'drag', 'reload', 'read_page', 'find_text', 'handle_dialog']) {
    assert.match(SYSTEM_PROMPT, new RegExp(`- ${name}:`));
  }
});

test('buildStepPrompt asks the model to verify the previous action on the screenshot', () => {
  const base = {
    goal: '東京の天気を検索する',
    snapshot: {
      url: 'https://example.com',
      title: 'x',
      viewport: { width: 1280, height: 720 },
      elements: [{ id: 3, tag: 'input', inputType: 'search', label: '検索', focused: true }]
    },
    history: [
      {
        step: 1,
        action: { action: 'type', elementId: 3, text: '東京 天気', observation: 'トップページで検索欄が空' },
        result: { ok: true }
      }
    ]
  };
  const withImage = buildStepPrompt({ ...base, hasImage: true });
  assert.match(withImage, /（1280×720px）のスクリーンショット/);
  assert.match(withImage, /# 直前の操作の確認\nStep 1: type #3 text="東京 天気" -> 成功\n実行前の画面: トップページで検索欄が空\n→ この操作の結果が今の画面に本当に反映されているか[\s\S]*スクリーンショットで確かめ/);
  assert.match(withImage, /\[3\] input type=search "検索" focused/);

  const noImage = buildStepPrompt({ ...base, hasImage: false });
  assert.match(noImage, /今回はスクリーンショットがありません/);
  assert.match(noImage, /要素一覧とテキストで確かめ/);

  assert.match(SYSTEM_PROMPT, /【画面の確認手順（毎回必ず行う）】/);
  assert.match(SYSTEM_PROMPT, /最前面/);
});

test('buildStepPrompt does not ask to verify a failed parse step', () => {
  const prompt = buildStepPrompt({
    goal: 'x',
    snapshot: { url: 'https://example.com', title: 'x', elements: [] },
    history: [{ step: 1, action: { action: 'parse_error', thought: 'bad json' }, result: { ok: false, error: 'bad json' } }]
  });
  assert.doesNotMatch(prompt, /# 直前の操作の確認/);
});
