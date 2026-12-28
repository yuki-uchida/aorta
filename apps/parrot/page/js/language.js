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
  'Parrot': 'オウム',
  'Stopped': '停止しています',
  'Audio levels': '音声レベル',
  'Your voice': 'あなたの声',
  'Parrot voice': 'オウムの声',
  'Controls': '操作',
  'Talk': '話す',
  'Connection': '接続方法',
  'Interruption time': '割り込み時間',
  'Measured on this page': 'この画面で測った値',
  '-55 dB': '-55 dB',
  'WebRTC': 'WebRTC',
  'WebSocket': 'WebSocket',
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
