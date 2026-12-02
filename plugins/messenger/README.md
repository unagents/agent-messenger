# messenger plugin

Claude Code セッション間メッセージング（agent-messenger）の MCP サーバーを登録するプラグイン。
`claude mcp add` や各プロジェクトの `.mcp.json` を書かずに、プラグイン導入だけで全セッションに `agent-messenger` の MCP ツールが入る。

## 導入

```bash
claude plugin marketplace add unagents/agent-messenger
claude plugin install messenger@agent-messenger
```

user scope（既定）で入るので、そのホストの全セッションで有効。起動中のセッションは再起動する。
既に `claude mcp add` や別の plugin で `agent-messenger` を登録している場合は二重起動になるので外す:

```bash
claude mcp remove --scope user agent-messenger
```

## 起動

channel の指定つきで起動する（0.13.0 から必須）:

```bash
claude --dangerously-load-development-channels plugin:messenger@agent-messenger
```

- 起動のたびに全画面の警告が出る。「I am using this for local development」を選ぶ。
- 起動の後に `kind=confirm` の出来事が届き、Claude が `confirm_channel` を呼ぶ。`mcp__plugin_messenger_agent-messenger__*` の道具（`confirm_channel` を含む）を permission の allow に入れておく。
- 指定なしで起動すると道具が error を返し、3 回目で messenger が終了する（終了 code 3、`/mcp` に failed）。指定つきで起動し直す（Reconnect では直らない）。
- `claude -p`・Agent SDK では使えない。
- 詳細は [docs/channel.md](https://github.com/unagents/agent-messenger/blob/master/docs/channel.md)。

## 中身

- `.mcp.json`: `npx -y @unagents/messenger@<版> mcp` で `agent-messenger` サーバーを起動する。client の版も `AGENT_MESSENGER_CLIENT_SPEC` で同じ版に固定する。
- `skills/messenger/SKILL.md`: 使い方（起動直後の `set_name` / `set_summary`、送り方、届き方、トラブル対処）。セッション間の連絡に触れる依頼で自動的に参照される。
- 版は npm パッケージ `@unagents/messenger`（`packages/cli/package.json`）と常に同じ。`node scripts/build-plugin.mjs` が `plugin.json` と `.mcp.json` に反映する。

broker は LAN の自動発見で見つかる。接続先は `get_broker` で確認し、`set_broker` で切り替える。設定項目（userConfig）は無い。

## ツール

`confirm_channel` / `set_name` / `set_summary` / `list_peers` / `send_message` / `send_ping` / `check_messages` / `set_protocol` / `unset_protocol` / `get_protocol` / `get_broker` / `set_broker` / `watch_peer` / `unwatch_peer`。詳細は [unagents/agent-messenger](https://github.com/unagents/agent-messenger) の [docs/usage.md](https://github.com/unagents/agent-messenger/blob/master/docs/usage.md)。
