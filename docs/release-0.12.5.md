# release 0.12.5 (client・loader: unread notice duplicate, sender host)

Based on release/0.12.4 (52acc6c). Published set: `@unagents/messenger-client@0.12.5` and `@unagents/messenger@0.12.5` (loader). protocol and broker stay 0.12.4 (not republished; see below). No git tag, publish or master merge yet.

## Native linux-x64 (`@unagents/messenger-client-linux-x64@0.12.5`)

- Toolchain: Perry 0.5.1665, LLVM/clang 23.1.1 (llvm-nm / llvm-objcopy on PATH for `[strip-dedup]`).
- Build: `PERRY_HOME=<toolchain>/perry node scripts/build-native.mjs` (PATH with the llvm tools first). `packages/client-linux-x64/bin/messenger-client` is git-ignored (not committed, same as 0.12.3); only `package.json` (version 0.12.5) is committed.
- The loader (`packages/cli`) has no optionalDependencies; it resolves `@unagents/messenger-client-<platform>-<arch>` by name with the client spec (`AGENT_MESSENGER_CLIENT_SPEC`), so nothing to change there.
- `node scripts/e2e-mcp.mjs` (native included, E2E_PORT 7955): 90 passed, 0 failed (loader picked the platform package; native session-socket notice OK).
- Cross-version check (broker release/0.14.3 on port 7951, discovery off, two native clients): three pulls 15 s apart gave exactly one notice each (#1, #2, #3) and none repeated after reading; the notice after the sender unregistered carried the host (`from xv-a@mini10`); stopping the receiver and restarting under the same name 2 s later delivered the 2 unread messages.
- Publish order: client -> client-linux-x64 -> loader (same `--tag release-0.12`). darwin-arm64: undecided.

## Publish approval

- Not yet.

## Versions

- `packages/client`, `packages/cli`: 0.12.5. `packages/client/src/version.ts` `VERSION`: 0.12.5. `plugins/messenger` plugin.json / .mcp.json via `scripts/build-plugin.mjs` (`@unagents/messenger@0.12.5`, `AGENT_MESSENGER_CLIENT_SPEC` 0.12.5). `cli.test.ts` VERSION check: 0.12.5. package-lock matched.
- protocol and broker: version unchanged (0.12.4), but their source changed since 0.12.4 (protocol `Message.from_hostname?`, broker `sendMessage`). They are NOT published in this round (the 0.12 line broker/protocol stay 0.12.4; the resident broker is on the 0.14 line). The client tarball does not depend on the protocol change at runtime (protocol is a devDependency, bundled; the field is optional).

## Tarballs (`npm pack`, sha1)

- client: unagents-messenger-client-0.12.5.tgz, 7622df45b04f1d674a5fd4b5ea4547bd3b6bdc6d (14 files)
- client-linux-x64: unagents-messenger-client-linux-x64-0.12.5.tgz, 0964754ea3441dfa7db1f71399bbf3d17dc41973 (2 files: bin/messenger-client, package.json)
- loader: unagents-messenger-0.12.5.tgz, 5a9420e63b034457b2490856cd70b8dbb99218ff (8 files)
- Location: w-c13a5506e2/pack125/

## Fixed

- (a)(c) client inbox.ts: poll / checkMessages / carryOver run one at a time (`exclusive()`), so reading the first message no longer emits a second notice with the same #id.
- (b) notice text includes the sender host: client prefers the list-peers host, and the broker keeps `from_hostname` on the message (used when the 0.12.5 client talks to a newer broker; optional field).
- resolve.test.ts ports use freePort()/freeUdpPort() (test only).

## Not fixed / known

- Old clients still show "Registered as peer undefined" on a name conflict (not fixed; candidate for the next protocol change).
- vitest/vite ssr cache goes to /tmp.
- native `darwin-arm64` `@unagents/messenger-client-darwin-arm64@0.12.5`: undecided (not built).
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
- Order: client (`@unagents/messenger-client`) first, then `@unagents/messenger-client-linux-x64`, then loader (`@unagents/messenger`).
- Verify after publishing (both names):
  - `npm view <name> dist-tags` (release-0.12=0.12.5, latest=0.13.1)
  - `npm view <name>@0.12.5 dist.shasum` (matches the sha1 above)

## How to roll back

- Re-point the dist-tag to the previous version: `npm dist-tag add <name>@0.12.4 release-0.12` (both names).
- `npm unpublish` follows the registry rules (e.g. the 72-hour limit). Do not use it in principle; notify with `npm deprecate <name>@0.12.5 "<reason>"` instead.
- To roll back the resident broker on 202 (if it was switched): set `AGENT_MESSENGER_BROKER_SPEC` in the systemd user unit to the previous version, then `systemctl --user daemon-reload` and `systemctl --user restart agent-messenger-broker.service`.
