# 引継ぎ: Issue #3 web サブコマンド（Streamable HTTP の MCP と MCP Events）

- 対象: GitHub unagents/agent-messenger Issue #3
- branch: feature/web-http-events（worktree `wt-web/`、base は master `6da675d`）
- 範囲: 配布候補の作成と検証まで。merge・版の変更・publish・本番 broker の変更はしていない。
- 利用者向けの説明は [docs/web.md](../../web.md)。
- PR: https://github.com/unagents/agent-messenger/pull/4 （2026-12-23 作成、master 向け、open、未 merge）
- Issue #3 への証跡コメント: https://github.com/unagents/agent-messenger/issues/3#issuecomment-7967907101 （2026-12-23、PR 本文と同じ内容）
- Issue #3 には 2026-12-22T21:06Z に「並行実行方式の更新」のコメントがある（証跡コメントを付ける直前に読んだ）。作業の進め方に関する内容で、この作業の方式は変えていない。扱いはサムへ確認中。（2026-12-23 追記: このコメントの投稿者は `tamamushi` で、この作業の証跡コメントも同じ `tamamushi` として投稿されている。投稿者名ではどの作業の投稿かを区別できない。サムへは「アカウント `tamamushi` からのコメントで、私の投稿ではない」と伝えてあり、投稿者名で区別できない点は追って伝える。）
- サムへの報告: 2026-12-23 に agent-messenger で 2 件送信した（途中経過と確認 2 点、受入候補の報告と確認 a〜c）。確認の内容は、refresh 時の secret 省略の扱い、実機検証の担当と手順、上記コメントをこの作業に適用するか、native 検証のホストと手順。この行を書いた時点で返信は届いていない。再開時は `check_messages` で返信を読む。
- 最新状態（2026-12-23、head `2d23c18` の push 後）: サムへ 3 件目を送信した（native の darwin-arm64 実測による前回報告の訂正、`toolchain/perry` が 0.5.1520 である件、linux-x64 の native を流せるホストの問い合わせ）。上の行の「2 件」はその前の状態。3 件とも返信は届いていない。`2d23c18` で追加した試験（`web-webhook.test.ts` の「review A3-sec」）はサムへまだ伝えていない。PR #4 は open・未 merge で、この行を書く直前の読み取りでは MERGEABLE / CLEAN。
- 最新状態（2026-12-23、head `416454a` の再実測後）: サムへ 4 件目を送信した（`416454a` での再実測の結果、`2d23c18` で追加した試験、Issue #3 のコメントの投稿者名に関する訂正）。上の行の「まだ伝えていない」「3 件」はその前の状態。4 件とも返信は届いていない。新しい確認事項は増やしていない。
- 最新状態（2026-12-23 07:50 JST ごろ、隔離 relay の準備後。上の 2 行より新しい）: PR #4 の Sam のコメント（7969675170・7970215991・7970237011）に沿い、隔離した HTTP MCP を用意した。構成は、隔離 broker 127.0.0.1:7910、web 127.0.0.1:7911、pack 用 registry 127.0.0.1:7921、テスト peer `relay-test-peer`。`tailscale serve --https=8443`（tailnet only）で `https://macbook-pro2023.tail1a816f.ts.net:8443/mcp` に出している。loopback と tailnet の URL 経由の両方で 8 PASS / 0 FAIL（MacBook-Pro2023 上の検証スクリプトからの実測）。token は `.scratch/sam-relay/web-token`（mode 0600。`.scratch/` は worktree の info/exclude で除外）にだけあり、Issue・PR・メッセージには載せていない。サムへ 5 件目（接続先と、判断依頼 3 点: token の受け渡し方法、既存 broker への接続可否、代替の到達経路）を送信し、PR #4 にコメント 7970646607 を投稿した。サムの返信は届いていない。レーン A（secret 必須・rotation の試験 6 件と `docs/web.md` の追記）はこの行と同じ commit に入れた。commit 前の worktree で build・typecheck・全テストは exit 0（client は 503 件 pass）。src は変えていない。未実施・未検証: 既存 broker（mini10:7901）への web の接続（サムの承認待ち）、mini10 からこの URL への到達（こちらから mini10 への tailscale ping が通ることだけ確認）、サム側からの呼び出し、MCP Events による自動起床、終了条件 5（ChatGPT / Dot 実機）、linux-x64 native、Dot 接続用環境（この 2 レーンの結果はこの行の時点で確認できていない）。relay は起動したまま。停止は `bash .scratch/sam-relay/relay.sh stop` と `tailscale serve --https=8443 off`。再開手順: check_messages でサムの返信を読む → token の受け渡しと既存 broker 接続の可否の指示に従う → 承認が無い間は既存 broker へつながない。
- 最新状態（2026-12-23 08:20 JST ごろ。上の行より新しい。ローカル branch `int/web-http-events-pr8-tests` だけにあり、未 push）: 2026-12-22T22:53:56Z に remote の branch `feature/web-http-events` と `feature/web-http-events-secret-rotation` が削除され、PR #4 と PR #8 が未 merge で close された（actor は `tamamushi`、操作者は未確定）。`6f044c3` を同じ branch 名へ push し直し（force なし）、PR #4 を reopen した（PR #4 のコメント 7971006265）。PR #8（head `76482c8`）は別セッション（peer `mi04l763`、`/Users/koube/work/tools/jai`）のサブエージェントが作ったもので、戻していない。同じ Issue を 2 つのセッションが担当しており、push と PR 操作の担当は `mi04l763` がユーザーに確認中。決まるまで両セッションとも push・PR 操作・branch 操作をしない。`76482c8` にだけあった試験 2 件（`web-webhook.test.ts` の「looks the name up again on the next POST」、`web-events.test.ts` の「does not post the next event of a subscription while the head is still in flight」）をこの branch へ取り込んだ。src は変えていない。取り込んだ状態で `npm run build`・`typecheck`・`npm test` は exit 0（client は 505 件 pass）。受入スクリプト・e2e-mcp・native はこの状態では流していない。`76482c8` の docs/web.md の secret の記述と rotation の試験 1 件は取り込んでいない（`6f044c3` 側を残した）。隔離 relay は稼働中で Funnel 経由の `/health` は 200。Sam の Cloud 環境からの initialize / list_peers / send_message / check_messages は未確認（relay の log に該当する記録を見つけていない）。Linux x64 native の検証（lenovo-ts）は委任して実行中で、結果は未取得。次に再開する手順: 1) `check_messages` で `mi04l763` とサムの返信を読む。2) 担当がこちらに決まったら、この branch の commit を `feature/web-http-events` へ fast-forward で push し、PR #4 の本文に SHA と結果を書く。3) Linux x64 native の結果を受け取って PR に書く。4) Sam 側の疎通を確認する。
- 最新状態（2026-12-23 08:25 JST ごろ。上の行より新しい。ローカル branch `int/web-http-events-pr8-tests` だけにあり、未 push）: Linux x64 native の検証（Issue #6）を lenovo-ts（Linux 6.8.0-139 x86_64、glibc 2.39、node v22.23.4、npm 10.9.9）で `6f044c3` に対して実測した。委任は 2 回とも結果を返さなかったので、メインが直接流した。`npm ci`・`npm run build`・`npm run typecheck`・`npm test` は exit 0（client は 503 件 pass）。`node scripts/e2e-mcp.mjs --broker direct --no-native` は exit 0、103 passed / 0 failed。native build は `PATH=<llvm-tools bin>:$PATH PERRY_HOME=<home> node scripts/build-native.mjs --clean` で exit 0、`[strip-dedup]` は完了（98 行、non-fatal 0 件。`error` を含む 1 行は Perry の案内文）。生成物 `packages/client/native/messenger-client-linux-x64` は ELF64 x86-64、23119312 bytes、sha256 `b1423cd78d0143fdfa1a793f44f78314edf658166383769f30d0f0abc580153e`（`packages/client-linux-x64/bin/messenger-client` も同じ sha256）。native 込みの `node scripts/e2e-mcp.mjs --broker direct` は exit 0、110 passed / 0 failed、skip 0 件、`mcp native` の PASS 行 19 件。道具: Perry は公開 npm の `@perryts/perry-linux-x64@0.5.1665`、clang は LLVM 23.1.1 の Linux X64 tarball（sha256 `832aeb58d105de1cabc7b982dd2c65de0610f7377df48ae8fc2dd8e97420a15c`）、llvm-nm / llvm-objcopy は rust の llvm-tools nightly 2026-09-21（sha256 `f4a7240bfbf9073d4d2b5f1bff63eb0641deaaa81db9d49f64b1602dbb3d6032`、LLVM 23.1.1）。runtime lib の `.zst` はスクリプトの `zstd -d` が exit 1 だったが（symlink のため）、build は通った（Perry 側が展開したとみられるが、展開先は未確認）。HOME・XDG・TMPDIR は `~/am-issue3-linux-native/` の下へ向けた。実 HOME の `~/.cache/perry`・`~/.perry`・`~/.config/agent-messenger` は存在しない。既存の `127.0.0.1:7901`・`7902`（pid 2893566）は開始前と同じ pid で、触れていない。log は Linux の `~/am-issue3-linux-native/logs/` と Mac の `wt-web/.scratch/linux-native/logs/`（git 管理外）にある。未検証: `0755f46` での Linux 実測（Linux は `6f044c3` だけ。差分は試験 2 件と文書で src は同じ）、Linux arm64、native binary の配布 package としての install 経路。PR #4 の push・PR 操作の担当は未確定のまま: このセッションには「push・PR・branch操作はwt-webに一任。あなたは独立レビュー専任」、`mi04l763` には「あなたがPR #4のpush・PR操作を一元管理する」というユーザー入力が届き、文面どおりだと担当が逆になる。両セッションからユーザーに確認中で、回答まで両方とも push・PR 操作・branch 操作をしない。Sam の Cloud 環境からの initialize / list_peers / send_message / check_messages は未確認のまま。次に再開する手順: 1) 担当の回答を確認する。2) こちらが持つ場合は、この branch を `feature/web-http-events` へ fast-forward で push し、PR #4 に SHA・Mac と Linux の実測・未検証項目を書く。こちらがレビュー専任の場合は、push せず、Linux の実測結果と指摘を PR #4 のコメントで報告する。3) Sam 側の疎通を確認する。
- 最新状態（2026-12-23 08:35 JST ごろ。上の行より新しい）: 担当が決まった。こちらから出した確認「PR #4 の push・PR 操作を持つのは wt-web 側のこのセッションでよいか」にユーザーが「ok」と回答し、push・PR 操作・branch 操作は wt-web 側のセッションが持つ。`mi04l763` は担当にかかわらず push・PR 操作・branch 操作をせず、独立レビューの準備を進めて指摘を PR #4 に書くと連絡してきた（`mi04l763` 側に届いたユーザー入力は「あなたが一元管理する」の 1 件のままで、そちらからもユーザーに確認中）。`5c0ed6b` を GitHub の `feature/web-http-events` へ push した（`6f044c3` からの fast-forward、force なし、commit 2 件、src の変更なし）。両 worktree の `origin` は Gitea の mirror（読み取り専用）を指しているので、remote の設定は変えず、GitHub の URL を直接指定し、認証は `gh auth git-credential` をその呼び出しに限って使った。push 後に `ls-remote` で head が `5c0ed6b` であることを確認し、PR #4 にコメント 7971837427（SHA・Mac と Linux の実測・未検証項目）を書いた。PR #4 は OPEN / MERGEABLE。ローカル branch `int/web-http-events-pr8-tests` が remote の `feature/web-http-events` と同じ系列で、`wt-web` のローカル branch `feature/web-http-events` は `6f044c3` のまま（隔離 relay がこの worktree の build を使っているので動かしていない）。隔離 relay は 08:29 時点で 4 process とも稼働、`/health` は 200。未検証・未完了: Sam の Cloud 環境からの initialize / list_peers / send_message / check_messages（relay の web の log は 07:39 から更新なし）、`mi04l763` 側の独立レビューの結果、`5c0ed6b` 以降の commit そのものでの試験（差分は文書だけ）、Mac の native 込み e2e（`0755f46` 以降）、Linux arm64、native binary の配布 package としての install 経路。次に再開する手順: 1) PR #4 と Issue #3 のサムの新着コメント、`check_messages`、relay の `web.log` の更新を確認する。2) サムの疎通が確認できたら PR #4 に記録する。到達できていない場合は、サムへ URL・health・認証の受け渡し方法を再提示する。3) 独立レビューの指摘が PR #4 に出たら対応する。push は同じ手順（GitHub の URL 直接指定、force なし）で行う。
- 最新状態（2026-12-23 08:40 JST ごろ。上の行より新しい）: `7497249` を GitHub の `feature/web-http-events` へ push 済み（`5c0ed6b` からの fast-forward、force なし、PR #4 のコメント 7971883951）。Mac darwin-arm64 の native 込み e2e を `7497249` で実測して通った: `wt-web-int` で Perry 0.5.1665（`wt-web/.scratch/perry1665/home2`）と llvm-nm 23.1.1（`toolchain/llvm-tools-nightly-2026-09-21`）を使い、`node scripts/build-native.mjs --clean` が exit 0（`non-fatal` 0 件、binary 19809104 bytes、sha256 `118aa48f1bf5cfcda27cc44b91ebbe516cd46808719746dff240f1297fa3c7f3`）、`node scripts/e2e-mcp.mjs --broker direct` が exit 0 で `E2E OK: 110 passed, 0 failed (darwin-arm64, broker=direct)`、`mcp native` を含む行は 19 件、`FAIL` の行は 0 件。log は `wt-web-int/.scratch/build-native-7497249.log` と `wt-web-int/.scratch/e2e-mcp-native-7497249.log`（git 管理外）。build が書き換えた `packages/client-darwin-arm64/package.json` は commit 済みの内容へ戻した。サムへは既存 broker の peer `sam` 宛てに、Funnel の URL・Mac 側から測った health（200）と認証なしの `/mcp`（401）・認証の受け渡し状況の確認を 08:32 JST ごろ送った（秘密値は送っていない）。08:35 JST 時点で返信なし、隔離 relay の web の log は 07:39 から更新なし。未検証・未完了: Sam の Cloud 環境からの `/health` と initialize / list_peers / send_message / check_messages、既存作業 peer との双方向、`mi04l763` 側の独立レビューの結果、この行を追記した commit そのものでの試験（差分は文書だけ）、Linux arm64、native binary の配布 package としての install 経路、終了条件 5（ChatGPT / Dot 実機）。次に再開する手順: 1) `check_messages` と PR #4・Issue #3 の新着、relay の `web.log` の行数（11 行から増えたか）を確認する。2) サムが到達できていれば結果を PR #4 に記録する。到達できていない、または token を受け取れていない場合は、サムの返信にある経路で受け渡し方法を決め直す。3) サム自身の 4 操作の成功を確認するまで既存 broker への接続には進まない。4) 確認が終わったら `tailscale funnel --https=8443 off` と `bash .scratch/sam-relay/relay.sh stop`（`wt-web` で）で隔離 relay を止め、token を作り直す。
- 最新状態（2026-12-23 09:00 JST ごろ。上の行より新しい）: 2026-12-22T23:46:15Z に `9825835` → `1b27326` の push があった（fast-forward、commit 1 件、actor は `tamamushi`）。wt-web のセッションの push ではなく、push 元のセッションは未確認（`mi04l763` に問い合わせたが返信を読めていない）。差分は `docs/web.md` と `packages/client/test/web-events.test.ts` で、src の変更はない。`1b27326` を Mac（darwin-arm64）で実測した: `npm run build`・`npm run typecheck`・`npm test` は exit 0（client は 56 files / 507 件 pass）、受入スクリプトは 33 件 pass / 0 fail、`node scripts/e2e-mcp.mjs --broker direct --no-native` は 108 passed / 0 failed。`1b27326` で流していないもの: native 込み e2e（`7497249` で 110 件 pass）、Linux x64（`6f044c3` で実測）。公開版との関係: tag `v0.14.4` と既定 branch `master`（どちらも `6da675d`）に `web` の実装は無く、npm の latest は `@unagents/messenger` と `@unagents/messenger-client` が 0.13.1。PR #4 のコメント 7972343044・7972464451 に記録した。隔離 relay は 4 process とも稼働し `/health` は 200。Sam の Cloud 環境からの initialize / list_peers / send_message / check_messages は未確認のまま（relay の `web.log` は 07:39 から 11 行で増えていない。PR #4 と Issue #3 に Sam の新着コメントは無い）。独立レビューの結果は未取得。次に再開する手順: 1) `check_messages` と PR #4 の新着で Sam と `mi04l763` の返信を読む。2) Sam が接続したら relay の `web.log` の行数で着信を確かめ、4 操作の成功を Sam の報告と突き合わせる。3) `1b27326` の push 元を確かめ、二重 push を避ける。4) 最新 head で native 込み e2e と Linux x64 を流し直すかを Sam に確認する。
- 最新状態（2026-12-23 09:05 JST ごろ。上の行より新しい）: `acaa715`（`1b27326` に引継ぎ文書の追記 1 件を足したもの。`7497249` 以降 `packages/*/src` の差分は無い）を push し、PR #4 にコメント 7972529437 を入れた。`acaa715` を Mac（darwin-arm64）で native 込みで実測した: `npm run build` は exit 0、`node scripts/build-native.mjs --clean` は exit 0（Perry 0.5.1665、build log の non-fatal 0 件・error 0 件、生成物は Mach-O arm64 で 19809104 bytes、sha256 は `118aa48f1bf5cfcda27cc44b91ebbe516cd46808719746dff240f1297fa3c7f3`）、`node scripts/e2e-mcp.mjs --broker direct` は 110 passed / 0 failed（`mcp native` の行は 19 件、FAIL の行は 0 件）。`acaa715` で流していないもの: 受入スクリプトと `npm test`（`1b27326` で実測）、Linux x64（`6f044c3` で実測）。隔離 relay は 4 process とも稼働し `/health` は 200。Sam の Cloud 環境からの initialize / list_peers / send_message / check_messages は未確認のまま（relay の `web.log` は 07:39 から 11 行で増えていない。PR #4 に Sam の新着コメントは無い）。`1b27326` の push 元のセッションは未確認。独立レビューの結果は未取得。次に再開する手順: 1) `check_messages` と PR #4 の新着で Sam と `mi04l763` の返信を読む。2) Sam が接続したら relay の `web.log` の行数で着信を確かめ、4 操作の成功を Sam の報告と突き合わせる。3) 独立レビューの指摘を PR #4 で受け取り、対応する。4) 最新 head で Linux x64 を流し直すかを Sam に確認する。
- 最新状態（2026-12-23 09:10 JST ごろ。上の行より新しい）: Linux x64（lenovo-ts、Linux 6.8.0-139-generic x86_64、node v22.23.4）で `dd115b0` を実測した。`npm ci`・`npm run build`・`npm run typecheck`・`npm test` は exit 0、`e2e-mcp.mjs --broker direct --no-native` は 103 passed / 0 failed、`build-native.mjs --clean` は exit 0、native 込みの `e2e-mcp.mjs --broker direct` は 110 passed / 0 failed（`mcp native` の行 19 件）。生成物 `messenger-client-linux-x64` は 23119312 bytes、sha256 `028d4831186dc790369777329b774d89899e76c89558a20cdcd350ba66e884ef`。書き込みは lenovo-ts の `~/am-issue3-linux-native/` の下だけで、こちらが起動した process は残っていない。lenovo-ts の 7901・7902 を listen する bantou-server は 23:59:04 UTC に再起動していた（pid 2893566 → 2972194）。こちらの実行（23:59:49〜00:03:21 UTC）の前後では同じ pid で、再起動の原因は未確認。その後、別のメインセッションが `2ea50c0` を push した（`dd115b0` の上に 1 件、差分は `docs/web.md` 65 行の 1 行、レビュー 6470800226 の必須 1 への対応、PR #4 のコメント 7972795101）。こちらで差分を読み、`events.ts` 436〜440 行と合うことを確認して、`wt-web-int` を `2ea50c0` へ fast-forward した。`2ea50c0` では build・試験を流していない。`agent-messenger-cap` から 0.13.2 の npm publish の依頼が届いたが、着手せずに断り、その後 cap が依頼を取り消した（公開作業は何もしていない）。未検証・未確認: Mac の受入スクリプトは `1b27326`、Mac の native 込み e2e は `acaa715` での実測のまま。Sam の Cloud 環境からの initialize / list_peers / send_message / check_messages は未確認（relay の `web.log` は 11 行で増えていない）。`2ea50c0` の再レビューの結果は未取得。レビュー 6470800226 の任意提案 3 件は未対応。次に再開する手順: 1) `check_messages` と PR #4 の新着で Sam と別セッションの返信を読む。2) push の前に `git ls-remote` で remote の head を確かめる（別セッションが push することがある）。3) Sam が接続したら relay の `web.log` の行数で着信を確かめ、4 操作の成功を Sam の報告と突き合わせる。4) 再レビューの指摘を PR #4 で受け取り、対応する。
- 最新状態（2026-12-23 09:15 JST ごろ。上の行より新しい）: `70168f7`（`2ea50c0` に引継ぎ文書の追記 1 件）を GitHub の `feature/web-http-events` へ push 済み（force なし、PR #4 のコメント 7972849241）。Mac darwin-arm64 で `70168f7` を実測した。`npm run build`・`npm run typecheck`・`npm test` は exit 0（vitest 225 / 38 / 507 / 113 / 78 / 44 件 pass）、`e2e-mcp.mjs --broker direct --no-native` は 108 passed / 0 failed。同じ `--no-native` で Linux（`dd115b0`）は 103 件。項目名で比べると、差は Mac 側にだけある 5 件（`fallback:` 4 件と `mcp auto (no platform package)` 1 件）で、Linux 側にだけある項目は無い。この 5 件は `scripts/e2e-mcp.mjs` 995 行の `if (haveNative)` の中にある。Mac の worktree には 08:57 生成の native binary があり、Linux の `--no-native` は native build の前に流した。これが原因という点は推定で、`haveNative`（838 行）の判定元は読み切っていない。Linux の native 込み log には `fallback` を含む行が 10 件ある。再レビュー 6470868813（対象 `dd115b0..2ea50c0`）の判定は承認相当、必須なし。未検証・未確認: `70168f7` での Mac の受入スクリプト、Mac の native 込み e2e、Linux の再実行は流していない（Mac の受入スクリプトは `1b27326`、Mac の native 込み e2e は `acaa715`、Linux は `dd115b0` での実測）。Linux arm64 は未実施。Sam の Cloud 環境からの initialize / list_peers / send_message / check_messages は未確認（relay の `web.log` は 11 行で増えていない、health は 200）。レビュー 6470800226 の任意提案 3 件は未対応。次に再開する手順: 1) `check_messages` と PR #4 の新着で Sam と別セッションの返信を読む。2) push の前に `git ls-remote` で remote の head を確かめる。3) Sam が接続したら relay の `web.log` の行数で着信を確かめ、4 操作の成功を Sam の報告と突き合わせる。4) 任意提案 3 件の扱いを Sam に確認する。
- 最新状態（2026-12-23 09:20 JST ごろ。上の行より新しい。上の行の「推定」を訂正する）: `dff8b52`（`70168f7` に引継ぎ文書の追記 1 件）を push 済み（force なし、PR #4 のコメント 7972961265）。e2e の件数の差（Mac 108 件、Linux 103 件）の原因を確認した。`scripts/e2e-mcp.mjs` 837〜838 行の `haveNative` は `packages/client-<platform>-<arch>/bin/messenger-client` の有無を見る（上の行とコメント 7972961265 で根拠に挙げた `packages/client/native/` ではない）。この file は `build-native.mjs` 139 行が複製して作り、`.gitignore` 6 行（`packages/client-*/bin/`）の対象。Mac の `packages/client-darwin-arm64/bin/messenger-client` は 08:57 JST 生成で、e2e は 09:10 JST に流したので、`--no-native` でも `if (haveNative)` の 5 件が走った。Linux の `packages/client-linux-x64/bin/messenger-client` は 00:02:43 UTC 生成で、`--no-native` の log は 00:02:29 UTC に終わっており、実行時には file が無く 5 件は走らなかった。つまり `--no-native` の件数は、その worktree で native build を済ませているかで 103 件か 108 件に変わる。未検証・未確認は上の行と同じ（`dff8b52` では build・試験を流していない。`70168f7` からの差分は引継ぎ文書だけ）。次に再開する手順も上の行と同じ。
- 最新状態（2026-12-23 09:25 JST ごろ。上の行より新しい。上の行までの「relay の log に着信が無い」を訂正する）: head は `6d86a3a`（`dff8b52` に引継ぎ文書の追記 1 件、push 済み、PR #4 のコメント 7972988770）。`6d86a3a` を Mac darwin-arm64 で実測した: `npm run build` exit 0、`node scripts/e2e-mcp.mjs --broker direct`（native 込み、binary は 08:57 JST 生成）110 passed / 0 failed、受入スクリプト（`wt-web/.scratch/accept.mjs`、git 管理外。`npm pack` した 4 package を一時 directory で実行）33 pass / 0 fail・exit 0。試験名と pack の名前・版・shasum は `1b27326` の実行と同じ。`npm ci`・typecheck・`npm test` は `6d86a3a` では未実施。訂正: 隔離 relay の `web.log` は要求を記録しない（ローカルから `/health` が 200 でも 11 行のまま）。log の行数では Sam の要求が届いたかを判定できない。PR #4 のコメント 7973117643 で訂正した。未確認のまま: Sam の Cloud 環境からの `/health` と initialize / list_peers / send_message / check_messages（Sam 側の結果待ち）、Dot の callback URL と Dot が `events/subscribe` を自分で発行するか（記録なし）、終了条件 5。別のメインセッション（peer `mi04l763`）から、push の前に SHA と内容を知らせるよう依頼があり、了承した。この追記の commit は、`mi04l763` の返事を確認するまで push しない。再開手順: (1) `check_messages` で `mi04l763` と Sam の返信を読む。(2) 返事があれば remote の head が動いていないことを確かめて通常 push する（force なし）。(3) Sam から `/health` の結果が届いたら、relay 側で要求を観測できる手段（state file の更新、または要求を記録する proxy）を用意してから双方向の試験へ進む。

## 最新の状態（2026-12-23 時点。下の「経緯」より新しい）

### 実装したもの

- CLI `agent-messenger web [--host] [--port]`（packages/cli/src/main.ts・commands.ts）。client の `./web` entry（dist/web.mjs）を直接起動する。stdio の process を起こして HTTP へ中継する構成ではない。
- packages/client/src/mcp.ts: MCP の共通処理を `createMcpDispatcher` に出し、stdio（`createStdioServer`）と HTTP（hosts/web.ts）が同じ dispatcher とツール registry を使う。
- packages/client/src/web/http.ts: Streamable HTTP（POST / DELETE `/mcp`、GET は 405）、Bearer 認証、Host / Origin 検査、HTTP session。
- packages/client/src/web/events.ts: `events/list`・`events/subscribe`・`events/unsubscribe`、購読と配信待ちの state file、配信・再試行。
- packages/client/src/web/webhook.ts: Standard Webhooks の署名、callback URL とアドレスの検査、POST。
- packages/core/src/index.ts: `KEEP_UNREAD` の export を追加。
- 文書: docs/web.md（新規）、README.md・docs/usage.md・docs/architecture.md に追記。

### 検証の結果（実行したもの）

- `npm run build`・`npm run typecheck`・`npm test`: 最新コミットの 1 つ前（試験と文書を含むコミット）で 3 つとも exit 0。件数は末尾の「実行記録」。
- 受入スクリプト（workspace 外へ `npm pack` した cli / client / broker / protocol を入れ、CLI から実 broker・`web`・別の stdio peer を起動）: 33 PASS / 0 FAIL。実行はコミット `1459669`。その後の差分は試験と文書だけで、実行された `web.mjs` の sha256 は workspace の dist と一致した。
  - 含むもの: HTTP の initialize / tools/list / tools/call、list_peers・send_message・check_messages の双方向、stdio と HTTP のツール定義の一致（HTTP 13、stdio 14。差の 1 つは channel 専用）、stdio が Claude channel を宣言し続けること、購読→challenge→実 broker の着信→受信側で独立に計算した HMAC の一致→2xx、HTTP session が無い間の受信と配信、再接続、SIGTERM で exit 0、再起動後に受領済みを再送しないこと、unsubscribe。
- `node scripts/e2e-mcp.mjs --broker direct --no-native`（既存の統合確認、node の組）: コミット `999294d` で 103 passed / 0 failed、exit 0。
- head `b280ab1` での流し直し（2026-12-23）: `npm run build`・`npm run typecheck`・`npm test` は 3 つとも exit 0、受入スクリプトは 33 PASS / 0 FAIL、`e2e-mcp.mjs --broker direct --no-native` は 103 passed / 0 failed。`b280ab1` より後のコミットは、文書と、試験 1 件の追加（`web-webhook.test.ts` の「review A3-sec」。src は変えていない）。試験を追加した作業ツリーで `npm run build`・`npm run typecheck`・`npm test` が 3 つとも exit 0 のときだけ commit する手順にした。受入スクリプト・e2e-mcp・native はその後流し直していない。（古い状態。次の行で流し直した。）
- head `416454a` での流し直し（2026-12-23。`b280ab1` より後の差分は文書と試験 1 件で、src は同じ）: 受入スクリプトは 33 PASS / 0 FAIL、`e2e-mcp.mjs --broker direct --no-native` は 108 passed / 0 failed、Perry 0.5.1665（下の行と同じ `PERRY_HOME`）で `build-native.mjs --clean` が exit 0（`(non-fatal)` 0 件）、native 込みの `e2e-mcp.mjs --broker direct` は 110 passed / 0 failed。バイナリの sha256 は `b280ab1` のときと同じ `732127f8d606cf64ea0acd49cf4c48770250675a737f762e383f7b7fcb95cb7a`。`npm run build`・`typecheck`・`test` は `2d23c18` の作業ツリーで exit 0 を確かめたのが最後で、`416454a`（文書だけの追加）では流していない。
  - `--no-native` が 103 から 108 に増えた理由: `packages/client-darwin-arm64/bin/messenger-client` があると、`--no-native` でも `fallback:` の 4 件と `mcp auto (no platform package)` の 1 件が走る（`scripts/e2e-mcp.mjs` の `haveNative`）。今回は native build の生成物が残っていた。試験名を比べ、前回にあって今回無いものは 0 件だった。
- native 配布経路（darwin-arm64 のみ、head `b280ab1`、2026-12-23）: Perry 0.5.1665 と llvm-tools 23.1.1 で `node scripts/build-native.mjs --clean` が exit 0（`(non-fatal)` 0 件、`[strip-dedup]` 完了）、続けて `node scripts/e2e-mcp.mjs --broker direct`（native 込み）が 110 passed / 0 failed、exit 0。生成した `packages/client/native/messenger-client-darwin-arm64` と `packages/client-darwin-arm64/bin/messenger-client` の sha256 はともに `732127f8d606cf64ea0acd49cf4c48770250675a737f762e383f7b7fcb95cb7a`（どちらも gitignore 対象で commit していない）。
  - `PERRY_HOME` は repo の `toolchain/perry` ではなく、公開 npm の `@perryts/perry-darwin-arm64@0.5.1665` から `wt-web/.scratch/perry1665/home2` に組んだ（`rel/perry` は package の `bin/perry`、`rel/libperry_runtime.a` は `perry doctor` が `~/Library/Caches/perry/libs/976e31-6b2aee59` に展開したもの、他の lib は package の `lib/*.zst` を zstd で展開、clang は `toolchain/perry/llvm`）。`toolchain/` は書き換えていない。
  - `toolchain/perry` の Perry は 0.5.1520 で、これで build した native は分岐元 `6da675d` でも e2e が 69 passed / 41 failed、head は 73 passed / 37 failed（失敗 36 件が共通）。文書が指定する 1665 ではないので、この結果は合否の根拠にしていない。1520 の head だけで失敗した `mesh 2` の原因は未確認（1665 では pass）。
- vitest の追加試験（packages/client/test/web-*.test.ts、packages/cli/test/cli.test.ts）: 並行呼出し・複数 session・認証失敗・session 上限・Host/Origin、再試行と順序・重複排除・再起動・期限・secret 交換・410・413・unsubscribe・別 principal・不正 callback・署名を拒む callback・2 送信者からの連続着信。

### 独立レビュー

- レビュー B（配信の正しさ。コードを読み、一部を実行）: major 3 件（unsubscribe の保存失敗でメモリだけ消える、seen 上限の文書と実装の食い違い、broker の peer timeout の未記載）を修正・文書化し試験を追加。minor 4（410・期限切れの削除を保存できなかった場合）は文書に書き、試験を追加。
- レビュー A3-sec（セキュリティ。コードを読んだだけ）: blocker なし。major 1 件（`ALLOW_PRIVATE_CALLBACKS` と loopback 以外の bind の併用）を起動拒否に修正。IPv6 は 2000::/3 だけを公開扱いにし 3fff::/20 を拒否、webhook 応答の 64 KiB 超で打ち切り、session 上限の再検査を修正し試験を追加。
- レビュー A3-spec（MCP Events 適合。コードと公式文書の抜粋を読んだだけ）: major (a) 並行 subscribe の二重登録は 10 並行の試験で再現せず（1 購読）、試験を追加。(c) 配信 payload が payloadSchema の 7 項目と一致することを e2e 試験に追加。(d) 文書の `http:` 許可は実装（`ALLOW_PRIVATE_CALLBACKS` のときだけ）と一致しており食い違いではなかった。(b) は下の未確定事項。

### 未検証・未確定（完了として扱わない）

1. 終了条件 5（ChatGPT / Dot 実機での購読→新着で自動起動→HTTP ツールで返信）: 未実証。fixture の結果だけがある。Dot 受入は保留。
2. native 配布経路: darwin-arm64 は 2026-12-23 に実測した（上の「検証の結果」）。未検証で残るのは、linux-x64 の native build と e2e、repo の正規の `PERRY_HOME`（`toolchain/perry` を 0.5.1665 にしたもの）での build、native client の長時間稼働。（古い状態: 2026-12-23 の前半までは「この環境に Perry が無く未検証」としていた。）
3. `events/subscribe` の refresh で `delivery.secret` を省略した要求: 現状は invalid params で拒否（毎回必須）。公式文書から必須か任意か読み取れず、サムへ確認を送った（2026-12-23）。この文書を書いた時点で返信なし。
4. A3 の minor・提案のうち未対応のもの: loopback 以外の bind でも loopback 名の `Host` が通る、`/health` が認証より前にある（応答は `{ ok: true }` だけ）、要求 body の上限超過時に `req.destroy` しない（413 と `connection: close` は返す）、HTTP の同時接続数の上限が無い、principal が SHA-256 の先頭 64 bit、callback の port を制限していない、`events/subscribe` で受け取った `cursor` を使わない、購読の寿命の途中で権限を再検査しない。
5. A3-sec が「実行しないと確かめられない」とした 2 点:
   - autoSelectFamily が lookup を迂回しないこと: 2026-12-23 に試験を追加して実行した（`packages/client/test/web-webhook.test.ts` の「review A3-sec」）。node v24.16.0、`getDefaultAutoSelectFamily()` が true の状態で、resolver が `::1` と `127.0.0.1` の 2 件を返すと、resolver への問い合わせは 1 回で、2 件目のアドレスで fixture に届いた。同じ応答で `allowPrivate` なしなら `address_not_allowed` で、fixture には何も届かなかった。確かめたのはこの 1 つの組合せと node の版だけ。
   - 接続後の検査より前に byte が出ないこと: 未検証。検査を通った名前が非公開アドレスへつながる状況をローカルで作れていない。
6. 証跡のログ（`wt-web/.scratch/`）は repo に入れていない。ローカルの worktree にだけある。

### 次に再開する手順

1. `cd wt-web && git status --short | grep -v scratch`（差分なしのはず）、`git log --oneline 6da675d..HEAD`。
2. PR は #4（上記）。branch は GitHub へ直接 push した。Gitea の origin には push していない。GitHub と Gitea の同期の向きはこの作業では確認していないので、`gh api repos/unagents/agent-messenger/git/ref/heads/feature/web-http-events` で branch が残っているかを確認し、消えていたら push し直す。Issue #3 のコメントは `gh issue view 3 --repo unagents/agent-messenger --comments` で確認し、無ければ PR 本文の要旨を付ける。
3. agent-messenger の `check_messages` でサムの返信を確認し、未確定事項 3 を反映する（省略を受け付けるなら events.ts の subscribe と試験・docs/web.md を変える）。
4. native は darwin-arm64 だけ実測済み。linux-x64 はこの mac では流せなかった（2026-12-23、OrbStack の docker で `--platform linux/amd64` の container が `exec format error`）。linux-x64 のホスト（Perry 0.5.1665 と llvm-tools を置いたもの）で `PATH=<llvm-tools の bin>:$PATH PERRY_HOME=... node scripts/build-native.mjs` と `node scripts/e2e-mcp.mjs --broker direct` を流す。darwin で再現するときは `wt-web/.scratch/perry1665/home2` を `PERRY_HOME` にする（無ければ上の「検証の結果」の手順で組み直す）。build は `packages/client-darwin-arm64/package.json` を書き換えるので、終わったら `git checkout -- packages/client-darwin-arm64/package.json` で戻す。
5. 再検証は `npm run build && npm run typecheck && npm test`、受入スクリプトは `.scratch/accept.mjs`（`npm pack` の一覧を引数に、workspace の外の dir で実行）。

## 経緯（古い状態を含む）

- 最初のコミット `3de1530` で実装と文書、次に受入検証、その後レビュー B・A3 の指摘の修正、試験の追加の順に進めた。途中の「未」の記録は `.scratch/notes.md` にあり、上の「最新の状態」が優先する。
- レビュー A は報告が残らない失敗が 3 回あり、資料束を 1 回で読む形（A3-sec・A3-spec）にして完了した。

## 実行記録（コマンドの出力から転記）

### コミット（6da675d..HEAD、この文書のコミットより前）

```
999294d test, docs: 410 の購読削除を保存できなかった場合の再起動後の挙動を試験と文書に追加 (issue #3)
1459669 test: 同一 identity の並行 subscribe が 1 購読になること、配信 payload が payloadSchema と一致することを追加 (issue #3)
538b1c1 fix: private callback と外部 bind の併用を拒否、IPv6 は global unicast のみ公開扱い、webhook 応答を 64KiB で打ち切り、session 上限の並行すり抜けを防ぐ (issue #3)
c0d6d91 fix: 購読解除の保存失敗を巻き戻す、site-local・IPv4-compatible IPv6 を非公開扱いに、重複排除の上限と peer timeout を文書化 (issue #3)
70aed94 test: web e2e に並行呼出し・複数クライアント・大量着信・期限更新・拒否系を追加 (issue #3)
3de1530 feat: web サブコマンドで Streamable HTTP MCP と MCP Events を提供 (issue #3)
```

### npm test（999294d、workspace ごとの集計行）

```
build_exit=0
typecheck_exit=0
test_exit=0
Test Files  18 passed (18)
Tests  225 passed (225)
Test Files  3 passed (3)
Tests  38 passed (38)
Test Files  56 passed (56)
Tests  496 passed (496)
Test Files  16 passed (16)
Tests  113 passed (113)
Test Files  8 passed (8)
Tests  78 passed (78)
Test Files  4 passed (4)
Tests  44 passed (44)
```

## 最新状態（2026-12-23 10:05 JST、ローカル `6c96a00` の Mac 回帰と PR への記録）

この節が最新。これより上の記述は、それぞれの時点の状態である。

- 対象: worktree `wt-web-int/`、branch `int/web-http-events-pr8-tests`（upstream の設定なし）、ローカルの head `6c96a00`。PR #4 の head は `6d86a3a` のままで、`6c96a00` は未 push。`6d86a3a` との差分はこの文書だけ。
- 実施と結果（成功を確認したもの）:
  - `npm ci` / `npm run build` / `npm run typecheck`: いずれも exit 0。
  - `npm test`（2 回目、PATH の先頭に Xcode の git 2.50.1 を置いた状態）: exit 0。workspace ごとに 225 / 38 / 507 / 113 / 78 / 44 件すべて passed（Test Files 18 / 3 / 56 / 16 / 8 / 4）。log は `wt-web-int/.scratch/regress-6c96a00/test2.log`。
  - 試験後の残プロセス 0。隔離 relay（127.0.0.1:7910・7911）の `/health` は 200。
  - PR #4 へコメント 7974271838 として記録し、投稿後に読み戻した。
- 1 回目の `npm test` が終わらなかった件:
  - client の `reresolve`・`e2e`・`channel-push` 計 15 件が timeout になり、vitest が終了しなかった。job は取り消した。
  - 観測: この Mac で 09:19 JST ごろから `/usr/local/bin` の x86_64 binary（Homebrew の git 2.36.1、gh 2.89.0、bomtool、brotli）が `--version` でも応答しない。試験の子プロセスの `git rev-parse` も止まっていた。10:00 の時点でも変わらない。Xcode の git（arm64）と `arch -x86_64 /bin/ls` は応答する。
  - 原因は未特定。Rosetta 経由の起動が詰まっている疑いがある（`oahd` は 47 日稼働、data volume の使用率は 99%）。止まったままの git / gh が約 40 個残っているが、こちらが起動した job 以外は止めていない。
  - Homebrew の git を使った状態での `npm test` の成功は確認していない。
- 迂回に使ったもの（どちらも `wt-web-int/.scratch/bin/`、git の管理外）:
  - `git`: Xcode の git（`/Applications/Xcode.app/Contents/Developer/usr/bin/git`）への symlink。
  - `gh-arm64`: 公式 release の arm64 版 gh 2.89.0。公式の checksums と照合して一致を確認した。認証は既存の keyring をそのまま使う。
- 変更ファイル: この文書だけ（src・試験・`docs/web.md` の変更なし）。
- 未実施・未確認:
  - `6c96a00` とこの追記の push。`mi04l763` へ事前連絡を送ったが、10:05 の時点で返事が無い。
  - Sam の Cloud からの到達と 4 操作（initialize / list_peers / send_message / check_messages）。
  - Dot の callback URL と events/subscribe。
  - 終了条件 5。
  - Linux native での回帰（上の結果は Mac のみ）。
- 再開手順:
  1. `export PATH=$PWD/.scratch/bin:$PATH` を `wt-web-int/` で実行してから git を使う。Homebrew の git / gh が復旧していれば不要（`/usr/local/bin/git --version` が数秒で返るかで判断する）。
  2. `check_messages` で `mi04l763` の返事を確かめる。push 可の返事があり、remote の `feature/web-http-events` が `6d86a3a` のままなら、force なしで push する。動いていたら push せずに SHA を知らせる。
  3. PR #4 の新しいコメント（Sam の指示）を `.scratch/bin/gh-arm64 pr view 4 -R unagents/agent-messenger --json comments` で確かめる。

## 最新状態（2026-12-23 10:10 JST、push の担当と再開手順 2 の訂正）

この節が最新。1 つ上の節（10:05 JST）の「未実施」と「再開手順 2」のうち、push に関する記述はこの節で置き換える。

- push の結果: `mi04l763`（メイン）が `6d86a3a..f0b2bc6` を force なしで GitHub の `feature/web-http-events` へ push した（01:07Z の連絡）。こちらでも `gh-arm64` で読み、branch の head と PR #4 の headRefOid がどちらも `f0b2bc6` であることを確認した。
- 再開手順 2 の訂正: PR #4 の push・branch 操作はメインが一元管理し、wt-web 側（`wt-web-int/`）は push しない。commit を足すときは、先に SHA・親・変更 file・行数を `mi04l763` へ知らせ、メインが差分を読んでから force なしで push する。
- 補足: `wt-web-int/` の `origin` は Gitea（pull mirror）で、そこに `feature/web-http-events` は無い。push 先は GitHub で、メインの clone から行う。
- 変更ファイル: この文書だけ。
- 引き続き未実施・未確認: Sam の Cloud からの到達と 4 操作、Dot の callback URL と events/subscribe、終了条件 5、Linux native での回帰、Homebrew の git を使った状態での `npm test`。

## 最新状態（2026-12-23 10:20 JST、Sam の結果待ち）

この節が最新。上の節（10:10 JST）の内容は有効で、ここでは追加の事実だけを書く。

- push: `mi04l763`（メイン）が `f0b2bc6..25da161` を force なしで push した（01:11Z の連絡）。10:20 JST に `gh-arm64` で読み、PR #4 は OPEN、headRefOid は `25da161`。`wt-web-int/` の HEAD も `25da161`。
- Sam 側の結果: 受け取っていない。10:20 JST の `check_messages` は新着なし。PR #4 に 01:01:42Z より後のコメントは無く、Issue #3 に 2026-12-23T00:00Z より後のコメントも無い。
- 隔離 relay: 127.0.0.1:7910・7911 の `/health` は 200（10:20 JST）。`wt-web/.scratch/sam-relay/web-events.json` は 07:43:19 JST から更新が無く、subscriptions 0 件、deliveries 0 件、seen 2 件、dropped 0。seen の 2 件は 07:42〜07:43 JST のこちらの検証の 2 通と件数が合う。Sam・Dot からの `events/subscribe` は記録されていない（未実施か未到達かは判定できない）。
- `mi04l763` へ送った回答（10:16・10:17 JST）: 接続先は Funnel の URL（PR #4 のコメント 7970924164）。実測済みは 07:42〜07:43 JST のこちらの検証スクリプトだけ（loopback と Funnel の URL でそれぞれ 8 pass / 0 fail。どちらも Mac 自身から流した）。Sam への結果の催促はメインが行う、と 01:11Z の連絡にある。
- 残っているプロセス: こちらが 10:09 JST ごろ起動した読み取りコマンド `tailscale serve status`（pid 38774）と `tailscale funnel status`（pid 38803）が応答せず、TERM と KILL を送っても残った（状態 U、親 1。10:15 JST に確認）。Funnel の設定は CLI で読めていない。これ以上の kill は出していない。`/usr/local/bin/tailscale` と `/usr/local/bin/python3` は x86_64 の binary で、python3 で JSON を読む手順も 8 秒で止まった。
- 変更ファイル: この文書だけ。build・試験はこの節の時点で流していない。
- 未実施・未確認: Sam の Cloud 環境からの `/health` と initialize / list_peers / send_message / check_messages、既存作業 peer との双方向、短期テスト認証の受け渡し経路の決定、relay 側で要求を観測する手段の用意、Dot の callback URL と `events/subscribe`、終了条件 5、Linux native での回帰、`25da161` での `npm ci`・typecheck・`npm test`。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を読む。(2) Sam から `/health` の結果が届いたら、要求を観測できる手段を用意してから 4 操作の確認へ進む。認証の受け渡し経路は Sam か利用者の決定に従う。(3) Sam 自身の 4 操作を確認するまで既存 broker への接続には進まない。(4) commit を足したら SHA・親・変更 file・行数を `mi04l763` へ知らせ、push はメインに任せる。(5) 確認が終わったら Funnel と relay を止め、認証の値を作り直す（残っている 2 つの `tailscale … status` は再起動後に消えたかを確かめる）。

## 最新状態（2026-12-23 10:35 JST、`b1f205f` の独立レビューの回帰実測と指摘 1 件）

この節は上の 10:20 JST の節より新しい。対象は PR #4 head `b1f205f`（worktree `wt-web-int`、branch `int/web-http-events-pr8-tests`）。レビュー側は code を変更していない。変更ファイルはこの文書だけ。

### 実施内容と確認できた事実

- PR #4 の head が `b1f205f` であることを `gh pr view` で読み戻した（OPEN）。
- `b1f205f` で `npm run typecheck` は exit 0。
- `b1f205f` で `npm test`（`CI` 未設定、`NO_COLOR=1`）は exit 0。6 workspace 全件 pass（225・38・507・113・78・44 件）。
- `b1f205f` で `npm test`（`CI=1`）は exit 1。失敗は `packages/cli` の `--version` 試験 1 件だけ（期待 `0.13.1`、実際 `[log] 0.13.1`）。`packages/cli` 単体では `CI` 未設定と `NO_COLOR=1` のみで 38 件 pass、`CI=1` で 1 件 fail。
- 原因: citty 0.1.6 が `consola.log(meta.version)` / `consola.log(usage)` で出力し、`CI` が設定されていると stdout に `[log] ` が前置される。`CI=1 node packages/cli/dist/main.mjs --version` → `[log] 0.13.1`（`CI=true` も同じ、exit 0）。`--help` も同じ。
- PR #4 由来ではない: base `6da675d` の一時 worktree で citty だけの最小スクリプトを流すと `CI` 未設定で `9.9.9`、`CI=1` で `[log] 9.9.9`。`package-lock.json` の citty 関連行は `6da675d`..`b1f205f` で差分 0。base の `main.ts` も `meta.version: VERSION` を citty に渡している。限定事項: base の CLI 自体を build して実行した確認ではない（node_modules は `b1f205f` 側を参照）。
- repo に `.github/workflows` は無く、GitHub Actions でこの試験は走らない。
- PR #4 へコメント 2 件を投稿し、掲載を読み戻した: 7975037297（実測と指摘）、7975058082（PR 由来ではないことの追記）。指摘は非ブロッキングで、対応は wt-web / Sam の判断に任せた。
- 一時 worktree `wt-web-int/.scratch/base-6da675d` は削除済み。`wt-web/.scratch/base`（`6da675d`、detached）はこのレビューで作ったものではなく、触れていない。
- relay（port 7910・7911 の `/health` は 10:32 JST に 200）と Funnel には触れていない。

### 未検証・未確定（完了として扱わない）

- Sam 自身による `/health` と initialize / list_peers / send_message / check_messages。10:33 JST 時点で agent-messenger・PR #4・Issue #3 のどこにも結果は届いていない。`web-events.json` は購読 0 件のまま 07:43 JST から更新なし。
- Linux native での試験（`[log]` の件を含む）。
- `[log]` 前置の修正そのもの（未着手。`--version` を `process.stdout.write` で直接出す、または試験の子プロセス env から `CI` を除く案を PR に提示しただけ）。
- この節を加えた commit での試験は流していない（差分はこの文書だけ）。

### 次に再開する手順

1. `mcp__agent-messenger__check_messages` と PR #4 / Issue #3 の 2026-12-23T01:32:52Z より後のコメントを読み、Sam の結果の有無を確かめる。
2. Sam の 4 操作の成功が確認できるまで、実運用接続へは進まない。
3. この節の commit はローカルのみ。push は wt-web のセッション（`mi04l763`）の担当で、レビュー側からは push しない。
4. 回帰を流すときは `CI` を付けない（付けると上記の 1 件が落ちる）。

## 最新状態（2026-12-23 10:47 JST、10:35 JST の節の「Linux native での試験」の訂正）

この節は上の 10:35 JST の節より新しい。対象は PR #4 head `5724a1c`（`mi04l763` が force なしで push し、レビュー側で `gh pr view` により head を読み戻した）。変更ファイルはこの文書だけ。

- 訂正: 10:35 JST の節の未検証項目「Linux native での試験（`[log]` の件を含む）」は範囲が広すぎた。Linux x64 native は `dd115b0` で実測済みと、この文書の 09:10 JST ごろの行に記録がある（lenovo-ts、`npm ci`・build・typecheck・`npm test` が exit 0、native 込み `e2e-mcp.mjs --broker direct` が 110 passed / 0 failed）。レビュー側はこの実測を再実行していない（記録の読み取りだけ）。
- レビュー側で確認した事実: `git diff --stat dd115b0 HEAD -- 'packages/*/src' 'packages/*/test' package-lock.json` の出力は空（差分 0）。
- Linux で未検証として残るもの: `CI=1` を付けたときの `--version` 試験の挙動（Mac でだけ実測）、Linux arm64、native binary の配布 package としての install 経路、`dd115b0` より後の commit での Linux 実測（src・試験の差分は無い）。
- Sam 自身による `/health` と initialize / list_peers / send_message / check_messages は 10:45 JST 時点でも未着（agent-messenger、PR #4、Issue #3 のいずれにも結果なし。`web-events.json` は 07:43 JST から更新なし）。
- 再開手順は 10:35 JST の節と同じ。この節の commit はローカルのみで、push は `mi04l763` の担当。

## 最新状態（2026-12-23 11:13 JST、公開 URL の `/health` の読み取り確認と Sam への状況確認）

この節は上の 10:47 JST の節より新しい。対象は PR #4 head `dd92853`（OPEN、レビュー側で `gh pr view` により読み戻した）。変更ファイルはこの文書だけ。

- 実施内容: 11:02 JST に Sam（`wlkcok91`）へ agent-messenger で状況確認を 1 通送った（未試行・`/health` 不達・4 操作のどれかで失敗・4 操作成功・認証未受領のどれに当たるかの質問。秘密値は書いていない）。11:11 JST 時点で返信なし。
- 確認できた事実:
  - `list_peers`（10:56 JST）で Sam の peer `wlkcok91`（mini10）は既存 broker に接続中（last seen 01:55:57Z）。
  - この Mac から Funnel の URL（port 8443）の `/health` は 200（body `{"ok":true}`）、認証なしの `POST /mcp` は 401（11:07 JST）。この Mac は tailnet 内なので外部到達の証拠ではない。
  - Mac の外にある JAI の `web_fetch` から同じ URL の `/health` を取得し、body `{"ok":true}` が返った（11:12 JST ごろ）。取得元が tailnet の外であることは未確認。
  - relay の `web.log` は 11 行のまま 07:39 JST から、`web-events.json` は 07:43 JST から更新なし。port 7910・7911 の `/health` は 200（11:11 JST）。
- 未実施・未確認: Sam の Cloud 環境からの `/health` と initialize / list_peers / send_message / check_messages、既存作業 peer との双方向、Dot からの登録・購読・着信・本文取得・購読解除、Linux での `CI=1` の挙動、Linux arm64、native binary の配布 package としての install 経路。
- 阻害要因: Sam の返信待ち。relay が `/health` の要求を log に残さないため、Sam 側の到達を relay 側から観測できていない。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を読む。(2) Sam の回答の分類に応じて、不達なら Sam 側の error 文言と時刻を PR #4 に記録し、成功なら relay の `web.log` の行数増加と突き合わせる。(3) この節の commit はローカルのみで、push は `mi04l763` の担当。

## 最新状態（2026-12-23 11:32 JST、PR #4 への状況報告コメントと Sam の返信待ち）

この節は上の 11:13 JST の節より新しい。対象は PR #4 head `bf2bf16`（OPEN、レビュー側で `gh pr view` により読み戻した）。変更ファイルはこの文書だけ。

- 実施内容: 11:25 JST に PR #4 へコメント `7976357295` を投稿した（レビュー側で確認した事実、未検証項目、Sam への 5 択の確認。秘密値と URL 本体は書いていない）。投稿後に `gh pr view` で読み戻した。11:13 JST に Sam（`wlkcok91`）へ agent-messenger で 2 通目の確認を送った。
- 確認できた事実:
  - `bf2bf16` は `mi04l763` が force なしで push し、PR #4 の head が `bf2bf16` であることをレビュー側でも読み戻した（11:17 JST）。
  - `list_peers`（11:17 JST）で Sam の peer `wlkcok91`（mini10）は既存 broker に接続中（last seen 02:17:42Z）。
  - 11:30 JST 時点で Sam の返信は agent-messenger・PR #4・Issue #3 のどこにもない。relay の `web.log` は 11 行のまま 07:39 JST から更新なし。
- 未実施・未確認: 11:13 JST の節と同じ（Sam の Cloud 環境からの `/health` と 4 操作、既存作業 peer との双方向、Dot からの登録・購読・着信・本文取得・購読解除、Linux での `CI=1` の挙動、Linux arm64、native binary の配布 package としての install 経路）。
- 阻害要因: Sam の返信待ち。relay の `/health` 観測手段の追加は relay への変更になるため、`mi04l763` が利用者の判断を待っている（未着手）。
- 再開手順: (1) `check_messages` と PR #4（コメント `7976357295` より後）・Issue #3 の新着を読む。(2) Sam の回答の分類に応じて、不達なら error 文言と時刻を PR #4 に記録し、成功なら relay の `web.log` の行数増加と突き合わせる。(3) この節の commit はローカルのみで、push は `mi04l763` の担当。

## 最新状態（2026-12-23 12:36 JST、Sam の返信待ちの継続と Linux `CI=1` 実測の失敗）

この節は上の 11:32 JST の節より新しい。対象は PR #4 head `479ba9b`（OPEN、`mi04l763` が force なしで push し、レビュー側で `gh pr view` により読み戻した）。変更ファイルはこの文書だけ。

- 実施内容:
  - 12:05 JST に Sam（`wlkcok91`）へ `send_ping` を 1 回送った（件名 1 行、秘密値なし）。
  - `b1f205f..479ba9b` の差分を読み取った。commit 4 件、変更は `docs/history/20261223-web-http-events/task.md` だけ（docs 以外 0 件）。レビュー済みの `b1f205f` より後に未レビューの code 差分は無い。
  - Linux での `CI=1` の `--version` の挙動を lenovo-ts で実測しようとした（12:20 JST と 12:28 JST の 2 回、読み取りのみの予定）。2 回とも ssh が `Connection timed out during banner exchange` で失敗し、実測できていない。
- 確認できた事実:
  - 12:34 JST 時点で Sam の返信は agent-messenger・PR #4（コメント `7976357295` より後）・Issue #3 のどこにもない。relay の `web.log` は 11 行のまま 07:39 JST から、`web-events.json` は 07:43 JST から更新なし。port 7910・7911 の `/health` は 200（12:34 JST）。
  - `wt-web-int` の `origin` は Gitea（mirror）を指し、`git ls-remote --heads origin feature/web-http-events` の出力は空だった。PR #4 の head は `gh` で GitHub から読んでいる。`wt-web-int` の branch `int/web-http-events-pr8-tests` に upstream は設定されていない。
  - lenovo-ts: ssh 設定は `tailscale ip -4 lenovo` を使う proxycommand。この Mac から `tailscale status` は 10 秒以内に返らず、host 名 `lenovo-ts` の port 22 への `nc -z` は接続できなかった（12:28 JST）。原因は未確認。
- 未実施・未確認: 11:13 JST の節と同じ（Sam の Cloud 環境からの `/health` と 4 操作、既存作業 peer との双方向、Dot からの登録・購読・着信・本文取得・購読解除、Linux での `CI=1` の挙動、Linux arm64、native binary の配布 package としての install 経路）。
- 阻害要因: Sam の返信待ち。lenovo-ts へ ssh で到達できない。relay の `/health` 観測手段の追加は `mi04l763` が利用者の判断を待っている（未着手）。
- 再開手順: (1) `check_messages` と PR #4（コメント `7976357295` より後）・Issue #3 の新着を読む。(2) Sam の回答の分類に応じて、不達なら error 文言と時刻を PR #4 に記録し、成功なら relay の `web.log` の行数増加と突き合わせる。(3) Linux の `CI=1` は、この Mac の `tailscale status` が返ることを確かめてから `ssh lenovo-ts` で `~/am-issue3-linux-native/` の build 済み CLI に対して `CI=1 node <main.mjs> --version` を実行する。(4) この節の commit はローカルのみで、push は `mi04l763` の担当。

## 最新状態（2026-12-23 12:55 JST、Linux x86_64 での `CI=1` の実測）

この節は上の 12:36 JST の節より新しい。対象は PR #4 head `11dfc5a`（OPEN、レビュー側で `gh pr view` により読み戻した）。変更ファイルはこの文書だけ。

- 実施内容:
  - lenovo（Linux 6.8.0-139-generic x86_64、node v22.23.4）へ IP 指定の ssh で接続し、build 済み CLI `~/am-issue3-linux-native/src-dd115b0/packages/cli/dist/main.mjs` を読み取りだけで実行した（12:44 JST、lenovo 側への書き込みなし）。
  - 同じ 4 通りをこの Mac（Darwin 24.6.0 arm64、node v24.16.0）の `wt-web-int` の `packages/cli/dist/main.mjs`（mtime 12-23 09:19）でも実行した（12:51 JST）。
- 確認できた事実:
  - Linux x86_64: `CI` 未設定の `--version` は `0.13.1`。`CI=1` と `CI=true` では `[log] 0.13.1`。`CI=1` の `--help` の 1 行目にも `[log] ` が前置される。
  - Mac arm64: 上と同じ結果。`CI=1` で stderr を捨てても `[log] 0.13.1` が出るので、前置は stdout に出ている。
  - Linux 側の build ディレクトリは git 管理外で、`dd115b0` はディレクトリ名からの推定。`dd115b0..11dfc5a` は commit 13 件で、`docs/` 以外の変更ファイルは 0 件。
  - 12:36 JST の節に書いた ssh の失敗は、`ssh lenovo-ts`（`tailscale ip -4 lenovo` を使う proxycommand）経由のときのもの。IP 指定では port 22 に接続できた。proxycommand 側が返らない原因は未確認。
- 訂正: これより前の節で未検証としていた「Linux での `CI=1` の挙動」は、Linux x86_64 については上のとおり実測済み。`[log] ` 前置の修正そのものは未着手のまま。
- 未実施・未確認: Sam の Cloud 環境からの `/health` と initialize / list_peers / send_message / check_messages、既存作業 peer との双方向、Dot からの登録・購読・着信・本文取得・購読解除、Linux arm64、native binary の配布 package としての install 経路、Linux 上で `CI=1` を付けた試験一式の実行（今回は `--version` と `--help` の出力だけを見た）。
- 阻害要因: Sam の返信待ち（12:51 JST 時点で agent-messenger・PR #4・Issue #3 に新着なし）。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を読む。(2) Sam の回答が不達なら error 文言と時刻を PR #4 に記録し、成功なら relay の `web.log` の行数増加（現在 11 行）と突き合わせる。(3) `[log] ` 前置を直すかどうかは `mi04l763` と Sam の判断。直す場合はレビュー側で Linux x86_64 と Mac の両方で同じ 4 通りを再実測する。(4) この節の commit はローカルのみで、push は `mi04l763` の担当。

## 最新状態（2026-12-23 13:05 JST、Linux x86_64 での `CI=1 npm test` の実測）

この節は上の 12:55 JST の節より新しい。対象は PR #4 head `ca0b4a9`（OPEN、レビュー側で `gh pr view` により読み戻した）。変更ファイルはこの文書だけ。

- 実施内容:
  - lenovo（Linux 6.8.0-139-generic x86_64、node v22.23.4）の `~/am-issue3-linux-native/src-dd115b0` で `CI=1 npm test` を 1 回実行した（04:02:04Z〜04:03:34Z）。環境変数は前回の `run-head-dd115b0.sh` と同じ（fakehome、TMPDIR、npm cache）。`npm ci` と build は再実行していない。
  - lenovo 側への書き込みは新しい log ディレクトリ `~/am-issue3-linux-native/logs-dd115b0-ci1/`（`npm-test.log` と `npm-test.clean`）だけ。既存の `logs-dd115b0/` は上書きしていない。
- 確認できた事実:
  - `CI=1 npm test` は exit 1。workspace ごとの結果は 225 / 225、37 / 38（1 failed）、507 / 507、113 / 113、78 / 78、44 / 44。合計 1005 件中 1 件が failed。
  - 失敗は `packages/cli` の `test/cli.test.ts > help / version > --help lists the sub-commands, --version prints the package version`。`AssertionError: expected '[log] 0.13.1' to be '0.13.1'`。
  - `CI` 未設定の前回実測（`logs-dd115b0/npm-test.log`、log に `CI=` は 0 件）は 6 workspace とも passed（225・38・507・113・78・44）。
  - 実行前後で lenovo 上の node プロセス数は 4 のまま。`AGENT_MESSENGER_` で始まる環境変数は無かった。
  - 実測対象は `src-dd115b0`（git 管理外、SHA はディレクトリ名からの推定）。`dd115b0..11dfc5a` は `docs/` 以外の変更 0 件と 12:55 JST の節に記録済みで、`11dfc5a..ca0b4a9` は `mi04l763` の連絡ではこの文書だけの変更（レビュー側では未読み戻し）。
- 訂正: 12:55 JST の節で未実施としていた「Linux 上で `CI=1` を付けた試験一式の実行」は、`npm test` については上のとおり実測済み。`CI=1` での e2e（`scripts/e2e-mcp.mjs`）と native build は実行していない。
- 未実施・未確認: Sam の Cloud 環境からの `/health` と initialize / list_peers / send_message / check_messages、既存作業 peer との双方向、Dot からの登録・購読・着信・本文取得・購読解除、Linux arm64、native binary の配布 package としての install 経路、`[log] ` 前置の修正（未着手、直すかどうかは未決）。
- 阻害要因: Sam の返信待ち（13:03 JST 時点で agent-messenger に新着なし）。`[log] ` 前置を直すかどうかは `mi04l763` が利用者に確認中。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を読む。(2) `[log] ` 前置を直す commit が入ったら、lenovo へその SHA の source を置く方法を `mi04l763` と決め、Linux x86_64 と Mac の両方で `CI=1 npm test` と `CI=1 --version` を再実測する。(3) Sam の回答が不達なら error 文言と時刻を PR #4 に記録し、成功なら relay の `web.log` の行数増加（現在 11 行）と突き合わせる。(4) この節の commit はローカルのみで、push は `mi04l763` の担当。

## 最新状態（2026-12-23 13:32 JST、Mac arm64 での `CI=1 npm test` の試行と後始末）

この節は上の 13:05 JST の節より新しい。対象は PR #4 head `cf1ae76`（OPEN、レビュー側で `gh pr view` により読み戻した）。変更ファイルはこの文書だけ。

- 実施内容:
  - Mac（Darwin 24.6.0 arm64、node v24.16.0）の `wt-web-int`（HEAD `cf1ae76`）で、`CI` 未設定と `CI=1` の `npm test` を 1 回ずつ実行した（13:20〜13:28 JST）。HOME は `.scratch/mac-ci1/home`（空ディレクトリ）に向けた。build はやり直していない。
  - 2 回とも、レビュー側が設定した 250 秒の上限で強制終了した。exit code は取れていない。
  - 強制終了で残った node プロセス 64 個（cwd が `wt-web-int/packages/client` 配下、起動は 13:20 JST 以降、vitest と試験用の broker・client）を 13:29 JST に止めた（SIGTERM で 4 個、残り 60 個は SIGKILL）。
- 確認できた事実:
  - 強制終了までに完走した workspace の結果: `CI` 未設定は 225 / 225 と 38 / 38。`CI=1` は 225 / 225 と 37 / 38（1 failed）。
  - `CI=1` の失敗は `packages/cli` の `test/cli.test.ts > help / version > --help lists the sub-commands, --version prints the package version`、`AssertionError: expected '[log] 0.13.1' to be '0.13.1'`。Linux x86_64 での失敗（13:05 JST の節）と同じ試験・同じ文言。
  - 3 つ目の workspace（`packages/client`）では、`CI` の有無にかかわらず 10〜30 秒の timeout による失敗が多数出た（`CI` 未設定の log で 12 件まで読んだ）。原因は未確認。HOME の隔離、250 秒の上限、Mac の負荷のどれによるかは切り分けていない。code の不具合とは判断していない。
  - 後始末の前後: node プロセス数は 359 → 295（試行前と同じ）。relay の pid（port 7910 は 43718、port 7911 は 43744）は変わらず、`/health` は 200（13:29 JST）。`wt-web-int` の未 commit は 0。
  - 空の HOME に書かれたファイルは vitest の 1 件だけ。log は `wt-web-int/.scratch/mac-ci1/`（git 管理外）にある。
- 無効な結果: Mac での `npm test` 全体の合否（`CI` 未設定・`CI=1` とも）。4 つ目以降の workspace は実行されていない。
- 未実施・未確認: 13:05 JST の節と同じ。加えて、Mac での `npm test` 全体の `CI=1` の合否、`packages/client` の timeout の原因。
- 阻害要因: Sam の返信待ち（13:29 JST 時点で agent-messenger に新着なし）。`[log] ` 前置を直すかどうかは `mi04l763` が利用者に確認中。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を読む。(2) Mac で `npm test` を再実測するなら、強制終了の上限を付けずに完走させるか、止めるときはプロセスグループごと止める。HOME の隔離が `packages/client` の timeout の原因かどうかは、09:05 JST ごろの Mac 実測の条件を `mi04l763` に確かめてから切り分ける。(3) `[log] ` 前置を直す commit が入ったら Linux x86_64 と Mac の両方で `CI=1 npm test` と `CI=1 --version` を再実測する。(4) この節の commit はローカルのみで、push は `mi04l763` の担当。

## 最新状態（2026-12-23 13:55 JST、独立レビュー側 wt-web-int）: Mac arm64 の npm test 完走と timeout の原因

この節は 13:32 JST の節のうち「Mac での npm test 全体の合否は無効」「packages/client の timeout の原因は未確認」を置き換える。それ以外の 13:32 JST の節の記載は変わらない。

- 対象: worktree `wt-web-int`、branch `feature/web-http-events`、HEAD `6464b1e`（code は `cf1ae76` と同じ。`6464b1e` は文書 1 ファイルだけの commit）。
- 実施内容:
  - `packages/client` の timeout を切り分けた。試験用 peer（`packages/client/test/fixtures/push-peer.mjs`）を一時 broker に手動でつなぎ、子プロセスの起動を記録した。
  - PATH の先頭を `/usr/bin` にして、`npm test` 全体を `CI` 未設定と `CI=1` で 1 回ずつ実行した（HOME は `.scratch/mac-ci10/home`、上限は各 900 秒）。
- 確認できた事実:
  - Mac（Darwin 24.6.0 arm64、node v24.16.0）、git は `/usr/bin/git`:
    - `CI` 未設定: exit 0、87 秒。broker 225/225、cli 38/38、client 507/507、core 113/113、nuxt 78/78、protocol 44/44。
    - `CI=1`: exit 1、87 秒。失敗は cli の 1 件だけ（37/38）。`test/cli.test.ts > help / version > --help lists the sub-commands, --version prints the package version`、`AssertionError: expected '[log] 0.13.1' to be '0.13.1'`。他の 5 workspace は `CI` 未設定と同じ件数で全件 passed。
  - timeout の原因: この Mac の PATH 先頭の `/usr/local/bin/git`（Homebrew 2.36.1、x86_64 の binary）は `git rev-parse --show-toplevel` が 15 秒たっても終わらない。`/usr/bin/git` は同じコマンドを 1 秒で終える（exit 0）。PATH の先頭を `/usr/bin` にすると `test/channel-push.test.ts` は 5/5 passed（5 秒）。HOME の隔離は原因ではない。
  - peer は log `Broker already running` の後で止まり、その時点の子プロセスの起動は `spawnSync git rev-parse --show-toplevel` の 1 件だけだった。
  - `arch -x86_64 /usr/bin/true` は 1 秒で exit 0。
  - 終わらない git プロセスは Mac 全体で 38 個あり（13:55 JST）、古いものは 4 時間半前の起動で、レビュー側の実行より前からある。
- code の所見（未修正。レビュー側は code を編集しない）:
  - `packages/core/src/peer.ts` 65 行目の `git()` は `spawnSync` に timeout を付けていない。呼び出し元は `packages/core/src/messenger.ts` 741 行目（`startSteps` の中の `detectGitRoot`）。git が終わらない環境では `connect` が同期的に止まる。同じ repo の `packages/cli/src/commands.ts` 67 行目の `spawnSync` は `timeout: 5000` を付けている。
  - `web` の常駐プロセスが同じ箇所で止まるかどうかは実測していない。
- 無効な結果: `.scratch/mac-ci8` と `.scratch/mac-ci9` の実行（各 2 回、1 秒で exit 127）。レビュー側のコマンドの誤り（空白を含む PATH を引用符なしで `env` に渡した）で、試験は走っていない。
- 後始末: probe の一時 broker・peer・`sample` と git 1 個は消えたことを確認した。レビュー側の probe が起こした git 1 個（pid 5713、`git rev-parse --show-toplevel`）は SIGKILL を送っても残っている（stat=U、13:55 JST）。node プロセス数は 295 で試行前と同じ。relay の pid（port 7910 は 43718、port 7911 は 43744）は変わらず、`/health` は 200（13:55 JST）。log は `wt-web-int/.scratch/mac-ci4` から `mac-ci10`（git 管理外）にある。
- 未実施・未確認: `/usr/local/bin/git` が終わらない理由。`web` サブコマンドが git の停止で止まるかどうか。`[log] ` 前置の修正後の再実測。13:05 JST の節の未実施項目は変わらない。
- 阻害要因: Sam の返信待ち（13:55 JST 時点で agent-messenger に新着なし）。`[log] ` 前置を直すかどうかは `mi04l763` が利用者に確認中。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を読む。(2) この Mac で試験を走らせるときは PATH の先頭を `/usr/bin` にし、環境変数は subshell の `export` で渡す。止めるときはプロセスグループごと止める。(3) `git()` の timeout と `[log] ` 前置の修正が入ったら、Linux x86_64 と Mac の両方で `CI=1 npm test` を再実測する。(4) この節の commit はローカルのみで、push は `mi04l763` の担当。

## 最新状態（2026-12-23 14:00 JST、wt-web-int 独立レビュー）: `web` の常駐プロセスは git が終わらないと起動で止まる

13:55 JST の節の「`web` の常駐プロセスが同じ箇所で止まるかどうかは実測していない」を置き換える。ほかの項目は 13:55 JST の節のまま。

- 対象: worktree `wt-web-int`、head `7545210`（code は `cf1ae76` と同じ）。Darwin arm64、node v24.16.0。
- 実施内容: 隔離した broker（port 17931）と `packages/client/dist/web.mjs`（port 17932）を `env -i` で起動し、PATH だけを変えて 2 条件を比べた。HOME・状態ファイルは `.scratch/web-git-hang1` 配下。
- 確認できた事実:
  - 実 git（PATH は `/usr/bin:/bin`）: 1 秒で `/health` が 200、認証なしの `POST /mcp` は 401、log は `web: MCP (Streamable HTTP) on ...` まで進んだ。
  - 終わらない偽 git（PATH の先頭に `exec /bin/sleep 300` の `git` を置く）: 25 秒待っても `/health` は 200 にならず、port 17932 の listen は無かった。プロセスは生きたままで、子プロセスは偽 git の 1 個だけ。log は `state: starting`、`Broker already running` の 2 行で止まった。偽 git の呼び出しは `rev-parse --show-toplevel` の 1 件だけ。
  - つまり `packages/core/src/peer.ts` 65 行目の `git()`（timeout なしの `spawnSync`）は、`web` の起動でも listen の前に同期的に待つ。
- 未実施・未確認:
  - 25 秒より先の挙動。
  - 実物の `/usr/local/bin/git`（Homebrew 2.36.1、x86_64）を PATH の先頭にした `web` の起動。偽 git での再現だけ。
  - Linux での同じ実測。
  - 起動後（接続済み）の `web` が再接続のときに同じ `git()` を呼ぶかどうか。
  - 実 git の条件の log に `v0.14.4` と出た。`agent-messenger web --help` の表示は `v0.13.1`。この差の理由は調べていない。
- 変更ファイル: この文書だけ。code は変更していない。
- 後始末: 試験用の broker・`web` はプロセスグループごと止め、port 17931・17932 の listen は 0。試験用の token ファイルは削除した。node プロセス数は試行前と同じ 295。relay の pid（43718・43744）は変わらず、port 7910・7911 の `/health` は 200。
- 残作業・阻害要因: `git()` に timeout を付けるかどうかの判断と編集は `mi04l763`（wt-web）の担当。Sam の返信待ちは変わらない。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を読む。(2) `git()` の修正が入ったら、同じ 2 条件（実 git・終わらない偽 git）で `web` の起動を再実測し、偽 git の条件でも `/health` が 200 になることを確かめる。(3) この節の commit はローカルのみで、push は `mi04l763` の担当。

## 訂正（2026-12-23 14:15 JST、wt-web-int 独立レビュー）: 13:55 JST の節の branch 名

- 13:55 JST の節の「対象」に書いた branch `feature/web-http-events` は誤り。`wt-web-int` の branch は `int/web-http-events-pr8-tests`（upstream の設定なし）。`git rev-parse --abbrev-ref HEAD` で読んだ。`mi04l763` の指摘による。HEAD `6464b1e` の記載は変わらない。
- この Mac の `/usr/local/bin/gh`（x86_64）は `pr comment` と `pr view` が 12 分たっても終わらなかった（出力 0 バイト）。理由は未確認。PR の読み書きは `wt-web-int/.scratch/bin/gh-arm64` を使う。

## 最新状態（2026-12-23 14:20 JST、wt-web-int 独立レビュー）: 再接続で `git()` を通るかどうか（code の読み取り）

- 対象: `wt-web-int`、branch `int/web-http-events-pr8-tests`、code は `cf1ae76` と同じ。
- 実施内容: `packages/core/src/messenger.ts` と `packages/core/src/peer.ts`、`packages/client/src/hosts/web.ts` の読み取りだけ。実行による確認はしていない。
- 確認できた事実（読み取り）:
  - `detectGitRoot` の呼び出しは `messenger.ts` 741 行目（`startSteps`）の 1 か所。`startSteps` の呼び出しは 701 行目（`doConnect`）の 1 か所。`doConnect` の呼び出しは 823 行目（`connect`）の 1 か所。
  - `connect` は `connectPromise` があればそれを返す。`connectPromise` を消すのは `doConnect` が失敗したときだけ。
  - `hosts/web.ts` が `client.connect()` を呼ぶのは 149 行目の 1 回。
  - 自動の再登録（453 行目）と `setBroker`（952・958 行目）は `registerPeer` を直接呼び、`detectGitRoot` を呼ばない。
- 読み取りからの結論: 接続済みの `web` は、再登録や broker の切替えでは `git()` を通らない。`git()` で止まるのは起動時の `connect` の 1 回（14:00 JST の節で実測済み）。
- 未実施: 上の結論の実行による確認（接続済みの `web` で broker を止めて再登録させ、git の呼び出し回数を数える）。実物の `/usr/local/bin/git` での `web` 起動。Linux での同じ確認。
- PR #4 のコメント `7980387321` は 14:13 JST の読み戻しで 1 件だけ。止まった `/usr/local/bin/gh` 2 個（pid 46940・47004）と git 1 個（pid 5713）は SIGKILL を送っても残っている（stat U）。46940 は投稿用なので、後から届いた場合は重複した自分のコメントを削除する。
- 変更ファイル: この文書だけ。code は変更していない。
- 阻害要因: Sam の返信待ち（14:14 JST 時点で agent-messenger に新着なし）。`git()` の timeout を直すかどうかは `mi04l763` の判断待ち。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を読む（PR は `wt-web-int/.scratch/bin/gh-arm64` で読む）。(2) PR #4 に「14:00 JST」の報告が 2 件あれば新しい方を削除する。(3) `git()` の修正が入ったら、実 git と終わらない偽 git の 2 条件で `web` の起動を再実測し、Linux x86_64 と Mac で `CI=1 npm test` を再実測する。(4) `wt-web-int` のローカル commit は未 push で、push は `mi04l763` の担当。

## 最新状態（2026-12-23 14:25 JST、独立レビュー側 wt-web-int）

14:20 JST の節の続き。14:20 JST の節の内容は有効で、ここは投稿結果と停止理由の追記。

- 実施内容: PR #4 にコメント 7980450142 を投稿した（05:14:47Z）。読み戻しで「14:20 JST」の報告は 1 件、「14:00 JST」の報告（7980387321）も 1 件、全 32 件。`mi04l763` へ同じ内容と local commit `5fc9a97` を agent-messenger で連絡した（14:16 JST、送信成功）。
- 確認できた事実: 14:16 JST の読み取りで PR #4 は OPEN、head は `402af00`（`mi04l763` が push 済みと連絡）。Issue #3 は OPEN、コメント 2 件で新着なし。Sam の新着コメントは PR #4・Issue #3 のどちらにも無い。relay の port 7910・7911 の `/health` は 200。
- 変更ファイル: この文書だけ。code は変更していない。`wt-web-int` の local commit は `5fc9a97` とこの追記の commit で、どちらも未 push。
- 未実施: 接続済みの `web` が再登録や broker の切替えで `git()` を通らないことの実行による確認、実物の `/usr/local/bin/git` での `web` 起動、Linux での同じ確認。
- 阻害要因: 次の 2 点は利用者の判断待ち。(a) `git()` に timeout を入れるかどうか（git が終わらない環境では `web` が listen の前に止まる。7980387321 で実測済み）。(b) `CI=1` で `packages/cli` の `help / version` が `[log] ` 前置で失敗する件（Linux x86_64 と Mac arm64 で 37/38）を code で直すか、試験側で直すか。
- その他: 止まった `/usr/local/bin/gh` 2 個（pid 46940・47004）と git 1 個（pid 5713）は SIGKILL 後も残っている（stat U）。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を `wt-web-int/.scratch/bin/gh-arm64` で読む。(2) 利用者の判断が出たら `mi04l763` へ伝える。修正は `mi04l763` の担当で、レビュー側は同じ箇所を編集しない。(3) 修正の push 後、実 git と終わらない偽 git の 2 条件で `web` の起動を再実測し、Linux x86_64 と Mac で `CI=1 npm test` を再実測して PR #4 に報告する。(4) local commit の push は `mi04l763` に任せる。

## 最新状態（2026-12-23 14:25 JST、独立レビュー側 wt-web-int）: Sam 用の短期テスト token を用意した

- 経緯: 利用者の指示（Sam Cloud からの GET /health は 200 を確認済み、現行 token は Sam へ未受領、隔離テスト broker に限定した短時間有効で試験後に失効できる token を用意、秘密値は PR・Issue に書かず利用者へ個別に提示）。`mi04l763` へ 14:18 JST に予告し、relay・token・Funnel を操作していないとの返信を受けてから実行した。
- 実施内容: `wt-web/.scratch/sam-relay/rotate-web-token.sh` を新規に置き、14:19:49〜14:19:56 JST に relay の `web`（port 7911）だけを新しい token で起動し直した。`web` の pid は 43721 から 48713 に変わった。broker（pid 43695、port 7910）、registry（pid 43593）、`relay-test-peer`（pid 48301）は同じ pid のまま。Funnel、本番 broker、code、branch、PR の head は操作していない。
- token の扱い: `web` は token を環境変数 1 個で受け取り、期限や複数 token の機能は無い。発行と失効はどちらも token の入れ替えと `web` の再起動で行う。新 token は `wt-web/.scratch/sam-relay/web-token`（0600、49 バイト）。旧 token は同じ場所の `web-token.revoked-20261223-141949`（0600）。値はどの出力・文書・PR にも書いていない。
- 実測（14:19〜14:20 JST、Mac から）:
  - 旧 token で `POST /mcp` は 401、token なしも 401。
  - 新 token の `verify.mjs` は loopback（127.0.0.1:7911）で 8 pass / 0 fail、Funnel URL（port 8443）で 8 pass / 0 fail（initialize、tools/list 13 個、list_peers に `relay-test-peer`、既存 broker の peer は見えない、send_message、check_messages で echo を取得、DELETE 204）。Funnel URL の `/health` は 200。
  - `web-events.json`: subscriptions 0、deliveries 0、seen 4、dropped 0。
- 失効: 16:20:03 JST に `rotate-web-token.sh expire` を実行する timer（pid 48827、`run/expire.pid`）を置いた。即時に失効させるときは `bash wt-web/.scratch/sam-relay/rotate-web-token.sh` を手動で実行する（timer は取り消される。この場合も新しい token ができるので、渡さなければ誰も使えない）。Mac の再起動や sleep で timer は当てにならないので、試験後は手動の失効を行う。
- 未実施・未確認: Sam 自身による initialize / list_peers / `relay-test-peer` への送信 / 返信取得。Sam Cloud からの `/health` 200 は利用者の記載で、こちらでは確認していない。token を利用者から Sam へ渡す作業。MCP Events の Dot からの購読。
- 変更ファイル: この文書と、git 管理外の `wt-web/.scratch/sam-relay/rotate-web-token.sh`・`web-token`。code は変更していない。
- 再開手順: (1) `check_messages` と PR #4・Issue #3 の新着を読む。(2) Sam の試験結果が届いたら、relay の `logs/web.log` と `web-events.json` で着信を突き合わせて PR #4 に記録する。(3) 試験が終わったら `rotate-web-token.sh` を手動で実行し、渡した token で 401 になることを確認して記録する。(4) 16:20 JST を過ぎて試験が未了なら、token は失効済みなので、もう一度利用者へ新しい token の場所を伝える。(5) この節の commit は未 push。push は `mi04l763` の担当。
