# handoff

## 2026-12-27 Issue #34 review fixes (br/br-c-spawn-lock-34)

Latest state: review fixes are committed locally. This is not a completion of the whole issue, and nothing was pushed.

- Branch `br/br-c-spawn-lock-34`, worktree `wt-br-c-spawn-lock-34`. Review base `5472233`. Local commits on top: `3a7aca2` (implementation), `985add0` (real-process tests), `67d3b04` (host-token expectation). Working tree clean as of the status check in this note.
- `ensureBroker` treats only `status === "ok"` as a running broker. Non-broker JSON 200 on the local autoStart unnamed path goes to `startLocalBroker` and can fail as `port_in_use`. Other paths still throw `BROKER_UNREACHABLE`. `release` renames, checks the nonce, and restores a newer lock. Lock and fail file names include a sanitized hostname. Unused messenger imports removed. Timing comment is 25200 ms.
- Tests: `ensure-broker-foreign.test.ts`, `spawn-lock-procs.test.ts` plus `spawn-lock-client.mjs` and `spawn-lock-fake-broker.mjs`, and lock-name expectations in `broker-start.test.ts`.
- Verified 2026-12-27: the three changed test files passed 3 times (21 tests each run). Then `packages/core` vitest 19 files / 134 tests passed, `packages/client` vitest passed, `npm run typecheck` and `npm run build` ran inside the same command, and root `npm test` exited 0. Observed package counts in that `npm test`: client 52 files / 439 tests, core 19 files / 134 tests, nuxt 8 files / 78 tests, protocol 4 files / 44 tests. Process tests assert their own pids are gone in `afterEach`. A one-line expectation fix (`67d3b04`) was committed after an earlier failure; the repeated runs above are after that fix.
- Not verified: Node/Perry distribution artifacts. Not changed: timeout plural wording, concurrent fail-file writes, repeated-call spawn spacing. Do not push.
