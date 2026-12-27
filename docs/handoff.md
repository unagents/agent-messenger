# handoff

## 2026-12-27 Issue #34 review fixes (br/br-c-spawn-lock-34)

Latest state, not a completion of the whole issue.

- Branch `br/br-c-spawn-lock-34`, worktree `wt-br-c-spawn-lock-34`. Base of the review fix commit is `5472233`. A further local commit adds the real-process tests (see `git log`).
- Done in `3a7aca2` (already on the branch before this note): `ensureBroker` treats only `status === "ok"` as a running broker; non-broker JSON 200 on the local autoStart path goes to `startLocalBroker` and can fail as `port_in_use`. `release` renames before unlink. Lock and fail file names include a sanitized hostname. Unused messenger imports removed. Timing comment set to 25200 ms.
- Added, not yet in that commit until the commit below: `packages/core/test/spawn-lock-procs.test.ts`, `spawn-lock-client.mjs`, `spawn-lock-fake-broker.mjs`.
- Verified: the three new/changed test files passed 3 times; `packages/core` vitest 115 passed; `packages/client` vitest 30 passed; `npm run typecheck` exit 0; `npm test` exit 0 (root vitest 168 passed, server 3 passed). Process tests check their own pids are gone in `afterEach`.
- Not verified: Node/Perry distribution artifacts. Not changed: timeout plural wording, concurrent fail-file writes, repeated-call spawn spacing.
- Resume: if the commit is missing, commit only the three new test files on this branch. Do not push.
