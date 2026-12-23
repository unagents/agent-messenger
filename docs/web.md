# web サブコマンド（Streamable HTTP の MCP と MCP Events）

`agent-messenger web` は、`mcp`（stdio）と同じ peer・同じツール定義を Streamable HTTP で出す。着信は MCP Events の webhook で外へ知らせる。stdio の process を起こして HTTP へ中継する構成ではない（MCP の共通ディスパッチャ `createMcpDispatcher` に HTTP の受け口を付けている）。

`mcp`（stdio）と Claude channel の動作は変わらない。`web` は channel を宣言しない（capabilities は `tools` と `extensions["io.modelcontextprotocol/events"]` だけ）。

## 起動

```bash
AGENT_MESSENGER_WEB_TOKEN=<16 文字以上の秘密> npx -y @unagents/messenger web [--host <addr>] [--port <n>]
```

| 環境変数 | 既定 | 内容 |
|---|---|---|
| `AGENT_MESSENGER_WEB_TOKEN` | なし（必須） | Bearer token。16 文字以上。引数では渡せない（process 一覧に出るため） |
| `AGENT_MESSENGER_WEB_QUERY_TOKEN` | なし（無効） | 任意。URL しか設定できない client 向けの 2 つ目の秘密。設定すると `/mcp?token=<値>` でも認証が通る。32 文字以上の `A-Z a-z 0-9 _ -` で、`AGENT_MESSENGER_WEB_TOKEN` と違う値にする（満たさないと起動しない）。引数では渡せない |
| `AGENT_MESSENGER_WEB_PATH_SECRET` | なし（無効） | 任意。秘密の path。設定すると `/mcp/<値>` でも認証が通る（path だけを照合して Bearer を付ける入口の中継を置き換える）。32 文字以上の `A-Z a-z 0-9 _ -` で、上の 2 つと違う値にする（満たさないと起動しない）。引数では渡せない |
| `AGENT_MESSENGER_WEB_HOST` | `127.0.0.1` | 待ち受けアドレス（`--host` が優先） |
| `AGENT_MESSENGER_WEB_PORT` | `7910` | 待ち受け port（`--port` が優先） |
| `AGENT_MESSENGER_WEB_ALLOWED_HOSTS` | なし | 追加で許す `Host` header（カンマ区切り）。loopback と待ち受けアドレスは常に許す |
| `AGENT_MESSENGER_WEB_ALLOWED_ORIGINS` | なし | 許す `Origin`（カンマ区切り）。`Origin` つきの要求は、ここに無ければ 403 |
| `AGENT_MESSENGER_WEB_STATE` | `~/.agent-messenger/web/events-<port>.json` | 購読と配信待ちの state file（実際の path は起動ログの `state <path>` に出る） |
| `AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS` | 無効 | 開発・テスト専用。`http:` と private address への配信も許す。待ち受けが loopback（`127.x.x.x`・`::1`・`localhost`）のときだけ有効にでき、それ以外の待ち受けと併用すると起動しない |

broker の解決は `mcp` と同じ環境変数に従う（[setup.md](setup.md)）。TLS は終端しない。loopback 以外へ出すときは TLS を終端する reverse proxy の後ろに置き、その host 名を `AGENT_MESSENGER_WEB_ALLOWED_HOSTS` に入れる。

## HTTP

| 要求 | 応答 |
|---|---|
| `GET /health` | 認証なしで 200 |
| `POST /mcp` | JSON-RPC を 1 要求に 1 件（batch なし）。request には `application/json`、notification には 202 |
| `DELETE /mcp` | その HTTP session を終える |
| `GET /mcp` | 405（server から HTTP で送るものは無い。event は webhook で出る） |

- `/mcp` は全要求に `Authorization: Bearer <token>` が要る（無い・違うと 401）。
- `AGENT_MESSENGER_WEB_QUERY_TOKEN` を設定したときだけ、`/mcp?token=<値>` でも通る（Authorization は不要）。`token` が誤り・空・重複（2 個以上）なら 401。正しい `token` に誤った Authorization が付いていても 401。Bearer と同じ principal として扱うので、session と購読は Bearer 経由と共通になる。未設定なら query は無視され、従来どおり Bearer だけで決まる。
- query token は URL に載るので、reverse proxy の access log・client の履歴に残りうる。proxy 側で query を log に出さない設定にし、漏れたら値を替える。`web` 自身は URL を log・応答・redirect に出さない。
- `AGENT_MESSENGER_WEB_PATH_SECRET` を設定したときだけ、`/mcp/<値>` を `/mcp` と同じ入口として受ける（Authorization は不要、Bearer と同じ principal）。照合は完全一致で、末尾の `/`・大文字小文字の違い・ほかの `/mcp/...` は未設定のときと同じ 404。正しい path に誤った Authorization が付いていれば 401。`AGENT_MESSENGER_WEB_QUERY_TOKEN` も設定しているときは、正しい path に誤り・空・重複の `token` が付いていても 401（未設定なら query は無視する）。path も URL に載るので、扱いは query token と同じ。
- 秘密 path や query token を設定しても、`/mcp` + Bearer はそのまま通る。URL の秘密だけを外へ出すときは、前段の proxy で `/mcp/<値>`（または `/mcp?token=`）と `/health` 以外を通さない。
- `initialize` の応答の `Mcp-Session-Id` を以後の要求に付ける。無いと 400、知らない・期限切れの id は 404（client は `initialize` からやり直す）。
- HTTP session は無通信 30 分で消える。上限は 1000（超えると 503）。要求 body は 1 MiB まで（413）。
- `Host` が許可外なら 403（DNS rebinding 対策）。

## 寿命の分離

| もの | 寿命 | 持ち主 |
|---|---|---|
| peer（broker への登録、受信箱、ツール） | `web` process と同じ。process に 1 つ | process |
| HTTP session | `initialize` から `DELETE`・無通信の期限まで | HTTP client |
| 購読 | `events/subscribe` から期限・`events/unsubscribe`・callback の 410 まで。state file に残り、再起動を越える | principal（token） |

HTTP session を作る・消す・失うことは、peer にも購読にも触れない。session が 1 つも無くても peer は受信を続け、event は配信される。token を変えて起動すると、前の token の購読は読み込み時に動作中の状態から外す（state file から消える時点は「運用（失効・復旧）」を参照）。

## MCP Events

event は `message.received` の 1 種類。method は `events/list`・`events/subscribe`・`events/unsubscribe`。

```json
{"jsonrpc":"2.0","id":1,"method":"events/subscribe","params":{
  "name":"message.received",
  "arguments":{"from":"other-session"},
  "delivery":{"mode":"webhook","url":"https://example.com/hook","secret":"whsec_<24〜64 byte の base64>"},
  "ttlMs":86400000
}}
```

- `arguments.from`（省略可）: その送信者（peer 名か peer id）の着信だけ。
- `ttlMs`: 既定 24 時間、下限 1 分、上限 30 日。`null` は上限になる（期限なしの購読は無い）。応答の `refreshBefore` までに同じ引数で subscribe し直すと延長される。
- 購読 id は principal・url・event 名・arguments から決まる。同じ内容の subscribe は同じ id を返し、二重にはならない。上限は 100 件で、101 件目の新規は error `-32025`（`data` は `{"limit":"subscriptions","max":100}`）で断る。既存購読の更新は上限でも通る。
- subscribe のとき、同じ principal・url の verification cache が無いか期限切れなら、callback へ署名つきの `{"type":"verification","challenge":"..."}` を POST する。2xx で `{"challenge":"<同じ値>"}` を返さない callback は登録しない（error `-32027`、`data.reason`）。
- `delivery.secret` は subscribe のたび必須（新規も、既存購読の更新も）。省略するか形式が違うと `-32602` で、既存の購読（secret・期限・旧 secret）は変わらない。callback の challenge に失敗した交換も保存しない。
- 同じ principal・url の challenge は、通過後 `verifyCacheMs`（既定 10 分）の間は再送しない。その間の secret 交換は challenge なしで保存され、rotation の両方署名が始まる。cache が切れたあと、または `verifyCacheMs: 0` で cache を無効にした場合は、交換のときも challenge を送り、失敗すれば保存しない。
- 同じ secret で subscribe し直すと、同じ購読 id のまま期限だけ更新する。dual-sign は始まらない。rotation の期間中に、いまの secret と同じ値で更新しても、期間は延びず、旧 secret も消えない。
- secret を変えて subscribe し直すと、5 分間は直前の secret と新しい secret の両方で署名する。覚えている旧 secret は 1 つだけで、交換のたびに期間は 5 分へ戻る。期間中にさらに別の secret へ替えると（A→B→C）、署名は B と C だけで、A は直後から付かない。元の secret へ戻すと（A→B→A）、現行が A・直前が B になり、5 分間は A と B の両方で署名する（rotation はそこで終わらない）。期間を過ぎた配信、および期間を過ぎてから再起動したあとの配信には旧 secret の署名は無い。期間中に再起動しても、state file に残っている間は両方で署名する（state file の `previousSecret` と `previousSecretUntil`。2 つの署名は `webhook-signature` に空白区切りで並ぶ）。
- replay は提供しない。`events/subscribe` の戻り値の `cursor` は `null`、`truncated` は `false`（過去分を切り詰めて返すことはない）。更新の subscribe でも同じ。配信 body の `cursor` も常に `null` で、配信 body に `truncated` は無い。

### 配信

callback への POST（1 要求に 1 event、body は 256 KiB まで）:

| header | 内容 |
|---|---|
| `content-type` | `application/json` |
| `webhook-id` | 配信ごとの id（`msg_` + 32 桁の hex。乱数で、event id からは導出しない）。同じ配信の再送は同じ値。同じ event でも購読が違えば別の値。event の同一性は body の `eventId` で見る |
| `webhook-timestamp` | 送信時刻（秒） |
| `webhook-signature` | `v1,<base64(HMAC-SHA256(key, "<id>.<timestamp>.<body>"))>`。空白区切りで複数のことがある |
| `x-mcp-subscription-id` | 購読 id |

```json
{"eventId":"evt_...","name":"message.received","timestamp":"...","cursor":null,
 "data":{"message_id":1,"from_id":"...","from_name":"...","to_id":"...","to_name":"...","mode":"pull","sent_at":"..."}}
```

本文は event に入れない。本文は `check_messages` で読む（event にした着信は未読のまま残る）。

- callback は `https:` の公開アドレスだけ。接続のたびに名前を引き直し、検査を通ったアドレスへだけつなぐ。private・loopback・予約済みアドレスは断る。redirect は追わない。応答待ちは 10 秒。
- 2xx で配信済み。それ以外と接続失敗は、同じ `webhook-id`（署名もこの値に対して計算する）で 1 秒から最長 5 分の間隔まで倍々に空けて再送する。購読ごとに順番を守り、先頭が済むまで次を送らない。ある購読の失敗は他の購読を止めない。
- 再送の上限は既定で 5 回の試行（最初の送信 + 再送 4 回）。待ちは 1・2・4・8 秒で、最後の試行までの待ちの合計は 15 秒（応答待ちは別に各最長 10 秒）。回数は `createEventHub` の option `maxAttempts` でだけ変えられ（env・CLI の設定は無い）、明示した値は従来どおり効く。配信そのものの期限は無く、購読の期限が先に来ると購読ごと配信待ちも消える。
- 5 回（既定。最初の送信を含む）失敗した event、413 または 410 を返された event は、その配信だけを再送せずに捨てて次へ進む（`dropped` が 1 増え、log に残る。着信は未読のままなので `check_messages` で読める）。購読と残りの配信待ちは変わらない。
- 古い版の state file にある `messageId` の無い配信待ちは、最初の送信の前に `msg_...` を採番して保存し、保存できた id だけを送る（以後の再送・再起動後も同じ値）。保存できない間はその配信を送らず、試行回数に数えずに待ってやり直す（log に残る）。この待ちは失敗した送信と同じく、再送の最短間隔から倍々に最長間隔まで伸びる（回数は memory だけに持ち、再起動で最短間隔に戻る）。
- 購読ごとの配信待ちは 1000 件まで。超えると古い待ちを捨てる。

### 重複・取りこぼし

- 配信は at-least-once。受け手は `webhook-id` で配信の再送の重複を捨てること。
- 同じ着信（broker と message id の組）は 1 度しか event にしない。broker からの再配信で二重にはならない。覚えているのは直近 5000 件の着信まで。それより古い着信が受信箱からもう一度渡されると、新しい配信として `webhook-id` を採番し直して届く（body の `eventId` は同じ）。この場合は `webhook-id` では重複と分からないので、受け手は body の `eventId` で捨てる。同じ callback url に複数の購読があると同じ `eventId` が購読ごとに届くので、`eventId` での重複判定は `x-mcp-subscription-id` ごとに行う。
- 保証は peer が broker に登録されている間に限る。heartbeat が約 60 秒途絶えると broker は peer を消し、その peer 宛ての未配信メッセージも捨てる（[architecture.md](architecture.md)）。その間の着信は event にも未読にも残らない。`web` はこの timeout を延ばさない。
- 配信待ちは着信の handler が返る前に state file へ書く（一時 file に書いて fsync し rename。mode 0600）。書けなければ handler は失敗し、受信箱がその着信をもう一度渡す。
- 配信の成否を state file に書けなかった直後に process が落ちると、再起動後に同じ `webhook-id` でもう一度届くことがある。
- 期限切れで購読を消したことを state file に書けなかった場合（log に残る）、動いている間はその購読へ送らない。そのまま再起動すると購読と配信待ちが戻るが、期限切れの購読には送らずに消す。
- 410 による配信の破棄を state file に書けなかった場合（log に残る）、動いている間は購読が残り、その配信は送り直さない。そのまま再起動すると配信待ちが戻り、同じ `webhook-id` でもう一度送る。callback がまた 410 を返せばその配信だけが消え、購読は残る。
- 購読が無い間の着信は event にならない（後から購読しても過去分は届かない。`cursor` は常に `null`）。未読は `check_messages` で読む。
- `check_messages` の応答を返す前に HTTP client の接続が切れたことを `web` が検知した場合、その呼び出しが取り出した本文は未読へ戻り、次の `check_messages`（別の session でもよい）で 1 回読める。検知できるのは `web` への接続そのものが応答の前に閉じた場合だけ。応答を書き終えたあとで経路の途中（前段の転送 process、client 側の timeout）で失われた場合や、前段が `web` への接続を閉じない場合は、`web` からは届いたものと区別できず、本文は既読のままになる。
- state file が読めない・形式が違うときは起動しない（空の状態で上書きしない）。

## 停止

SIGINT・SIGTERM で、HTTP を閉じ、送信中の配信を待ち、peer を閉じて終了する。配信待ちは state file に残り、次の起動で続きから送る。peer が名前を失って登録し直せないときは exit 1。

## 運用（失効・復旧）

- token の発行と失効は同じ操作で、`AGENT_MESSENGER_WEB_TOKEN` を新しい値にして `web` を再起動する。token は 1 個で、期限や複数 token は無い。確認は、旧 token で 401、新 token で `initialize` が通ること。
- token を替えると principal が変わる。前の token の購読と配信待ちは、読み込み時に動作中の状態から外す（log に `removed N subscription(s) of a principal that no longer has access`）。state file から消えるのは、新 token の側で次に state file を保存したとき（たとえば subscribe）で、それまでに旧 token で起動し直すと購読・配信待ち・secret が state file から戻る。受け手は新 token で subscribe し直す。
- query token の発行・失効も同じで、`AGENT_MESSENGER_WEB_QUERY_TOKEN` を新しい値にして（やめるときは外して）`web` を再起動する。Bearer の token を替えなければ principal は変わらず、購読は残る。確認は、旧 URL で 401、新 URL で `initialize` が通ること。
- 秘密 path も同じで、`AGENT_MESSENGER_WEB_PATH_SECRET` を替えて（やめるときは外して）`web` を再起動する。principal は変わらない。確認は、旧 URL で 404、新 URL で `initialize` が通ること。
- 再起動で失われるのは HTTP session（旧 id は 404。`initialize` からやり直す）と verification cache（次の subscribe で challenge を送り直す）。購読・配信待ち・重複排除の記録は、token が同じなら state file から戻る。
- 期限切れ・410・`events/unsubscribe` のあとに再開するには、新しく subscribe する。過去分は届かない。
- state file が無ければ空の状態で起動する（購読は失われ、受け手が subscribe し直す）。壊れていれば起動しないので、退避するか直してから起動する。
- `DELETE /mcp` の成功は 204。その session だけが終わり、peer と購読は変わらない。
- `web` は送る側なので、`webhook-timestamp` の鮮度は受け手が検査する。

### 公式仕様との差

MCP Events の公式仕様文書（2026-12-23 に取得した写し）と比べた項目は次のとおり。表の項目は仕様の推奨の範囲に合わせた。

| 項目 | 公式仕様 | `web` |
|---|---|---|
| 再送の上限 | 3〜5 回、10〜15 分以内を推奨 | 既定 5 回（最初の送信を含む）。待ちの合計は 15 秒、応答待ち（各最長 10 秒）を足しても約 65 秒。以前の既定は 12 回（待ちの合計 約 18.5 分） |

次の 5 点は仕様に合わせた（対応済み）: capability は `capabilities.extensions["io.modelcontextprotocol/events"]` に `{}` で宣言する（top-level の `events` は無い）／`webhook-id` は配信ごとの `msg_...` で `eventId` から導出しない／callback 検証失敗は `-32027`／購読数の上限は `-32025`（`data` は `{"limit":"subscriptions","max":100}`）／callback の 410 はその配信だけを捨てる。

認証主体の無い `events/subscribe`・`events/unsubscribe` は `-32024`（Forbidden）で断る。HTTP 経由では token の合わない要求が先に 401 で返るので、この code が返るのは dispatcher が principal を渡さなかった場合だけ。

上の表の行と対応済みの 5 点は `packages/client/test/web-events-spec-diff.test.ts` が現在の動作として固定している。動作を変えるときは対応する試験も変える。
