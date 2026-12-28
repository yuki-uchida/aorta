# 設計

Bloodで書く、音声AIエージェントの部品6つと、それをつなぐアプリ。

## 原則

1. **ゼロ依存。** 使うのはBloodの標準ライブラリ（`std`）だけ。テストだけは公式の`verify`を使う。
2. **Sans-I/O。** `evloop`以外は`caps: []`で、通信も時計も乱数も持たない。受け取ったバイト列と時刻を渡すと、送るべきバイト列と起きたことを返す。
3. **ライブラリ同士は互いを知らない。** 境界を越えるのは`[u8]`、`[f32]`、`str`、`u64`といった標準の型だけ。つなぐのは`apps/`の仕事。
4. **増えるものには必ず上限を置く。** 相手が埋められるバッファ、待ち行列、一覧のすべて。
5. **外から来たバイト列でプログラムを止めない。** 不正な入力はエラー値になる。
6. **返答には番号を付ける。** 番号は使い回さない。取り消した返答の音声が遅れて届いても、再生されない。
7. **履歴に残すのは、相手に聞こえた分だけ。**
8. **会話の流れはデータである。** 画面で作った流れと、コードで書いた流れは同じ形をしている。

1から3は`sh tools/check.sh --rules`が検査する。

## 全体

```
           apps/parrot  apps/studio      ← つなぐのはここだけ
   ┌────────┬──────┬───────┬───────┬────────┐
 evloop    web    rtc    sound   voice   studio
 (OS)     (純粋)  (純粋)  (純粋)  (純粋)   (純粋)
```

どのライブラリも同じ形をしている。

```
receive(now, input, mut out, mut events)   入力を渡す。送るものは out、起きたことは events に入る
deadline() -> Option<u64>                  次に起こしてほしい時刻
tick(now, mut out, mut events)             その時刻が来た
```

## evloop: ランタイム

ソケットとタイマーを1つのスレッドで待つ。唯一OSに触る。アプリは`App`トレイトを実装し、頼みごとを`Io`に積む。`Io`はただのデータなので、アプリもソケットなしでテストできる。

```blood
pub trait App {
    fn accepted(mut a: Self, conn: u64, mut io: Io)              // 受け付けた接続
    fn connected(mut a: Self, conn: u64, mut io: Io)             // io.connect がつながった
    fn received(mut a: Self, conn: u64, bytes: [u8], mut io: Io)
    fn closed(mut a: Self, conn: u64, mut io: Io)                // どちらが閉じても1回だけ
    fn datagram(mut a: Self, from: std.sys.SocketAddr, bytes: [u8], mut io: Io)
    fn deadline(a: Self) -> Option<u64>
    fn tick(mut a: Self, mut io: Io)
}
io.now  io.send(conn, bytes)  io.close(conn)  io.abort(conn)  io.connect(addr) -> u64
io.send_to(addr, bytes)  io.stop()
evloop.run<A: App>(mut app, config) fails { std.sys.IoError }
Loop.open(config)  loop.port()  loop.udp_port()  loop.run(mut app)  loop.turn(mut app) -> bool   // 1回だけ待つ。falseなら終わり
```

- `App`はOSに触れない（Bloodのトレイトは副作用を持てない）。ファイルの読み書きのような仕事は、アプリがデータとして積み、`main`が`loop.turn`の合間に実行して結果を返す。アプリは`deadline`に過ぎた時刻を答えれば、次の周ですぐ`tick`が呼ばれる。
- 接続の番号は世代を含み、使い回さない。閉じた接続への`send`は無視する。
- `close`は送り残しを出し、こちら側の終わりを伝え、相手が終わるまで最大2秒読み捨ててから閉じる。読み残しがあるまま閉じると、最後の返事が相手に届く前に接続が切れるため。`abort`はすぐ閉じる。
- 送り残しが上限を超えた接続は切る。遅い相手のためにメモリを使い続けない。
- 1回の待ちで読む量に上限を置き、1つの接続がほかを待たせない。
- 複数コアは、スレッドごとに1つずつループを動かして使う。会話は1つのループの中で完結するので、ロックがいらない。

## web: HTTPとWebSocket

HTTP/1.1のサーバーとクライアント、Server-Sent Events、WebSocketの両端。TLSは持たない。外に公開するときは、前段にTLSを終端するプロキシを置く。

```blood
RequestReader.new(max_head, max_body)  .receive(bytes) -> Option<Request> fails { BadRequest }
respond(mut out, status, headers, body) fails { BadHeader }
write_request(mut out, method, host, target, headers, body) fails { BadHeader }
ResponseReader.new(max_head)  .receive(bytes, mut events)  .finish(mut events)  // Head / Body(部分) / End
SseReader.new(max_event)      .receive(bytes, mut events)                       // { event, data }
accept_ws(request, max_message, mut out) -> Ws fails { BadRequest }
WsConnect.new(nonce, seed, max_message)  .write_request(..)  .accept(head) -> Ws   // クライアント側。乱数は呼び出し側が渡す
```

- 2つのサーバーで解釈が分かれうる要求は断る。折り返したヘッダー、コロン前の空白、裸の改行、`Host`の欠落と重複、`Content-Length`と`Transfer-Encoding`の同時指定。
- `write_request`は`Host`と`Content-Length`を自分で書き、呼び出し側が渡した同じ名前のヘッダーは断る。流れの`call`に書かれたヘッダーで、要求の終わりを変えられないようにする。

## rtc: WebRTC

ブラウザとの音声の双方向通信。こちらは常に応答側（answerer）で、ICE-liteとして動く。

```blood
Identity.new(entropy: [u8; 32], now_unix: u64) -> Identity       // P-256の鍵と自己署名証明書。プロセスに1つでよい
Peer.answer(identity, offer: str, address: Addr, entropy: [u8; 64], now) -> Answered { peer, sdp } fails { BadOffer }
peer.receive(now, identity, from: Addr, datagram, mut out: Vec<Transmit>, mut events: Vec<PeerEvent>)
peer.send(now, payload: [u8], mut out)                            // 20msぶんの符号化済み音声
peer.deadline()  peer.tick(now, mut out, mut events)  peer.close(now, mut out)
peer.codec() -> Codec                                             // G722 / Pcmu / Pcma
peer.ufrag() -> str   peer_of(datagram) -> Option<str>            // 1つのUDPポートを何人もで使うための振り分け
peer.has(addr) -> bool                                            // 正しい署名のSTUNを送ってきたアドレスか

PeerEvent: Connected / Audio { payload } / Lost / Closed { why }
```

- 順番を守る。正しい署名のSTUNを送ってきた相手とだけDTLSを話し、DTLSが済んだ相手の音声だけを受ける。STUNの署名だけでは送信元を偽れるので、DTLSの最初に`HelloVerifyRequest`で往復を確かめる。確かめるまでに届いたものは誰でも送れるので、状態を変えず、断りも返さない。確認できていない相手に、受け取った量より多くを送り返さない。
- 送り先は、最後に`USE-CANDIDATE`付きの正しいSTUNが来たアドレス。Wi-Fiから携帯回線に変わっても会話は続く。
- 正しいSTUNが30秒来なければ閉じる。接続が30秒で成立しなければ諦める。
- `send`は、しばらく送っていなかった後の最初の音声に印（marker）を付け、時刻を経過時間ぶん進める。
- 中身: STUN（RFC 8489）とICE-lite（RFC 8445）、SDP（RFC 8866, 8829）、DTLS 1.2サーバー（RFC 6347、use_srtpはRFC 5764）、SRTP（RFC 3711）、RTPとRTCP（RFC 3550）、並べ替えバッファ。
- 暗号は`std.crypto`（AES-GCM、SHA、HMAC、X25519）を使い、足りないP-256とAES-CMだけを自分で書く。秘密に触れる計算は定数時間で行う。
- 相手の証明書はSDPの指紋と照合する。合わなければつながない。
- 音声の符号はG.722（16kHz）とG.711。どのブラウザも持っていて、小さく書ける。Opusは後で足す。
- `FakeBrowser`は、ネットワークなしで通話を試すための、ブラウザ側の相手役。試験だけで使う。
- 作らないもの: 映像、データチャネル、TURN、こちらからの発信（offer）、DTLS 1.3。

## sound: 音声処理

```blood
decode_pcm16 / encode_pcm16        // 16bit整数と [f32]
ulaw / alaw / G722Encoder / G722Decoder
Resampler.new(from_hz, to_hz)      // 途切れのない窓付きsinc
Gate                               // エネルギーで発話の始まりと終わりを見つける
write_wav / read_wav
```

- 標本は`f32`で-1から1。1チャンネル。
- `Gate`は直近の静かな時間を雑音の床とみなし、そこから10dB上がれば声とする。始まりの4秒は-40dBFSの部屋と仮定するので、つないですぐ話しても聞き取る。学習済みモデルは使わない。

## voice: 会話エンジン

`Agent`が話す番を決め、音声認識、言語モデル、音声合成の順番を管理する。どのサービスも名前では知らない。何を答えるかも決めない。相手の言葉が分かったら`UserSaid`で知らせ、アプリが`say`か`ask`を選ぶ。

すべての仕事は返答の番号（`reply`）で呼ぶ。発話と、それへの返答は同じ番号を持つ。その間に別の返答を始めていたら、新しい番号になる。番号は増えるだけで、戻らない。

```blood
Agent.new(config)
agent.handle(now, input: Input, mut out: Vec<Action>)
agent.audio(now, reply, part, samples: u64) -> bool               // true のときだけ再生してよい
agent.say(now, text, barge_in: bool, mut out)                     // 決まった文を話す。こちらから話し始めるときも使う
agent.ask(now, prompt: Prompt, mut out)                           // 言語モデルに答えさせる。Prompt { instructions, tools }
agent.pass(now)                                                   // 何も答えない。次の発話を待つ
agent.expect(now, silence_ns: u64)                                // 誰も話していない時間がこれだけ続いたら Silence を1回出す。咳などの雑音では消えない
agent.stop_expecting()                                            // それをやめる
agent.deadline() -> Option<u64>

Input:
  SpeechStarted / SpeechStopped                 発話検出の結果
  Transcript { reply, text }                    音声認識の結果。空なら雑音とみなす
  Delta { reply, text }                         言語モデルの出力の断片
  ToolCall { reply, name, arguments }           言語モデルが道具を呼んだ
  ModelDone { reply }
  ToolResult { id, content, go_on: bool }       go_on が全部 false なら、モデルにもう一度は聞かない
  PartDone { reply, part }                      1文ぶんの音声を全部渡した
  Played { reply, samples }                     相手の機械が再生した量
  Failed { reply }                              どれかの仕事が失敗した
  Tick
Action:
  Transcribe { reply }                          直前の発話を文字にする
  UserSaid { reply, text }                      相手の言葉が分かった。say か ask で答える
  Ask { reply, messages, tools }
  CallTool { reply, id, name, arguments }       id は Agent が付ける。サーバーの番号は重なることがある
  Speak { reply, part, text }                   1文を音声にする。同時に1つだけ頼む
  Cancel { reply }                              この番号の仕事を止める。返答なら言語モデルと音声合成、発話なら10秒たっても終わらない音声認識
  Flush { reply }                               相手の機械に溜まった音声を捨てる
  Finished { reply, heard, complete }           返答が終わった。heard は実際に聞こえた文章
  GaveUp { reply, why }                         時間切れか失敗
  Silence                                       expect で決めた時間、誰も話さなかった
```

- `barge_in`が`false`の返答の間に始まって終わった発話は捨てる。それ以外の発話は、返答の途中で終わっても必ず文字にする。
- 音声は相手の機械に先回りして送らず、`Player`が実時間に合わせて出す。相手側に溜まるのは0.1秒ほどなので、割り込みにすぐ反応でき、どこまで聞こえたかもこちらで分かる。WebSocketでもWebRTCでも同じ仕組みになる。
- 次の文の合成は、まだ聞こえていない音声が20秒を切ってから頼む。長い返答でも音声がたまりすぎず、割り込まれたときに無駄になる合成も減る。
- `say`と`ask`は、1回につき必ず1つの`Finished`か`GaveUp`で終わる。モデルが何も話さず道具だけを呼んだときも、`heard`が空の`Finished`になる。
- 相手が考えながら区切って話し、返答が聞こえる前に続きを話したときは、前の発話と続きを1つの発言として扱う。前の音声認識は止めず、結果がそろってから`UserSaid`を出す。
- 途中で割り込まれた返答は、聞こえたところまでを文字の割合で見積もり、履歴に残す。合成の途中だった文は全体の長さが分からないので、それまでの文の速さから見積もる。
- 道具の結果を待つ間に割り込まれても、道具は止めない。結果は後から履歴に入る。もう実行してしまった予約などを、モデルが知らないままにしない。
- 道具の呼び出しは1つの返答で8周まで。履歴は件数と文字数に上限があり、古いものから捨てる。道具の呼び出しと結果は必ず組で捨てる。

```blood
Player                             // 返答の音声をためて、実時間に合わせて20msずつ出す
  player.push(now, reply, samples: [f32])   player.next(now, mut frame: Vec<f32>) -> Option<u64>   // 出した返答の番号
  player.flush(reply)                    // 返答を終える。残りの音を捨て、次の返答を受け付ける
  player.played(now) -> Option<Played { reply, samples }>   player.deadline()
Sentences                          // 言語モデルの出力を、合成に渡せる文に切る。日本語と英語
History                            // 発言の一覧。続けて来た相手の発言は1つにまとめる
chat_request(model, messages, tools) -> str        // OpenAI互換の要求と応答の本文。HTTPは知らない
ChatReader  .receive(data: str, mut out)           // ストリームの1行ずつ
speech_request(SpeechModel, text, AudioFormat)  transcription_request(..)  transcription_response(body)
```

## studio: ビジュアルビルダー

```blood
Flow.parse(json: str) -> Flow fails { BadFlow }    flow.to_json() -> str
flow.problems() -> Vec<Problem>                    // Problem { node, field, port, text, severity: Error / Warning }
Runner.new(flow, inputs: Map<str, str>) -> Runner fails { NotRunnable }     // Error が1つでもあれば断る
runner.start(mut out: Vec<Step>)
runner.handle(input: RunInput, mut out: Vec<Step>)
runner.node() -> str    runner.variables()
exits_schema(exits) -> str                         // 出口を選ぶ道具の引数。JSON Schema
editor_html() -> str                               // 1枚のHTML。外部の読み込みなし

RunInput: Said{complete} / UserSaid{text} / Silence / Exit{port, values} / CallDone{status, body} / Failed
Step:     Say{text, barge_in} / Listen{silence_ms} / Converse{instructions, exits, silence_ms} / Refuse{why} /
          Call{method, url, headers, body, timeout_ms} / End / Broken{why}
```

- `Runner`はいつも1つのことを待つ。待っていない間に相手が話した言葉は1つにまとめて取っておき（8000文字まで）、次の`listen`か`model`に渡す。質問の途中で答える人がいるため。
- モデルが出口を選んでも、話している文が終わる（`Said`）まで次へ進まない。途中で割り込まれたら、出口は取り消して会話を続ける。相手はたいてい訂正している。
- モデルが知らない出口を選んだり、必要な変数を渡さなかったりしたら`Refuse`を返す。アプリはそれを道具の結果としてモデルに伝える。
- `Failed`はどの段階でも受け取れる。`say`なら`Broken`、`model`と`call`なら`failed`の出口へ進む。

流れのJSONは次の形で固定する。

```json
{
  "version": 1,
  "name": "予約の受付",
  "inputs": [ { "name": "today", "example": "12月28日" } ],
  "start": "hello",
  "nodes": [
    { "id": "hello", "type": "say", "title": "あいさつ", "x": 80, "y": 80, "text": "お電話ありがとうございます。", "barge_in": true },
    { "id": "ask", "type": "listen", "title": "用件", "x": 360, "y": 80, "variable": "wish", "silence_ms": 8000 },
    { "id": "sort", "type": "branch", "title": "振り分け", "x": 640, "y": 80,
      "cases": [ { "port": "c1", "label": "予約", "variable": "wish", "test": "contains", "values": ["予約", "取りたい"] },
                 { "port": "c2", "label": "3回目", "variable": "", "test": "visits", "values": ["3"] } ] },
    { "id": "talk", "type": "model", "title": "予約を聞く", "x": 920, "y": 80,
      "instructions": "日付と人数を聞く。今日は{{today}}。", "silence_ms": 10000, "max_turns": 20,
      "exits": [ { "port": "e1", "label": "聞けた", "description": "日付と人数がそろった",
                   "variables": [ { "name": "date", "description": "予約の日付。例: 2026-12-28" } ] } ] },
    { "id": "save", "type": "call", "title": "登録", "x": 1200, "y": 80,
      "method": "POST", "url": "http://localhost:9000/book", "headers": [ { "name": "Content-Type", "value": "application/json" } ],
      "body": "{\"date\":\"{{date}}\"}", "timeout_ms": 10000, "save": [ { "variable": "number", "path": "booking.id" } ] },
    { "id": "bye", "type": "end", "title": "終わり", "x": 1480, "y": 80, "text": "ご予約を承りました。" }
  ],
  "edges": [ { "from": "hello", "port": "next", "to": "ask" } ]
}
```

| 種類 | すること | 出口 |
| --- | --- | --- |
| `say` | 決まった文を話す。`barge_in`が`false`なら割り込ませない | `next` |
| `listen` | 相手の発話を待ち、変数に入れる | `next`, `silence` |
| `model` | 指示を渡して言語モデルに会話を任せる。モデルが出口を選ぶ | `exits`の`port`ごと、`silence`, `failed` |
| `branch` | 上から最初に合った条件へ進む | `cases`の`port`ごと、`else` |
| `call` | HTTPのAPIを呼び、応答のJSONから`path`の値を変数に入れる。空の`path`は本文全体、`null`は見つからなかった扱い | `ok`（200番台で、値を全部取り出せた）, `failed`（組み立て後のURLや本文が64 KiBを超える場合も含む） |
| `end` | `text`があれば話し、会話を終える | なし |

- `inputs`は会話の外から渡す値。画面での試し運転では`example`を使う。
- `port`は機械が付ける名前で、変わらない。人が付ける名前は`label`。
- `test`は、`equals`と`contains`（`values`のどれかに合えばよい）、`exists`、`less`と`greater`（`values`の最初の数と比べる）、`visits`（このノードに来た回数が`values`の最初の数以上）。文字として比べるときは前後の空白と句読点を落とし、全角と半角、大文字と小文字をそろえる。数として比べるとき（`less`、`greater`、`visits`、および両側が有限な数のときの`equals`）は全角と半角と前後の空白だけを整えて符号や小数点を保つ。整えた結果が空になる値（`。`など）は一致しないが、`equals`で明示的に`""`と書いた値は空の変数に一致する。
- `{{変数名}}`は`say`、`end`、`model`、`call`の文章で1回だけ置き換わる（`call`の`method`は置き換えない）。値の中の`{{`はもう置き換えない。`call`の`url`ではURLの符号化、JSONの`body`では文字列の符号化をしてから入れるので、相手の言葉が宛先や項目を書き換えることはない。`render_url`と`render_json`は`MAX_REQUEST_BYTES`（64 KiB）を超えると途中では切らず`.None`を返し、`call`は`failed`の出口へ進む。
- 相手が話すか黙るかするまでに進める`model`と`call`は、合わせて20回まで。超えたら`Broken`で会話を止める。すぐ失敗する問い合わせが自分に戻る流れで、止まらなくなるのを防ぐ。
- `version`は`1`だけを開く（省略時は`1`）。`0`や`null`、2以上のファイルは開かず、知らない項目を落として保存してしまうのを防ぐ。
- `problems`の`Error`: 開始の欠落、行き先のない出口（`silence`と`failed`は警告）、存在しないノードや出口からの線、同じ出口からの2本の線、重なったIDや`port`、`listen`も`model`も`call`も通らない輪、空の必須欄、どこでも代入されない変数、閉じていない`{{`、数でない値（`nan`や`inf`を含む）との大小比較、`GET`/`POST`/`PUT`/`PATCH`/`DELETE`以外の`method`、`http`でないURL、URLの制御文字、URLの宛先部分の`{{`、改行や制御文字を含むヘッダー、JSONとして読めない`body`、空の区切り（`a..b`、`.a`、`a.`）を含む`save`の`path`、上限（ノード500、線2000、ノード内の`values`/`cases`/`exits`/`variables`/`headers`/`save`各100、文章1つ8000文字）。
- `problems`の`Warning`: たどり着けないノード、どうやっても`end`に着かないノード。

## アプリ

- **`apps/parrot`**: 話しかけると声で返し、途中で割り込めるオウム。APIキーはいらない。WebSocketとWebRTCの両方で話せる。
- **`apps/studio`**: 流れを画面で作り、保存し、その場で話して試す。言語モデルなどは、OpenAI互換のHTTPサーバー（OllamaやローカルのWhisperなど）につなぐ。なくても、`model`を含まない流れは文字で試せる。

- **`apps/call`**: 2つのアプリが共有する、通話1本ぶんの配線。ライブラリをつなぐだけで、ソケットは持たない（`caps: []`）。

```blood
Talk                               // 会話1つ。発話を見つけ、録音し、返答の音を時間どおりに出す。音はいつも16kHz
  talk.hear(now, samples: [f32], mut out: Vec<voice.Action>)
  talk.recording(reply) -> [f32]                                      // Transcribe で頼まれた発話。頭の0.3秒を含む
  talk.speak(now, reply, part, rate_hz, samples: [f32]) -> bool       // 合成した音。true なら受け取った。16kHzに直すのは中でする
  talk.say / ask / pass / expect / handle                             // Agent の同じ名前の関数。Flush はここで Player にも伝わる
  talk.stop_sound(now, mut out)                                       // 音なしで続ける。話の途中なら捨て、沈黙も数えず、再生を待つ音は聞こえたことにする
  talk.deadline()  talk.tick(now, mut frames: Vec<Vec<f32>>, mut out)  // frames は相手に送る20ms（320標本）ずつの音
SocketLine                         // WebSocketの音の通り道
  line.receive(bytes, mut out: Bytes, mut heard: Vec<f32>, mut texts: Vec<str>) -> bool    // false なら閉じた
  line.send(frame, mut out)   line.flush(mut out)   line.text(json, mut out)   line.close(mut out)
RtcDesk                            // WebRTCの通話全部。1つのUDPポートに届いたものを通話に振り分け、符号化と復号もする
  desk.answer(now, offer, address, entropy) -> { call: u64, sdp: str } fails { rtc.BadOffer }
  desk.replace(now, old, offer, address, entropy, mut out)            // つなぎ直し。offer が正しければ old を終える。満員でもできる
  desk.receive(now, from, datagram, mut out: Vec<rtc.Transmit>, mut events: Vec<DeskEvent>)   // Connected / Heard / Closed。どれも call が付く
  desk.send(now, call, frame, mut out)   desk.close(now, call, mut out)   desk.deadline()   desk.tick(now, mut out, mut events)
```

WebRTCの返事（answer）には、このパソコンのLAN側のアドレスを書く。ページにマイクを許すと、ChromeもEdgeも`127.0.0.1`の候補を試さなくなる（実測）。UDPもそのアドレスで待つ。LANがなければ`127.0.0.1`を使う。HTTPは`127.0.0.1`だけで待つ。

`apps/studio`の試し運転は`Session`が受け持つ。流れ（`Runner`）と会話（`Talk`）と外のサービスをつなぎ、ソケットは持たない。文字でも声でも同じ道を通る。打った文字は発話として扱い、声を使わないときの返答は短い無音を再生したことにする。通話が切れたときやつなぎ直しているあいだは文字で続け、合成中や再生待ちの文は話し終えたことにし、認識中の声は捨てる。

WebSocketでの音は、どちらの向きも16kHz、16bit、1チャンネルのPCMを20msずつ、1つのバイナリの伝文で送る。文字の伝文はJSONで、`{"type":"flush"}`が来たら、画面は溜めた音を捨てる。

`apps/studio`と画面のあいだの約束:

```
GET  /                       画面
GET  /api/flows              [ { "id": "booking", "name": "予約の受付" } ]
GET  /api/flows/ID           流れのJSON
PUT  /api/flows/ID           保存する。{ "problems": [ { "node": "ask", "field": "variable", "port": "", "text": "...", "severity": "error" } ] }。問題があっても保存する
POST /api/offer              WebRTCのoffer（SDP）を渡し、answerを受け取る。ヘッダー X-Session に /api/talk の番号
WS   /api/talk               試し運転
  画面 → { "type": "start", "flow": {...}, "inputs": { "today": "..." }, "real_calls": false }
         { "type": "text", "text": "..." }  { "type": "silence" }  { "type": "stop" }
         { "type": "call_result", "status": 200, "body": "..." }          real_calls が false のとき、call に人が答える
  返事 → { "type": "session", "id": "..." }  { "type": "node", "id": "ask" }  { "type": "say", "text": "..." }
         { "type": "user", "text": "..." }   { "type": "listen" }  { "type": "variables", "values": { "wish": "..." } }
         { "type": "call", "method": "POST", "url": "...", "body": "..." }
         { "type": "end" }  { "type": "error", "text": "...", "node": "ask" }
```

## 知っている弱点

- 暗号は監査を受けていない。`std.crypto`も同じ。公開の場で使う前に監査が必要。
- 外向きのTLSがないので、クラウドのAPIにはローカルのプロキシを通してつなぐ。
- Bloodは1.0前で、版が上がると書き直しが要る。`workspace.blood`で版を固定している。
