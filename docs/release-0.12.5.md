# release 0.12.5 (client・loader: unread notice duplicate, sender host)

Based on release/0.12.4 (52acc6c). Published set: `@unagents/messenger-client@0.12.5`, `@unagents/messenger-client-linux-x64@0.12.5`, `@unagents/messenger-client-darwin-arm64@0.12.5` and `@unagents/messenger@0.12.5` (loader). protocol and broker stay 0.12.4 (not republished; see below). No git tag, publish or master merge yet.

## Native linux-x64 (`@unagents/messenger-client-linux-x64@0.12.5`)

- Toolchain: Perry 0.5.1665, LLVM/clang 23.1.1 (llvm-nm / llvm-objcopy on PATH for `[strip-dedup]`).
- Build: `PERRY_HOME=<toolchain>/perry node scripts/build-native.mjs` (PATH with the llvm tools first). `packages/client-linux-x64/bin/messenger-client` is git-ignored (not committed, same as 0.12.3); only `package.json` (version 0.12.5) is committed.
- The loader (`packages/cli`) has no optionalDependencies; it resolves `@unagents/messenger-client-<platform>-<arch>` by name with the client spec (`AGENT_MESSENGER_CLIENT_SPEC`), so nothing to change there.
- `node scripts/e2e-mcp.mjs` (native included, E2E_PORT 7955): 90 passed, 0 failed (loader picked the platform package; native session-socket notice OK).
- Cross-version check (broker release/0.14.3 on port 7951, discovery off, two native clients): three pulls 15 s apart gave exactly one notice each (#1, #2, #3) and none repeated after reading; the notice after the sender unregistered carried the host (`from xv-a@mini10`); stopping the receiver and restarting under the same name 2 s later delivered the 2 unread messages.
- Publish order: client -> client-linux-x64 -> client-darwin-arm64 -> loader (same `--tag release-0.12`).

## Native darwin-arm64 (`@unagents/messenger-client-darwin-arm64@0.12.5`)

- Built on the user's Mac by a master-cap subagent. Clone: release/0.12.5 at b46c4ee.
- Tools (all sha256 match the official distribution):
  - Perry 0.5.1665 (perry-macos-aarch64.tar.gz, sha256 08d6ee4f314cd89805e3d445068b4c6a30c7120fb8c289a3eee872cbacc21037)
  - rust nightly-2026-09-21 llvm-tools aarch64-apple-darwin (LLVM 23.1.1, sha256 957afe6f5eef8d959ba7d0b4bd65b607a03fc2044441f97a3d1e459ad829b619)
  - LLVM 23.1.1 macOS-ARM64 clang (sha256 64220f1c99132ef7e580447781b84f96fbba6862a43a8f6522b423052cd67502)
  - Link: macOS command line tools ld and SDK. node v22.23.3.
- Build: `PERRY_HOME=<tools>/perry`, llvm-tools bin first in PATH, rustc removed from PATH, `node scripts/build-native.mjs --clean`. `[strip-dedup]` ran to the end. bin: 18,733,680 bytes, Mach-O 64-bit executable arm64, codesign adhoc (linker-signed). Built twice, same sha256 (48ce8814...).
- `packages/client-darwin-arm64/package.json`: only version 0.12.3 -> 0.12.5. The bin is git-ignored (not committed).
- `node scripts/e2e-mcp.mjs` (native, no `--no-native`): 90 passed, 0 failed (darwin-arm64, broker=direct). The loader picked @unagents/messenger-client-darwin-arm64.
- Extra check: broker with discovery off, two native clients, three pulls: exactly one notice per message, all different texts (#1 notice 1 / #2 notice 2 / #3 notice 3); no repeated notice after reading. 15/15.
- Tarball: unagents-messenger-client-darwin-arm64-0.12.5.tgz, sha1 24e692dd6e84f5734875caf321558c791bca939f (2 files: bin/messenger-client, package.json), 8,306,425 B.

## Publish approval

- 2026-12-12 利用者の承諾。返事「B」（native 版を作ってから出す）と、darwin-arm64 を利用者の Mac で作る件への返事「A」。

## Versions

- `packages/client`, `packages/cli`: 0.12.5. `packages/client/src/version.ts` `VERSION`: 0.12.5. `plugins/messenger` plugin.json / .mcp.json via `scripts/build-plugin.mjs` (`@unagents/messenger@0.12.5`, `AGENT_MESSENGER_CLIENT_SPEC` 0.12.5). `cli.test.ts` VERSION check: 0.12.5. package-lock matched.
- protocol and broker: version unchanged (0.12.4), but their source changed since 0.12.4 (protocol `Message.from_hostname?`, broker `sendMessage`). They are NOT published in this round (the 0.12 line broker/protocol stay 0.12.4; the resident broker is on the 0.14 line). The client tarball does not depend on the protocol change at runtime (protocol is a devDependency, bundled; the field is optional).

## Tarballs (`npm pack`, sha1)

- client: unagents-messenger-client-0.12.5.tgz, 7622df45b04f1d674a5fd4b5ea4547bd3b6bdc6d (14 files)
- client-linux-x64: unagents-messenger-client-linux-x64-0.12.5.tgz, 0964754ea3441dfa7db1f71399bbf3d17dc41973 (2 files: bin/messenger-client, package.json)
- client-darwin-arm64: unagents-messenger-client-darwin-arm64-0.12.5.tgz, 24e692dd6e84f5734875caf321558c791bca939f (2 files: bin/messenger-client, package.json)
- loader: unagents-messenger-0.12.5.tgz, 5a9420e63b034457b2490856cd70b8dbb99218ff (8 files)
- Location: w-c13a5506e2/pack125/

## Fixed

- (a)(c) client inbox.ts: poll / checkMessages / carryOver run one at a time (`exclusive()`), so reading the first message no longer emits a second notice with the same #id.
- (b) notice text includes the sender host: client prefers the list-peers host, and the broker keeps `from_hostname` on the message (used when the 0.12.5 client talks to a newer broker; optional field).
- resolve.test.ts ports use freePort()/freeUdpPort() (test only).

## Not fixed / known

- Old clients still show "Registered as peer undefined" on a name conflict (not fixed; candidate for the next protocol change).
- vitest/vite ssr cache goes to /tmp.
- Whether the first notice is hidden in Claude Code (case c) cannot be checked from inside agent-messenger; the (c) test (strengthened in a715fc9/d1de648) fails on the old inbox. With only the src fix reverted (`git apply -R` of the inbox.ts diff), notice-dup.test.ts fails 4 of 5: (a) 1, (c) 1, (b) 2 (re-run on r0125).

## Checks (release/0.12.5, linux-x64)

- build, typecheck: 0 errors.
- test: protocol 18, client 208, broker 92, nuxt 63, cli 36. All pass.
- `node scripts/e2e-mcp.mjs --no-native`: 83 passed, 0 failed.

## Cross-version check and reviews (203 proA1706, bun 1.4.2)

- Broker 48b0a97 (release/0.14.3) with the 0.12.5 client (52acc6c, JS client): three pulls gave exactly one notice each; a notice after the sender had unregistered still carried the host; stopping the receiver and restarting it under the same name 2 s later delivered the unread messages left behind.
- Independent review: R1 (202) and R2 (203): 0 fixes required. R2 ran npm pack on another host; all 6 tarball sha1 matched the records.

## How to publish (approval still pending; do this only after approval)

- Current npm dist-tags, for both `@unagents/messenger` and `@unagents/messenger-client`: latest=0.13.1, release-0.12=0.12.4.
- Publish 0.12.5 with `npm publish <tarball> --tag release-0.12`. `latest` stays 0.13.1 (never publish this without `--tag`).
- Order: client (`@unagents/messenger-client`) first, then `@unagents/messenger-client-linux-x64`, then `@unagents/messenger-client-darwin-arm64`, then loader (`@unagents/messenger`).
- Verify after publishing (both names):
  - `npm view <name> dist-tags` (release-0.12=0.12.5, latest=0.13.1)
  - `npm view <name>@0.12.5 dist.shasum` (matches the sha1 above)

## How to roll back

- Re-point the dist-tag to the previous version: `npm dist-tag add <name>@0.12.4 release-0.12` (both names).
- `npm unpublish` follows the registry rules (e.g. the 72-hour limit). Do not use it in principle; notify with `npm deprecate <name>@0.12.5 "<reason>"` instead.
- To roll back the resident broker on 202 (if it was switched): set `AGENT_MESSENGER_BROKER_SPEC` in the systemd user unit to the previous version, then `systemctl --user daemon-reload` and `systemctl --user restart agent-messenger-broker.service`.

## Publish result

- Published on 2026-12-12 at 23:44Z from the user's Mac as user tamamushi; visible in the registry at 23:49Z. npm on the Mac is 8.11.0. No OTP was requested.
- All four (`@unagents/messenger-client`, `-client-linux-x64`, `-client-darwin-arm64`, `@unagents/messenger`) exited 0 with `--tag release-0.12`; the registry dist.shasum matches the recorded sha1 for each.
- `latest` stays 0.13.1 for all four; `release-0.12` is now 0.12.5. The `release-0.12` tags of client-linux-x64 and client-darwin-arm64 are newly created by this publish.
