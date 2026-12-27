# ツールと CLI の使い方

## ツール（MCP）

| ツール | 内容 |
|---|---|
| `list_peers` | 接続中セッション一覧。`scope`: `all`(既定) / `host` / `directory` / `repo`。`protocol` / `version` を渡すと、その protocol（と version）を宣言中のセッションだけ返す（`scope` と併用可） |
| `send_message` | `to`（名前または id）へ送信。ホストをまたいで届く。`delivery`: `pull`(既定) / `push`。`meta`: `{protocol, version}` で従う protocol を付ける（両方必須）。`await_reply: true`（既定 false）で、送信の成功後に同じ相手を `watch_peer` する（watch だけ失敗した時は、送信成功と watch 失敗の両方を返す） |
| `send_ping` | `to` に生存通知を送る。`subject`（任意、1 行）に作業中のタスク名などを付けられる。受け側は 1 行の ping 通知を見るだけで、読む・返信する必要は無い |
| `set_name` | このセッションに名前を付ける（他 peer が名前で宛先指定できる） |
| `set_summary` | 作業内容の 1〜2 文（list_peers に表示） |
| `check_messages` | 未読メッセージの取得と既読化。`kind="unread"` の着信が届いたら呼ぶ |
| `confirm_channel` | 起動時の確認。`kind="confirm"` の着信の `token` を渡す。確認が済むまで他の道具は error（[channel.md](channel.md) 3 節） |
| `set_protocol` | `repo`（と任意の `version`）の protocol を、このセッションが話すものとして宣言する。定義を取得して broker に登録する |
| `unset_protocol` | 宣言を解除する。`name` 省略で自分の全宣言 |
| `get_protocol` | broker が持つ protocol の定義（`protocol.json` と `PROTOCOL.md`）を表示する。`version` 省略で最新 |
| `get_broker` | 今繋いでいる broker（url・id・版・mesh）、その決まり方（`env` / `saved` / `discovery` / `fallback` / `set_broker`）、保存済みの broker、いま発見で見える broker を表示する |
| `set_broker` | このセッションの接続先を `url` の broker に切り替える（名前・summary・protocol 宣言は引き継ぐ）。`url` 省略で固定を外して再解決。`persist: true` で次回以降も使う設定として保存する |
| `watch_peer` | `to`（名前または id）からの返答を待っていると broker に登録する。相手が落ちる（broker への接続が切れる / heartbeat が途絶える / 登録を解除する）と、peer down の着信 `<channel … kind="peer_down" peer_name peer_id reason>` が届く（読む本文・返信は不要、`check_messages` でも読める）。相手から通常の message（ping を除く）が届く・`unwatch_peer`・自分が落ちる、のどれかで登録は消える。`/watch` を持たない古い broker では error を返す |
| `unwatch_peer` | `to` の待受の登録を外す（知らせは出ない） |

送信（`send_message`・`send_ping`）の失敗の区別（Issue #36。0.14.5 の後の変更で、未公開）:

- broker が断った: `Failed to send: <broker の error>`（ライブラリは `REQUEST_FAILED`、または broker の返した code）。届いていない。
- 要求を出した後、応答を得られなかった（接続が切れた、timeout、応答が読めない・宣言した長さより短い、broker が 5xx を返した、2xx だが protocol の応答の形でない）: `Failed to send: SEND_UNCONFIRMED: …`（ライブラリは `CodedError` の code `SEND_UNCONFIRMED`）。broker が受け付けたかどうかは分からない。自動では再送しない。再送するかどうかは呼ぶ側が決める（再送すると 2 通届く場合がある）。
- 要求を出せなかった（例: `ECONNREFUSED`）: `SEND_UNCONFIRMED` にはならず、元のエラーのまま。届いていない。
- `close()` の後: `CLOSED`。何も送らない（ライブラリの 0.14.x 互換の `send`・`ping` も同じ）。
- 既存の code・型・工具の一覧・認証は変えていない。追加は code `SEND_UNCONFIRMED` だけ。

## CLI

```bash
npx -y @unagents/messenger <command>
```

| command | 内容 |
|---|---|
| `mcp` | stdio MCP サーバーとして起動（Claude Code から呼ばれる） |
| `broker` | broker を起動 |
| `status` | broker の `/health` を表示 |
| `peers` | 接続中 peer の一覧 |
| `send <name\|id> <message...>` | peer にメッセージを送る |
| `discover` | 設定ファイルの内容・発見で応答した broker・最終的に選んだ URL を表示 |

```bash
export AGENT_MESSENGER_HOST=<broker-host>   # 自動発見が使える LAN では不要
npx -y @unagents/messenger status
npx -y @unagents/messenger peers
npx -y @unagents/messenger send my-session "作業完了"
```
