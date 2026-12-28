// The page language: Japanese when the browser's first language is Japanese, English otherwise.
// Static text in index.html is English in the file and replaced once from HTML_JA when Japanese.

const LANG = (function () {
  const raw = typeof navigator !== 'undefined' && navigator.language ? String(navigator.language) : 'en';
  return raw.toLowerCase().split(/[-_]/)[0] === 'ja' ? 'ja' : 'en';
})();

function L(en, ja) {
  return LANG === 'ja' ? ja : en;
}

const HTML_JA = {
  'Agent builder': 'エージェントビルダー',
  'Flow name': '流れの名前',
  'Saved flows': '保存した流れ',
  'Create a new flow from one of three starting points': '三つの始め方から新しい流れを作る',
  'New': '新規',
  'Saved': '保存しました',
  'Undo': '元に戻す',
  'Undo (Ctrl+Z)': '元に戻す（Ctrl+Z）',
  'Redo': 'やり直す',
  'Redo (Ctrl+Shift+Z)': 'やり直す（Ctrl+Shift+Z）',
  'Import JSON': 'JSONを読み込む',
  'Export JSON': 'JSONを書き出す',
  'Export as JSON': 'JSONで書き出す',
  'Try this flow here': 'この流れをその場で試す',
  'Try it': '試す',
  'Nodes': '部品',
  'Click to add. Drag to place it anywhere.': 'クリックで追加。ドラッグで好きな場所に置けます。',
  'Say': '話す',
  'Speak a fixed text': '決まった文を読み上げる',
  'Listen': '聞く',
  'Wait for the other side to speak and keep the words': '相手の言葉を待って受け取る',
  'Let AI handle it': 'AIに任せる',
  'Talk with AI and let it choose an exit': 'AIと会話し、出口を選ばせる',
  'Branch': '分ける',
  'Choose where to go from a value': '値によって行き先を分ける',
  'Call an API': '外部に問い合わせる',
  'Call an API and keep the result': 'APIを呼んで結果を受け取る',
  'End': '終わる',
  'Speak, then end the conversation': '話してから会話を終える',
  'Flow diagram': 'フローの図',
  'Add nodes from the palette on the left to build the conversation flow.': '左の部品からノードを追加して、会話の流れを作りましょう。',
  'On a phone you can only view the flow. Edit it on a wider screen.': 'スマートフォンでは閲覧のみです。編集は広い画面で行ってください。',
  'View': '表示',
  'Zoom out': '縮小',
  'Zoom in': '拡大',
  'Show all (Ctrl+0)': '全体を表示（Ctrl+0）',
  'Show all': '全体を表示',
  'Problems list': '問題の一覧',
  '0 problems': '問題 0件',
  'Trial run': '試し運転',
  'Close the trial run': '試し運転を閉じる',
  'Close': '閉じる',
  'Make real API calls': '実際にAPIを呼ぶ',
  'When off, the page shows the request and you answer whether it succeeded or failed.': 'オフのときは、問い合わせの内容を見せて、成功・失敗をあなたが答えます。',
  'Start with these values': 'この内容で始める',
  'Conversation': '会話',
  'Variable values': '変数の値',
  'Type what you say': '言うことを文字で入力',
  'Your words': 'あなたの言葉',
  'Send': '送る',
  'Wait without saying anything': '何も言わずに待つ',
  'Silence': '無言',
  'Speak with microphone': 'マイクで話す',
  'Try again': 'もう一度試す',
  'End the conversation': '会話を終える',
  'Settings': '設定',
  'Create a node to connect to': 'つなぎ先のノードを作る',
  'Variable suggestions': '変数の候補',
  'New flow': '新しい流れ',
  'Pick one to start from that flow. You can change it freely later.': 'どれかを選ぶと、その流れから始められます。あとから自由に変えられます。',
  'Cancel': 'やめる',
  'Paste an exported flow JSON or pick a file. The flow you have open stays as it is, and the imported content becomes a new flow.': '書き出した流れのJSONを貼り付けるか、ファイルを選んでください。今開いている流れはそのまま残り、読み込んだ内容は新しい流れになります。',
  'Choose a JSON file': 'JSONファイルを選ぶ',
  'Paste JSON here': 'ここにJSONを貼り付け',
  'JSON to import': '読み込むJSON',
  'Import': '読み込む',
  'The current flow as JSON. Download it or copy it.': '今の流れをそのままJSONにしました。ダウンロードするか、コピーして使えます。',
  'Exported JSON': '書き出したJSON',
  'Copy': 'コピー',
  'Download': 'ダウンロード',
};

function htmlText(text) {
  const key = text.trim();
  if (!key || !Object.prototype.hasOwnProperty.call(HTML_JA, key)) return text;
  return text.replace(key, HTML_JA[key]);
}

function translateStaticText() {
  if (LANG !== 'ja') return;
  if (document.title) document.title = htmlText(document.title);
  const skip = { SCRIPT: true, STYLE: true, TEXTAREA: true };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
  let node;
  while ((node = walker.nextNode())) {
    let parent = node.parentNode;
    let skipped = false;
    while (parent && parent !== document.body) {
      if (parent.nodeType === 1 && skip[parent.tagName]) { skipped = true; break; }
      parent = parent.parentNode;
    }
    if (!skipped && node.nodeValue) node.nodeValue = htmlText(node.nodeValue);
  }
  for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
    for (const attr of ['title', 'aria-label', 'placeholder']) {
      if (el.hasAttribute(attr)) el.setAttribute(attr, htmlText(el.getAttribute(attr)));
    }
  }
}

if (typeof document !== 'undefined' && document.documentElement) {
  document.documentElement.lang = LANG;
  if (LANG === 'ja') translateStaticText();
}
