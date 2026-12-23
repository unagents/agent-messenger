# AM-D 引継ぎ（Issue #5・#12）

`task.md` はメインだけが編集するので、AM-D の作業状況はこの文書に書く。

## 2026-12-23 21:00 JST 時点（最新）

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
