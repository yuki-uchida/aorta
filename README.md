# aorta

[Blood](https://github.com/anomalyco/blood)で書いた、音声AIエージェントの部品一式。ランタイム、HTTPとWebSocket、WebRTC、音声処理、会話エンジン、ビジュアルビルダーの6つを、外部のライブラリを使わずに作っている。どれも単独で使え、互いを知らない。

| ライブラリ | 役目 |
| --- | --- |
| `lib/evloop` | TCPとUDPの待ち受けと接続、時計。OSに触れるのはここだけ |
| `lib/web` | HTTP/1.1、WebSocket、SSEの読み書き |
| `lib/rtc` | ブラウザとのWebRTC音声（ICE-lite、DTLS、SRTP、RTP） |
| `lib/sound` | G.722、G.711、周波数の変換、発話の検出、WAV |
| `lib/voice` | 会話の順番、割り込み、履歴、言語モデルと音声認識と音声合成の要求の形 |
| `lib/studio` | 会話の流れの形式、検査、実行、編集画面 |

考え方とAPIは [docs/design.md](docs/design.md)、後で直すことは [docs/todo.md](docs/todo.md)、作業のしかたは [AGENTS.md](AGENTS.md) にある。

## 動かす

Blood 0.0.25が必要。

**オウム**: 話しかけると、少し高い声でくり返す。APIキーはいらない。表示されたURLをブラウザで開き、マイクを許可する。

```sh
blood run --release parrot.main
```

**ビルダー**: 会話の流れを画面で作り、その場で試す。流れは`flows`フォルダーに保存される。

```sh
blood run --release studio_app.main
```

言語モデルと声を使うには、OpenAI互換のHTTPサーバーを渡す。暗号化なしの`http://`だけを話すので、クラウドのAPIにはローカルのプロキシを通す。APIキーは環境変数`STUDIO_AI_KEY`に入れる。

```sh
blood run --release studio_app.main -- \
    --ai http://127.0.0.1:11434/v1 --model gemma3 \
    --stt http://127.0.0.1:8000/v1 --stt-model whisper-1 \
    --tts http://127.0.0.1:8001/v1 --tts-model tts-1 --voice alloy
```

オプションの一覧は`-- --help`で出る。どちらのアプリも、画面は自分のパソコン（`127.0.0.1`）からしか開けない。

## 1つだけ使う

どのライブラリも、フォルダーを指定して自分のプロジェクトに取り込める。

```sh
blood pkg add https://github.com/yuki-uchida/aorta --branch main --path lib/sound
```

## 試す

```sh
sh tools/check.sh                  # 独立性の検査、型検査、lint、Bloodのテスト
node --test tools/e2e/*.test.mjs   # アプリを実際のChromeで動かす。Node 24とChromeが必要
node tools/e2e/dtls_openssl.mjs    # DTLSをOpenSSLと突き合わせる
```

Windows 11とChromeで確かめている。LinuxとmacOSではまだ動かしていない。

暗号は監査を受けていない。公開の場では使わないこと。

## ライセンス

[MIT](LICENSE)。G.722、G.711のA-law、AESとP-256の一部は、ほかの人のコードをもとにしている。出典は [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) にある。
