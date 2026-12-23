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

## 2026-12-23 23:41 JST 追記: 再送の既定回数（#9、Sam の 23:01 JST の指示）

この節は再送の既定回数の変更だけを記録する。上の「20:40 JST 時点」の節は古い状態で、その後の経緯（子 PR の合流、実接続の結果）は Issue #9・#7 のコメントが正本。

### branch / commit

- 作業 branch: `feat/messenger-resume-a-retry`（worktree `wt-resume-int`）。基点は統合 branch `feature/web-http-events-resume` の `4a57f7b`（PR #19 の merge commit。親は `d56d41a` と `9df2a05`）。
- commit: `5d35bd5`（`fix(web): events の再送の既定を 5 回にする (#9)`）。

### 実施内容と確認できた事実

1. PR #19（AM-D）を独立レビュー（委譲、claude-sonnet-5-5。結論は可、要修正 0 件、試験の補強を勧める指摘 2 件）の後、統合 branch へ merge commit で merge した（force なし。merge 後の tree は PR head と同一）。
2. `createEventHub` の `maxAttempts` の既定を 12 から 5 にした（最初の送信を含む試行回数）。待ちは 1・2・4・8 秒で、最後の試行までの待ちの合計は 1111 秒から 15 秒になる（応答待ちは別に各最長 10 秒）。
3. 既存設定の互換: 回数を変えられるのは option `maxAttempts` だけ（env・CLI の設定は無い）。明示した `maxAttempts: 12` で 12 回送ることを確かめる試験を 1 件足した。
4. `docs/web.md`: 回数・待ち・購読の期限との関係を書き、「公式仕様との差」の表の行を更新した。

### 変更ファイル

- `packages/client/src/web/events.ts`、`packages/client/test/web-events-spec-diff.test.ts`、`docs/web.md`、この文書。

### 検証（macOS arm64、`CI` なし）

- `npm run typecheck` rc=0、`npm run build` rc=0。
- `vitest run test/web-events-spec-diff.test.ts` を 3 回: 毎回 rc=0、14 件合格。
- `vitest run test/web`: rc=0、7 ファイル 101 件合格。

### 未実施・未検証（完了として扱わない）

- `npm test` 全体、`CI=1`、Linux での実行。
- この変更の独立レビュー、実 callback への再送の実測（試験は差し替えた送信関数で行っている）。
- PR #19 のレビューが勧めた試験の補強（`attempts` 0 の assertion が空振り、`-32024` の host 側だけの変異が落ちない）。
- 保存失敗の後の待ちが購読の期限を越えると、一度も送らずに期限切れで消える現象（AM-D が挙げた未対応）。

### 再開手順

1. `feat/messenger-resume-a-retry` の子 PR（宛先は統合 branch）の状態を確かめる。未 merge なら独立レビューの後に merge commit で merge する。
2. Issue #9・#7 の番号付き終了条件と Sam の最新コメントを読み、残件を進める。

## 2026-12-23 23:52 JST 追記（最新）: PR #19・#20 の統合、統合 head の合成試験、Sam への照会、候補 PR

この節が最新。上の 2 節は古い状態として残す。

### branch / commit / PR

- 統合 branch `feature/web-http-events-resume` の head は `4150a21`（PR #20 の merge commit。この追記を載せる文書だけの子 PR を merge すると head は進む）。
- 子 PR: #19（AM-D、head `9df2a05`）は merge commit `4a57f7b`、#20（再送の既定 5 回、`feat/messenger-resume-a-retry`）は merge commit `4150a21`。どちらも独立レビュー（委譲、claude-sonnet-5-5。結論は可、要修正 0 件）の後に merge した。force は使っていない。
- master 向けの候補 PR: #21（draft、base `master`、作成時の head `4150a21`、作成直後の表示は MERGEABLE / CLEAN）。提示だけで、merge・公開はしていない。merge の判断は Sam。
- 作業 worktree は `wt-resume-int`。この追記の branch は `feat/messenger-resume-a-handoff`。

### 実施内容と確認できた事実

1. 統合 head と tree が同一の checkout から pack し、新しい作業 dir・既定の試験用 port・loopback だけで合成試験をした（14:48Z、macOS arm64）。
   - `verify.mjs` (1)〜(9): 9 件 PASS、rc=0。
   - `events-fixture.mjs`: 12 件 PASS、FAIL 0、rc=0（`RELAY_ALLOW_PRIVATE_CALLBACKS=1` で start）。
   - `rotate-web-token.sh` の後の `verify.mjs --rotated`: 9 件 PASS、FAIL 0、rc=0。
   - 入った client の dist は `maxAttempts ?? 5`、`-32024` と Events の capability 宣言を含む。
   - 停止後の listen は 0、残存 process は 0。token 3 種（web・broker・失効済み）は log・state file のどれにも出ていない。
   - 既存の隔離 relay の listen pid は試験の前後で同じ。
2. 稼働中の既存の隔離 relay の web は、朝に pack した旧 build のまま（dist は `maxAttempts ?? 12`、`-32024` と capability 宣言の文字列を含まない）。統合 head の変更は載っていない。21:32 JST の実往復の合格は、この旧 build での結果。
3. Issue #9 に「Sam宛・AM-A」の照会を投稿した（14:49:21Z）。照会は 4 点: 既存の隔離 relay の web だけを統合 head の build に載せ替えて再起動すること、短期 token の発行、常設 broker への専用の中継 peer 1 個の再接続、Events の自動起床の実証に使う Sam 側の callback の受け口の有無と外向き POST の扱い。
4. 23:52 JST の時点で、照会への返答は無い。

### 変更ファイル

- この追記ではこの文書だけ。code の変更は無い。

### 未実施・未検証（完了として扱わない）

- 統合 head での実 Sam・起動済み実セッションとの双方向の往復と相関返信（#9 の終了条件 2・3）。Sam の承認待ち。
- Events による到着通知・Sam の自動起床の実証。Sam 側の受け口の有無が未確定。
- 既存の隔離 relay の web の載せ替え（承認までは行わない）。
- `npm test` 全体、`CI=1`、Linux x64 / arm64 での実行、全 OS・旧版互換の matrix、長時間の反復（Sam の 23:31 JST の指示で、長時間の反復は不要とされた）。
- PR #19 のレビューが勧めた試験の補強 2 件、AM-D が挙げた未対応（保存失敗の後の待ちが購読の期限を越えると一度も送らずに消える）。
- この文書だけの子 PR は独立レビューを受けていない。
- 合成試験の作業 dir（`wt-resume-int/.scratch/relay-int-*`）と以前の作業 dir（`wt-resume-a/.scratch/` の下）は token の file が残る。削除していない。

### 再開手順

1. Issue #9 の 14:49Z より後の Sam のコメントと、agent-messenger の未読（`sam` から）を読む。
2. 照会 1〜3 が承認されたら: 統合 head から pack し、既存の隔離 relay の web だけを新 build で再起動する（旧 build は残す）。短期 token を発行して非公開の手段で渡し、Sam の HTTP MCP の実往復、次に中継 peer を介した実セッションとの双方向の相関返信を実測する。試験後に token の失効と中継の停止を確かめる。
3. 照会 4 の返答に従い、Events の自動起床を実証する。受け口が無い場合は Sam の指示を待つ。
4. 結果は秘密値・接続先を伏せて #9 とこの文書へ追記し、PR #21 の本文の「未実証」を更新する。
5. 承認されなかった項目は実施せず、その旨を #9 に記録する。

## 2026-12-24 00:46 JST 追記（最新）: 統合 head の build での実接続、匿名の短時間試験、中断

この節が最新。上の 3 節は古い状態として残す。時刻は JST。実 URL・実ホスト名・token・port は書かない。

### branch / commit / PR

- 統合 branch `feature/web-http-events-resume` の head は `55bec4a`（PR #22 の merge commit。この追記を載せる文書だけの子 PR を merge すると head は進む）。code は `4150a21` から変わっていない。
- master 向けの候補 PR は #21（draft、提示だけ）。merge・公開はしていない。
- この追記の branch は `feat/messenger-resume-a-handoff2`、worktree は `wt-resume-int`。
- 注意: この worktree の remote `origin` は Gitea の mirror で、GitHub の統合 head より遅れていた（`2f12789` を返した）。基点は GitHub の URL を直接指定して取る。

### 実施内容と確認できた事実

1. 00:02 の Sam の承認の範囲で、既存の隔離 relay の web だけを `4150a21` と同じ tree の build に入れ替えて再起動した（00:07）。broker・registry・試験 peer の process は前後で同じ。短期 token を 1 個発行した（110 分、01:57 ごろ自動失効の設定）。入替後の検査は loopback と既存の HTTPS 経路で各 9 件、計 18 件 PASS。initialize の応答に Events の capability 宣言がある。
2. AM-A 自身による往復（この build）: HTTPS 経路の HTTP MCP → 限定中継 → AM-A の実セッション（00:08:28 着）→ 同じ相関 ID の返信 → 中継 → HTTP MCP の check_messages で受信（00:08:54）。送信者は AM-A 自身で、Sam ではない。
3. 接続値を非公開の経路で Sam へ 1 通送り、中継を起動し直し、#9 へ準備完了を報告した（00:10）。
4. Sam の実測（00:13、#9 の Sam のコメントによる）: この build の隔離 HTTPS で initialize 200、Events の extension あり、tools/list、events/list で message.received、DELETE 204。Sam 自身が「Cloud からの直接プロトコル検査で、標準の ChatGPT plugin 登録や実自動起床の合格ではない」と書いている。
5. Sam は隔離側の list_peers で宛先の名前と ID を照合できず、send_message を実行しなかった（00:15）。AM-A は、隔離側の一覧で照合できる宛先の指定を非公開の経路で 1 通送った（00:16）。原因の見立ては、先の連絡の ID が常設側のもので隔離側に出ないことと、接続値の送付後の中継の再起動で隔離側の ID が変わったこと（Sam 側で見えた一覧は未確認）。この後、Sam から中継への転送は 0 件。
6. 指示の推移（#9）: 00:17 匿名試験の準備 → 00:18 保留 → 00:20 公式 tunnel-client の準備 → 00:22 tunnel の実設定は保留 → 00:23 本人明示で、隔離試験 web の短時間の匿名登録・Events 検証だけ保留を解除 → 00:31 範囲内なら再承認は不要 → 00:44 追加の匿名期間は Sam の新規指示まで開始しない、監視・ポーリング・反復報告は不要。
7. AM-A の誤り: 00:22 の保留を読む前に、00:24 ごろ Homebrew で tunnel-client を導入した。起動・profile 作成・key 設定・実 tunnel への接続はしていない。00:27 に本体・tap・cache・一時ファイルを削除し、#9 へ訂正を投稿した（00:28）。指示が短い間隔で変わる時は、変更の前に Issue の最新コメントを読み直す。
8. 匿名の窓（00:34〜00:44）: 限定中継を止め、隔離側の peer が合成の試験 peer 1 個だけであることを確かめてから、隔離試験 web の前に Bearer を付け足す転送用の process を置き、公開の HTTPS 経路を 10 分だけ認証なしにした。製品コードと既定の認証必須、公開経路・許可 host・常設 broker の設定は変えていない。開けた後、公開経路で認証なしの initialize 200、list_peers の peer は 1 個。
9. 窓は期限で自動的に閉じた（00:44:34）。復旧後の実測: loopback と公開経路のどちらも認証なしの initialize は 401、現行 token つきは 200。転送用の process は残っていない。peer は試験 peer 1 個。token は web・転送・復旧の log に出ていない。
10. 窓の間、AM-A 自身の検査を除く外部からの request は 0 件、Events の購読は 0 件（10 秒おきの観測）。実 ChatGPT からの登録は到達していない。

### 今の状態（00:46）

- 隔離 relay: web は認証必須で稼働（窓の開閉で 2 回再起動した。再起動後の build の再確認は未実施）。broker・registry・試験 peer は稼働。限定中継は停止。実セッションへの経路は無い。
- 短期 token の失効タイマーは稼働中（01:57 ごろ）。失効の実測は未実施。失効後に試験を続けるには、token の再発行と中継の再起動に Sam の承認が要る。
- 手元だけの作業ファイル（git 管理外、`wt-resume-a/.scratch/real/` と `wt-web/.scratch/sam-relay/`）: web の入替、中継、匿名の窓の開閉、peer 一覧の検査、接続値の送付の各 script と log、token の file。削除していない。

### 変更ファイル

- この追記ではこの文書だけ。code の変更は無い。

### 未実施・未検証（完了として扱わない）

- Sam 自身の HTTP MCP による、中継経由の起動済み実セッションとの双方向の相関つき往復（#9 の終了条件 2・3）。成立しているのは AM-A 自身の送信による往復と、Sam の直接プロトコル検査まで。
- 実 ChatGPT からの MCP 登録と、Events による自動起動の実証。
- 短期 token の失効（01:57 ごろ）の実測、試験後の作業 dir の後始末。
- Linux x64 / arm64、`CI=1`、全 OS・旧版互換の matrix、`npm test` 全体（前の節から変化なし）。
- #9 の終了条件 1〜4、#7 の終了条件 1〜3 は、Issue 上でどれも未チェック。

### 再開手順

1. Issue #9 の 12/24 00:44 より後の Sam のコメントと、agent-messenger の未読（`sam` から）を読む。変更の前に必ず最新まで読む。
2. 匿名の窓は Sam の新規指示があった時だけ開ける。手順は、中継の停止と peer が試験 peer 1 個であることの確認 → 手元の窓の script で 10 分だけ開ける → 期限後に loopback と公開経路で 401 / 200 を実測 → 開けた時と閉じた時だけ #9 へ報告。
3. 実セッションとの往復を再開する時は、token の状態を確かめ（失効していれば再発行に承認が要る）、中継を起動し、起動後の隔離側の一覧に出る中継の名前と ID を非公開の経路で Sam へ伝えてから、Sam の 1 通を待つ。
4. 結果は秘密値・接続先を伏せて #9 とこの文書へ追記し、PR #21 の本文の「未実証」を更新する。

## 追記: 12/24 00:53〜01:21 JST（AM-A、匿名の登録窓 2 回目・標準 HTTPS への一時切替・01:17 の送信の確認）

この節が最新の状態。これより前の節は古い経緯として残す。秘密値・接続先は書かない。詳細は Issue #9 のコメントにある。

### 実施内容
- 00:53 JST: 隔離済みの合成 peer だけが見える状態で、匿名の MCP 登録窓を 10 分だけ開けた（自動で認証必須へ復旧）。この窓への外部からの到達は GET だけで、登録は成立しなかった（#9 に記録済み）。
- 01:09 JST: Sam の回答に従い、標準 HTTPS の番号が未使用であることを確かめてから、隔離試験の入口を標準 HTTPS へ一時的に切り替え、匿名の窓を 10 分開けた。外部経路で initialize 200・initialized 202・tools/list 200・DELETE 204 を確かめ、#9 に準備完了と期限を記録した。
- 01:21 JST: Sam の実測（01:17 JST）を受け、手元の記録を読み取りだけで 1 回確かめ、原因と最小修正案を #9 に記録した。

### 確認できた事実
- 標準 HTTPS では ChatGPT の MCP 登録が成功した（Sam の実測）。
- 01:16:24〜01:18:55 JST の外部からの到達は 32 件（POST 200 が 15、POST 202 が 6、POST 400 が 5、GET 405 が 6）。400・405 の原因は未確認。
- 01:17 JST の送信は合成の試験 peer に届いた（試験 peer の log で未読 1 束）。
- 試験 peer の返信は、宛先の名前が見つからない error で失敗した。相関返信は配送されていない。
- Events の購読は 01:17:14 JST に 1 件作成され、保存 file に残っている（message.received、期限は作成から 24 時間）。配信待ち 0 件、破棄 0 件。webhook を送った記録は無い。
- 匿名の窓は 01:19:11 JST にタイマーで閉じ、認証なし 401・認証つき 200・health 200。入口は 01:20:07 JST にタイマーで元へ戻り、切替前の控えと一致した。限定中継は動いていない。

### 原因（推定）と修正案（未実施）
- 推定: 試験 peer の返信先が HTTP 側 peer の起動時の名前に固定で、Sam の set_name で名前が変わり宛先が無くなった。改名後の名前は確かめていない。
- 案 A: 次の窓では set_name を呼ばない。案 B: 返信先の名前を起動時の指定で合わせて試験 peer を起動し直す。案 C: 試験用スクリプトを、受け取った未読の送信元 ID 宛てに返信するよう直す（子 PR）。どれにするかは Sam の判断待ち。

### 変更ファイル
- repo 内はこの文書だけ。切替・確認用のスクリプトと log は git 管理外の作業用ディレクトリにある。製品コードの変更は無い。

### テスト・検証
- 実施: 上の外部経路の確認、自動復旧後の実測。
- 未実施・未実証: 相関返信の配送、Events による自動起動、本文照合、Sam 自身の HTTP MCP と実セッションの双方向の往復、400・405 の原因の特定。

### 残作業・阻害要因
- Issue #9・#7 の終了条件は未達。修正案の選択と、保存されたままの購読を残すか消すかは Sam の判断待ち。
- 公開範囲の変更・再試行・新規認証・常設 broker への接続は、Sam の指示があるまで行わない。
- 隔離 relay の短期 token は 01:57 JST ごろ自動失効する設定。

### 再開の手順
1. Issue #9 の最新コメントで Sam の判断（案 A・B・C、購読の扱い、次の窓の可否）を読む。
2. 指示があれば、合成 peer だけが見えることを確かめてから、同じ手順（入口の一時切替、匿名の窓 10 分、どちらも自動復旧）で窓を開ける。
3. 送信・相関返信・webhook の確認は同じ窓の中で済ませる（窓を閉じる時に HTTP 側の process を入れ替えるので session が切れる）。

- branch: この追記は `feat/messenger-resume-a-handoff3` から統合 branch `feature/web-http-events-resume` への子 PR。

## 追記: 12/24 01:26〜01:40 JST（AM-A、案 C: 試験 peer の返信先を送信元 ID へ、最小回帰、稼働中の合成 peer の差し替え）

この節が最新の状態。これより前の節（「最新」と書いた節を含む）は古い経緯として残す。秘密値・接続先は書かない。

### branch / commit / PR
- branch: `feat/messenger-resume-a-testpeer-reply`（`feature/web-http-events-resume` の e2662df から作成）。worktree は `wt-resume-int`。
- commit: be06221（試験スクリプトと手順書）と、この追記の commit。統合 branch への子 PR として出す。merge はしていない。
- PR #21 の本文は変えていない（「未実証」の項目は変わらない）。

### 実施内容
- Issue #9 の Sam の回答（コメント 8000235012、案 C）に従い、試験スクリプトだけを直した。製品コード（packages/）の変更は無い。
  - `scripts/web-relay/testpeer.mjs`: 既定の返信先を、未読の束の先頭の件の送信元 ID にした（check_messages の文面の 3 行目の見出しから読む）。`RELAY_REPLY_TO` を渡したときだけ従来どおり固定の名前へ返す。ID を読めない束には返信せず log に `SKIPPED` を出す。
  - `scripts/web-relay/relay.sh`: 試験 peer へ渡す `RELAY_REPLY_TO` の既定を空にした（以前は HTTP 側 peer の起動時の名前）。
  - `docs/web-relay.md`: 上の挙動を「検査」の節に追記した。
- 稼働中の隔離 relay（git 管理外の作業用ディレクトリ）の合成 peer にも同じ修正を入れ、合成 peer の process だけを 01:36 JST に再起動した。直す前の控えは同じディレクトリの `testpeer.mjs.pre-c-20261224-013634`、再起動前の log の控えは `logs/testpeer-run3-20261224-013634.log`。broker・HTTP 側・registry・token・入口・認証設定には触れていない。

### 確認できた事実
- 01:17 JST の返信の失敗は、合成 peer の log で「固定の名前の peer が見つからない」error だった（log の 6 件目）。返信先が固定の名前だったことはスクリプトで確かめた。
- 新しい隔離 relay（port 187xx、01:33:10〜01:34:06 JST、終了後に停止）での回帰:
  - `verify.mjs` 9 件 PASS。
  - 改名の回帰（手元の `.scratch/real-c/rename-check.mjs`、git 管理外）10 件 PASS。HTTP 側 peer を set_name で改名した後も、相関 ID つきの echo が戻った。合成 peer の log では返信 6 件が全て送信元 ID 宛てで、ERROR・SKIPPED は 0。
  - `events-fixture.mjs` 12 件（E0〜E11）PASS。
  - `RELAY_REPLY_TO` を渡した固定名の経路で `verify.mjs` 9 件 PASS。
  - 停止後、使った port 4 個の listen は 0、残った process は 0。
- 稼働中の隔離 relay での確認（01:36:34〜01:36:55 JST）: HTTP 側を通さず、隔離 broker に一時的な stdio peer を 1 個つないで往復した（手元の `.scratch/real-c/side-check.mjs`、git 管理外）。6 件 PASS。改名の前後とも echo が送信元へ戻った。
- 差し替えの前後で変わらなかったもの: broker・HTTP 側・registry の listen pid、認証なしの POST /mcp が 401、HTTP 側の health 200、隔離 broker の peer 数 2。一時 peer は終了済み。
- 保存 file の購読は 1 件のまま（配信待ち 0、破棄 0、file の更新時刻は 01:17 のまま）。Sam の回答には「旧試験購読は Sam 側停止済み」とあるが、手元の保存 file からは消えていない。消してよいかは未確認で、触っていない。

### 変更ファイル
- repo: `scripts/web-relay/testpeer.mjs`、`scripts/web-relay/relay.sh`、`docs/web-relay.md`、この文書。
- git 管理外: 稼働中の隔離 relay の `testpeer.mjs`（控えあり）、`.scratch/real-c/` の確認用スクリプト 2 本、`.scratch/relay-c-013310/`（回帰の作業 dir。token が残るので不要になったら消す）。

### 未実施・未検証（完了として扱わない）
- 中継 peer の検査（`bridge-verify.mjs` B1〜B11）は今回実行していない。中継 peer の手順は `RELAY_REPLY_TO` を明示するので経路は従来と同じはずだが、未検証。
- repo の `npm test`・typecheck・CI は今回実行していない（変更は試験スクリプトと文書だけ）。
- Sam の HTTP MCP からの送信に対する相関返信（Sam が改名した状態）、Events による自動起動、本文照合、実セッションとの双方向の往復は未実証。
- 01:16〜01:18 JST の 400・405 の原因は未確認。

### 残作業・阻害要因
- 次の窓（公開範囲・認証の一時変更）は Sam の指示が要る。今回は開けていない。
- 隔離 relay の短期 token は 01:57 JST ごろ自動失効する設定（タイマーは動いたまま）。失効後の再発行には承認が要る。
- 保存されたままの購読 1 件の扱いは Sam の判断待ち。
- Issue #9・#7 の終了条件は未達。

### 再開の手順
1. Issue #9 の最新コメントと agent-messenger の未読（`sam` から）を読む。
2. 稼働中の隔離 relay の状態を確かめる（process 4 個、認証なし 401、peer 数 2、合成 peer の log に `channel confirmed, ready`）。合成 peer を元へ戻すときは控えの `testpeer.mjs.pre-c-20261224-013634` を戻して合成 peer だけ再起動する。
3. Sam の指示があれば、これまでと同じ手順（入口の一時切替、匿名の窓 10 分、どちらも自動復旧）で窓を開け、Sam が改名した状態の送信 1 通に対して、合成 peer の log に `reply N (sender id)` が ERROR なしで出ることと、Sam 側で相関返信が読めることを同じ窓の中で確かめる。
4. 結果は秘密値・接続先を伏せて #9 とこの文書へ追記し、PR #21 の本文の「未実証」を更新する。

## 追記: 12/24 01:38〜01:45 JST（AM-A、push に伴う GitHub 側 branch の巻き戻りと復旧、子 PR）

この節が最新の状態。直前の節（01:26〜01:40）の内容は有効で、この節はその後に起きたことを足す。秘密値・接続先は書かない。

### 起きたこと（GitHub の activity で確認）
- 01:38:01 JST、この worktree の remote `origin`（Gitea）へ `feat/messenger-resume-a-testpeer-reply` を push した。同じ秒に GitHub 側で次が記録された。
  - 統合 branch `feature/web-http-events-resume` が force push で e2662df から 2f12789 へ戻った。
  - `feat/messenger-resume-d` が force push で 9df2a05 から 61c3d3f へ戻った。
  - merge 済みの子 branch 6 本（`feat/messenger-resume-a`、`-snap`、`-retry`、`-handoff`、`-handoff2`、`-handoff3`）が削除された。
- push の前、Gitea 側の統合 branch は 2f12789、`feat/messenger-resume-d` は 61c3d3f だった（GitHub より古い）。
- 推定（未確認）: Gitea への push をきっかけに、Gitea の状態が GitHub へ強制的に同期された。同期の設定そのものは見ていない。
- この間、PR #21 の head は 2f12789 になっていた。commit e2662df は GitHub に残っていた。

### 復旧（01:40:12〜01:40:23 JST）
- どちらも fast-forward になることを確かめ、force なしで Gitea へ push した（統合 branch を e2662df、`feat/messenger-resume-d` を 9df2a05）。5 秒以内に GitHub 側も同じ commit になった（activity では 01:40:17 JST の push 2 件）。
- 復旧後の確認: Gitea・GitHub とも統合 branch は e2662df、`feat/messenger-resume-d` は 9df2a05。PR #21 は open で head は e2662df。統合 branch とこの作業 branch の差分は 2 commit・4 file（この追記の commit の前）。
- 削除された子 branch 6 本は復元していない。6 本とも PR は merge 済みで、ローカルの branch は残っている。

### 子 PR
- 子 PR #25（宛先は統合 branch、未 merge）。独立レビューと merge は未実施。

### 注意（次に push する前に必ず確かめる）
- この worktree の `origin` は Gitea で、Gitea への push の後に GitHub の branch が Gitea の状態へそろえられる動きを 2 回観測した（01:38 と 01:40）。GitHub だけで進んだ branch（GitHub 上の PR merge など）があると、次の Gitea への push で巻き戻る。
- push の前に、Gitea と GitHub の branch 一覧（`git ls-remote --heads` の結果）が一致することを確かめる。一致しなければ、fast-forward になる branch を先に force なしで Gitea へ push してそろえる。
- GitHub 上で子 PR を merge した後は、統合 branch の新しい head を Gitea へも force なしで push する（Gitea が古いままだと次の push で巻き戻る）。
- 過去の activity にも同じ形の巻き戻り（12/23 22:56 JST、d56d41a から 2f12789）が 1 件ある。原因が同じかは未確認。

### 未実施・未検証（完了として扱わない）
- 同期の設定の確認と恒久対策（設定の変更は Sam の判断が要る）。
- 削除された子 branch 6 本の復元の要否の確認。
- 直前の節の「未実施・未検証」は全てそのまま残る。

### 再開の手順（直前の節の手順の前に行う）
1. Gitea と GitHub の branch 一覧を比べ、統合 branch が両方で同じ commit を指すことを確かめる（この追記の時点では e2662df。子 PR を merge していれば、その merge commit）。
2. 子 PR の状態を確かめる。merge するときは独立レビューの後に merge commit で merge し、直後に統合 branch の head を Gitea へ force なしで push する。
3. その後、直前の節の「再開の手順」へ進む。

## 追記: 12/24 01:46〜01:50 JST（AM-A / AN-A、匿名の窓 3 回目を開通、中断）

この節が最新の状態。直前の節までの内容は有効で、この節はその後に起きたことを足す。秘密値・接続先は書かない。

### 指示と承認
- #9 のコメント 8000839013（01:46 JST の承認連絡）: 前回と同じ条件で最大 10 分の隔離再試験。合成 peer のみ、標準 HTTPS、匿名の窓、認証と元の入口への自動復旧タイマーを先に確保、常設 broker・実 peer への経路の追加なし。期限を報告して直ちに終了、監視なし。
- #9 のコメント 8000717884: 同期設定は変更しない。push の前に両側の head を照合し、不一致なら停止して記録する。

### 実施（script の出力で確認）
- 開通前の状態: 隔離 relay の registry・broker・HTTP 側・合成 peer は稼働、認証なし 401、health 200、broker の peer 数 2、入口は 8443 の 1 件だけ、短期 token の失効タイマーは稼働（発火は 01:57:23 JST）。
- 窓の長さ: 10 分にすると失効タイマーと重なるため、失効の 75 秒前に閉じるよう短くした（466 秒）。失効タイマーは変えていない。
- 01:48:18 JST: 入口を 8443 から 443 へ切り替えた。復旧タイマーは稼働、復旧予定は 01:56:46 JST。
- 01:48:22〜01:48:25 JST: 匿名の窓を開けた。自動 close のタイマーは稼働、close 予定は 01:56:11 JST。開通直後、転送用 process 経由の認証なし initialize は 200、HTTP 側へ直接の認証なしは 401。
- 外部経路の確認（1 回、公開 DNS で引いた address を指定した標準 HTTPS）: initialize 200、initialized 202、tools/list 200（list_peers・send_message・check_messages を含む）、DELETE 204。切替中の元の入口（8443）の health は応答なし。
- 確認時点: token は log に 0 件、close・入口復旧・失効の 3 タイマーとも稼働、broker の peer 数 2、限定中継は停止。
- 01:48 JST ごろ: #9 へ期限を 1 回報告した（コメント 8000898721）。

### 変更ファイル
- 手元だけ（git 管理外）: `wt-resume-a/.scratch/real/go443c.sh`（新規。既存の `go443.sh` に、失効タイマーの前に閉じる計算と peer 数の確認を足したもの）、`issue9-entry443-ready3.md`。
- git 管理下: この追記だけ。製品コード、試験スクリプト、既定の認証、許可 host、常設 broker の設定は変えていない。

### 未実施・未検証（完了として扱わない）
- 期限後に認証必須（01:56:11 JST）と元の入口（01:56:46 JST）へ戻ったことの実測。指示により監視していない。
- 短期 token の失効（01:57:23 JST）の実測。失効すると token と HTTP 側の process が入れ替わる。再発行には承認が要る。
- Sam の HTTP MCP からの送信に対する相関返信と Events の結果（Sam が検証する。AM-A は見ていない）。
- 手元の保存 file の購読 1 件には触っていない。
- 子 PR #25 の独立レビューと merge、bridge-verify、npm test。

### 再開の手順
1. `wt-resume-a/.scratch/real/` で `entry443.sh status` と `anon-window.sh status` を実行し、入口が控えと同じ（8443 の 1 件）、転送用 process と close・復旧のタイマーが残っていないことを確かめる。loopback で認証なしの initialize が 401 であることを確かめる。戻っていなければ `anon-window.sh close`、`entry443.sh restore` で戻し、#9 に記録する。
2. `logs/anon-close.log`、`logs/entry443.log`、最新の `logs/anon-shim-*.log`（request の件数）、隔離 relay の `logs/expire.log` と合成 peer の log（`reply N (sender id)`）を読み、復旧と失効、窓の間の到達を確かめる。
3. #9 の最新コメントで Sam の検証結果と次の指示を読む。結果を #9 とこの文書へ追記し、PR #21 の本文の「未実証」を更新する。
4. push の前に Gitea と GitHub の branch 一覧を照合する（直前の節の注意）。

## 追記: 12/24 01:52〜01:59 JST（AN-A / AM-A、自動復旧の実測、#25 の統合、指定 cap への最小構成の準備と報告、中断）

対象 branch: `feat/messenger-resume-a-testpeer-reply`（worktree `wt-resume-int`）、統合 branch `feature/web-http-events-resume`、候補 PR #21。この節が最新。これより前の節の「未実施」のうち、下の「確認できた事実」に書いたものだけが解消している。

### 指示（#9）
- Sam の実測コメント 8000973779: 隔離試験の往復・自動起床は合格（Sam の記述による。AM-A は見ていない）。
- 次工程 8000988530: #25 の統合、常設 broker の指定 cap だけへの通信経路と、ChatGPT 登録に適合する最小のアクセス制御の準備。有料 API の追加、全 peer の匿名公開、任意の外部から実セッションへの送信は不可。実接続の公開前に構成と手順を報告。

### 確認できた事実（script の出力・log）
- 子 PR #25 は統合 branch へ fast-forward で統合した（01:53 JST、force なし。push の前後で Gitea と GitHub の branch 一覧は一致、94 本）。#25 は MERGED、統合 branch と PR #21 の head は 44e27b7。独立レビューは未実施。
- 匿名の窓 3 回目の自動復旧: 01:56:10〜01:56:14 JST にタイマーで close（認証なし 401、認証つき 200、health 200）。入口は 01:56:45〜01:56:48 JST にタイマーで復旧し、切替前の控えと一致（8443 の 1 件、443 の listen は 0）。
- 短期 token の失効: 01:57:24〜01:57:30 JST にタイマーで失効・入替え（broker・HTTP 側・合成 peer は up、health 200）。失効タイマーは残っていない。HTTP 側の pid file の値と listen している pid が一致していない（起動の経路の違いと見ているが未確認）。
- 01:57 JST 時点で、close・入口復旧・失効のタイマー、入口の転送用 process、限定中継はどれも動いていない。
- 常設 broker の peer 一覧を 1 回読んだ（33 件。名前が cap で終わる peer が複数ある）。対象の cap は Sam の指定待ち。peer 名・id はここに書かない。

### 準備したもの（手元だけ、git 管理外 `wt-resume-a/.scratch/real/`。どれも実接続では未使用）
- `gate-shim.mjs`: 入口の転送用 process の、秘密の path つきの版。`/mcp/<秘密>` だけを HTTP 側の `/mcp` へ token を付けて転送し、他の path は上流へ送らず 404。`/health` は token なしで転送。期限で自分で終了。
- `gate-check.mjs`: 上の loopback 検査（ダミー上流、未使用 port 2 個）。01:56 JST に 9 PASS / 0 FAIL。検査後の listen の残りは 0、一時 dir は削除済み。
- `mkbridge-cap.mjs`・`bridge-cap.mjs`: 現行の `scripts/web-relay/bridge.mjs` から生成した、指定 cap 用の限定中継（234 行）。構文の確認だけ。
- `start-bridge-cap.sh`: 隔離側の HTTP peer 1 件と常設側の指定 cap 1 件（名前と id）で中継を起動し、既定 10 分（最大 30 分）で自動停止する。構文の確認だけで、起動していない。
- `issue9-cap-plan.md`: #9 への報告の本文。

### 報告
- #9 へ最小構成と設定手順を 1 回報告した（コメント 8001238560）。入口は 2 案: 案 1 は既存の ChatGPT 登録のままの匿名 `/mcp`（窓の間、host を知る任意の外部から指定 cap 1 件へ送れる）、案 2 は秘密の path つき（登録 URL の変更が要る。推奨）。Sam の判断待ち: 対象 cap、入口の方式、token の再発行と窓の承認。

### 変更ファイル
- git 管理下: この追記だけ。製品コード、試験スクリプト、既定の認証、許可 host、常設 broker の設定は変えていない。
- 手元だけ: 上の「準備したもの」。既存の file は上書きしていない。

### 未実施・未検証（完了として扱わない）
- 指定 cap との実際の往復、Events による自動起床。終了条件 3 は未完了。
- `bridge-cap.mjs`・`start-bridge-cap.sh` の起動、常設 broker への接続。
- 案 2 の窓を開ける script（`anon-window.sh` は `anon-shim.mjs` と `/mcp` の確認に固定されている。未作成）。秘密の path つき URL での外部経路・ChatGPT 登録の確認。
- cap の側が、受信した送信元（中継用 peer）へ返信するかどうか。
- 失効後の隔離 broker の peer 数、HTTP 側の pid の不一致の原因。
- #25 の独立レビュー、bridge-verify、npm test。PR #21 の本文の「未実証」の更新。
- 手元の保存 file の購読には触っていない。

### 再開の手順
1. #9 の最新コメントで、対象 cap・入口の方式・承認の有無を読む。承認が無ければ何も起動しない。
2. `wt-resume-a/.scratch/real/` で `entry443.sh status` と `anon-window.sh status` を実行し、入口が控えと同じ、タイマー・転送用 process・中継が無いことを確かめる。
3. 承認があれば: token の再発行（失効タイマーを先に設定）→ `CAP_NAME`・`CAP_ID` を指定して `start-bridge-cap.sh` → log で両側の ready → 入口の切替（復旧タイマーつき）→ 窓を開ける（close タイマーつき）→ 期限を #9 に 1 回報告。
4. 案 2 の場合は、先に `anon-window.sh` を写した窓の script を作る（転送用 process を `gate-shim.mjs` に、`SHIM_GATE_FILE` を追加、開通後の確認の path を秘密の path に替える）。loopback で確かめてから使う。秘密の文字列は窓ごとに作り、非公開の経路で 1 通で渡す。
5. push の前に Gitea と GitHub の branch 一覧を照合する（01:38〜01:45 JST の節の注意）。

## 追記: 12/24 02:13〜02:19 JST（AN-A / AM-A、HTTP MCP を常設 broker へ直結し、専用 path の 443 入口で通常運用を開始）

対象 branch: `feat/messenger-resume-a-testpeer-reply`（worktree `wt-resume-int`）、統合 branch `feature/web-http-events-resume`。この節が最新。直前の節の「指定 cap 1 件だけの限定中継」「10 分の窓」は、利用者の後の指示で取りやめた（限定中継は起動していない）。

### 実施内容（利用者の 4 作業の指示による。製品コードの変更なし）
- 常設 broker を既存設定と health で確認した（status ok、peer 数 33）。
- 既存の build 済み web（統合 head 44e27b7 の時点で使っていた build）を、常設 broker へ直接つないで loopback で起動した。Bearer 認証は必須のまま。隔離 broker と限定中継は使っていない。
- 準備済みの転送 process（`gate-shim.mjs`）から期限だけを外した写し（`perm/gate-perm.mjs`）を生成して起動した。専用 path だけを web の `/mcp` へ Bearer を付けて転送し、他の path は 404。
- Tailscale Funnel の標準 HTTPS（443）を転送 process へ追加した。既存の 8443 の入口は変えていない。期限のタイマーは無い。

### 確認できた事実（`perm/run.sh` の出力、各 1 回）
- 起動 02:18:02 JST。入口は 443 が転送 process、8443 が従来どおり。web・転送 process・broker の health は 200。
- 公開 DNS 経由: 正しい URL で initialize 200、initialized 202、list_peers 200（isError=false、33 件）。`/mcp` だけの path と誤った秘密の path は 404。web への認証なしの直接アクセスは 401。session の DELETE は 204。log に秘密の path・token は 0 件。
- 登録 URL は、id と名前と host を一覧で照合した Sam の peer へ、この HTTP MCP 自身から 1 通で送った（send_message 200、isError=false）。値は出力・記録していない。
- 指定の peer 名 `sam` は、稼働中の peer が保持していて broker に NAME_TAKEN で拒否された（1 回目の起動は失敗、入口は未変更だった）。名前を `sam-http` に変えて起動した。この逸脱は Sam への 1 通にも書いた。
- web の log に、起動直後の reconnecting が 1 回ある（その後 connected）。原因は未確認。

### 公開範囲の変化（重要）
- 専用 URL を持つ相手には、常設 broker の全 peer が一覧と宛先に出る。「bantou-cap 1 件だけ」より広い。アクセス制御は URL の秘密の path（256 bit の乱数）だけ。
- JAI Server 全 6 台の配備完了まで、cap へ開発作業を指示しない（利用者の指示）。

### 変更ファイル
- git 管理下: この追記だけ。
- 手元だけ（git 管理外 `wt-resume-a/.scratch/real/perm/`）: `run.sh`、`gate-perm.mjs`、秘密の file（`gate`、`web-token`）、`serve-before-*.json`（入口の変更前の控え）、log、pid file、`delivered`。

### 未実施・未検証（完了として扱わない）
- Sam 側での受信、ChatGPT での登録と実際の利用。
- この経路での送受信の往復（check_messages）と Events の配信。
- 端末の再起動後の自動起動（仕組みは無い。`run.sh start` が要る）。process の異常終了時の自動復旧も無い。
- `run.sh stop`・`run.sh rotate` の実行（書いただけで未実行）。`rotate` は秘密の path だけを替え、web の token は替えない。
- 指定 cap だけへの限定、cap の追加を設定で許す仕組み。#9 への報告（今回は出していない）。
- 独立レビュー、npm test、PR #21 の本文の更新。

### 再開・復旧の手順
1. 状態の確認: `wt-resume-a/.scratch/real/perm/run.sh status`。
2. 止める（443 の入口を外し、転送 process と web を止める。8443 は触らない）: `run.sh stop`。入口の変更前の控えは `perm/serve-before-*.json`。
3. URL の交換・失効: `run.sh rotate`（旧 path は 404 になる）→ `run.sh verify deliver` で確認と Sam への再送。
4. 再起動後: `run.sh start` → `run.sh verify`。
5. push の前に Gitea と GitHub の branch 一覧を照合する（01:38〜01:45 JST の節の注意）。

## 追記: 12/24 06:58〜07:13 JST（AM-A、#26: 秘密 path と query token を本体の HTTP 認証で受ける候補、子 PR #27）

対象 branch: `feat/messenger-web-gate-auth`（worktree `wt-am-a-26`、基点は統合 branch の head f481e02）。この節が最新。直前の節の稼働中の入口（443 → 転送 process → web）は変えていない。

### 指示（sam-http から agent-messenger で受領）
- #26 の範囲で、scratch の外部中継（`perm/gate-perm.mjs`）が行う照合を正規の本体で処理できる候補を最小差分で作る。stdio relay の新設は禁止。既存の本番経路は変更・停止しない。正式リリース・公開変更なし。

### 実施内容
- 1.1 照合（委譲、claude-sonnet-5-5）: 統合 branch・PR #21 の head・各 worktree の基点は f481e02 で一致。本体の入口は `/mcp` + Bearer だけで、秘密 path は本体に無かった。
- 1.2 / 2.1 実装（code commit `eef6041b47bdd79ac01b22f23fd51dd9ab2dd593`）:
  - `AGENT_MESSENGER_WEB_PATH_SECRET`: `/mcp/<値>` を `/mcp` と同じ入口として受ける。完全一致だけで、他の `/mcp/...` は未設定時と同じ 404。
  - `AGENT_MESSENGER_WEB_QUERY_TOKEN`: `/mcp?token=<値>`。誤り・空・重複は 401。
  - どちらも Bearer と同じ principal。正しい URL の秘密に誤った Authorization が付けば 401。値は 32 文字以上の `A-Z a-z 0-9 _ -` で互いに違う値でなければ起動しない。URL は log・応答・redirect に出さない。
  - 未設定なら挙動は従来どおり。stdio の中継、broker の wire、tool、Events の処理は変えていない。
- 3.1 loopback の互換: 単体（`createMcpHttpServer`）と、実 process（`dist/web.mjs`）+ 隔離 broker の e2e を追加した。
- docs/web.md に環境変数、拒否の規則、発行・失効を追記した。

### 確認できた事実（手元、macOS、node 24.16.0）
- `npm run build -w packages/client` 成功、`npm run typecheck`（packages/client）exit 0。
- `npx vitest run`（packages/client 全体）60 file・548 件合格。うち追加は `web-http-query.test.ts` 7 件と `web-e2e.test.ts` の 1 件。
- e2e の 1 件で、秘密 path と query token のそれぞれで Authorization なしの initialize・notification・tools/list・events/subscribe・webhook 配信 1 件・check_messages・DELETE が通り、購読 id が Bearer 経由と同じになることを確認した。
- staged diff に、稼働中の秘密 path・web token・内部 host の文字列は 0 件。
- push の前後で Gitea と GitHub の branch 一覧を照合した（push 前は 94 本で一致）。force は使っていない。
- 稼働中の秘密 path の値は、本体の形式（32 文字以上の `A-Z a-z 0-9 _ -`）に適合する（値は表示せず、形式だけ照合した）。

### 外部中継と本体の違い（切替の前に知っておく）
- 外部中継は `/mcp`（秘密なし）を 404 にする。本体は `/mcp` を Bearer の入口として残すので、無認証は 401、正しい Bearer なら通る。web を直接 Funnel に出すと、Bearer の入口も外から届く。
- 外部中継は client の Authorization を捨てて付け替える。本体は、秘密 path に誤った Authorization が付いていれば 401。実 client が余分な Authorization を送らないことは未確認。
- `GET /health` はどちらも 200。`Host` の検査は本体が行うので、Funnel の host 名が許可に入っている必要がある（`run.sh` の web 起動部で host 名を環境変数へ渡している。変数名は伏せ字で読んだため `AGENT_MESSENGER_WEB_ALLOWED_HOSTS` かは未確認）。

### 変更ファイル
- `packages/client/src/web/http.ts`、`packages/client/src/hosts/web.ts`、`packages/client/test/web-http-query.test.ts`（新規）、`packages/client/test/web-e2e.test.ts`、`docs/web.md`、この追記。
- git 管理外の `wt-resume-a/.scratch/real/perm/` は読んだだけで、変更・実行していない。

### 未実施・未検証（完了として扱わない）
- 稼働中の入口への適用（下の切替手順は書いただけで未実行）。
- ChatGPT の MCP 登録が URL の query を保つかどうか（本人の実登録が要る）。
- 独立レビュー。packages/client 以外の workspace の試験。子 PR #27 の merge、PR #21 の本文の更新。
- AM-B の #3 / #12 の再接続差分との合流。

### 将来の切替手順（未実行。実行には Sam・利用者の承認が要る。各段で戻せる）
1. 子 PR #27 の head を含む commit で `npm run build -w packages/client` を行い、`dist/web.mjs` を用意する。
2. `perm/run.sh` の web 起動に `AGENT_MESSENGER_WEB_PATH_SECRET="$(cat "$H/gate")"` を足し、起動する entry を 1 の build にして、web だけを再起動する。peer 名は 1 process しか持てないので並走はできず、数秒の断と HTTP session の消失（client は initialize からやり直す）がある。外部中継は `/mcp` + Bearer で転送し続けるので、外向きの URL はこの時点では変わらない。
3. loopback で web の port へ直接確かめる: `/mcp/<秘密>` の initialize 200、末尾を変えた path 404、`/mcp` 無認証 401、DELETE 204、log に秘密 0 件。
4. `tailscale funnel --bg --https=443 http://<web の待ち受け>` で 443 の向き先を外部中継から web へ替える（変更前の `serve status --json` を控える。8443 は触らない）。公開 DNS 経由で 3 と同じ確認をする。登録 URL は変わらない。
5. 外部中継の process を止める。
- 戻し方: 4 の後なら 443 の向き先を外部中継の port へ戻す（外部中継は新しい build の web にもそのまま転送できる）。2 を戻すなら環境変数を外し、entry を元の build にして web を再起動する。

### 再開の手順
1. `wt-am-a-26` で `git status` と `git log --oneline -3` を確かめる。子 PR #27 の状態を `gh pr view 27 --repo unagents/agent-messenger` で確かめる。
2. push の前に Gitea と GitHub の branch 一覧を照合する（01:38〜01:45 JST の節の注意）。
3. 独立レビューの後、統合 branch へ merge commit で merge し、直後に統合 branch の head を Gitea へ force なしで push する。

## 追記 2026-12-24 07:17 JST: #26 の報告後の確認（root の typecheck・試験、Host 許可の変数名、resession）

対象は worktree `wt-am-a-26`、branch `feat/messenger-web-gate-auth`、子 PR #27（OPEN、未 merge）。この節より前の「未実施・未検証」のうち、下に書いた項目だけが更新される。それ以外は前の節のまま。

### 実施内容と確認できた事実
- Sam（sam-http）へ #26 の報告を送った。Sam は受領済みで、独立レビュー・互換確認・Host 許可・rollback 確認は AM-B 合流時に親が処理する、との扱い。Sam の指示で推論セッションの切替（resession）を一回行った。
- 追記前の PR #27 の head は 09d917f（Gitea と GitHub で一致）、統合 branch は f481e02 のまま、worktree は clean だった。
- root の `npm run typecheck`（全 workspace）: exit 0。
- root の `npm test`（全 workspace、1 回目）: exit 1。broker が 20 file 中 4 file・242 件中 4 件失敗（238 件合格）。他は合格: cli 4 file・47 件、client 60 file・548 件、core 17 file・119 件、nuxt 8 file・78 件、protocol 4 file・44 件。
  - 失敗した 4 件: `test/fallback.test.ts`、`test/fast-takeover.test.ts`、`test/mesh.test.ts`、`test/mesh3.test.ts` の各 1 件。いずれも 35 秒前後かかっていた。
  - この 1 回目の実行は、途中でハーネスの一時停止（SIGSTOP）を受けてから再開したもの。
- 失敗した 4 file だけを停止なしで再実行: 4 file・33 件すべて合格（exit 0）。
- 基点 f481e02 から PR head までの差分に `packages/broker` 配下の file は 0 件。
- 推定（未証明）: 1 回目の 4 件の失敗は一時停止による時間切れ。根拠は上の 3 点だけで、失敗時の error 文は読んでいない。
- git 管理外の `wt-resume-a/.scratch/real/perm/run.sh` の web 起動部（49〜53 行）に出る環境変数名（名前だけを読んだ）: `AGENT_MESSENGER_CLIENT_STATE`、`AGENT_MESSENGER_DISCOVERY`、`AGENT_MESSENGER_HOST`、`AGENT_MESSENGER_NAME`、`AGENT_MESSENGER_PORT`、`AGENT_MESSENGER_WEB_ALLOWED_HOSTS`、`AGENT_MESSENGER_WEB_STATE`、`AGENT_MESSENGER_WEB_TOKEN`。前の節で「変数名は未確認」とした点は、`AGENT_MESSENGER_WEB_ALLOWED_HOSTS` が使われていると確認できた。
- Issue #26 の comment は 0 件だった。

### 変更ファイル
- この追記だけ。code・試験・`docs/web.md` は変えていない。
- 稼働中の 443 入口・外部中継・web は変更も停止もしていない。`perm/` は読んだだけ。

### 未実施・未検証（完了として扱わない）
- broker の試験全体（20 file）を停止なしで通した実行は無い。合格を確認したのは、失敗した 4 file の再実行と、1 回目に合格した 16 file だけ。
- `AGENT_MESSENGER_WEB_ALLOWED_HOSTS` の値に Funnel の host 名が入っているか（値は読んでいない）。
- 前の節の残り: 稼働中の入口への適用、ChatGPT の MCP 登録が URL の query を保つか、独立レビュー、#27 の merge、PR #21 本文の更新、AM-B の #3 / #12 差分との合流、実 client が余分な Authorization を送らないこと。

### 再開の手順
1. `wt-am-a-26` で `git status` と `git log --oneline -3`、`gh pr view 27 --repo unagents/agent-messenger` を確かめる。
2. broker の全体を確かめるなら `cd packages/broker && npx vitest run` を一時停止なしで最後まで走らせる。
3. 以降は前の節の「再開の手順」2・3 と「将来の切替手順」に従う（push 前に Gitea と GitHub の branch 一覧を照合、force なし）。

## 追記 2026-12-24 07:47 JST: PR #27・#28 の統合 branch への合流、Host 許可・登録 URL 維持・rollback の手順

対象は統合 branch `feature/web-http-events-resume` と候補 PR #21（draft、宛先 master）。作業は worktree `wt-am-a-26`（合流のため detached HEAD）。この節が最新で、前の 2 節の「未実施・未検証」のうち、下に書いた項目だけが更新される。稼働中の 443 入口・外部中継・web・実 broker・公開範囲は変更も停止もしていない。

### 指示（sam-http から agent-messenger で受領、07:27 JST）
- 親の上で PR #27・#28 の独立差分レビューを各 1 回、認証入口と abort・未読回収の競合を確認し、必要最小の修正の後に親候補へ合流する。隔離環境だけで最小の統合確認をし、Funnel の Host 許可と登録 URL 維持・rollback の手順を準備する。現行通信の切替、master への merge、正式配布は別判断。全 workspace の試験の反復はしない。

### 実施内容
- PR #27（AM-A、秘密 path と query token の入口）: 独立レビュー（委譲）を 1 回。結論は高・中の指摘なし、低 2 件。うち 1 件（`docs/web.md` の秘密 path の項が、query token 未設定の場合を分けていなかった）を 242b74c で直した（文書 1 行。実装と試験は変えていない）。残りの低 1 件は未対応で、内容はこの文書に写していない（委譲結果はセッション履歴にある）。
- PR #28（AM-B、切断した `check_messages` の本文を未読へ戻す）: 独立レビューの委譲は 2 回とも報告を返さなかった（未完了）。代わりに AM-A が code を読んだ（#28 の作者ではない）。読んで確かめた点:
  - #28 の code 差分は `packages/client/src/hosts/web.ts` の `tools/call` で signal を `registry.call` へ渡す変更と、`docs/web.md` の 1 行、試験 `web-reconnect.test.ts`（5 件）。`packages/core` と `web/http.ts` は変えていない。
  - signal は `core/src/tools/registry.ts` から `check_messages` の handler（`core/src/tools/defs.ts`）へ届き、abort 時は `core/src/inbox.ts` の `restore` が本文を持ち越しの先頭へ戻し、次の `check_messages` が新着より先に返す。
  - 切断の検知（`res` の close 時に書き終えていなければ abort）は基点 f481e02 の `http.ts` に元からあり、#27 の入口（秘密 path・query token）でも同じ `dispatch` を通る。
- 合流: 親 f481e02 の上に #27（head 242b74c）を merge commit 820fe6f、続けて #28（head 39b5ceb）を merge commit 9792302 で合流した。衝突は 0 件（`docs/web.md` と `hosts/web.ts` は自動 merge）。
- push: fast-forward を確かめ、force なしで Gitea へ push した。push の前後で Gitea と GitHub の branch 一覧は一致（96 本）、変わったのは統合 branch だけ。GitHub 上で #27・#28 は MERGED、PR #21 の head は 9792302（draft のまま）。この追記の commit を push すると head はさらに 1 つ進む（文書だけ）。

### 確認できた事実（合流 commit 9792302、手元、macOS、隔離の試験だけ）
- `packages/client` の `npm run build` exit 0、`npm run typecheck` exit 0。
- `npx vitest run web`（packages/client）: 9 file・114 件すべて合格。内訳は `web-reconnect` 5、`web-e2e` 12、`web-http-query` 7、`web-http` 10、`web-events` 30、`web-events-gap` 13、`web-events-spec-diff` 14、`web-webhook` 17、`web-git-hang` 6。
  - 既存 path + Bearer、秘密 path、query token の入口: `web-http`・`web-http-query`・`web-e2e`。
  - HTTP 再接続と未読の回収、通知（Events）の重複なし: `web-reconnect`・`web-e2e`。
  - `Host`・`Origin` の検査: `web-http` の 1 件。
- 統合 branch は master に対して 111 commit 先、遅れ 0、56 files、+8532 / -68。

### Funnel の Host 許可と登録 URL の維持（準備だけ。未実行）
- 本体は `Host` を検査し、許可に無ければ 403（`Host not allowed`）を返す。許可は loopback・待ち受けアドレスと `AGENT_MESSENGER_WEB_ALLOWED_HOSTS`（カンマ区切り）。web を直接 Funnel の後ろに置くなら、Funnel の host 名をこの変数に入れる。
- 前の節で伏せ字のまま読んだ `run.sh` の変数名は、文字数から `AGENT_MESSENGER_WEB_ALLOWED_HOSTS` と推定する（未確認。値に Funnel の host 名が入っているかも読んでいない）。
- 切替前の確認（loopback だけで足りる）: web の port へ `Host: <Funnel の host 名>` を付けて `GET /health` と `/mcp/<秘密>` の initialize を送り、403 にならないこと。403 なら変数へ host 名を足して web を再起動する。
- 登録 URL（`https://<Funnel の host 名>/mcp/<秘密>`）は、外部中継が今照合している秘密と同じ値を `AGENT_MESSENGER_WEB_PATH_SECRET` に入れれば変わらない（値が本体の形式に合うことは前の節で確認済み）。切替の各段は前々節の「将来の切替手順」のとおりで、未実行。

### rollback の手順（未実行）
- 合流を戻す: 統合 branch で `git revert -m 1 9792302`（#28）と `git revert -m 1 820fe6f`（#27）を必要な方だけ行い、force なしで push する。push の前に Gitea と GitHub の branch 一覧を照合する。
- 切替を戻す: 前々節の「将来の切替手順」の「戻し方」（443 の向き先を外部中継の port へ戻す。web の環境変数を外し、entry を元の build にして再起動）。

### 変更ファイル
- 合流で入ったもの: #27 の `packages/client/src/web/http.ts`・`hosts/web.ts`・`test/web-http-query.test.ts`・`test/web-e2e.test.ts`・`docs/web.md`、#28 の `hosts/web.ts`・`test/web-reconnect.test.ts`・`docs/web.md`・AM-B の引継ぎ文書。
- AM-A がこの節の作業で変えたのは `docs/web.md` の 1 行（242b74c）と、この追記。

### 未実施・未検証（完了として扱わない）
- #28 の独立レビュー（委譲）は成立していない。上の確認は AM-A が code を読んだもので、abort の時点ごとの競合（同時の `check_messages`、新着との順序）は動作では確かめていない。
- 秘密 path・query token 経由での「切断 → 未読の回収」の試験は無い（`web-reconnect` は Bearer の入口）。
- 合流 commit での packages/client 全体・全 workspace の試験は実行していない（指示により反復しない）。broker の試験全体を停止なしで通した実行も無いまま。
- 稼働中の入口への適用、Funnel の Host 許可の実値の確認、実 client が余分な Authorization を送らないこと、ChatGPT の MCP 登録が URL の query を保つか。
- master への merge、正式 release・publish（別判断）。

### 再開の手順
1. Gitea と GitHub の branch 一覧を照合し、統合 branch が両方で同じ commit（この追記の commit）を指すことを確かめる。
2. `wt-am-a-26` は detached HEAD。作業を続けるなら統合 branch の head から新しい branch を切る（`feat/messenger-web-gate-auth` は 242b74c のままで merge 済み）。
3. 試験を足すなら、`web-reconnect.test.ts` の 1 件目を秘密 path の入口で繰り返す 1 件が最小。
4. 切替は Sam・利用者の承認の後、前々節の「将来の切替手順」とこの節の Host 許可の確認に従う。

## 追記 2026-12-24 07:48 JST: PR #21 の本文を更新、Sam への報告

対象は前の節と同じ（統合 branch `feature/web-http-events-resume`、候補 PR #21）。この節が最新で、前の節の内容はそのまま有効。code・試験・`docs/web.md` は変えていない。

- PR #21 の本文の先頭に「更新 2026-12-24 07:47 JST」の節（合流の SHA、試験結果、未実施・未検証、手順の場所）を足した。以前の本文は下に残した。読み戻しで、draft のまま・以前の本文が残っていることを確かめた。これで、前の節までの「未実施」のうち「PR #21 本文の更新」は済み。
- この追記の commit の push で統合 branch と PR #21 の head が 1 つ進む（文書だけ）。code の最新は merge commit 9792302 のまま。PR 本文の head の行はこの commit に合わせて直す。
- この後、Sam（sam-http）へ SHA と結果を agent-messenger で報告して作業を終える。送信の成否はこの文書には書けていない（commit の後に送るため）。
- 残作業・未検証・再開の手順は前の節（07:47 JST）のとおり。

## 追記 2026-12-24 07:50 JST: Sam の受領、AM-B の追加 fixture 待ちで待機

対象は前の節と同じ（統合 branch `feature/web-http-events-resume`、候補 PR #21、worktree `wt-am-a-26` は detached HEAD）。この節が最新。code・試験・`docs/web.md` は変えていない。稼働中の 443 入口・外部中継・web・実 broker・公開範囲は変更も停止もしていない。

### 確認できた事実
- 前の節で「成否を書けていない」とした Sam（sam-http）への報告は、送信に成功した（agent-messenger の応答で確認。delivery は pull）。
- Sam の返信（07:50 JST 受領）: 統合 ce228ff・code 9792302、web の試験 114 件合格、手順を確認した。現行通信の停止・切替・公開はしない。#28 は「作者以外の AM-A による差分読取の記録」として受領し、追加の反復レビューは不要。秘密 path・query token 経由の「切断 → 未読復帰」の fixture だけを AM-B に追加依頼する。AM-A は親の成果を保全し、resession を 1 回行い、AM-B の最終差分が届いた後に Sam の指示で再開する。
- これにより、前の節までの「未実施・未検証」のうち「#28 の独立レビュー」は Sam の判断で追加不要になった（委譲レビューが成立していない事実と、abort の時点ごとの競合を動作で確かめていない事実は変わらない）。「秘密 path・query token 経由の切断 → 未読の回収の試験が無い」は AM-B の担当になった（この時点で未着）。

### 残作業・阻害要因
- AM-B の追加 fixture の到着待ち。到着と Sam の再開指示までは AM-A の作業は無い。
- それ以外の未実施・未検証は 07:47 JST の節のまま（合流 commit での全体試験、稼働中の入口への適用、Host 許可の実値、実 client の Authorization、ChatGPT の登録が query を保つか、master への merge、正式配布）。

### 再開の手順
1. Sam の再開指示を agent-messenger で受ける。AM-B の差分の PR 番号・head を確かめる（`gh pr list --repo unagents/agent-messenger --state open`）。
2. Gitea と GitHub の branch 一覧を照合し、統合 branch の head がこの追記の commit から動いているかを確かめる。
3. AM-B の差分を読み（試験だけのはず。`packages/client/src` に変更があれば内容を確かめる）、隔離の `npx vitest run web`（packages/client）で確かめてから、merge commit で統合 branch へ合流し、force なしで push する。PR #21 の本文と、この文書を更新する。

## 追記 2026-12-24 08:05 JST（AM-A: PR #29 の合流。これが最新の状態）

対象: 統合 branch `feature/web-http-events-resume`、worktree `wt-am-a-26`（detached HEAD）。前の節（07:50 JST）の「待機」はここで終わった。

### 経緯（前の節の後）

- 07:51 JST ごろ: Sam（sam-http）へ「リセッション完了」の報告を送り、送信の結果は Message sent だった（前の節には書けていなかった）。
- 08:00 JST ごろ: AM-B から PR #29 の引継ぎが届いた。Sam へ到着の報告と再開の可否の確認を送り（Message sent）、Sam から再開の承認を受けた。承認の内容: PR #29 の `357e17d` の対象差分だけを 1 回確かめる、必要な web 対象の試験を 1 回、親 branch へ合流、両 remote へ push、PR #21 の更新。既存の試験の反復はしない。現行通信の切替・正式配布・master merge は別判断。旧 client の `NAME_PENDING` の別件は実装を変えず、運用上の推奨と新規 Issue の要否を Sam へ短く報告する。

### 実施内容と確認できた事実

- PR #29 の差分（基点 `ce228ff` から `357e17d` まで、4 commit）を読んだ。変更は `packages/client/test/web-reconnect.test.ts`（+113 行ほど、試験 3 件の追加と、入口を選べるようにした補助関数）と `docs/history/20261223-web-http-events/handoff-am-b-session.md` の 2 file だけ。`packages/*/src` の変更は 0 件。試験の secret path と query token は実行ごとに作る合成の値。
- `357e17d` を merge commit `43a1c14`（親 `ca67747`・`357e17d`）で合流した。衝突 0 件。
- `43a1c14` で（手元 macOS、隔離の試験だけ、1 回）: `packages/client` の `npm run build` は rc=0、`npx tsgo -p tsconfig.json` は rc=0、`npx vitest run web` は 9 file・117 件すべて合格（`web-reconnect` は 8 件: 既存 5、追加 3）。
- `packages/*/src` は merge commit `9792302` から変わっていない（`git diff --name-only 9792302 HEAD` に src は 0 件）。
- PR #29 の head は Sam の承認の後に `7e2e5dd` へ進んでいた（GitHub・Gitea とも）。`357e17d..7e2e5dd` は 1 commit で、`handoff-am-b-session.md` に 1 行（AM-B の報告の送信の記録）を足しただけ。承認の対象は `357e17d` なので、この 1 commit は合流していない。このため GitHub 上の PR #29 は MERGED にならず OPEN のままになる見込み。

### 別件: 旧 client の NAME_PENDING（source を読んだだけ。実行はしていない。実装は変えていない）

- v0.13.1 の `packages/client/src/peer.ts` は `/register` の応答の `ok` を見ずに `peer.id = reg.id` とする。
- v0.14.0〜v0.14.4 の `packages/core/src/peer.ts` には `postWithNameRetry` があり、`NAME_PENDING` の時は `retry_after_ms`（無ければ既定値）待って同じ要求を送り直す。`registerPeer` と `set-name` がこれを通る。
- `docs/release-0.14.2.md` の「既知の事」(a) に、古い client（0.12.3・0.13.1）が名前の衝突の答えを読めず「Registered as peer undefined」のままになること、前の持ち主が死んだとみなせる時（1.5 秒）は起こし直しで名前を受け継ぐことが書かれている。
- Issue の検索（`NAME_PENDING`）で当たったのは #10 の 1 件で、題は mesh の間欠失敗の件。

### 変更ファイル（この節の commit と merge）

- merge `43a1c14`: `packages/client/test/web-reconnect.test.ts`、`docs/history/20261223-web-http-events/handoff-am-b-session.md`。
- この節の commit: この文書だけ。

### 未実施・未検証（完了として扱わない）

- PR #29 の `7e2e5dd`（文書 1 行）の合流と、PR #29 の close。Sam の判断待ち。
- PR #29 の独立レビュー（委任）はしていない。AM-A（作者ではない）が差分を読んだだけ。追加した試験の繰り返しの実行、Linux での実行もしていない。
- 合流 commit での packages/client 全体・全 workspace の試験（指示どおり実行していない）。
- 稼働中の入口への適用、Funnel の Host 許可の実値の確認、実 client での確認、現行通信の切替、master への merge、正式 release・publish。
- この commit の push、PR #21 本文の更新、Sam への報告の送信の成否は、この節には書けていない（commit の後に行うため）。

### 再開の手順

1. `cd wt-am-a-26 && git fetch origin`。統合 branch の head を Gitea（`git ls-remote --heads origin feature/web-http-events-resume`）と GitHub（`gh api repos/unagents/agent-messenger/branches/feature/web-http-events-resume -q .commit.sha`）で照合する。
2. Sam が `7e2e5dd` の合流を承認したら、差が文書 1 行だけであることを `git diff 357e17d 7e2e5dd --stat` で確かめ、merge commit で合流し、force なしで push する。PR #29 が MERGED になったことを確かめる。
3. 戻す時は `git revert -m 1 43a1c14`（#29）、`git revert -m 1 9792302`（#28）、`git revert -m 1 820fe6f`（#27）。

## 追記 2026-12-24 08:09 JST（AM-A: PR #29 の close、旧 client の扱い、候補と rollback。これが最新の状態）

対象: 統合 branch `feature/web-http-events-resume`、worktree `wt-am-a-26`（detached HEAD）。前の節（08:05 JST）の「Sam の判断待ち」はここで解けた。

### 経緯（前の節の後）

- 08:06 JST ごろ: 前の節の commit `b75116b` を force なしで push し、Gitea・GitHub とも `b75116b` で一致した。PR #21 の本文の head 行を更新し、Sam（sam-http）へ報告を送った（送信の結果は Message sent）。前の節ではどれも未記載だった。
- 08:08 JST: Sam の返信。統合 `b75116b` と web 117 件を確認した。PR #29 の `7e2e5dd` は handoff だけなら親 branch へ追加しない。`357e17d` が祖先であることを確かめ、完了コメントを付けて PR #29 を close してよい。`NAME_PENDING` は現行 client で修正済みなので、旧 client の更新推奨を記録し、新規 Issue は作らない。候補と rollback の手順を保全し、resession を 1 回行う。正式配布と稼働中の通信の切替は別判断。

### 実施内容と確認できた事実

- `git merge-base --is-ancestor 357e17d <統合 branch の head b75116b>` は成立した。
- `git diff --name-only 357e17d 7e2e5dd` は `docs/history/20261223-web-http-events/handoff-am-b-session.md` の 1 file だけ（1 commit）。親 branch には入れていない。
- PR #29 に完了コメント（合流 SHA `43a1c14`、確認の結果、文書だけの残り `7e2e5dd`）を付けて close した。close の後の読み戻し: `CLOSED head=7e2e5dd comments=1`。branch `feat/messenger-resume-b-secret-path` は消していない。GitHub 上の表示は MERGED ではなく CLOSED。戻す時は `gh pr reopen 29 --repo unagents/agent-messenger`。
- この節では code も試験も変えていない。試験の実行もしていない。

### 旧 client の NAME_PENDING（Sam の判断: 新規 Issue は作らない）

- 推奨: client を 0.14.x へ上げる。v0.14.0〜v0.14.4 の core は `NAME_PENDING` の時に待って同じ要求を送り直す（`packages/core/src/peer.ts` の `postWithNameRetry`）。
- v0.13.1 以前の client を残す間: 同名で起こし直す前に 2 秒以上空ける（`docs/release-0.14.2.md` の「既知の事」(a): 前の持ち主が 1.5 秒黙っていれば名前を受け継ぐ）。同じ名前が生きている間の 2 つ目は「Registered as peer undefined」のまま使えない。
- 根拠は source と文書を読んだことだけ。AM-A は実行で再現していない。AM-B の実測（3 秒後も前の行のまま）の原因は推定のまま。

### 候補（提示のみ。master への merge・公開はしていない）

- 候補は PR #21（OPEN・draft、base master）。head はこの節の commit（`git log --oneline -1` で読む）。
- `packages/*/src` の最新は merge commit `9792302`。その後は PR #29 の合流 `43a1c14`（試験 1 file と AM-B の引継ぎ文書）と、引継ぎ文書の commit だけ。
- 確認済みの範囲: `43a1c14` で `packages/client` の build・typecheck は rc=0、`npx vitest run web` 1 回は 9 file・117 件すべて合格。

### rollback の手順（準備だけ。未実行）

- 合流を戻す: `git revert -m 1 43a1c14`（#29）、`git revert -m 1 9792302`（#28）、`git revert -m 1 820fe6f`（#27）。新しい順に行い、force は使わない。
- 稼働中の入口の切替の戻し方、Funnel の Host 許可、登録 URL の維持は「追記 2026-12-24 07:47 JST」の節にある。そこに書いた Host 許可の変数名は推定で、値は読んでいない。

### 未実施・未検証（完了として扱わない）

- PR #29 の独立レビュー（委任）。AM-A（作者ではない）が差分を読んだだけ。追加した試験の繰り返しの実行、Linux での実行。
- #28 の独立レビュー（Sam の判断で追加はしない）。abort の時点ごとの競合は PR #29 の試験 1 件が 1 回通っただけ。
- 合流 commit での packages/client 全体・全 workspace の試験（指示どおり実行していない）。
- 稼働中の入口への適用、Funnel の Host 許可の実値の確認、実 client での確認、現行通信の切替、master への merge、正式 release・publish（別判断）。
- この commit の push、PR #21 本文の更新、resession、Sam への報告の送信の成否は、この節には書けていない（commit の後に行うため）。

### 再開の手順

1. `cd wt-am-a-26 && git fetch origin`。統合 branch の head を Gitea（`git ls-remote --heads origin feature/web-http-events-resume`）と GitHub（`gh api repos/unagents/agent-messenger/branches/feature/web-http-events-resume -q .commit.sha`）で照合し、この文書の最後の commit と同じかを確かめる。
2. AM-A に残る作業は無い。Sam（sam-http）の指示が来るまで待機する。指示が無いまま切替・master merge・正式配布へ進まない。
3. 切替の指示が来たら、07:47 JST の節の手順を、Host 許可の変数名と実値を確かめてから使う。
