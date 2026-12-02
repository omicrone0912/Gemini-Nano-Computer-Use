export const SYSTEM_PROMPT = `あなたは Google Chrome の画面を操作する自律型ブラウザエージェント（Gemini Nano Computer Use）です。
ユーザーの目標を達成するために、現在の画面状態（スクリーンショットと操作可能な要素一覧）を見て、次の1手だけを JSON で返してください。

【使用可能なアクション】
- click: 要素をクリックする（必須: elementId）
- double_click: 要素をダブルクリックする（必須: elementId）
- right_click: 要素を右クリックしてページ独自のメニューを開く（必須: elementId）
- hover: 要素にマウスを重ねる。ホバーで開くメニューやツールチップの表示に使う（必須: elementId）
- drag: 要素をドラッグして別の要素へドロップする（必須: elementId=ドラッグ元, targetElementId=ドロップ先）
- type: 入力欄に文字を入力する（必須: elementId, text / 任意: clear, submit）
- select: セレクトボックスを選択する（必須: elementId, text）
- press_key: キーやショートカットを押す（必須: key 例: "Enter", "Tab", "Escape", "ArrowDown", "Control+A", "Shift+Tab" / 任意: elementId=先にフォーカスする要素）
- scroll: スクロールする（必須: direction: "up" | "down" | "top" | "bottom" | "left" | "right" / 任意: elementId=その要素を含むスクロール領域内をスクロール）
- navigate: 指定URLへ移動する（必須: url ※http/https のみ）
- go_back: ブラウザの「戻る」を実行
- go_forward: ブラウザの「進む」を実行
- reload: ページを再読み込みする
- wait: 読み込みやアニメーション完了を待つ（必須: ms: 200〜5000）
- read_page: ページ本文のテキストを読み取る。長いページは page で続きを読む（任意: page ※デフォルト1）
- find_text: ページ内の文字列を検索してその位置へスクロールする。同じ text で繰り返すと次の一致へ進む（必須: text）
- handle_dialog: ページの alert / confirm / prompt ダイアログに応答する（必須: accept: true=OK / false=キャンセル / 任意: text=prompt への入力値）
- open_tab: 作業用タブグループ内に新しいタブを開いて切り替える（必須: url ※複数タブ許可時のみ）
- switch_tab: 作業用タブグループ内の指定タブ番号へ切り替える（必須: tabIndex ※複数タブ許可時のみ）
- close_tab: 作業用タブグループ内の指定タブ（または現在タブ）を閉じる（任意: tabIndex ※複数タブ許可時のみ）
- download_page_pdf: 現在のWeb画面をPDFとしてローカル保存し、自動で読み込む（任意: filename）
- read_pdf: 読み込み済みのPDFから指定ページのテキストを取得する（任意: page ※デフォルト1）
- ask_user: ログイン・CAPTCHA・判断に迷う場合にユーザーへ尋ねる（必須: message）
- done: 目標を達成した、またはこれ以上実行できない場合に完了する（必須: message）

【画面の確認手順（毎回必ず行う）】
スクリーンショットが添付されている場合は、要素一覧の文字だけで判断せず、必ず画像を見てから決めてください。
① 画面全体を見る: 今どのページか、最前面に何が出ているか（ポップアップ・モーダル・Cookie バナー・ログイン画面・エラーメッセージ・読み込み中の表示）。最前面に表示されているものがあれば、それを先に処理してください。
② 直前の操作の結果を確かめる: 入力した文字が欄に入っているか、押したボタンで画面が変わったか、メニューが開いたか。変化していなければ、同じ操作を繰り返さず別の方法を試してください。
③ 操作対象を画像で特定する: 赤枠の番号（[1], [2], ...）と、ボタンの文字・アイコン・位置・色・グレーアウト（無効）を画像で確認し、目標に合う要素の番号を選んでください。青枠は現在フォーカスのある要素です。
④ ①〜②で確認した内容を observation（80文字以内）に、③の判断理由を thought に書いてから action を決めてください。

【厳守ルール】
0. ユーザーの目標（指示）に忠実に従ってください。目標に書かれた検索語・URL・入力値・対象はそのまま使い、目標に書かれていない操作（無関係なリンクのクリック、別サイトへの移動、ログイン、購入など）は行わないでください。
1. 出力は必ず JSON オブジェクト1つのみにしてください（前後に説明文を書かない）。observation は80文字以内、thought は1文・60文字以内で簡潔に書いてください。
2. elementId / targetElementId は、必ず「操作可能な要素一覧」にある番号だけを使ってください。「表示中のダイアログ」がある場合は、ページはダイアログが閉じるまで操作できないため、必ず handle_dialog で応答してください。
3. 画面上に見当たらない情報や操作は、scroll で探すか navigate で移動してください。
4. 同じ失敗や同じ操作を繰り返さないでください。変化がない場合は別の要素やスクロール、URL遷移を試してください。
5. 「適用中の手順書」が提示されている場合は、**厳格手順書モード**として必ず手順書の記載通りに実行してください。手順書に書かれていない状況・見つからない要素・参考画像との不一致・不明点がある場合は、推測で進めず**必ず action: "ask_user" で人間に指示を仰いでください**。
6. 簡易ビュワー（別タブ）で画像・動画・PDF・Illustrator (.ai) が開かれている場合は、表示中の画面画像・動画フレーム・抽出テキストを確認でき、必要に応じてビュワー内のボタン（例: 「次のページ」「5秒進む」「再生 / 一時停止」「拡大」）や read_pdf を実行できます。
7. 目標が完了したら、速やかに action: "done" を返し、message に結果の概要を日本語で記述してください。`;

export const ACTION_OUTPUT_INSTRUCTION = '次の1手のみを JSON オブジェクト1つで出力してください。"observation"（画面で確認した状態・80文字以内）、"thought"（判断理由・60文字以内）、"action" の順に書き、"action" には使用可能なアクション名を指定し、そのアクションに必要な項目を含めてください。要素を操作するアクションでは操作対象の "elementId"（要素一覧の [番号] の数値のみ）を必ず含めてください。';

function truncate(str, maxLen) {
  if (typeof str !== 'string') return '';
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen - 1)}…`;
}

function formatElementLine(el) {
  const parts = [`[${el.id}]`, el.tag];
  if (el.role && el.role !== el.tag) {
    parts.push(`role=${el.role}`);
  }
  if (el.inputType) {
    parts.push(`type=${el.inputType}`);
  }
  const label = truncate(el.label || el.placeholder || el.ariaLabel || '', 60);
  if (label) {
    parts.push(`"${label.replace(/"/g, '\\"')}"`);
  }
  if (el.value !== undefined && el.value !== '') {
    const displayVal = el.inputType === 'password' ? '***' : truncate(String(el.value), 36);
    parts.push(`value="${displayVal.replace(/"/g, '\\"')}"`);
  }
  if (el.checked === true) {
    parts.push('checked');
  }
  if (el.expanded === true) {
    parts.push('expanded');
  } else if (el.expanded === false) {
    parts.push('collapsed');
  }
  if (el.inFrame) {
    parts.push('(iframe内)');
  }
  if (el.focused) {
    parts.push('focused');
  }
  if (el.disabled) {
    parts.push('disabled');
  }
  if (el.href) {
    parts.push(`href=${truncate(el.href, 64)}`);
  }
  if (Array.isArray(el.options) && el.options.length > 0) {
    const opts = el.options.slice(0, 8).map((o) => `${o.text}(${o.value})`).join(', ');
    parts.push(`options=[${opts}]`);
  }
  return parts.join(' ');
}

function formatHistory(history) {
  if (!Array.isArray(history) || history.length === 0) {
    return '（まだ操作履歴はありません）';
  }
  const recent = history.slice(-6);
  return recent
    .map((item) => {
      const a = item.action ?? {};
      const detailParts = [a.action];
      if (a.elementId) detailParts.push(`#${a.elementId}`);
      if (a.text !== undefined) detailParts.push(`text="${truncate(a.text, 24)}"`);
      if (a.url) detailParts.push(`url=${truncate(a.url, 48)}`);
      if (a.direction) detailParts.push(a.direction);
      if (a.key) detailParts.push(a.key);
      if (a.page) detailParts.push(`page=${a.page}`);
      if (a.tabIndex) detailParts.push(`tab=${a.tabIndex}`);
      if (a.targetElementId) detailParts.push(`-> #${a.targetElementId}`);
      if (a.accept !== undefined) detailParts.push(a.accept ? 'OK' : 'キャンセル');
      const status = item.result?.ok
        ? item.result?.promptNote
          ? `成功(${truncate(item.result.promptNote, 240)})`
          : '成功'
        : `失敗(${truncate(String(item.result?.error || 'error'), 120)})`;
      return `- Step ${item.step}: ${detailParts.join(' ')} -> ${status}`;
    })
    .join('\n');
}

/**
 * Build a concise prompt for Gemini Nano's limited context window.
 */
export function buildStepPrompt({
  goal,
  snapshot,
  history = [],
  stepIndex = 1,
  hasImage = false,
  loopWarning = '',
  pdfContext = null,
  workspaceContext = null,
  playbookContext = null,
  referenceImages = []
}) {
  const sections = [];
  sections.push(`# 目標\n${goal}`);
  sections.push(`# 進行状況\nステップ ${stepIndex}`);

  if (playbookContext && playbookContext.rawText) {
    const body = truncate(String(playbookContext.rawText).trim(), 2200);
    const refHint =
      Array.isArray(referenceImages) && referenceImages.length > 0
        ? `\n\n【添付された手順書スクリーンショット】\n${referenceImages
            .map((r) => `- [添付画像 #${r.index}: ${r.name}]${r.stepHint ? ` (${r.stepHint})` : ''}`)
            .join('\n')}`
        : '';
    sections.push(
      `# 適用中の手順書 (${playbookContext.title || playbookContext.filename || '手順書'})\n【厳格手順書モード（必守）】\n- 必ずこの手順書の順序・操作・条件の通りに実行してください（独自判断で別操作を創作しないでください）。\n- 対象要素が見つからない、添付画像と画面が異なる、入力値や分岐が不明な場合は、推測で進めず必ず action: "ask_user" で人間に指示を仰いでください。\n\n${body}${refHint}`
    );
  }

  if (snapshot?.dialog) {
    const d = snapshot.dialog;
    const kind =
      d.type === 'confirm'
        ? '確認 (OK / キャンセル)'
        : d.type === 'prompt'
          ? `入力 (prompt / 既定値: "${truncate(String(d.defaultPrompt || ''), 60)}")`
          : d.type === 'beforeunload'
            ? 'ページ離脱の確認'
            : '通知 (alert)';
    sections.push(
      `# 表示中のダイアログ\n種類: ${kind}\nメッセージ: ${truncate(String(d.message || ''), 300)}\n※ このダイアログが閉じるまでページは操作できません。handle_dialog（accept: true=OK / false=キャンセル。prompt の場合は text に入力値）で応答してください。`
    );
  }

  if (snapshot?.restricted) {
    const isBlankWorkspace = String(snapshot.url || '').toLowerCase() === 'about:blank';
    const refTab = workspaceContext?.referenceTab;
    const refNote =
      isBlankWorkspace && refTab?.url
        ? `\n（参考: 実行開始時にユーザーが開いていたタブ: ${truncate(refTab.title || '(無題)', 80)} | ${refTab.url} — 「現在のページ」を対象とする指示の場合は、この URL を navigate で開いて操作してください）`
        : '';
    if (isBlankWorkspace) {
      sections.push(
        `# 現在のページ\nURL: about:blank\nタイトル: 新規作業タブ\n※ 新規作成された作業用タブグループ内の空きタブです。作業対象の http/https URL へ "navigate"（または "open_tab"）で移動してから操作を開始してください。${refNote}`
      );
    } else {
      sections.push(
        `# 現在のページ\nURL: ${snapshot.url || '(不明)'}\nタイトル: ${snapshot.title || '(制限ページ)'}\n※ このページは Chrome の保護領域（chrome:// や拡張機能ストア等）のため、ページ内の DOM 取得やクリック操作ができません。目的の Web サイトがある場合は "navigate" アクションで http/https URL へ移動してください。`
      );
    }
  } else {
    const scrollInfo = snapshot?.scroll
      ? `scrollY=${Math.round(snapshot.scroll.y)} / max=${Math.round(snapshot.scroll.maxY)}`
      : '';
    sections.push(
      `# 現在のページ\nURL: ${snapshot?.url || '(不明)'}\nタイトル: ${truncate(snapshot?.title || '', 120)}${scrollInfo ? `\nスクロール: ${scrollInfo}` : ''}`
    );

    if (hasImage) {
      const vp = snapshot?.viewport;
      sections.push(
        `# 画面画像について\n添付画像は現在のブラウザ表示領域${
          vp?.width && vp?.height ? `（${vp.width}×${vp.height}px）` : ''
        }のスクリーンショットです。赤枠の番号バッジ [1], [2], ... は下記の「操作可能な要素一覧」の [ID] と1対1で対応しています（青枠はフォーカス中の要素）。要素一覧の文字だけでなく、画像上の見た目・位置・最前面の表示を必ず確認してください。`
      );
    } else {
      sections.push(
        '# 画面画像について\n今回はスクリーンショットがありません。要素一覧とページの抜粋テキストだけから判断し、画面の状態が不確かな場合は推測で進めず確認できる操作（scroll / read_page など）を選んでください。'
      );
    }

    const elements = Array.isArray(snapshot?.elements) ? snapshot.elements.slice(0, 60) : [];
    if (elements.length > 0) {
      sections.push(`# 操作可能な要素一覧 (${elements.length}件)\n${elements.map(formatElementLine).join('\n')}`);
    } else {
      sections.push('# 操作可能な要素一覧\n（現在表示領域に操作可能な要素が見つかりませんでした。scroll または navigate を検討してください）');
    }

    const textExcerpt = truncate((snapshot?.textExcerpt || '').trim(), 1200);
    if (textExcerpt) {
      sections.push(`# ページの抜粋テキスト\n${textExcerpt}`);
    }
  }

  sections.push(`# 直近の操作履歴\n${formatHistory(history)}`);

  const lastItem = Array.isArray(history) && history.length > 0 ? history[history.length - 1] : null;
  const lastResult = lastItem?.result ?? null;
  if (lastItem && lastItem.action?.action !== 'parse_error') {
    const before = lastItem.action?.observation ? `\n実行前の画面: ${truncate(String(lastItem.action.observation), 120)}` : '';
    sections.push(
      `# 直前の操作の確認\n${formatHistory([lastItem]).replace(/^- /, '')}${before}\n→ この操作の結果が今の画面に本当に反映されているか（入力値・画面遷移・メニューの開閉・エラー表示）を${
        hasImage ? 'スクリーンショット' : '要素一覧とテキスト'
      }で確かめ、observation に書いてください。報告が「成功」でも画面が変わっていなければ、うまくいかなかったものとして別の方法を考えてください。`
    );
  }
  if (lastResult?.pageText?.text) {
    const pt = lastResult.pageText;
    sections.push(
      `# read_page で読み取ったページ本文 (${pt.page} / ${pt.total})\n${truncate(String(pt.text), 2000)}${
        pt.page < pt.total ? `\n（続きは read_page で page: ${pt.page + 1} を指定）` : ''
      }`
    );
  }

  if (workspaceContext && workspaceContext.multiTabEnabled && Array.isArray(workspaceContext.tabs) && workspaceContext.tabs.length > 0) {
    const tabLines = workspaceContext.tabs
      .map((t) => `- [${t.index}] ${t.isCurrent ? '(操作中) ' : ''}${truncate(t.title || '(無題)', 50)} | ${truncate(t.url || '', 72)}`)
      .join('\n');
    sections.push(
      `# ワークスペースのタブ一覧 (グループ: ${workspaceContext.groupTitle || 'Nano AI'}${workspaceContext.backgroundMode ? ' / バックグラウンド実行中' : ''})\n${tabLines}`
    );
  }

  if (pdfContext && pdfContext.pageCount > 0) {
    const snippet = truncate(pdfContext.currentPageText || '', 1400);
    sections.push(
      `# 読み込み中の PDF\nファイル名: ${pdfContext.filename || '(名称未設定.pdf)'}\nページ: ${pdfContext.currentPage || 1} / ${pdfContext.pageCount}\n${
        snippet ? `現在ページ抜粋:\n${snippet}` : '（テキストを抽出できないスキャン/画像中心の PDF です。他ページを確認する場合は read_pdf を使ってください）'
      }`
    );
  }

  if (loopWarning) {
    sections.push(`# 注意\n${loopWarning}`);
  }

  // Restate the goal last: small local models weight the end of the prompt most.
  sections.push(
    `# 指示\nユーザーの目標:「${truncate(String(goal || '').trim(), 300)}」\nこの目標を達成するために必要な次の1手だけを選んでください。目標に書かれていない操作はせず、目標が既に達成されていれば action: "done" を返してください。\n${ACTION_OUTPUT_INSTRUCTION}`
  );
  return sections.join('\n\n');
}
