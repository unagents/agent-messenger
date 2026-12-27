# handoff

## 2026-12-27 JST 夕方 追記（この節が最新）: Issue #31 レビュー修正 e05adc9（子 PR #41）

対象: worktree `wt-br-e-rejoin-31`、branch `br/br-e-rejoin-31`。

### 実施内容
- e05adc9: pending 行に broker 内だけの `relay_id` を持たせて保存する。handover の再試行で同じ `mesh_key` を送り、受理が確認できた行だけを消す。`relay_id` の無い古い保存ファイルは `load` で採番し、全項目を読み終えた後に 1 回だけ保存する。
- 変更ファイル（530da5f との差分、205 行追加 13 行削除）: `packages/broker/src/handlers.ts`、`packages/broker/src/relay.ts`、`packages/broker/src/state.ts`、`packages/broker/test/rejoin.test.ts`。
- 追加した試験は `rejoin.test.ts` の 6 番台（同内容の別行、POST 待ち中に届いた同内容の行、受理応答の喪失後の再試行、`items` の無い旧 broker の部分受理と非 2xx、`relay_id` の再読込での維持）。

### テスト・検証（e05adc9 の内容で実行）
- `npm run typecheck` exit 0、`npm run build` exit 0。
- `packages/broker` の vitest: 20 ファイル 249 件通過（`rejoin.test.ts` は 16 件）。`rejoin.test.ts` 単独を 3 回、すべて exit 0。
- ルート `npm test` exit 0。vitest 集計は 20 ファイル 249 件、3 ファイル 36 件、52 ファイル 439 件、16 ファイル 113 件、8 ファイル 78 件、4 ファイル 44 件。
- 試験後の残留プロセスなし（pgrep で確認）。

### 未実施・未確認
- e05adc9 の独立した再レビュー。
- 別ホスト 2 台の実機での確認、Perry native build、Node 配布物での実行。
- 統合 branch への合流（e05adc9 は統合 branch に入っていない）。

### 互換性の制約（変更なし）
- 応答に `items` を返さない旧 broker、404 で `/send-message` へ迂回する相手では重複防止を保証しない。exactly-once は主張しない。

### 再開手順
1. `git ls-remote --heads` で `br/br-e-rejoin-31` の GitHub 側 SHA がローカル HEAD と一致するか確かめる。
2. sam-http の指示に従い、#32 の修正がそろってから統合 branch へ合流する。合流後に build・typecheck・`npm test` を実行する。

## 2026-12-27 Issue #32 [BR-D] 再登録の世代境界

- 対象: worktree `wt-br-d-reregister-32` / branch `br/br-d-reregister-32` / 基点 0f4af0e。
- 実施: 同じ broker URL で peer id だけ変わる再登録を、inbox の URL 切替と同じ境界にした。`doneIds` / `ackPending` を捨て、未 ACK は carried へ移す。送信中の `/acknowledge-messages` は送信開始時の peer id を使い、失敗しても置き換わった id には保持しない。
- 認証拒否: 再解決の `UNAUTHORIZED` は 27c509c 同様、`NAME_TAKEN` だけ `failWith`。起動時の stream `UNAUTHORIZED` は connect 失敗のまま。messenger.ts は変更しない。
- watch はクライアントが対象を保持しない（都度再送しない）。別 peer への継承は追加しない。
- 試験: `packages/core/test/inbox-reregister.test.ts` 2 件を 3 回成功。`packages/core` vitest 142、`packages/client` vitest 211、`npm run typecheck` と `npm run build` exit 0、`npm test` exit 0（protocol 38 / core 142 / broker 61 / client 211 / cli 12）。
- 残: 同時障害の再登録 1 回、切替中の遅延 register の取り消しは既存試験（reresolve-double / reresolve-switch / set-broker / held-reregister / peer-watch）が基点で合格。新しい状態機械は足していない。

## 2026-12-27 Issue #34 review fixes (br/br-c-spawn-lock-34)

Latest state: review fixes are committed locally. This is not a completion of the whole issue, and nothing was pushed.

- Branch `br/br-c-spawn-lock-34`, worktree `wt-br-c-spawn-lock-34`. Review base `5472233`. Local commits on top: `3a7aca2` (implementation), `985add0` (real-process tests), `67d3b04` (host-token expectation). Working tree clean as of the status check in this note.
- `ensureBroker` treats only `status === "ok"` as a running broker. Non-broker JSON 200 on the local autoStart unnamed path goes to `startLocalBroker` and can fail as `port_in_use`. Other paths still throw `BROKER_UNREACHABLE`. `release` renames, checks the nonce, and restores a newer lock. Lock and fail file names include a sanitized hostname. Unused messenger imports removed. Timing comment is 25200 ms.
- Tests: `ensure-broker-foreign.test.ts`, `spawn-lock-procs.test.ts` plus `spawn-lock-client.mjs` and `spawn-lock-fake-broker.mjs`, and lock-name expectations in `broker-start.test.ts`.
- Verified 2026-12-27: the three changed test files passed 3 times (21 tests each run). Then `packages/core` vitest 19 files / 134 tests passed, `packages/client` vitest passed, `npm run typecheck` and `npm run build` ran inside the same command, and root `npm test` exited 0. Observed package counts in that `npm test`: client 52 files / 439 tests, core 19 files / 134 tests, nuxt 8 files / 78 tests, protocol 4 files / 44 tests. Process tests assert their own pids are gone in `afterEach`. A one-line expectation fix (`67d3b04`) was committed after an earlier failure; the repeated runs above are after that fix.
- Not verified: Node/Perry distribution artifacts. Not changed: timeout plural wording, concurrent fail-file writes, repeated-call spawn spacing. Do not push.

## 2026-12-27 Issue #31 [BR-E] fallback broker の再合流（完了・ローカルコミット済み）（当時の記録。上の節が最新）

- 対象: worktree `wt-br-e-rejoin-31`、branch `br/br-e-rejoin-31`。
- 基点: `27c509c`（Merge branch `release/0.14.5`）。
- 実装コミット: `5a2494d6bd9fc88c3b4f1405dbcfe4773767005b`
  `broker: fallback handover keeps what was not confirmed, dedups by mesh_key, checks the target first (#31)`。
- 作業ツリーは実装コミット時点で clean。push はしていない。

### 実施内容

- fallback の handover 前に発見先の `/health` と認証付き `/list-peers` を確認する。不通・認証不適合なら relay せず居残る。
- relay は `mesh_key`（`<broker id>:<message id>`）を付け、応答の `items` で confirmed なものだけ消す。POST 待ち中に受理した分は snapshot に含めず残す。
- 受理側は `relayKeys`（保存項目 `relay_keys`、読み込み時末尾 4000 件）で再受理を duplicate とする。drain 中の新規 `/send-message` は再送可能な拒否。
- 旧 broker（`items` 無し、または 404 で `/send-message` 迂回）では重複防止を保証しない。コメントに書いた。exactly-once は主張しない。
- held は既存契約どおり relay 対象に含めない。保存されていない停止中データは回収しない。

### 確認できた事実

- `git diff --stat 27c509c HEAD`（実装コミット）: handlers.ts +34/-、index.ts +20/-、relay.ts +198/-、state.ts +8、rejoin.test.ts +480、protocol http.ts +16。合計 6 files, 709 insertions, 47 deletions。
- このセッションで `cd wt-br-e-rejoin-31 && npm test` は終了コード 0。標準出力は途中で切れており、全ワークスペースの最終件数行は見ていない。件数を成功の根拠にしない。
- 先行セッションで broker の `npx vitest run`（rejoin 10 件を含む）と `npm run typecheck` / `npm run build` が成功した記録がある。このセッションでは再実行していない。

### 変更ファイル（実装コミット）

- `packages/broker/src/relay.ts`
- `packages/broker/src/index.ts`
- `packages/broker/src/handlers.ts`
- `packages/broker/src/state.ts`
- `packages/broker/test/rejoin.test.ts`
- `packages/protocol/src/http.ts`

`packages/core` と `packages/client` は未変更。

### 残作業

- push と GitHub Issue 更新は依頼範囲外。未実施。
- 引継ぎ追記コミットは、この文書を書いた後にローカルのみ行う。
