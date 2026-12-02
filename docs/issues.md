# 既知の課題

## 1. 全セッションが stdio で MCP サーバーを起動する必要がある（緩和済み、未解決）

- Claude Code の MCP は stdio 方式だとセッションごとに `agent-messenger mcp` プロセスが 1 つ立つ。`npx` 経由だと起動のたびに Gitea へ問い合わせが走る。
- 0.13.0 から、受信配信は channel だけになった（session inbox socket による緩和は廃止）。起動は `--dangerously-load-development-channels` の指定つきが必須で、起動のたびに全画面の警告に答える必要が在る（[channel.md](channel.md)）。
- 残る課題:
  - セッションごとのプロセスそのものは残る。channel は stdio transport が必須なので、broker 側の Streamable HTTP の MCP エンドポイントには移せない。stdio のままが妥当。
  - `claude -p`・Agent SDK では channel が登録されないので messenger を使えない。送る内容は出力で返し、起動した側が送る。
  - agent-messenger は channel の allowlist に載っていないので、開発用の指定（と毎回の警告）が要る。

## 2. 認証トークン未設定

- 現在の broker（192.168.1.202:7901）はトークン無しで LAN 内公開。`AGENT_MESSENGER_TOKEN` を broker と全クライアントに配布して有効化する手順が未整備。
- 送信者の確認は無い。同じ network から broker に届く誰でも、channel を通して会話に文を入れられる（[channel.md](channel.md) 8 節）。

## 3. セッション名の自動付与

- Claude Code の `/rename` 名は MCP サーバーから取得できない。名前は `AGENT_MESSENGER_NAME`（プロジェクトの `.mcp.json`）か `set_name` ツールで付ける。

## 4. broker の常駐化

- systemd user unit 案を `deploy/agent-messenger-broker.service` に置いた。有効化はユーザー操作（cap の分類器で `Unauthorized Persistence` として拒否される）。現状は tmux セッション `am-broker` で稼働。
