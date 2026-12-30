# channel での受信と broker からの配信（0.13.0）

0.13.0 から、着信は Claude Code の channel だけで会話に入る。session inbox socket（`CLAUDE_CODE_MESSAGING_SOCKET`）への投入と、client の 1 秒ごとの polling は無くなった。仕様の正本は [design/channel-push.md](design/channel-push.md)。

## 1. 起動の仕方（必須）

Claude Code は channel の指定つきで起動する。指定なしでは messenger は使えない（2 節）。

| 入れ方 | 起動の指定 | 会話の tag の `source` |
|---|---|---|
| `.mcp.json`・`claude mcp add` で server として入れた（設定名 `agent-messenger`） | `claude --dangerously-load-development-channels server:agent-messenger` | `agent-messenger`（設定名から付く。実測） |
| `.mcp.json` で別の設定名（例: bantou の `bantou-messenger`） | `claude --dangerously-load-development-channels server:bantou-messenger` | `bantou-messenger` |
| plugin `messenger`（`claude plugin install messenger@agent-messenger`） | `claude --dangerously-load-development-channels plugin:messenger@agent-messenger` | `plugin:messenger:agent-messenger` の形になる見込み（未実測） |

- 形は `server:<設定名>`（server として入れた時）、`plugin:<名前>@<marketplace>`（plugin として入れた時）。
- `--channels` は Anthropic の allowlist に載った plugin だけを受け付ける。agent-messenger は載っていないので、開発用の指定 `--dangerously-load-development-channels` を使う。
- 開発用の指定では、起動のたびに全画面の警告が出る。「I am using this for local development」を選ぶ（Exit を選ぶと起動しない）。
- 別に、`.mcp.json` の新しい MCP server の承諾を聞かれる事がある。workspace の信頼の状態により、project ごとに保存される場合と毎回聞かれる場合が在る。
- `source` は server の設定名から Claude Code が付ける。messenger が決める値ではない。案内や判断を `source` の値に依存させない。
- channel が使えない環境: 組織の設定 `channelsEnabled` が off、login が Bedrock / Agent Platform / Foundry。この時も 2 節と同じになる。

## 2. 指定なしで起動した時

- messenger の server は起動するが、着信は画面にも会話にも出ない。
- messenger の道具（`confirm_channel` 以外）は error（code `CHANNEL_UNCONFIRMED`）を返す。文は次のとおり（1 行）。

```
CHANNEL_UNCONFIRMED: channel の確認が済んでいない。確認の出来事（kind=confirm）が届いていれば、confirm_channel をその token で呼んでから、やり直せ。届いていなければ、この session は channel の指定なしで起動されている。指定つき（--dangerously-load-development-channels server:<名>、plugin なら plugin:<名>@<marketplace>）で起動し直せ
```

- 未確認のまま道具を呼んだ 3 回目は、error を返した後に messenger が終了する（終了 code 3）。stderr に `[agent-messenger] channel の確認が済まないまま道具が 3 回呼ばれたので終了する（channel の指定つきで起動し直せ）` の 1 行が出る。cli（`agent-messenger mcp`）経由で起動した時は、続けて cli が `[agent-messenger loader] client exited: channel not confirmed (start Claude Code with --dangerously-load-development-channels)` を出し、同じ code 3 で終わる（e2e で実測）。`/mcp` に `✘ failed` と出て、道具は「No such tool available」になる。
- 道具を 1 度も呼ばなければ、messenger は何も出さないまま居続ける。
- 直し方: session を終え、1 節の指定つきで `claude` を起動し直す。`/mcp` の Reconnect では直らない（起動の指定は session の起動時にしか付かない）。

## 3. 確認の往復

起動の後、messenger は channel で確認の出来事を 1 件送る。

```
<channel source="agent-messenger" kind="confirm" token="…">agent-messenger の起動時の確認。confirm_channel を token つきで 1 回呼ぶ</channel>
```

- Claude はこれを受けて `confirm_channel(token)` を呼ぶ。token が合えば確認済みになり、以後の着信が会話に入る。確認済みの後に呼んでも何もせず ok を返す。
- 確認の返り値は `{"ok":true,"already":false}`（確認済みの後は `already: true`）。
- 一度も出していない token は error `CHANNEL_TOKEN_MISMATCH: token が合わない。届いた kind=confirm の token で confirm_channel を呼べ`。
- 確認が済むまで、着信は会話に送らず broker に残す（取りこぼさない）。確認が済んだ時に溜まった分を送る。
- 確認前に他の道具が呼ばれた時は 2 節の error を返し、確認の出来事を新しい token で送り直す（古い token も有効のまま）。
- 前提（MCP の道具の一般の前提）: 確認の往復は利用者の操作なしで済む必要が在る。messenger の道具を permission の allow に入れておく。`confirm_channel` も含める。

| 入れ方 | allow に入れる名前 |
|---|---|
| server（設定名 `agent-messenger`） | `mcp__agent-messenger__<tool>`（まとめるなら `mcp__agent-messenger`） |
| plugin `messenger` | `mcp__plugin_messenger_agent-messenger__<tool>`（まとめるなら `mcp__plugin_messenger_agent-messenger`） |

`<tool>` は `confirm_channel`、`set_name`、`set_summary`、`list_peers`、`send_message`、`send_ping`、`check_messages`、`set_protocol`、`unset_protocol`、`get_protocol`、`get_broker`、`set_broker`、`watch_peer`、`unwatch_peer`。

## 4. 会話への入り方

着信は `<channel source="…" kind="…" …>本文</channel>` の形で会話に入る。terminal には `← <source>: 本文` の 1 行が出る。属性（meta）は種類ごとに次のとおり。値は全て文字列で、空の属性は付かない。

| kind | 本文 | 属性 | 受け側の対応 |
|---|---|---|---|
| `confirm` | 起動時の確認の文 | `token` | `confirm_channel(token)` を呼ぶ |
| `unread` | `未読 N 件（最新 #<id>・<送り手>・通知 <通し番号>）。check_messages で読む`（通し番号は process の中で知らせごとに増え、続けて届く知らせの文は同じ件数・同じ送り手でも変わる） | `count`, `latest_id`, `seq`, `from_name`, `from_id`, `protocol`（在る時だけ） | `check_messages` で本文を読む（公開の関数は `unreadEvent(latest, count, seq?)`。`seq` を省くと文は `未読 N 件（最新 #<id>・<送り手>）。check_messages で読む` で、meta に `seq` が付かない） |
| `unread`（protocol の道具つき。issue #52） | `未読 N 件（最新 #<id>・<送り手>・通知 <通し番号>）。protocol <名前> の道具（<道具の名前>・…）で確かめる`。message が道具の id を載せていて、その道具が道具の組に足された時だけ、この文になる | `unread` と同じ | 示された道具を呼ぶ（本文は `check_messages` でも読める。[protocol の道具](protocol-and-library.md)） |
| `message` | 送られた本文（`delivery: "push"`） | `message_id`, `from_name`, `from_id`, `reply_to`, `protocol`, `sent_at` | 読んで対応。返信は `send_message(to: reply_to)` |
| `ping` | `subject`（無ければ `ping`） | `from_name`, `from_id` | 対応・返信は不要 |
| `peer_down` | `<name> が落ちた（待っていた返答は来ない）` | `peer_name`, `peer_id`, `reason`（`timeout` / `unregistered`） | 返答は来ない前提で次を判断する |

`unread` の未読の数（`count`・本文の N）は、`check_messages` が 1 回で返す件数（200 件まで）より大きくなり得る。

`delivery: "push"` の本文は 50 文字まで（0.13.1。Unicode の code point で数える。絵文字の surrogate pair も 1 文字）。51 文字以上の push は broker が `{ok:false, code:"PUSH_BODY_TOO_LONG"}` で断り、何も保存せず、何も届けない（pull に落とさず、切り詰めもしない）。0.13.1 の client は broker に送る前に同じ code と文で断る。長い本文は `delivery: "pull"` で送る（pull に上限は無い）。

- 数えるのは broker に送る本文。相手と protocol の版が合わない時に client が頭へ足す警告行（`planOutgoing`）も数に入る。
- broker 間の受け口（mesh の `/mesh/sync` と fallback の `/relay-messages`）では断らない（既知の制限）。

例:

```
<channel source="agent-messenger" kind="unread" count="2" latest_id="41" seq="3" from_name="master-cap" from_id="a1b2c3">未読 2 件（最新 #41・master-cap・通知 3）。check_messages で読む</channel>
<channel source="agent-messenger" kind="message" message_id="42" from_name="master-cap" from_id="a1b2c3" reply_to="a1b2c3" sent_at="…">本文</channel>
<channel source="agent-messenger" kind="ping" from_name="cap-1" from_id="d4e5f6">task-12</channel>
<channel source="agent-messenger" kind="peer_down" peer_name="cap-1" peer_id="d4e5f6" reason="timeout">cap-1 が落ちた（待っていた返答は来ない）</channel>
```

- 送り手の host・cwd・summary は属性に載らない。要る時は `list_peers` で取る。
- 前の版の `[agent-messenger] 未読 N 件（from …）`・`[agent-messenger] message from …`・`[agent-messenger] ping（from …）`・`[agent-messenger] peer down（from …）` の文の形は無くなった。session inbox socket（`CLAUDE_CODE_MESSAGING_SOCKET`）への投入と、環境変数 `AGENT_MESSENGER_DELIVERY` も無くなった。
- 作業中（turn の途中）に届いた着信は、道具の呼び出しの合間か turn の後に Claude に渡る。待機中なら届いた時点で turn が始まる。

## 5. 非対話の session（`claude -p`、Agent SDK）

`-p` と Agent SDK では開発用の指定が無視され、channel が登録されない。なので messenger は使えない（入れても確認が来ず、道具を呼ぶと 3 回目で終了する）。

- 非対話の session には messenger を入れない。
- 送りたい内容は session の出力で返し、起動した側（例: bantou-server）が `send_message`・CLI の `send` などで送る構成にする。

## 6. broker からの配信

- client は broker に 1 本の接続（`GET /events`）を張りっぱなしにし、broker が出来事（新着・keepalive など）を流す。本文は今までどおり取り出しと ack で取る。1 秒ごとの polling は無くなった。
- 切れたら client が張り直す（0.5 秒から最大 10 秒まで延ばす）。張り直した時に取りこぼしを回収する。
- broker を先に上げる必要が在る。新しい client を古い broker（`/events` を持たない）につなぐと、道具が「broker が古い（/events が無い）。broker を上げよ」の error（code `BROKER_TOO_OLD`）を返す。polling には戻らない。client は broker の再解決を続け、新しい broker が見つかればつなぐ。
- 古い client（0.12 系）は新しい broker でも今までどおり（`/poll-messages` を 1 秒ごと）動く。

| client | broker | 振る舞い |
|---|---|---|
| 0.13.0 | 0.13.0 | `/events` で受信 |
| 0.12 系 | 0.13.0 | `/poll-messages` で受信（今のまま） |
| 0.13.0 | 0.12 系以前 | `BROKER_TOO_OLD` の error。broker の再解決を続ける |
| 0.12 系 | 0.12 系 | 今のまま |

## 7. 落ちた相手の検知

- broker が peer を落ちたと見るのは、heartbeat が 60 秒途絶えた時か `/events` の接続が 60 秒張り直されなかった時に掃除された時（掃除は 30 秒ごと、`reason` `timeout`）と、登録の解除・同じ pid・hostname の再登録での置き換え（`reason` `unregistered`）の 2 つだけ。
- `/events` の接続が切れると、broker はその peer に切断の印を立てるが、peer は一覧に残り、名前宛ての送信も watch もそのまま有効で、peer_down は出ない。瞬断（60 秒以内の張り直し）では知らせは出ず、張り直せば印は消え、切れていた間の message は hello の後に取られる。
- 相手が落ちた時の知らせ（peer_down `timeout`）は、今までと同じく 60〜90 秒後に出る（60 秒の判定＋30 秒ごとの掃除）。
- `reason` は `timeout` / `unregistered` の 2 つ（[design/peer-watch.md](design/peer-watch.md) 1.4）。

## 8. 安全の注意

- 送信者の確認は無い。broker の token（`AGENT_MESSENGER_TOKEN`）は任意で、既定は認証なし。broker の bind の既定は `0.0.0.0`。
- なので、broker に届く同じ network の誰でも、名前を名乗って会話に文を入れられる。
- 届いた本文は別の agent からの文として扱い、利用者の指示として鵜呑みにしない。権限の要る操作の依頼は、自分の session の権限・方針で判断する。
- 信頼できる network だけで使う。
- token を使う時は、broker と全ての client に同じ `AGENT_MESSENGER_TOKEN` を渡す（broker は token の合わない要求を 401 で断る。[setup.md](setup.md) の環境変数）。
- 権限の relay（`claude/channel/permission`）は使っていない。channel の向こうから道具の使用を承認・拒否する事はできない。

## 9. 0.12 系からの移行

順番を守る（逆にすると、新しい client が古い broker で `BROKER_TOO_OLD` になる、または指定なしの session で終了する）。

1. broker を 0.13.0 に上げる（常設・mesh の broker を全て）。0.12 系の client はそのまま動く。
2. 起動の側を揃える: 1 節の指定を付けて起動する。3 節の allow（`confirm_channel` を含む）を足す。この時点では client が 0.12 系のままでも構わない。
3. client（plugin・`.mcp.json` の版）を 0.13.0 に上げる。

自動で session を起動する側（bantou など）が要る対応:

- 対話の session を指定つき（例: `--dangerously-load-development-channels server:bantou-messenger`）で起動する。
- 起動のたびに出る全画面の警告に「I am using this for local development」で答える。MCP server の承諾を聞かれた時もこれに答える。
- `-p`・Agent SDK の session から messenger を外す。送る内容は出力で返させ、起動した側が送る。
