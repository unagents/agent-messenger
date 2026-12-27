# リリース 0.13.0（channel だけの知らせ・broker からの配信・待ちの帳簿）

0.12.3 から、7 パッケージを 0.13.0 に揃えて上げる。基本の流れ（tarball 作成・publish の順序・broker 切替・ロールバック）は `docs/release-0.11.0.md` と `docs/release-0.12.0.md` と同じ。設計の正本は [design/channel-push.md](design/channel-push.md) と [design/peer-watch.md](design/peer-watch.md)、使い方と移行は [channel.md](channel.md)。

## 互換の無い変更

- session への知らせは Claude Code の channel だけになった。session inbox socket（`CLAUDE_CODE_MESSAGING_SOCKET`）への投入は削除した。
- 起動の後に `kind=confirm` の出来事が届き、Claude が `confirm_channel` で答えるまで、他の道具は error（`CHANNEL_UNCONFIRMED`）を返す。確認が済まないまま道具が 3 回呼ばれると client は終わる（終了 code 3）。
- channel の指定なしで起動すると、着信が出ず、道具は `CHANNEL_UNCONFIRMED` を返し、未確認のまま 3 回目で client が終わって `/mcp` に failed と出る。`/mcp` の Reconnect では直らないので、指定つきで起動し直す（[channel.md の 2 節](channel.md#2-指定なしで起動した時)）。
- 環境変数 `AGENT_MESSENGER_DELIVERY` を削除した。
- 環境変数 `CLAUDE_CODE_MESSAGING_TOKEN` を読まなくなった。
- 着信の文（`[agent-messenger] 未読 N 件（from …）`・`message from …`・`ping（from …）`・`peer down（from …）`）は、channel の知らせ（`<channel source=… kind=…>`）の形に変わった。前の文の形を読んで処理していた所は直す必要が在る。
- 道具に `confirm_channel` が増えて 14 個になった。permission の allow の一覧に足す。
- 非対話（`claude -p`、Agent SDK）では channel が登録されないので使えない。
- 新しい client は新しい broker が要る。古い broker（`/events` が無い）には `BROKER_TOO_OLD` の error を返し、broker の再解決を続ける。
- 新しい broker は 0.12 系の client も受ける（`/poll-messages` で今までどおり動く）。

## 新しい機能

- broker からの配信: client は broker の `/events` で着信を受ける（1 秒ごとの polling を廃止）。
- `watch_peer` / `unwatch_peer`: 相手の peer を見張り、落ちたら `peer_down` の知らせを受ける。
- `send_message` の `await_reply: true`: 送信の成功後に同じ相手を `watch_peer` する（待ちの帳簿）。詳細は [usage.md](usage.md)。

## 移る順

1. broker を先に 0.13.0 に上げる（常設・mesh の broker を全て）。0.12 系の client はそのまま動く。
2. 版を固定していない環境は、公開の後の次の起動（cli を固定した環境は、遅くとも 24 時間後の起動）で client が 0.13.0 になる。cli（`@unagents/messenger`）の `mcp` は client の版を環境変数 `AGENT_MESSENGER_CLIENT_SPEC` で決め、無ければ `latest` を取る（`packages/cli/src/config.ts`）。該当するのは、版を指定しない `npx -y @unagents/messenger mcp` の利用者と、cli だけを固定して `AGENT_MESSENGER_CLIENT_SPEC` を付けていない利用者。1 と 3 が済むまでは、cli の版（`@unagents/messenger@0.12.3`）と `AGENT_MESSENGER_CLIENT_SPEC=0.12.3` の両方を固定する。plugin（`plugins/messenger/.mcp.json`）の 0.13.0 は両方を 0.13.0 に固定しているので、plugin を 0.13.0 に更新するのは 4 にあたる（1 と 3 の後にする）。
3. 起動に `--dangerously-load-development-channels server:<MCP server 名>`（plugin の時は `plugin:messenger@agent-messenger`）を付け、messenger の道具（`confirm_channel` を含む）を permission の allow に入れる。
4. client（plugin・`.mcp.json` の版）を 0.13.0 に上げる。

- 新しい library の client を古い broker に繋ぐと、connect は成功するが broker からの配信は来ない（log に `BROKER_TOO_OLD`）。道具を `BROKER_TOO_OLD` で止めるのは MCP の本体だけ。なので library を broker より先に上げない。

## 実測の値

- 送信から channel の知らせまで: 中央値 約 16ms（2026-12-01、linux-x64 の native の client 2 つと localhost の一時の broker で、確認の後に 20 件を送り、送信から受け手の channel の知らせまでを測った。design の 1.1 M8 の値とは測った物が違う）。
- 無通信の時: 15 秒ごとの keepalive だけ。
- 落ちたと判定するまで: 60〜90 秒（0.12 系と変わらない）。
- 瞬断: 0.5 秒から（延ばして最大 10 秒）張り直し、知らせは出ない。
- 古い client との互換（2026-12-02、一時の broker）: 新しい broker は 0.10.0 と 0.12.3 の library の client を受けた（登録、`list_peers`、send の pull と push、`checkMessages`、heartbeat、unregister が通った）。版を申告しない生の HTTP（`/register` → `/send-message` → `/poll-messages` → `/acknowledge-messages` → `/heartbeat` → `/unregister`）も通った。0.11 は測っていない。
