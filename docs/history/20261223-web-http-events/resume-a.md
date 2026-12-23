# 引継ぎ: AM-A（Issue #7・#9）再開分

旧 PR #4 は closed・未 merge、旧 branch は消失。この文書は再開後の AM-A の作業記録で、旧経緯は同じ dir の `task.md`（編集しない）にある。実 URL・実ホスト名・token はここに書かない。

## 2026-12-23 20:40 JST 時点（最新）

### branch / worktree

- 固定候補: `2f12789e6687cd05399e2caadef7c2b17b911395`（master 側の基点 `6da675d5f53ddfedfdd450aac5dbb639f867eb6d`。GitHub の master は基点から進んでいない）。
- 新統合 branch: `feature/web-http-events-resume`（GitHub 上で固定候補を指すことを確認。統合担当は AM-A のみ）。
- 作業 branch: `feat/messenger-resume-a`（worktree `wt-resume-a`）。PR 先は `feature/web-http-events-resume`。
- 子 PR: #13（open、未 merge。最初の commit は `4cb8ac6`）。統合 branch は固定候補のまま。
- Issue #9 に「Sam 宛・AM-A」の照会を記録済み（対象の実セッションの指定、短期 token の発行と受け渡し、実セッションへの経路案の承認）。返答待ち。

### 実施内容と確認できた事実

1. 隔離 relay の再現スクリプトと手順書を新規追加した（`scripts/web-relay/`、`docs/web-relay.md`）。草案は委譲（claude-sonnet-5-5）、AM-A が全文を読み、新しい作業 dir で最初から流し直した。
2. 流し直しの実測（macOS arm64、loopback、既定 port、作業 dir は git 管理外の `.scratch/relay-a2/`）。全工程 rc=0。
   - pack（protocol・broker・client・cli）→ start → verify (1)〜(9) 全 PASS（token なし 401、誤 token 401、initialize、tools/list、list_peers、send_message、nonce つき echo、DELETE 204、終了後 404）。
   - token 入れ替え → verify `--rotated` (10/a)(10/b)(10/3)〜(10/9) 全 PASS（旧 token 401）。
   - イベント fixture E0〜E11 全 PASS（events/list、subscribe、署名つき verification、webhook 1 件、HMAC・timestamp・eventId、event に本文なし、check_messages で本文、unsubscribe、解除後は届かない）。
   - stop 後、試験用 port の listen は 0。token 3 種（現行・失効済み・broker）は `.out`・`.log`・state file のどれにも出ていない。
3. 既存の隔離 relay（常設側）は読み取りだけ。実測の前後で health は 200、listen pid は不変。失効済みの旧 token 2 個は loopback で 401。既存の隔離 HTTPS 経路は稼働中で、公開側の health は 200、token なしの POST /mcp は 401。
4. 旧 PR #8（head `76482c8`）と固定候補の照合（委譲、読み取り）: commit は固定候補の祖先ではない。`web-webhook.test.ts` は完全一致。`docs/web.md` と `web-events.test.ts` は同じ趣旨を別の書き方で含む。`web-events.test.ts` の PR #8 側の追加行のうち約 40 行は行単位では一致せず、assertion 単位で同等かは未確認（AM-D の #12 1.1 と照合する）。

5. `npm test` 全体（20:50 JST 追記。`fac82ce`、macOS arm64、`CI` なし、1 回）: rc=0、失敗 0 件。broker 225、messenger 38、client 507、core 113、nuxt 78、protocol 44。旧 PR #4 で時々落ちた mesh の試験はこの 1 回では落ちていない（1 回だけなので、解消の根拠にはならない）。既存の隔離 relay の health・listen pid は前後で不変。
6. Sam の peer へ ping を 1 回送った（#9 に照会があることだけ。20:50 JST）。21:00 JST 時点で #9 と agent-messenger に返答なし。

7. 中継 peer の合成試験（21:00 JST 追記。照会 3 の案 B の準備。macOS arm64、loopback、新しい作業 dir 2 個で最初から 1 回）: 追加は `scripts/web-relay/bridge.mjs`・`side.sh`・`bridge-verify.mjs`、変更は `relay.sh`（試験 peer の返信先を `RELAY_REPLY_TO` で替えられる。既定は従来どおり）と `docs/web-relay.md`。隔離 relay 2 組（A・B）の間で `bridge-verify.mjs` が 11 PASS / 0 FAIL: 相関 ID つきの往復 2 回、許可していない送信元の本文の破棄、log に本文なし。pack / start rc=0、停止後の listen・残存 process は 0、token を含む file は 0、既存の隔離 relay の health・listen pid は前後で不変。**これは隔離 broker 同士の合成結果で、常設 broker・実セッションには接続していない。終了条件 3 は未実施のまま**。この変更を入れた後の `verify.mjs`・`npm test` の流し直しは未実施（`relay.sh` の変更は返信先の既定値つきの 1 語だけ）。

### 変更ファイル

- 新規: `scripts/web-relay/{env.sh,pack.sh,registry.mjs,relay.sh,testpeer.mjs,rotate-web-token.sh,mcp-client.mjs,verify.mjs,events-fixture.mjs}`、`docs/web-relay.md`、この文書。
- 既存ファイルの変更なし。

### 未実施・未検証（完了として扱わない）

- Sam 自身の実環境からの HTTP MCP 往復・相関・失効の確認（#9 終了条件 2）。
- 起動済みの実セッションと Sam の双方向往復（#9 終了条件 3）。対象セッションの指定は Issue・PR のどこにも無く、Sam へ照会が要る。
- このスクリプトを HTTPS の前段つきで使った実測、Linux での実測、他の Mac での再現。
- `CI=1` での `npm test`、Linux での `npm test`、mesh の試験の複数回実行（AM-C の #10）。
- (5) の検査は隔離 broker の peer 数 2 を期待値にしている。peer を足すと FAIL になる。
- AM-B/C/D の子 PR の合流（まだ出ていない）。

### 再開手順

1. `wt-resume-a` で `docs/web-relay.md` の手順を流し、全 PASS を確かめる（`RELAY_ALLOW_PRIVATE_CALLBACKS=1` を付けて start するとイベント fixture まで通る）。
2. Issue #9 の「Sam 宛・AM-A」の照会への返答を読む。短期 token の発行（既存の隔離 relay の web だけ再起動）と受け渡し経路、対象の実セッションの指定が決まってから実接続へ進む。
3. 実接続の結果は秘密値・接続先を伏せて #9 とこの文書へ追記する。
4. 使い終えた作業 dir（`.scratch/relay-a`、`.scratch/relay-a2`）は token が残るので削除する。
