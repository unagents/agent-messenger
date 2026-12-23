# AM-D 引継ぎ（Issue #5・#12）

`task.md` はメインだけが編集するので、AM-D の作業状況はこの文書に書く。

## 2026-12-23 23:18 JST 時点（最新）: 統合 branch の巻き戻しを発見、Sam の判断待ち

対象 branch `feat/messenger-resume-d`（worktree `wt-resume-d`）、PR #19（open、未 merge）、PR 先 `feature/web-http-events-resume`。

### 実施内容

- `01887a5`: 認証主体の無い `events/subscribe`・`events/unsubscribe` を `-32024`（Forbidden）で断るようにした（実装・試験・`docs/web.md`）。GitHub へ push 済み。Issue #12 に 14:13Z で報告済み。
- その後の確認で、統合 branch の巻き戻しと branch 5 本の削除を見つけ、Issue #12 に「Sam宛・AM-D」で報告した（コメント 7995935765）。復旧の push はしていない。

### 確認できた事実

- GitHub の activity 記録（すべて 2026-12-23T13:56:15Z）: 統合 branch が force push で `d56d41a` から `2f12789` へ。削除は `feat/messenger-resume-a`（`3c3c442`）、`feat/messenger-resume-a-snap`（`a56d084`）、`feat/messenger-resume-b`（`455aef9`）、`feat/messenger-resume-c`（`34d63aa`）、`int/web-http-events-pr8-tests`（`2ea50c0`）。同じ時刻に `feat/messenger-resume-d` の push `cdcfc36` → `61c3d3f`。
- AM-D はその回（local の reflog で 13:56:11Z）、`61c3d3f` を GitHub ではなく local の `origin`（mirror 側）へ push していた。force・mirror・prune の指定は使っていない。
- mirror 側も統合 branch は `2f12789` で、上の 5 branch が無い。head の本数と名前は GitHub と一致（93 本）。
- 14:01Z・14:13Z の push（`48978f9`、`01887a5`）は GitHub へ直接行い、他の branch に変化は無かった。
- `d56d41a` と 5 branch の先頭は GitHub に object が残り、local にもあり、すべて `01887a5` の祖先。`2f12789` は `d56d41a` の祖先。
- PR #13〜#18 は MERGED の表示のままだが、merge commit は今の統合 branch に無い。PR #19 は head `01887a5`、base `2f12789`、差分 41 commit、MERGEABLE。

### 未確認

- 原因。「mirror 側から GitHub への同期が mirror 側の状態で GitHub を上書きした」は推測。mirror 側の設定は API が 401 で読めていない。

### 古くなった記述

- この文書の下の節と Issue #12 の 13:51Z・14:01Z・14:13Z の報告にある「PR #17 は統合 branch へ merge 済み」「PR #19 は統合 branch `d56d41a` の上」は、13:56:15Z より前の状態。

### 検証

- `01887a5` で build・typecheck・全 workspace の test が rc=0、web 試験 6 ファイル 94 件合格（macOS arm64）。独立レビュー実施済み（結果は Issue #12 の 14:13Z の報告）。
- この節を入れた commit は文書だけの変更で、回帰は取り直していない。
- 未実施: #12 終了条件 3（本物の Sam 待機会話での自動起床・本文取得・返信）、Linux・HTTPS 前段つきの実測、長時間の追加試験。

### 残作業と再開手順

1. Issue #12 のコメント 7995935765 への Sam の返答を読む（統合 branch を `d56d41a` へ戻す操作と 5 branch の復元を誰が行うか、mirror 側の同期設定の確認）。
2. 指示があるまで統合 branch と他担当の branch には触れない。
3. push は GitHub へ直接だけ行う（`git push <GitHub の URL> HEAD:refs/heads/feat/messenger-resume-d`）。local の `origin` へは push しない。
4. 統合 branch が戻ったら、PR #19 の差分が自分の commit だけになっていることを確かめ、AM-A の統合を待つ。
5. Sam 側の接続方式が決まったら、AM-A（Issue #9）と合流して実イベントの受入を行う。

## 2026-12-23 23:08 JST 時点（旧。上の節と食い違う箇所は上の節が正しい）

残件だった「認証主体を特定できない events 呼び出しの error code」を、同じ branch・同じ PR #19 に 1 commit 足して直した。下の 22:58 の節はその前の状態で、その節の残件のうちこの 1 件は対応済みになった。

- branch `feat/messenger-resume-d`、PR 先 `feature/web-http-events-resume`。commit id と PR #19 の merge の状態は Issue #12 の最新の「Sam宛・AM-D」を正とする。
- 変更ファイル: `packages/client/src/web/events.ts`、`packages/client/src/hosts/web.ts`、`packages/client/test/web-events-spec-diff.test.ts`、`docs/web.md`、この文書。認証の方式・公開範囲・接続設定は変更していない（変えたのは error code だけ）。
- 根拠: 仕様の写しに、認証主体の無い `events/subscribe`・`events/unsubscribe` は `Forbidden` で断ることが必須（MUST）とある。code 表で `Forbidden` は `-32024`。
- 実装: `requirePrincipal()` を `events.ts` に足し、principal が文字列でないか空文字なら `-32024`・message `Forbidden`・`data.reason` 付きで断る。hub の `subscribe`・`unsubscribe` の先頭（引数を読む前）と、host の `who()` の両方から呼ぶ。以前は host の `who()` が `-32600` を返していた。
- HTTP 経由では token の合わない要求が dispatch の前に 401 で返り、合った要求には空でない principal が付くので、HTTP からこの code に到達する経路は見つかっていない。
- 試験 1 件を追加（principal が空の `subscribe`・`unsubscribe` は `-32024`、message と `data.reason` も確認、callback への POST は増えず、購読数も変わらない）。

### 検証結果（この節の変更を入れた作業ツリー、macOS arm64、`CI` なし）

- 変異 2 種で追加した試験が落ちることを確認し、実装を戻した（hub の 2 か所の検査を消す／code を `-32600` に戻す）。
- message と `data.reason` の断言を足した直後の `npm run typecheck` は rc=1 だった（3 回とも同じ。試験 helper `failure()` の戻り値の型に `message` が無く TS2339。client 以外の workspace は rc=0）。helper の型に `message` を足した。この時点では commit・push をしていない。
- 型を直した後の `npm run build`・`npm run typecheck`・`env -u CI npm test` の結果と件数は Issue #12 の最新の「Sam宛・AM-D」を正とする（commit の直前に実行した）。
- 未実施: Linux x64、CI。

### この変更への独立レビュー

- commit の前に実施、必須修正 0 件。差分・仕様の該当文・試験の現物を依頼文に入れて読むだけの形で行い、レビュー側は試験を実行していない。
- 推奨のうち対応済み: message と `data.reason` を試験で確認する。この追加はレビューの後に入れたもので、追加後のレビューはしていない。
- 推奨（未対応・残件）: host の `who()` だけを `-32600` に戻す変異は、今の試験では落ちない（hub 側の検査が残るため。試験は host の handler を通していない）。`unsubscribe` の検査を削除処理の後へ移す変異も落ちない。
- レビューで未確認だった「dispatcher が同期 throw を reject と同じ error 応答にするか」は、`packages/client/src/mcp.ts` の `run()` を読んで確認した（`Promise.resolve().then(() => handler(...))` で呼ぶので同じ扱い）。試験では確かめていない。
- 情報（直していない）: 空白だけの principal は通る。

### 残件

- 再送の上限は既定 12 回のまま（仕様の推奨は 3〜5 回）。変えるかどうかは Sam の判断待ち（Issue #12）。
- 保存失敗の後の待ちが購読の期限を越えると、一度も試さずに期限切れで消える（下の 23:05 追記の推奨、未対応）。
- 上の「推奨（未対応・残件）」の試験 2 点。
- 標準 MCP 登録と自動起床の実証は未達。

### 再開手順

1. Issue #12 の最新の「Sam宛・AM-D」と Sam の返答を読む。
2. PR #19 が未 merge のまま統合 branch が進んでいたら、統合 branch の先頭へ載せ直して `npm run build`、`npm run typecheck`、`env -u CI npm test` を実行する。

## 2026-12-23 22:58 JST 時点（旧）

PR #19 の独立レビューで出た推奨 1 件（保存失敗が続く間の待ちが伸びない）を、同じ branch・同じ PR #19 に 1 commit 足して直した。下の 22:46 の節はその前の状態。

- branch `feat/messenger-resume-d`、PR 先 `feature/web-http-events-resume`。commit id と PR #19 の merge の状態は Issue #12 の最新の「Sam宛・AM-D」を正とする。
- 変更ファイル: `packages/client/src/web/events.ts`、`packages/client/test/web-events-spec-diff.test.ts`、`docs/web.md`、この文書。認証・公開範囲・接続設定は変更していない。
- 実装: `messageId` を保存できなかった回数を配信待ちごとに memory（`WeakMap`）で数え、次の待ちを `min(retryMax, retryMin * 2^(回数-1))` にした。試行回数（`attempts`）は数えないまま。回数は state file に書かないので、再起動で最短間隔に戻る。
- 試験 1 件を追加（保存できない間は待ちが倍々に伸びて最長間隔で止まり、何も送られず、試行回数は 0 のまま、書けるようになると保存した id で送られる）。

### 検証結果（この節の変更を入れた作業ツリー、macOS arm64、`CI` なし）

- `web-events-spec-diff.test.ts` は 3 回続けて 12 件合格。
- 変異 2 種で追加した試験が落ちることを確認し、実装を戻した（待ちを最短間隔のままにする／最長間隔で止めない）。
- `npm run build` rc=0、`npm run typecheck` rc=0（build の前と後の両方）、`env -u CI npm test` rc=0（workspace ごとに 242 / 47 / 538 / 119 / 78 / 44 件合格）。web 試験 6 ファイル 93 件合格。
- 22:46 の節にある typecheck rc=1 は、今回 build の前に実行しても再現しなかった。原因は特定していない。
- 未実施: Linux x64、CI。この commit への独立レビューの結果は Issue #12 の最新の「Sam宛・AM-D」を正とする。

### 残件

- 再送の上限は既定 12 回のまま（仕様の推奨は 3〜5 回）。変えるかどうかは Sam の判断待ち（Issue #12）。
- 認証主体を特定できない events 呼び出しの error code は未対応。
- 標準 MCP 登録と自動起床の実証は未達。

### `61c3d3f`（上の変更）への独立レビュー（23:05 JST 追記）

- 実施済み、必須修正 0 件。差分と `save()`・`schedule()`・`tick()`・`run()`・`pump()` の現物を依頼文に入れて読むだけの形で行い、レビュー側は試験を実行していない。`publish`・`load`・`stop` と試験 helper の実装は依頼文に入れておらず、未確認の扱い。
- 推奨（未対応・残件）: 待ちが最長間隔まで伸びた後、その待ちの途中で state file が書けるようになっても、次の試行の時刻が購読の期限以後だと、一度も試さずに期限切れで消える。案は、保存失敗の後の待ちを購読の期限の直前までに限ること。
- 情報（未対応）: 追加した試験の最後の確認は、`until` の時間切れが実時間で張られた timer の残り（最大 80ms）より長いことに依存する。`attempts` が 0 のままであることは state file から直接は見ていない（`queued: 1`・`dropped: 0`・送信 0 件で見ている）。
- 情報: 時計を止めた試験の間は timer が約 1ms 間隔で空回りする。レビューの読みでは、時計が進む実運用では起きない。
- この追記は文書だけの commit で、その後の試験の再実行とレビューはしていない。
- 最初の push は GitHub ではない remote（`origin`）へ向けて実行した。その直後の読み取りで GitHub の branch と PR #19 の head は `61c3d3f` だった。`origin` 側にも同名 branch がある（削除していない）。以後の push は GitHub の URL を明示する。

### 再開手順

1. Issue #12 の最新の「Sam宛・AM-D」と Sam の返答を読む。
2. PR #19 が未 merge のまま統合 branch が進んでいたら、統合 branch の先頭へ載せ直して `npm run build`、`npm run typecheck`、`env -u CI npm test` を実行する。
3. Sam の判断が出た残件だけを子 PR で直す。

## 2026-12-23 22:46 JST 時点（旧。上の節が最新）

PR #17（必須 5 点の対応）は 22:36 JST に統合 branch へ merge 済み（merge `c0ea01b`）。その後の独立レビューで必須修正が 1 件出たので、統合 branch の `d56d41a` に載せた子 PR で直した。

- branch `feat/messenger-resume-d`（`d56d41a` へ fast-forward した上に 1 commit）。commit id・子 PR の番号・merge の状態は Issue #12 の最新の「Sam宛・AM-D」を正とする。
- 変更ファイル: `packages/client/src/web/events.ts`、`packages/client/test/web-events-spec-diff.test.ts`、`docs/web.md`、この文書。認証・公開範囲・接続設定は変更していない。

### 独立レビューの指摘と対応

- 独立レビューの委任は 3 回、結果を返さずに終わった。4 回目は差分の現物を依頼文に入れ、読むだけの形で実施した（レビュー側は試験を実行していない）。
- 必須修正（1 件、対応済み）: `messageId` の無い古い配信待ちに採番した id を、state file に保存できなくてもそのまま送っていた。その後に process が落ちると、再起動後に別の `webhook-id` で同じ event が届く。修正後は、保存できた id だけを送る。保存に失敗したら id を取り消し、試行回数は増やさず、再送の最短間隔だけ待って採番からやり直す（log に `its message id could not be stored` と出る）。
- 推奨（対応済み）: `docs/web.md` に、`eventId` での重複判定は `x-mcp-subscription-id` ごとに行うことを足した。`saveQuietly` のコメントも現状に合わせた。
- 情報（直していない。今回の 5 点の変更ではない）: 購読ごとの配信待ちが上限（1000 件）に達したときに捨てる対象の選び方、body が大きすぎる event の `dropped` が購読ごとに増えること。
- この修正（`ee935ab`、PR #19）への独立レビュー: 実施済み、必須修正 0 件。差分の現物を依頼文に入れて読むだけの形で行い、レビュー側は試験を実行していない。`save()` と呼び出し元（timer の張り直し）の実装は依頼文に入れておらず、レビューでは未確認の扱い。
  - 推奨（未対応・残件）: state file への保存が失敗し続ける間、待ちは再送の最短間隔のまま伸びず、その間隔で保存と log を繰り返す。その配信は捨てられず、同じ購読の後続も購読の期限まで止まる。案は、試行回数は数えないまま待ちだけ倍々に最長間隔まで伸ばすこと。
  - 情報（直していない）: 版を上げた直後の 1 回は、旧版が送った `webhook-id`（event id と同じ値）と新しく採番する `msg_...` が別の値になる。rename の後に親 directory を fsync しているかは確かめていない。
  - PR #19 の merge の状態は Issue #12 の最新の「Sam宛・AM-D」を正とする。

### 検証結果（`d56d41a` + 修正、macOS arm64、`CI` なし）

- 追加した試験 1 件（`web-events-spec-diff.test.ts`: 保存できなかった id は送られず、試行回数は 0 のまま、再起動後は保存した 1 つの id で送られ、その次の再起動後の再送も同じ id）。
- web 試験 6 ファイル 92 件合格。`web-events-spec-diff.test.ts` と `web-events.test.ts` は 3 回続けて 41 件合格。
- 変異（保存に失敗してもその id で送る）で、追加した試験が落ちることを確認し、実装を戻した。
- `npm run build` rc=0、`env -u CI npm test` rc=0（workspace ごとに 242 / 47 / 537 / 119 / 78 / 44 件合格）。
- `npm run typecheck` は、統合 branch を fast-forward した直後・build の前に 1 回 rc=1 だった。build の後は rc=0。rc=1 の原因は特定していない（その回の出力に error の行は残っていなかった）。

### 未実施・未検証（完了として扱わない）

- 標準 MCP 登録と自動起床の実証（実 Sam との実接続）は未達のまま。
- 再送の上限（既定 12 回）は変えていない。下の旧節の「変えていない点」のとおり。
- Linux x64 での実行、CLI、cleanup flake は別担当で、この作業では確かめていない。

### 残作業と再開手順

1. Issue #12 の最新の「Sam宛・AM-D」で、子 PR の番号と merge の状態を確かめる。
2. 子 PR が未 merge で統合 branch が進んでいたら、`feat/messenger-resume-d` を統合 branch の先頭へ載せ直し、`npm run build && npm run typecheck && env -u CI npm test` を実行する。
3. 修正への独立レビューで指摘が出ていたら、同じ branch で直して同じ PR へ push する。

## 2026-12-23 22:30 JST 時点（旧。上の節と食い違う箇所は上の節が正しい。「未 push・子 PR なし・独立レビュー未実施」は当時の状態）

Issue #12 の Sam 回答（21:56 JST）を受け、公式 MCP Events 仕様の必須事項との差 5 点を実装で直した。PR #14 は統合済み（21:56 JST）なので、この変更は新しい子 PR にする。

- branch `feat/messenger-resume-d`。統合 branch `feature/web-http-events-resume` の `b5f38ea` へ載せ直した 1 commit（`fix(web): MCP Events を公式仕様の必須 5 点に合わせる`）と、この文書の追記の commit。commit id・push・子 PR・独立レビューの状態は Issue #12 の最新の「Sam宛・AM-D」を正とする。この節を書いた時点では未 push・子 PR なし・独立レビュー未実施。
- 変更ファイル: `packages/client/src/web/events.ts`、`hosts/web.ts`、`web/webhook.ts`（code の定数 1 行）、試験 4 ファイル（`web-events.test.ts`・`web-events-gap.test.ts`・`web-events-spec-diff.test.ts`・`web-e2e.test.ts`）、`docs/web.md`、`scripts/web-relay/events-fixture.mjs`。認証・公開範囲・接続設定は変更していない。

### 直した 5 点

| 項目 | 以前 | 現在 |
|---|---|---|
| capability の位置 | top-level の `capabilities.events` | `capabilities.extensions["io.modelcontextprotocol/events"]` に `{}` |
| `webhook-id` | `eventId` と同じ値 | 配信ごとの `msg_` + 32 桁 hex（乱数）。再送と再起動後は同じ値、購読が違えば別の値。body の `eventId` は従来どおり |
| callback 検証失敗の code | `-32015` | `-32027` |
| 購読数の上限 | `-32000`、data なし | `-32025`、`data` は `{ limit: "subscriptions", max: 100 }` |
| callback の 410 | 購読と配信待ちを消す | その配信だけを捨てる（413 と同じ）。購読と残りの配信待ちは残る |

`messageId` の無い古い state file の配信待ちは、最初の送信の前に 1 度だけ採番して保存する。

### 変えていない点（判断待ち）

- 再送の上限は既定 12 回のまま。既定の間隔（1 秒から倍々、最長 5 分）では、12 回の再送の合計は約 1111 秒（約 18.5 分）、5 回にすると合計 15 秒になる。`docs/web.md` の表にある仕様の推奨（3〜5 回、10〜15 分以内）の回数と時間の両方を満たすには間隔の規約も変える必要があり、必須事項の範囲を超えるので変えていない。12 回の根拠を書いた記録は repo 内に見つからなかった（最初の実装 `3de1530` からこの値）。捨てた配信の着信は未読のまま残り `check_messages` で読める。変えるかどうかは Issue #12 で Sam に照会する。
- 認証主体を特定できない events 呼び出しの error code（仕様の `-32024` との違いの可能性）は、場面の特定が済んでおらず未対応。

### 検証結果（載せ直し後、macOS arm64、`CI` なし）

- `npm run build`・`npm run typecheck`・`npm test`: すべて rc=0。workspace ごとの合格件数は 230 / 47 / 536 / 119 / 78 / 44、失敗 0。
- web の試験 6 ファイル 91 件合格: `web-e2e` 11、`web-events` 30、`web-events-gap` 13、`web-events-spec-diff` 10、`web-webhook` 17、`web-http` 10。
- 変異確認: 「再送のたびに `webhook-id` を採番し直す」変異は AM-D が実行し、試験が 6 件落ちることを確認して元に戻した。ほかの 5 種（capability を top-level に戻す、`webhook-id` を eventId にする、`-32015` に戻す、上限を `-32000`・data なしに戻す、410 で購読を消す）は委譲先（Sonnet）の実行結果で、AM-D は再実行していない。
- 試験・`docs/web.md`・fixture の更新は委譲先が行い、AM-D が差分の現物と試験の再実行で確かめた。

### 未実施・未検証（完了として扱わない）

- `scripts/web-relay/events-fixture.mjs` は check 7 を直して `node --check` を通しただけで、変更後は実行していない（隔離 relay での再実測は未実施）。
- Linux での回帰は、この変更後は未実施。
- #12 終了条件 3（本物の Sam 待機会話での自動起床・本文取得・返信）は未実証。実接続の権限は未承認のまま。標準 MCP 登録も未達。
- CLI の CI 失敗、`resolve.test.ts` の後片付けの flake、Linux x64 は別担当（A / E）で、AM-D の範囲外。

### 残作業と再開手順

1. Issue #12 の最新の「Sam宛・AM-D」と、その後の Sam の返答を読む。子 PR の番号と状態もそこにある。
2. 再送の上限を変える指示があれば、`events.ts` の `maxAttempts`（必要なら間隔）と、`web-events-spec-diff.test.ts` の「retry bound」、`docs/web.md` の再送の記述と差の表を同時に直す。
3. 実接続が承認されたら、AM-A（Issue #9）と合流して実イベントの受入を行う。直接のツール呼び出しと、イベントによる自動起床は別々の受入として記録する。
4. 回帰は `export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:$PATH` を付けて実行する。

## 2026-12-23 21:45 JST 時点（旧。上の節と食い違う箇所は上の節が正しい）

- 担当: AM-D。対象 Issue: #5、#12（親 #3）。
- worktree: `wt-resume-d`、branch: `feat/messenger-resume-d`（固定候補 `2f12789e6687cd05399e2caadef7c2b17b911395` から分岐）。子 PR: #14 → `feature/web-http-events-resume`（未 merge。統合 branch は固定候補のままで、AM-D は変更していない）。
- 状態: **中断**。#12 の終了条件 3（本物の Sam 待機会話での自動起床→本文取得→返信）は未実証。実接続の新規権限は Sam の回答（21:04 JST）で「不可・別判断」とされている。
- 実装（`packages/client/src/**`）は固定候補から変更していない。変更は試験 3 ファイルと文書 2 ファイルだけ。

### 21:00 以降の commit

| commit | 内容 |
|---|---|
| `9f6c2f8` | 購読数の上限（G）と state file の形（S×4）の試験を追加（Sam の回答で #5 の範囲として了承済み） |
| `2c7b4c1` | レビュー指摘に沿って試験を強化（期限切れ、署名失敗、null 要素、上限の前後比較）、principal 切替後の保存と rotation の境界の試験を追加 |
| `9b439e0` | `web-events.test.ts` の「410 の削除を書けない」試験を、実行 user に依存しない形に変更 |
| `09bb6dd` | 公式仕様との差を現在の動作として固定する試験（`web-events-spec-diff.test.ts`、7 件）、`docs/web.md` の表に購読数の上限の code を追記 |
| この文書を含む commit | 引継ぎの更新、`docs/web.md` の principal 切替の記述の修正（文書だけ） |

### 試験の現状

- `web-events-gap.test.ts` は 13 件: A、I、F×4（再起動での破棄、別 principal の分離、期限切れ後は送らない、別 principal の保存後は前の principal の分が state file に残らない）、C×2（窓の終わりの 1ms 前は旧 secret でも署名し、終わりちょうどでは署名しない。窓の中で止めたときの state file）、G（100 件まで、101 件目は `-32000` で拒否し前後で state が同一）、S×4（未知の形式は起動拒否、null 要素は TypeError で起動拒否、principal の無い購読は除外、secret が無い・文字列でない購読は POST せず配信待ちが残る）。
- `web-events-spec-diff.test.ts` は 7 件: capability の位置、`webhook-id`（eventId と同じ値、再送では同じ id）、callback 検証失敗の code（`-32015`）、購読数の上限の code（`-32000`）、410 の扱い、再送の上限（12 回）。仕様に合わせた試験ではなく、現在の動作を固定する試験。動作を変えるときは対応する試験も変える。
- 変異の確認（委譲先が実施、元に戻して `packages/client/src` の差分は空）: 期限切れの残件を捨てる前に送る、上限検査の無効化、`load()` の principal 絞り込みの無効化、rotation の判定を `>=` に変更、署名失敗を成功扱い。それぞれ対応する試験が落ちた。

### 検証結果（21:00 以降）

- `09bb6dd`、macOS arm64、`CI` なし: `npm run build`・`npm run typecheck`・`npm test` は rc=0。workspace ごとの合格件数は 225 / 38 / 527 / 113 / 78 / 44。その前の 1 回では broker の `mesh-held` が 1 件落ちた（port 7931 が取れなかった）。単独 3 回と全体の再実行では合格。この試験は port 7931〜7934 を固定で使う。落ちた原因は未確認。
- web の試験（同じ条件）: 6 ファイル 88 件合格（`web-e2e` 11、`web-events` 30、`web-events-gap` 13、`web-events-spec-diff` 7、`web-webhook` 17、`web-http` 10）。
- Linux arm64（Docker、`node:22-bookworm-slim`、node v22.24.0）: `9b439e0` と同じ差分を入れた作業木の写し（commit 前）で、build rc=0、client の全試験 57 ファイル 520 件が非 root（uid 1000）・root（uid 0）とも合格。`09bb6dd`（spec-diff の 7 件を含む）では Linux を取り直していない。client 以外の workspace と Linux x64 は未実施。
- PR #15 から引き継いだ「Linux ARM64 で基点でも落ちる `web-events` 1 件」: 「410 の削除を書けない」試験が `chmodSync(dir, 0o500)` で書き込みを止める前提で、root では権限検査が効かずに書けてしまうことが原因。試験だけを直した（実装は変更なし）。
- `CI=1`: `packages/cli/test/cli.test.ts` の `--version` の試験 1 件が落ちる（出力が `[log] 0.13.1` になる。`CI` なしは `0.13.1`）。`packages/cli` は固定候補と同一で、AM-D の変更によるものではない。依存の logger（consola）が reporter を切り替える箇所までは見たが、原因の確定と修正はしていない。

### 追記（2026-12-23 21:45 JST）: `a7ff0f7` での回帰

この節は、上の「検証結果（21:00 以降）」と下の「未実施・未検証」のうち Linux に関する記述を置き換える。

- macOS arm64（node v24.16.0、`CI` なし）、`a7ff0f7`: `npm run build` rc=0、`npm run typecheck` rc=0、`npm test` rc=1。client で 1 件失敗（526 件合格）、ほかの workspace は 225 / 38 / 113 / 78 / 44 件合格。
  - 落ちたのは `packages/client/test/resolve.test.ts` の「config file brokers list is used when no env」。試験の後片付けの `rmSync(dir, { recursive: true, force: true })`（92 行目）が `ENOTEMPTY` で失敗した。assert の失敗ではない。
  - 再実行: この試験ファイル単独 5 回は 4 件とも合格、client 全体 2 回は 58 ファイル 527 件合格。全 workspace の `npm test` は `a7ff0f7` で取り直していない（rc=0 の全体回帰は `09bb6dd` が最後）。
  - この試験ファイルと `packages/client/src` は固定候補から差分が無い。直前の行は broker に SIGTERM を送るだけで終了を待たず、`AGENT_MESSENGER_STATE` は同じ dir の中を指している。これが原因かどうかは未確認。修正していない。
- Linux arm64（Docker、`node:22-bookworm-slim`、node v22.24.0）、`a7ff0f7` の `git archive` の写し: `npm ci`・`npm run build`・`npm run typecheck` は rc=0。`npm test` は非 root（uid 1000）・root（uid 0）とも rc=0 で、全 workspace が 225 / 38 / 527 / 113 / 78 / 44 件合格。「`09bb6dd` 以降での Linux」「client 以外の workspace の Linux」は arm64 については実施済みになった。
- Linux x64: 実行できなかった。`docker run --platform linux/amd64` が `exec format error`（rc=255）で、試験は 1 件も走っていない。この Mac の Docker では amd64 のコンテナが起動しない。Docker の設定は変えていない。local の image の tag は arm64 のまま。**未実施。**
- この追記の 1 回目の書き込みは失敗した（shell の変数展開で本文が壊れ、挿入が中止された）。その状態で #5・#12 に投稿したコメントは、この追記の commit の後に同じコメントを書き換えて訂正した。

### レビュー

- AM-D が委譲した読み取りレビュー（head `9f6c2f8`）の判定は「修正後に承認」。指摘は、この文書が古い（今回の更新で対応）、期限切れの試験が「送らない」を固定していない（`2c7b4c1` で対応）、`docs/web.md` の principal 切替の「捨てる」が永続化まで読める（今回の修正で対応）など。
- `2c7b4c1` 以降の commit はレビューを受けていない。Sam の回答により、PR #14 の独立レビューは AM-A が統合時に手配する。

### 実測でわかった実装の性質（直していない）

1. 別 principal で起動すると、前の principal の購読・配信待ちは動作中の状態から外れるが、state file にはそのまま残る。state file から消えるのは次に保存が走ったとき（実測では新しい principal の subscribe）。それまでに前の principal で起動し直すと、購読・配信待ちが戻る。
2. secret が不正な購読は、配信待ちが再試行の上限に達するまで attempts を増やしながら残る。`load()` は secret の形を検査しない。
3. `load()` は購読・配信待ちの各要素の形（url・expiresAt・arguments・id の型）を検査しない。

### 未実施・未検証（完了として扱わない）

- #12 終了条件 3: 本物の Sam 待機会話での直接会話の受入、自動イベントの受入（自動起床・本文取得・返信）。どちらも未実施。
- 公式仕様との差 6 点の実装変更。試験での再現と該当箇所の特定までで、実装は直していない。capability の位置は、Sam 側が実際にどちらを読むかが未確認。
- HTTPS の前段つきでの Event 試験、Linux x64、`09bb6dd` での Linux、`CI=1` の失敗の修正。
- ChatGPT 側の設定（認証方式、Events の購読、自動起床の可否）の実機確認。
- `2c7b4c1` 以降の独立レビュー。

### 残作業と再開手順

1. Issue #5・#12 の「Sam宛・AM-D」への返答と、#9（AM-A の実接続）の進み具合を読む。
2. 仕様差を実装で直す指示が出たら、`packages/client/src/web/events.ts`・`hosts/web.ts` と `web-events-spec-diff.test.ts` の該当試験を同時に直す。認証方式は変えない。
3. 実 Dot の接続が別判断で認められたら、AM-A と合流し、直接会話の受入と自動イベントの受入を別々に記録する。
4. 回帰は `export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:$PATH` を付け、`CI` を外して実行する（この Mac では PATH 先頭の git が終わらないことがある）。

## 2026-12-23 21:00 JST 時点（旧。上の節と食い違う箇所は上の節が正しい）

- 担当: AM-D。対象 Issue: #5、#12（親 #3）。
- worktree: `wt-resume-d`、branch: `feat/messenger-resume-d`（固定候補 `2f12789e6687cd05399e2caadef7c2b17b911395` から分岐）。
- PR 先: `feature/web-http-events-resume`（AM-A が作成。AM-D は変更しない）。
- 子 PR: #14（`feat/messenger-resume-d` → `feature/web-http-events-resume`、未 merge）。試験の追加は commit `2f9d3e5`、文書の追記は `11d689b` 以降。
- 状態: **中断**。#12 の終了条件 3（本物の Sam 待機会話での自動起床→取得→返信）は未実証。Issue #5・#12 に「Sam宛・AM-D」の照会を記録した。

### 実施内容

1. 旧 PR #8（head `76482c8`）の固有差分と固定候補を assert 単位で照合した（Sonnet へ委譲し、結果を実物で確認）。
2. 候補に無かった、または弱かった点だけを試験で補った（`packages/client/test/web-events-gap.test.ts`、6 件）。実装（`packages/client/src/web/*`）は変更していない。
3. `docs/web.md` に、cursor / truncated と旧 secret の保存の明記、運用（失効・復旧）の節、公式仕様との差の表を追記した。
4. AM-A の隔離 relay スクリプト（branch `feat/messenger-resume-a` の `scripts/web-relay`）を、loopback の専用 port・専用 dir で 1 回実行した。既存の broker・relay には接続していない。
5. MCP Events の公式仕様文書（2026-12-23 に取得した写し）と実装を読み比べた。

### 旧 #8 との対応（要約）

| #8 の項目 | 固定候補 | AM-D の対応 |
|---|---|---|
| secret 未指定は InvalidParams | 候補の方が強い | 空・型違い・短すぎる secret を、新規と refresh の両方で追加（試験 A） |
| 同一 secret の更新は期限だけ延びる | 候補の方が強い | 追加なし |
| rotate 後の再起動と窓の期限 | 候補の方が強い。state file の直接 assert だけ無かった | 試験 C を追加 |
| 先頭の配信中は次を送らない | 同等 | 追加なし |
| principal が変わると購読と配信待ちを捨てる | 配信待ちの assert が無かった | 試験 F（再起動）を追加 |
| POST のたびに名前を引き直す | 同等（差分なし） | 追加なし |
| docs の secret 規約、cursor null・truncated false | 同等以上。語句の一部が無かった | `docs/web.md` に明記 |

追加した試験の名前（先頭の記号は受入条件）:

- A: an empty, non-string or too short delivery.secret is invalid params for a new subscribe and for a refresh, and nothing changes
- I: a refresh answers cursor null and truncated false
- F: a restart under another principal discards the earlier principal's queued deliveries, and the same url and secret is a new subscription
- F: another principal's subscribe to the same url makes its own subscription and leaves the first one's secret and expiry alone
- F: a queued event is not delivered once the subscription has expired, and the queue is discarded
- C: a stop inside the rotation window leaves the new secret, the previous one and its end in the state file

### 検証結果

- commit `2f9d3e5` の作業木で `npm run build`・`npm run typecheck`・`npm test`: すべて rc=0（macOS arm64、`CI` なし）。workspace ごとの合格件数は 225 / 38 / 513 / 113 / 78 / 44、失敗 0。
- web の試験: `web-e2e` 11、`web-events` 30、`web-events-gap` 6、`web-webhook` 17、`web-http` 10。
- 追加試験のうち 2 件（A、F の再起動）は、実装を一時的に壊すと落ちることを委譲先が確かめ、元に戻した（`packages/client/src` の差分は 0 行）。
- 隔離 relay（loopback、1 回）: pack・start・stop rc=0。往復検査 9 PASS、token 入れ替え後 9 PASS（旧 token は 401）、イベント fixture 12 PASS（challenge、HMAC、1 件だけ受信、event に本文なし、`check_messages` で本文取得、unsubscribe 後は届かない）。停止後の listen は 0。token は log・state・出力に 0 件。作業 dir は削除済み。
- この文書と `docs/web.md` の運用節を入れた commit は文書だけの変更で、その commit での回帰は取り直していない。

### 未実施・未検証（完了として扱わない）

- #12 終了条件 3: 本物の Sam 待機会話での自動起床・本文取得・返信。未実証。
- #12 2.2 のうち、HTTPS の前段つき、Linux、`CI=1` での実測。
- ChatGPT 側の設定（認証方式、Events の購読、自動起床の可否）は、委譲先が公式文書を読んだ結果だけで、AM-D は実機で確かめていない。
- 独立レビュー。
- 購読数の上限（100 件）の拒否の試験、壊れた state file の購読の形の検証の試験。

### 公式仕様との差（判断待ち）

`docs/web.md` の「公式仕様との差（未対応）」に 5 点を載せた（capability の位置、`webhook-id` の導出、callback 検証失敗の code、410 の扱い、再送の上限）。ほかに、認証主体を特定できない events 呼び出しの error code が仕様の `Forbidden`（`-32024`）と違う可能性があるが、対応する場面の特定が済んでいないので候補にとどめる。

これらは実装の変更になり、他担当の範囲と重なりうるので、AM-D は直していない。直すかどうかは Issue #12 で Sam に照会している。

### 残作業と再開手順

1. Issue #12 の「Sam宛・AM-D」への返答を読む。
2. 公式仕様との差を直す指示があれば、`packages/client/src/web/events.ts`・`hosts/web.ts` と、値を固定している試験（`web-events.test.ts`・`web-e2e.test.ts`）を同時に直す。
3. Sam 側の接続方式が決まったら、AM-A（Issue #9）と合流して実イベントの受入を行う。直接のツール呼び出しと、イベントによる自動起床は、別々の受入として記録する。
4. 回帰は `export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:$PATH` を付けて実行する（この Mac では PATH 先頭の git が終わらないことがある）。
