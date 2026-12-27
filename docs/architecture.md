# アーキテクチャ

## パッケージ構成（`packages/`）

| ディレクトリ | パッケージ | 内容 |
|---|---|---|
| `cli/` | `@unagents/messenger` | `npx -y @unagents/messenger <command>` の入口（citty）。broker / client を npm registry から取得して `~/.agent-messenger/pkgs/` にキャッシュし、起動する |
| `broker/` | `@unagents/messenger-broker` | 1 台に 1 つ動かす HTTP デーモン（h3 + listhen、node）。peer の登録とメッセージ中継。状態は `~/.agent-messenger/broker.json` |
| `client/` | `@unagents/messenger-client` | Claude Code セッションごとに起動する stdio MCP サーバー（node 版、runtime 依存ゼロ）。broker に登録し、ツールを提供し、受信メッセージをセッションへ投入する。ライブラリとしても使える |
| `client-darwin-arm64/` `client-linux-x64/` | `@unagents/messenger-client-<platform>-<arch>` | client のネイティブ実行ファイル（PerryTS で `client/src/main.ts` を compile）。`os` / `cpu` 付き。CLI の `mcp` はこれが取得できればこちらを使い、無ければ node 版に落ちる |
| `protocol/` | `@unagents/messenger-protocol` | broker HTTP API・`/events` の出来事・UDP 発見の型と定数。broker の runtime 依存、client / cli は型のみ参照 |
| `nuxt/` | `@unagents/messenger-nuxt` | Nuxt 4 module。Nuxt サーバー 1 つを 1 peer として broker に接続する |

`client/` は同じ core・同じツール定義を 2 つの transport で出す。`dist/main.mjs`（CLI の `mcp`）が stdio、`dist/web.mjs`（CLI の `web`）が Streamable HTTP。`web` は stdio の process を起こして中継するのではなく、MCP の共通ディスパッチャ（`src/mcp.ts` の `createMcpDispatcher`）に HTTP の受け口（`src/web/http.ts`）を付ける。詳細は [web.md](web.md)。

全パッケージは npmjs に同じ版番号で公開する。`plugins/messenger/` は Claude Code プラグイン（MCP 登録 + 使い方 skill）で、版は `@unagents/messenger` と常に同じ。

`legacy/`（`src/` `bin/` `loader/` `test/`）は 0.4.0 までの JavaScript 実装。client / broker の互換テストと protocol の定数突き合わせが参照する。ビルド・配布の対象外。

## 配信の仕組み

0.13.0 から（詳細は [channel.md](channel.md)、正本は [design/channel-push.md](design/channel-push.md)）:

1. mcp は broker に `GET /events` の接続を 1 本張りっぱなしにし、broker が出来事（新着・keepalive 15 秒ごと）を流す。切れたら 0.5 秒から最大 10 秒で張り直し、張り直しのたびに取りこぼしを回収する。定期の polling はしない。
2. 新着の出来事を受けたら、本文を `/get-buffered-messages` で取る。
3. 起動時の確認の往復（channel の `kind=confirm` → Claude が `confirm_channel`）が済んだ後、channel 通知（`notifications/claude/channel`）で会話に入れ、書込の時点で ack する。確認前は送らず broker に残す。
4. `kind=unread` の知らせの本文は `check_messages` で取り出す。
5. heartbeat は 15 秒ごと。60 秒途絶えた peer は broker から消える（未配信メッセージも破棄）。`/events` の接続が切れた peer には切断の印を付け、60 秒のうちに張り直されなければ落ちたと見る（timeout）。瞬断で張り直せば何も起きない。
6. 0.12 系の client は今までどおり 1 秒ごとの `/poll-messages` で受け取る（新しい broker も受け付ける）。

同一マシン内のセッション間は Claude Code 標準の cross-session messaging（`SendMessage` / `ListAgents`、`/list-agents`）でも送れる。agent-messenger が要るのはホストをまたぐ場合（Remote Control を使わない構成）。
