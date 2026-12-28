// Three starting flows offered by New, built into the page. No network or Blood needed.
// Each flow exists in English and Japanese; the page picks one by its language.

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

// `contains` finds whole words only. "moved", "changed" and "cancelled" are left out on purpose: people
// say them when they tell why they want to book.
function templateClinic() {
  const nodes = [
    tSay('hello', L('Greeting', 'あいさつ'), 40, 470, L('Thank you for calling. This is the booking desk at Sakura Clinic.', 'お電話ありがとうございます。さくら診療所の予約受付です。')),
    tListen('ask', L('Reason for the call', 'ご用件'), 350, 460, 'wish', 8000),
    tBranch('sort', L('Sort by reason', 'ご用件の振り分け'), 660, 430, [
      tCase('c1', L('Cancel', 'キャンセル'), 'wish', 'contains', L(['cancel', 'cancelling', 'canceling', 'cancellation', 'call it off', 'withdraw'], ['キャンセル', 'やめたい', '取り消したい'])),
      tCase('c2', L('Change', '変更'), 'wish', 'contains', L(['change', 'changes', 'changing', 'move', 'reschedule', 'rescheduled', 'rescheduling'], ['変更', '変えたい', '日時を変え'])),
      tCase('c3', L('Booking', '予約'), 'wish', 'contains', L(['book', 'booking', 'bookings', 'appointment', 'appointments', 'reservation', 'reservations', 'see a doctor'], ['予約', '取りたい', '受診したい'])),
    ]),
    tEnd('end_sorry', L("Couldn't understand", 'お話をうかがえなかった'), 970, 1190, L("I'm sorry. I couldn't understand what you need. Please call again.", '恐れ入ります。ご用件をうかがえませんでした。またおかけ直しください。')),

    tSay('book_ask', L('Ask for a date and time', '希望日時を聞く'), 970, 930, L('What date and time would you like, for example December 30 at 10 a.m.? Today is {{today}}.', 'ご希望の日時を「12月30日の午前10時」のようにお願いします。本日は{{today}}です。')),
    tListen('book_when', L('Wanted date and time', '希望日時'), 1280, 920, 'when', 8000),
    tCall('book_call', L('Book the appointment', '予約を登録'), 1590, 920, 'http://localhost:9000/book', '{"when":"{{when}}"}', [{ variable: 'number', path: 'booking.id' }]),
    tSay('book_ok', L('Booking done', '予約完了'), 1900, 900, L('Thank you for your booking. Your booking number is {{number}}. Please bring your insurance card and patient card on the day.', 'ご予約ありがとうございます。予約番号は{{number}}です。当日は保険証と診察券をお持ちください。')),
    tSay('book_sorry', L("Couldn't book", '登録できなかった'), 1900, 1120, L("I'm sorry. I can't take the booking right now. Please call again.", '申し訳ありません。ただいま予約を承れませんでした。お手数ですが、もう一度おかけ直しください。')),
    tEnd('book_end', L('End', '終わり'), 2210, 920, L('Thank you for calling.', 'それでは、お電話ありがとうございました。')),

    tSay('move_ask', L('Appointment to change', '変更する予約'), 970, 480, L('You want to change an appointment. Please tell me the current date and the new date you would like.', 'ご予約の変更ですね。今のご予約の日時と、新しいご希望の日時を教えてください。')),
    tListen('move_cur', L('Change details', '変更の内容'), 1280, 470, 'change', 8000),
    tCall('move_call', L('Request the change', '変更を依頼'), 1590, 470, 'http://localhost:9000/move', '{"current":"{{change}}"}', [{ variable: 'number', path: 'booking.id' }]),
    tSay('move_ok', L('Change done', '変更完了'), 1900, 450, L('Your appointment has been changed. Your new booking number is {{number}}.', 'ご予約を変更しました。新しい予約番号は{{number}}です。')),
    tSay('move_sorry', L("Couldn't change", '変更できなかった'), 1900, 670, L("I'm sorry. I can't take the change right now. Please call again.", '申し訳ありません。ただいま変更を承れませんでした。お手数ですが、もう一度おかけ直しください。')),
    tEnd('move_end', L('End', '終わり'), 2210, 470, L('Thank you for calling.', 'それでは、お電話ありがとうございました。')),

    tSay('cancel_ask', L('Appointment to cancel', 'キャンセルする予約'), 970, 30, L('You want to cancel an appointment. Please tell me the current date of the appointment.', 'ご予約のキャンセルですね。今のご予約の日時を教えてください。')),
    tListen('cancel_cur', L('Current appointment', '今の予約'), 1280, 20, 'current_cancel', 8000),
    tCall('cancel_call', L('Request the cancellation', 'キャンセルを依頼'), 1590, 20, 'http://localhost:9000/cancel', '{"current":"{{current_cancel}}"}', [{ variable: 'result', path: 'message' }]),
    tSay('cancel_ok', L('Cancellation done', 'キャンセル完了'), 1900, 0, L('Your appointment has been cancelled. We look forward to seeing you again.', 'ご予約をキャンセルしました。またのご利用をお待ちしております。')),
    tSay('cancel_sorry', L("Couldn't cancel", 'キャンセルできなかった'), 1900, 220, L("I'm sorry. I can't cancel it right now. Please call the desk.", '申し訳ありません。ただいまキャンセルを承れませんでした。お手数ですが、受付にお電話ください。')),
    tEnd('cancel_end', L('End', '終わり'), 2210, 20, L('Thank you for calling.', 'それでは、お電話ありがとうございました。')),
  ];
  const edges = [
    tE('hello', 'next', 'ask'), tE('ask', 'next', 'sort'),
    tE('ask', 'silence', 'end_sorry'), tE('sort', 'else', 'end_sorry'),
    tE('sort', 'c1', 'cancel_ask'), tE('cancel_ask', 'next', 'cancel_cur'), tE('cancel_cur', 'next', 'cancel_call'),
    tE('cancel_cur', 'silence', 'cancel_sorry'), tE('cancel_call', 'ok', 'cancel_ok'), tE('cancel_call', 'failed', 'cancel_sorry'),
    tE('cancel_ok', 'next', 'cancel_end'), tE('cancel_sorry', 'next', 'cancel_end'),
    tE('sort', 'c2', 'move_ask'), tE('move_ask', 'next', 'move_cur'), tE('move_cur', 'next', 'move_call'),
    tE('move_cur', 'silence', 'move_sorry'), tE('move_call', 'ok', 'move_ok'), tE('move_call', 'failed', 'move_sorry'),
    tE('move_ok', 'next', 'move_end'), tE('move_sorry', 'next', 'move_end'),
    tE('sort', 'c3', 'book_ask'), tE('book_ask', 'next', 'book_when'), tE('book_when', 'next', 'book_call'),
    tE('book_when', 'silence', 'book_sorry'), tE('book_call', 'ok', 'book_ok'), tE('book_call', 'failed', 'book_sorry'),
    tE('book_ok', 'next', 'book_end'), tE('book_sorry', 'next', 'book_end'),
  ];
  return tFlow(L('Clinic booking line', '診療所の予約電話'), [{ name: 'today', example: L('December 28', '12月28日') }], 'hello', nodes, edges);
}

function templateShop() {
  const instructions = L([
    'You are a clerk at Komorebi Books. Answer customers\' questions briefly and politely in English.',
    'Opening hours: 10:00 to 20:00 on weekdays. 9:00 to 19:00 on Saturdays, Sundays and public holidays.',
    'Closed: every Wednesday (open on a public holiday).',
    'Location: a 3-minute walk from the north exit of Chuo Station. Parking: 8 spaces behind the shop.',
    'For questions you can\'t answer, say "Let me check and call you back."',
    'Today is {{today}}.',
  ].join('\n'), [
    'あなたは「こもれび書店」の店員です。お客さまの質問に、短く丁寧な日本語で答えてください。',
    '営業時間: 平日は10時から20時まで。土日祝は9時から19時まで。',
    '定休日: 毎週水曜日（祝日の場合は営業）。',
    '場所: 中央駅の北口から徒歩3分。駐車場: 店の裏に8台分。',
    '答えられない質問は「確認して、折り返しご連絡いたします」と伝えてください。',
    '今日は{{today}}です。',
  ].join('\n'));
  const nodes = [
    tSay('hello', L('Greeting', 'あいさつ'), 40, 210, L('Thank you for calling. This is Komorebi Books.', 'お電話ありがとうございます。こもれび書店です。')),
    tModel('guide', L('Guidance', 'ご案内'), 350, 140, instructions, [
      tExit('e1', L('Answered', '答えられた'), L('Answered the question and the customer has no more questions', '質問に答え、お客さまがもう尋ねない'), []),
      tExit('e2', L('Transfer to a person', '担当者に代わる'), L('A question that cannot be answered and is better explained by a clerk directly', '答えられない質問で、店員から直接説明したほうがよい'), []),
    ]),
    tEnd('end_ok', L('Thanks', 'お礼'), 660, 40, L('Thank you for your question. Please call again if you need anything.', 'お問い合わせありがとうございました。また何かありましたら、お気軽にお電話ください。')),
    tEnd('end_silence', L("Didn't hear", '聞こえなかった'), 660, 170, L("I'm sorry. I couldn't hear you well. Please call again.", '恐れ入ります。お声がよく聞こえませんでした。またおかけ直しください。')),
    tSay('transfer', L('Transfer to a person', '担当者に代わる'), 660, 300, L("I'm sorry. I'll transfer you to a member of staff. Please wait a moment.", '申し訳ありません。担当者に代わりますので、そのまま少々お待ちください。')),
    tEnd('end_transfer', L('End', '終わり'), 970, 313, ''),
    tEnd('end_fail', L("Couldn't help", 'ご案内できなかった'), 660, 440, L("I'm sorry. I can't help right now. Please call again.", '申し訳ありません。ただいまご案内できませんでした。お手数ですが、もう一度おかけ直しください。')),
  ];
  const edges = [
    tE('hello', 'next', 'guide'),
    tE('guide', 'e1', 'end_ok'), tE('guide', 'e2', 'transfer'), tE('guide', 'silence', 'end_silence'),
    tE('guide', 'failed', 'end_fail'), tE('transfer', 'next', 'end_transfer'),
  ];
  return tFlow(L('Shop hours information', 'お店の営業時間の案内'), [{ name: 'today', example: L('December 28', '12月28日') }], 'hello', nodes, edges);
}

function templateReminder() {
  const againText = L('I\'m sorry to ask again. Can you come to your appointment on {{date}} at {{time}}? Please answer yes or no.', '恐れ入ります。{{date}}の{{time}}からのご予約、ご来院いただけますか？「はい」か「いいえ」でお願いします。');
  const noCase = tCase('c1', L('No', 'いいえ'), 'answer', 'contains', L(['no', 'nope'], ['いいえ', 'いや', '違います', 'やめ', '行けません', '無理', '結構です']));
  const yesCase = tCase('c2', L('Yes', 'はい'), 'answer', 'contains', L(['yes', 'yeah', 'yep', 'no problem', "I'll be there", "I'll come"], ['はい', 'ええ', 'お願いします', '大丈夫', '行きます', '参ります']));
  const thirdCase = tCase('c3', L('Third visit', '3回目'), '', 'visits', ['3']);
  const cantCase = tCase('c4', L("Can't come", '来られない'), 'answer', 'contains', L(["can't come", "can't make it", "cannot come", "won't come", 'not coming', 'cancel'], ['来られない']));
  const cases = LANG === 'ja' ? [noCase, yesCase, thirdCase] : [cantCase, yesCase, noCase, thirdCase];
  const nodes = [
    tSay('hello', L('Greeting', 'あいさつ'), 40, 330, L('Hello. This is the booking center at Midori Dental. Is this {{name}}?', 'こんにちは。みどり歯科の予約センターです。{{name}}さんのお電話でよろしいでしょうか。')),
    tSay('question', L('Confirm the appointment', 'ご予約の確認'), 350, 330, L('You have an appointment on {{date}} at {{time}}. Can you come? Please answer yes or no.', '{{date}}の{{time}}から、ご予約を承っております。ご来院いただけますか？「はい」か「いいえ」でお願いします。')),
    tListen('answer', L('Answer', 'お返事'), 660, 351, 'answer', 8000),
    tBranch('check', L('Check the answer', 'お返事の確認'), 970, 330, cases),
    tSay('thanks', L('Thanks', 'お礼'), 1280, 40, L('Thank you. Please bring your insurance card and patient card on the day. We look forward to seeing you.', 'ありがとうございます。当日は保険証と診察券をお持ちください。お気をつけてお越しくださいませ。')),
    tSay('cancel', L('Cancellation', 'キャンセル'), 1280, 160, L('Understood. I will cancel your appointment. We look forward to hearing from you again.', 'かしこまりました。ご予約をキャンセルいたします。またのご連絡をお待ちしております。')),
    tSay('again', L('Ask again', 'もう一度確認'), 1280, 280, againText),
    tSay('giveup', L("Couldn't understand", '聞き取れなかった'), 1280, 430, L("I couldn't understand your answer. A person will call you back.", 'お返事をうかがえませんでした。担当者より改めてご連絡いたします。')),
    tEnd('end', L('End', '終わり'), 1600, 225, L('Thank you for your time. Goodbye.', 'お電話ありがとうございました。')),
  ];
  const edges = [
    tE('hello', 'next', 'question'), tE('question', 'next', 'answer'), tE('answer', 'next', 'check'),
    tE('check', 'c1', 'cancel'), tE('check', 'c2', 'thanks'), tE('check', 'c3', 'giveup'),
    tE('check', 'else', 'again'), tE('again', 'next', 'answer'),
    tE('answer', 'silence', 'giveup'),
    tE('thanks', 'next', 'end'), tE('cancel', 'next', 'end'), tE('giveup', 'next', 'end'),
  ];
  if (LANG !== 'ja') edges.push(tE('check', 'c4', 'cancel'));
  const inputs = [
    { name: 'name', example: L('Yamada', '山田') },
    { name: 'date', example: L('December 30', '12月30日') },
    { name: 'time', example: L('10 a.m.', '午前10時') },
  ];
  return tFlow(L('Appointment reminder call', '予約日の確認の電話'), inputs, 'hello', nodes, edges);
}

const TEMPLATES = [
  { key: 'clinic', name: L('Clinic booking line', '診療所の予約電話'), desc: L('Sorts bookings, changes and cancellations and tells the API result.', '予約・変更・キャンセルを振り分け、APIの結果を伝えます。'), build: templateClinic },
  { key: 'shop', name: L('Shop hours information', 'お店の営業時間の案内'), desc: L('Lets AI hold the conversation and transfers to a person when it cannot answer.', 'AIに会話を任せ、答えられないときは担当者に代わります。'), build: templateShop },
  { key: 'reminder', name: L('Appointment reminder call', '予約日の確認の電話'), desc: L('Checks yes or no and asks again when it cannot make out the answer.', 'はい・いいえを確かめ、聞き取れないときは聞き直します。'), build: templateReminder },
];
