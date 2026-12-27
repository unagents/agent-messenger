# handoff

## 2026-12-27 JST 夜 追記（この節が最新）: Issue #32 追加指摘の修正 1ec9662（子 PR #42）

対象: worktree `wt-br-d-reregister-32`、branch `br/br-d-reregister-32`。

### 実施内容
- 1ec9662: `carryOverOnce` の末尾の `/acknowledge-messages` は、`registrationChanged()` が偽のときだけ送る。直前の取得が失敗した場合と、再登録が続いて取得を打ち切った場合は、`localBuffer` の ids は旧登録のものなので、新しい (URL, peer id) へ ACK しない。メッセージは `carried` に残り、`checkMessages` で読める。
- 変更ファイル（848a864 との差分、91 行追加 3 行削除）: `packages/core/src/inbox.ts`（8 行）、`packages/core/test/inbox-reregister-inflight.test.ts`（86 行）。
- 追加した試験は `inbox-reregister-inflight.test.ts` の「carryOver, the final acknowledge ...（#32 review 3）」の 4 件（変更なしの対照、取得の保留中に peer id が変わり取得が失敗、同じく broker URL が変わり失敗、3 回の取得すべてで登録が変わる打ち切り）。

### テスト・検証（1ec9662 の内容で実行）
- 修正前: 同ファイル 16 件中 3 件が失敗（旧登録の id 1 が新しい登録へ ACK された）。対照の 1 件は修正前から通過。
- 修正後: `inbox-reregister-inflight.test.ts`・`inbox-reregister.test.ts`・`inbox-switch.test.ts` の 3 ファイル 29 件を 3 回、すべて exit 0。
- `packages/core` の vitest: 23 ファイル 192 件通過。
- `npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0。vitest 集計は 20 ファイル 243 件、3 ファイル 36 件、52 ファイル 449 件、23 ファイル 192 件、8 ファイル 78 件、4 ファイル 44 件。
- 試験後の残留プロセスなし（pgrep で確認）。

### 未実施・未確認
- 1ec9662 の独立した再レビュー。
- 実 broker・別ホスト 2 台での確認（試験は fake の broker のみ）、Perry native build、Node 配布物での実行。
- 統合 branch への合流（1ec9662 は統合 branch に入っていない。統合 branch は 0fb7152 のまま）。

### 残る制約
- 旧登録へ ACK しなかったメッセージは、旧 broker 側では未 ACK のまま残る。同じ登録へ戻った場合の再取得での重複は試験していない。

### 再開手順
1. `git ls-remote --heads` で `br/br-d-reregister-32` の GitHub 側 SHA がローカル HEAD と一致するか確かめる。
2. sam-http の指示に従い、統合 branch `int/broker-recovery-30` へ合流し、build・typecheck・`npm test` を実行する。

## 2026-12-27 JST 夕方 追記（当時の記録。上の節が最新）: Issue #32 レビュー修正 a60fba4（子 PR #42）

対象: worktree `wt-br-d-reregister-32`、branch `br/br-d-reregister-32`。

### 実施内容
- a60fba4: `packages/core/src/inbox.ts` の `pollOnce` と `checkMessagesOnce` で、await の前に取った broker URL と peer id を各 await の後に検査する。変わっていたら、古い登録の応答は ACK せずに退避し（次の取得で carried として読める）、新しい登録で取り直す。`/poll-messages` と `/get-buffered-messages` は await 前に取った peer id で呼ぶ。`checkMessagesOnce` の取り直しは回数に上限がある。
- 変更ファイル（28860e5 との差分、369 行追加 15 行削除）: `packages/core/src/inbox.ts`（106 行変更）、`packages/core/test/inbox-reregister-inflight.test.ts`（新規 278 行）。
- 公開 export の追加なし。`packages/broker`、`packages/protocol`、`packages/client` は変更なし。

### 調査結果（修正前の対照）
- inbox.ts を 28860e5 の内容に戻して新規試験 12 件を実行: 8 件失敗、4 件通過。
- 失敗した 8 件: handler ありで応答保留中に peer id／broker URL が変わる 4 件、`the old state does not drop the new message with the same number` の 2 件、`the old answer is carried, not acknowledged on the new registration` の 2 件。既存の直列化（`exclusive`）では防がれていなかった。
- 通過した 4 件: handler なしで peer id／broker URL が変わる場合（新着が poll 経由・buffered 経由）。修正前から通る対照として残した。

### テスト・検証（a60fba4 の内容で実行）
- `npm run typecheck` exit 0、`npm run build` exit 0。
- `packages/core` の vitest: 23 ファイル 188 件通過（基準 28860e5 は 22 ファイル 176 件）。
- ルート `npm test` exit 0。vitest 集計は 20 ファイル 243 件、3 ファイル 36 件、52 ファイル 449 件、23 ファイル 188 件、8 ファイル 78 件、4 ファイル 44 件。
- `inbox-reregister-inflight.test.ts` と `inbox-reregister.test.ts` を 3 回、すべて exit 0。
- 試験後の残留プロセスなし（pgrep で確認）。

### 未実施・未確認
- a60fba4 の独立した再レビュー。
- 実 broker・別ホストでの確認（試験は fake broker のみ）。Perry native build、Node 配布物での実行。
- #31 のレビュー修正（`br/br-e-rejoin-31` の e05adc9）はこの branch に入っていない。統合 branch への合流も未実施。

### 再開手順
1. `git ls-remote --heads` で `br/br-d-reregister-32` の GitHub 側 SHA がローカル HEAD と一致するか確かめる。
2. sam-http の指示に従って統合 branch へ合流し、合流後に build・typecheck・`npm test` を実行する。

## 2026-12-27 Issue #32 [BR-D] 再登録の世代境界（当時の記録。上の節が最新）

- 対象: worktree `wt-br-d-reregister-32` / branch `br/br-d-reregister-32` / 基点 0f4af0e。
- 実施: 同じ broker URL で peer id だけ変わる再登録を、inbox の URL 切替と同じ境界にした。`doneIds` / `ackPending` を捨て、未 ACK は carried へ移す。送信中の `/acknowledge-messages` は送信開始時の peer id を使い、失敗しても置き換わった id には保持しない。
- 認証拒否: 再解決の `UNAUTHORIZED` は 27c509c 同様、`NAME_TAKEN` だけ `failWith`。起動時の stream `UNAUTHORIZED` は connect 失敗のまま。messenger.ts は変更しない。
- watch はクライアントが対象を保持しない（都度再送しない）。別 peer への継承は追加しない。
- 試験: `packages/core/test/inbox-reregister.test.ts` 2 件を 3 回成功。`packages/core` vitest 142、`packages/client` vitest 211、`npm run typecheck` と `npm run build` exit 0、`npm test` exit 0（protocol 38 / core 142 / broker 61 / client 211 / cli 12）。
- 残: 同時障害の再登録 1 回、切替中の遅延 register の取り消しは既存試験（reresolve-double / reresolve-switch / set-broker / held-reregister / peer-watch）が基点で合格。新しい状態機械は足していない。

## 2026-12-27 Issue #34 review fixes (br/br-c-spawn-lock-34)

Latest state, not a completion of the whole issue.

- Branch `br/br-c-spawn-lock-34`, worktree `wt-br-c-spawn-lock-34`. Base of the review fix commit is `5472233`. A further local commit adds the real-process tests (see `git log`).
- Done in `3a7aca2` (already on the branch before this note): `ensureBroker` treats only `status === "ok"` as a running broker; non-broker JSON 200 on the local autoStart path goes to `startLocalBroker` and can fail as `port_in_use`. `release` renames before unlink. Lock and fail file names include a sanitized hostname. Unused messenger imports removed. Timing comment set to 25200 ms.
- Added, not yet in that commit until the commit below: `packages/core/test/spawn-lock-procs.test.ts`, `spawn-lock-client.mjs`, `spawn-lock-fake-broker.mjs`.
- Verified: the three new/changed test files passed 3 times; `packages/core` vitest 115 passed; `packages/client` vitest 30 passed; `npm run typecheck` exit 0; `npm test` exit 0 (root vitest 168 passed, server 3 passed). Process tests check their own pids are gone in `afterEach`.
- Not verified: Node/Perry distribution artifacts. Not changed: timeout plural wording, concurrent fail-file writes, repeated-call spawn spacing.
- Resume: if the commit is missing, commit only the three new test files on this branch. Do not push.
