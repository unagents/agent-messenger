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
