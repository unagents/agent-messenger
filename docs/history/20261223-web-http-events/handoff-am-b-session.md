# AM-B 引継ぎ（Issue #3・#12: 既存 HTTP session の再接続・Events の受入条件）

`task.md` はメインだけが編集するので、この作業（担当名 jai-AM-B）の状況はこの文書に書く。Issue #11 の AM-B の引継ぎ（`issue-11-am-b.md`）とは別の作業。

## 2026-12-24 07:14 JST 時点（最新）: 最小修正 1 件と再接続の試験を local commit。push・PR は未実施

- worktree `wt-am-b`、branch `feat/messenger-resume-b-session`、基点 `f481e02`（`feature/web-http-events-resume` に含まれる commit）。
- 統合は AM-A。認証の入口（Bearer の検査）、常設 broker、実際の経路、稼働中の process、秘密の file には触れていない。新しい Issue は起こしていない。
- commit の SHA はこの節の末尾の「commit」を参照。

### 実施内容

1. `packages/client/src/hosts/web.ts`（`tools/call` の handler、3 行追加・2 行削除）: HTTP の要求の abort signal（`ctx.signal`）を `registry.call` へ渡すようにした。
2. `packages/client/test/web-reconnect.test.ts`（新規、5 件）: 合成 fixture（loopback の broker、`startWeb`、stdio の送信元 2 つ、loopback の webhook 受け口）で切断・再接続・未読回収・重複・誤配信を固定した。
3. `docs/web.md`「重複・取りこぼし」に、応答前に切断された `check_messages` の扱いと、サーバー側で区別できない場合を 1 項目追記した。

### 確認できた事実（親が source と実行結果で確かめたもの）

- 修正前、`hosts/web.ts` は `registry.call(name, args)` を signal なしで呼んでいた。`web/http.ts` は client が応答前に切ると AbortController を abort して dispatcher へ渡すが、道具までは届いていなかった。`registry.call` は `opts.signal` を受け取り（`core/src/tools/registry.ts:48-50`）、`check_messages` は abort 済みなら取り出した分を `inbox.restore` で未読へ戻す（`core/src/tools/defs.ts:290-295`）。stdio 側（`core/src/attach.ts:243`）は signal を渡している。
- 修正前の実測: 未読 1 通の状態で `check_messages` の要求を書いた直後に socket を destroy すると、新しい session ではその本文が読めなかった（5 通 × 3 回の実行で 15 回とも 0）。
- 修正後の実測: 同じ操作で、新しい session の 1 回目の `check_messages` に 1 回出て、2 回目には出ない（5 通 × 3 回の実行で 15 回とも 1）。event の受理は message ごとに 1 回、peer の数と購読の数は変わらない。
- 試験が固定したその他の動作（修正の前後で同じ）:
  - `DELETE` 後と `web` の再起動後、旧 session id は 404。再 `initialize` は新しい id。未読は新しい session で 1 回だけ読める。peer の数と購読の数は前と同じ。
  - session が無い間に同じ送信元から届いた 3 通は、再接続後の 1 回目の `check_messages` に送信順で 1 回ずつ出る。
  - `web` の再起動をまたぐ再送でも `eventId` と `webhook-id` は同じで、受理は 1 回。
  - 別の token は 401、存在しない session id は 404、id なしは 400。どれも未読を減らさない。from で絞った購読の受け口へ、別の送信元の event は行かない（再接続の後も）。

### サーバー側では保証できない点

- 応答を書き終えたあとで経路の途中（入口の転送 process、client 側の timeout）で失われた `check_messages` の本文。`web` からは届いたものと区別できず、既読のままになる。
- 入口の転送 process が、client の切断を受けても `web` への接続を閉じない場合。`web` は切断を検知できないので、今回の修正は効かない。転送 process の動作は未確認（AM-A の担当範囲）。
- 404 のあとの再 `initialize` は client 次第。サーバーは 404 を返すだけ。
- 購読が無い間の着信は event にならない。受け手の重複排除は `webhook-id`（5000 件より古い着信の再 publish では `eventId`）に頼る。どちらも `docs/web.md` に記載済み。
- heartbeat が途絶えて broker が peer を消した間の着信（`docs/web.md` に記載済み）。

### 委任した調査（Sonnet）の報告。親は再確認していない

- broker への要求の timeout は 1 要求 5000 ms（`core` の `broker.ts:152`）、`/events` の再接続は 500〜10000 ms、keepalive の途絶は 30 秒。`web` の source に約 3 分に当たる待ちの定数は見つからなかった。06:47 の timeout の原因は未確定のまま。
- `web/http.ts` は `requestTimeout`・`headersTimeout`・`keepAliveTimeout` を設定していない（node の既定のまま）。
- session の生成・`DELETE`・失効と、400・401・404 の応答は log に出ない。`web` にアクセスログは無い。
- 名前を失った場合（NAME_TAKEN）は `Re-registration failed, stopped: ...` を出して exit 1。NAME_PENDING は待って再送する。

### 再発時の最短の切り分け（06:47 型の MCP timeout）

1. その時刻の前後の `web` の stderr を読む。
   - `web: MCP (Streamable HTTP) on ...` が出ていれば `web` の再起動。以後、旧 session id は 404 になる。
   - `state: reconnecting`、`No line from /events for 30000 ms`、`Broker ... unreachable`、`Re-resolving broker`、`Registered as peer <id>` があれば `web` と broker の再接続。
   - `web: request failed: ...` があれば `web` の中の 500。
2. 何も無ければ `GET /health` が 200 かを見て、入口の転送 process の log で 404・5xx・timeout を見る。
3. `web` の log だけでは区別できないもの: client 側の session 失効（404）と、client 側の timeout。どちらも `web` は log を出さない。転送 process か client 側の記録が要る。

### 変更ファイル

- `packages/client/src/hosts/web.ts`
- `packages/client/test/web-reconnect.test.ts`（新規）
- `docs/web.md`
- `docs/history/20261223-web-http-events/handoff-am-b-session.md`（この文書、新規）

### 検証

- macOS arm64、node v24.16.0、`wt-am-b` で `npm run build` 済み（rc=0）。
- `packages/client` で `npx vitest run test/web-reconnect.test.ts` を 3 回: 3 回とも rc=0、5 件合格、各約 3.7 秒。
- `npx vitest run` で web 関連 6 file（`web-reconnect`・`web-e2e`・`web-http`・`web-events`・`web-events-gap`・`web-webhook`）: 86 件合格、7.9 秒。
- `npx tsgo -p tsconfig.json`（`packages/client`）: rc=0。
- 試験のあと、残った process と `.scratch/` の一時 dir は無かった。
- 注意: `wt-am-b` の `node_modules` は `wt-resume-int`（同じ commit `f481e02`、変更なし）への symlink。追跡していない。package 名での import は `wt-resume-int` 側の dist に解決されることがある。今回変更した `hosts/web.ts` は試験が相対 path で直接読む。

### 未実施

- 全 workspace の `npm test`、Linux での実行、独立レビュー。
- broker を止めて同じ port で上げ直す場面の試験（止まっている間の `tools/call` が何秒で返るか）。
- 入口の転送 process を挟んだ切断の実測（転送 process が `web` への接続を閉じるか）。
- 実際の経路・本物の HTTP MCP client での確認。
- signal を渡したことによる `check_messages` 以外の道具への影響の個別の試験。abort されると呼び出しは取り消しの結果で終わるが、応答を読む相手はいない。`send_message` が broker に届いたあとで abort された場合、送信そのものは取り消されない（source の読み取りによる。試験はしていない）。

### 提案（未実装。`web/http.ts` は認証の入口と同じ file なので AM-A の判断）

- session の失効と 404 を log に 1 行出す（session id は先頭数文字だけ）。上の切り分けの 3 が `web` の log で区別できるようになる。

### 残作業と再開手順

1. `git -C wt-am-b log --oneline -3` で local commit を確かめる。
2. push は GitHub へ直接だけ行う（local の `origin` は Gitea の mirror。`handoff-am-d.md` の 23:18 JST の節と `resume-a.md` の push 前の確認手順に従う）。PR 先は `feature/web-http-events-resume`。push・PR の実施状況は、この節より新しい節があればそちらが正しい。
3. AM-A へ PR 番号と SHA、上の切り分けを渡す。

### commit

- この文書と同じ commit。SHA は `git log --oneline -1 -- packages/client/test/web-reconnect.test.ts` で読む。
