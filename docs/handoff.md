# handoff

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

## 2026-12-27 Issue #31 [BR-E] fallback broker の再合流（完了・ローカルコミット済み）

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
