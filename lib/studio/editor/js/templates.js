// Three starting flows offered by 新規, built into the page. No network or Blood needed.

function tSay(id, title, x, y, text, barge) {
  return { id: id, type: 'say', title: title, x: x, y: y, text: text, barge_in: barge !== false };
}
function tListen(id, title, x, y, variable, silence_ms) {
  return { id: id, type: 'listen', title: title, x: x, y: y, variable: variable, silence_ms: silence_ms || 8000 };
}
function tBranch(id, title, x, y, cases) {
  return { id: id, type: 'branch', title: title, x: x, y: y, cases: cases };
}
function tCase(port, label, variable, test, values) {
  return { port: port, label: label, variable: variable, test: test, values: values || [] };
}
function tModel(id, title, x, y, instructions, exits) {
  return { id: id, type: 'model', title: title, x: x, y: y, instructions: instructions, silence_ms: 10000, max_turns: 20, exits: exits };
}
function tExit(port, label, description, variables) {
  return { port: port, label: label, description: description, variables: variables || [] };
}
function tCall(id, title, x, y, url, body, save) {
  return {
    id: id, type: 'call', title: title, x: x, y: y, method: 'POST', url: url,
    headers: [{ name: 'Content-Type', value: 'application/json' }], body: body, timeout_ms: 10000, save: save || [],
  };
}
function tEnd(id, title, x, y, text) {
  return { id: id, type: 'end', title: title, x: x, y: y, text: text };
}
function tE(from, port, to) {
  return { from: from, port: port, to: to };
}
function tFlow(name, inputs, start, nodes, edges) {
  return normalizeFlow({ version: 1, name: name, inputs: inputs, start: start, nodes: nodes, edges: edges });
}

function templateClinic() {
  const nodes = [
    tSay('hello', 'あいさつ', 40, 470, 'お電話ありがとうございます。さくら診療所の予約受付です。'),
    tListen('ask', 'ご用件', 350, 460, 'wish', 8000),
    tBranch('sort', 'ご用件の振り分け', 660, 430, [
      tCase('c1', '予約', 'wish', 'contains', ['予約', '取りたい', '受診したい']),
      tCase('c2', '変更', 'wish', 'contains', ['変更', '変えたい', '日時を変え']),
      tCase('c3', 'キャンセル', 'wish', 'contains', ['キャンセル', 'やめたい', '取り消したい']),
    ]),
    tEnd('end_sorry', 'お話をうかがえなかった', 970, 1190, '恐れ入ります。ご用件をうかがえませんでした。またおかけ直しください。'),

    tSay('book_ask', '希望日時を聞く', 970, 30, 'ご希望の日時を「12月30日の午前10時」のようにお願いします。本日は{{today}}です。'),
    tListen('book_when', '希望日時', 1280, 20, 'when', 8000),
    tCall('book_call', '予約を登録', 1590, 20, 'http://localhost:9000/book', '{"when":"{{when}}"}', [{ variable: 'number', path: 'booking.id' }]),
    tSay('book_ok', '予約完了', 1900, 0, 'ご予約ありがとうございます。予約番号は{{number}}です。当日は保険証と診察券をお持ちください。'),
    tSay('book_sorry', '登録できなかった', 1900, 220, '申し訳ありません。ただいま予約を承れませんでした。お手数ですが、もう一度おかけ直しください。'),
    tEnd('book_end', '終わり', 2210, 20, 'それでは、お電話ありがとうございました。'),

    tSay('move_ask', '変更する予約', 970, 480, 'ご予約の変更ですね。今のご予約の日時と、新しいご希望の日時を教えてください。'),
    tListen('move_cur', '変更の内容', 1280, 470, 'change', 8000),
    tCall('move_call', '変更を依頼', 1590, 470, 'http://localhost:9000/move', '{"current":"{{change}}"}', [{ variable: 'number', path: 'booking.id' }]),
    tSay('move_ok', '変更完了', 1900, 450, 'ご予約を変更しました。新しい予約番号は{{number}}です。'),
    tSay('move_sorry', '変更できなかった', 1900, 670, '申し訳ありません。ただいま変更を承れませんでした。お手数ですが、もう一度おかけ直しください。'),
    tEnd('move_end', '終わり', 2210, 470, 'それでは、お電話ありがとうございました。'),

    tSay('cancel_ask', 'キャンセルする予約', 970, 930, 'ご予約のキャンセルですね。今のご予約の日時を教えてください。'),
    tListen('cancel_cur', '今の予約', 1280, 920, 'current_cancel', 8000),
    tCall('cancel_call', 'キャンセルを依頼', 1590, 920, 'http://localhost:9000/cancel', '{"current":"{{current_cancel}}"}', [{ variable: 'result', path: 'message' }]),
    tSay('cancel_ok', 'キャンセル完了', 1900, 900, 'ご予約をキャンセルしました。またのご利用をお待ちしております。'),
    tSay('cancel_sorry', 'キャンセルできなかった', 1900, 1120, '申し訳ありません。ただいまキャンセルを承れませんでした。お手数ですが、受付にお電話ください。'),
    tEnd('cancel_end', '終わり', 2210, 920, 'それでは、お電話ありがとうございました。'),
  ];
  const edges = [
    tE('hello', 'next', 'ask'), tE('ask', 'next', 'sort'),
    tE('ask', 'silence', 'end_sorry'), tE('sort', 'else', 'end_sorry'),
    tE('sort', 'c1', 'book_ask'), tE('book_ask', 'next', 'book_when'), tE('book_when', 'next', 'book_call'),
    tE('book_when', 'silence', 'book_sorry'), tE('book_call', 'ok', 'book_ok'), tE('book_call', 'failed', 'book_sorry'),
    tE('book_ok', 'next', 'book_end'), tE('book_sorry', 'next', 'book_end'),
    tE('sort', 'c2', 'move_ask'), tE('move_ask', 'next', 'move_cur'), tE('move_cur', 'next', 'move_call'),
    tE('move_cur', 'silence', 'move_sorry'), tE('move_call', 'ok', 'move_ok'), tE('move_call', 'failed', 'move_sorry'),
    tE('move_ok', 'next', 'move_end'), tE('move_sorry', 'next', 'move_end'),
    tE('sort', 'c3', 'cancel_ask'), tE('cancel_ask', 'next', 'cancel_cur'), tE('cancel_cur', 'next', 'cancel_call'),
    tE('cancel_cur', 'silence', 'cancel_sorry'), tE('cancel_call', 'ok', 'cancel_ok'), tE('cancel_call', 'failed', 'cancel_sorry'),
    tE('cancel_ok', 'next', 'cancel_end'), tE('cancel_sorry', 'next', 'cancel_end'),
  ];
  return tFlow('診療所の予約電話', [{ name: 'today', example: '12月28日' }], 'hello', nodes, edges);
}

function templateShop() {
  const instructions = [
    'あなたは「こもれび書店」の店員です。お客さまの質問に、短く丁寧な日本語で答えてください。',
    '営業時間: 平日は10時から20時まで。土日祝は9時から19時まで。',
    '定休日: 毎週水曜日（祝日の場合は営業）。',
    '場所: 中央駅の北口から徒歩3分。駐車場: 店の裏に8台分。',
    '答えられない質問は「確認して、折り返しご連絡いたします」と伝えてください。',
    '今日は{{today}}です。',
  ].join('\n');
  const nodes = [
    tSay('hello', 'あいさつ', 40, 210, 'お電話ありがとうございます。こもれび書店です。'),
    tModel('guide', 'ご案内', 350, 140, instructions, [
      tExit('e1', '答えられた', '質問に答え、お客さまがもう尋ねない', []),
      tExit('e2', '担当者に代わる', '答えられない質問で、店員から直接説明したほうがよい', []),
    ]),
    tEnd('end_ok', 'お礼', 660, 40, 'お問い合わせありがとうございました。また何かありましたら、お気軽にお電話ください。'),
    tEnd('end_silence', '聞こえなかった', 660, 170, '恐れ入ります。お声がよく聞こえませんでした。またおかけ直しください。'),
    tSay('transfer', '担当者に代わる', 660, 300, '申し訳ありません。担当者に代わりますので、そのまま少々お待ちください。'),
    tEnd('end_transfer', '終わり', 970, 313, ''),
    tEnd('end_fail', 'ご案内できなかった', 660, 440, '申し訳ありません。ただいまご案内できませんでした。お手数ですが、もう一度おかけ直しください。'),
  ];
  const edges = [
    tE('hello', 'next', 'guide'),
    tE('guide', 'e1', 'end_ok'), tE('guide', 'e2', 'transfer'), tE('guide', 'silence', 'end_silence'),
    tE('guide', 'failed', 'end_fail'), tE('transfer', 'next', 'end_transfer'),
  ];
  return tFlow('お店の営業時間の案内', [{ name: 'today', example: '12月28日' }], 'hello', nodes, edges);
}

function templateReminder() {
  const againText = '恐れ入ります。{{date}}の{{time}}からのご予約、ご来院いただけますか？「はい」か「いいえ」でお願いします。';
  const nodes = [
    tSay('hello', 'あいさつ', 40, 330, 'こんにちは。みどり歯科の予約センターです。{{name}}さんのお電話でよろしいでしょうか。'),
    tSay('question', 'ご予約の確認', 350, 330, '{{date}}の{{time}}から、ご予約を承っております。ご来院いただけますか？「はい」か「いいえ」でお願いします。'),
    tListen('answer', 'お返事', 660, 351, 'answer', 8000),
    tBranch('check', 'お返事の確認', 970, 330, [
      tCase('c1', 'いいえ', 'answer', 'contains', ['いいえ', 'いや', '違います', 'やめ', '行けません', '無理', '結構です']),
      tCase('c2', 'はい', 'answer', 'contains', ['はい', 'ええ', 'お願いします', '大丈夫', '行きます', '参ります']),
      tCase('c3', '3回目', '', 'visits', ['3']),
    ]),
    tSay('thanks', 'お礼', 1280, 40, 'ありがとうございます。当日は保険証と診察券をお持ちください。お気をつけてお越しくださいませ。'),
    tSay('cancel', 'キャンセル', 1280, 160, 'かしこまりました。ご予約をキャンセルいたします。またのご連絡をお待ちしております。'),
    tSay('again', 'もう一度確認', 1280, 280, againText),
    tSay('giveup', '聞き取れなかった', 1280, 430, 'お返事をうかがえませんでした。担当者より改めてご連絡いたします。'),
    tEnd('end', '終わり', 1600, 225, 'お電話ありがとうございました。'),
  ];
  const edges = [
    tE('hello', 'next', 'question'), tE('question', 'next', 'answer'), tE('answer', 'next', 'check'),
    tE('check', 'c1', 'cancel'), tE('check', 'c2', 'thanks'), tE('check', 'c3', 'giveup'),
    tE('check', 'else', 'again'), tE('again', 'next', 'answer'),
    tE('answer', 'silence', 'giveup'),
    tE('thanks', 'next', 'end'), tE('cancel', 'next', 'end'), tE('giveup', 'next', 'end'),
  ];
  const inputs = [
    { name: 'name', example: '山田' }, { name: 'date', example: '12月30日' }, { name: 'time', example: '午前10時' },
  ];
  return tFlow('予約日の確認の電話', inputs, 'hello', nodes, edges);
}

const TEMPLATES = [
  { key: 'clinic', name: '診療所の予約電話', desc: '予約・変更・キャンセルを振り分け、APIの結果を伝えます。', build: templateClinic },
  { key: 'shop', name: 'お店の営業時間の案内', desc: 'AIに会話を任せ、答えられないときは担当者に代わります。', build: templateShop },
  { key: 'reminder', name: '予約日の確認の電話', desc: 'はい・いいえを確かめ、聞き取れないときは聞き直します。', build: templateReminder },
];
