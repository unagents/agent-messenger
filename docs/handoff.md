# handoff

## 2026-12-27 Issue #32 [BR-D] 再登録の世代境界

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
