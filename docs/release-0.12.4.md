# release 0.12.4 (push body limit)

Based on v0.12.3. Only `@unagents/messenger-protocol` and `@unagents/messenger-broker` are versioned 0.12.4 (the broker depends on protocol 0.12.4); the other packages stay 0.12.3.

## What changes

Only `packages/protocol` and `packages/broker`. The client, tools and nuxt are unchanged.

- protocol: `PUSH_BODY_MAX_CHARS = 50`, `PUSH_BODY_TOO_LONG`, `countChars()`, `pushBodyError()`; `SendMessageResponse` failure may carry `code: "PUSH_BODY_TOO_LONG"`.
- broker: `POST /send-message` with `mode: "push"` and a text of **51 or more** characters (Unicode code points, `[...text].length`) is refused with HTTP 200 and `{ ok: false, code: "PUSH_BODY_TOO_LONG", error }`. Exactly 50 is delivered. Nothing is stored or delivered when refused.
- pull and ping have no limit.

Note: the earlier `feature/push-body-limit` branch used 500 (refusing 501+). This release uses 50 (refusing 51+).

## Effect on senders

- 0.10.0 library senders: `send(to, text, "push")` with a text over 50 characters fails (the call throws `Failed to send: PUSH_BODY_TOO_LONG: ...`). Pull sends are not affected.
- 0.12.3 stdio `send_message`: returns an error result (`isError: true`) with text `Failed to send: <error>`. The `code` field is not shown.

## Mesh

The mesh entry points (`/mesh/sync`, `/relay-messages`) are not changed and do not refuse long push messages.

## client 0.12.4 (unread notice text)

Based on the v0.12.4 commit (protocol, broker 0.12.4). Only `@unagents/messenger-client` is versioned 0.12.4 here (devDependency protocol 0.12.4); cli, native platform packages, broker and protocol are not republished by this entry.

### What changes

The stdio client's unread notice (`packages/client/src/hosts/stdio.ts`, used for both the session socket and the channel route) now changes text on every notice, because the receiving side may drop a notice whose text equals the previous one.

- before: `[agent-messenger] 未読 2 件（from name@host）。check_messages で受信してください`
- after: `[agent-messenger] 未読 2 件（最新 #41・from name@host・通知 3）。check_messages で受信してください`
- `最新 #N` = id of the latest message, `通知 N` = serial of the notice in this process (increases per notice).
- The head `[agent-messenger]`, the tail `check_messages で受信してください`, the `Protocol:` line and the `[agent-messenger warning]` line are unchanged. The ping and push notices are unchanged.

### Publish / use

- Publish only `@unagents/messenger-client@0.12.4` with npm dist-tag `release-0.12` (`latest` is not moved).
- Use: `AGENT_MESSENGER_CLIENT_SPEC=0.12.4` with the 0.12.3 loader. No native `@unagents/messenger-client-<platform>-<arch>@0.12.4` exists, so the loader falls back to the node client (`packages/cli/src/commands.ts` runMcp → optional install fails → `nodeClient`).

### cli (loader) 0.12.4

`@unagents/messenger` (packages/cli) is also versioned 0.12.4 so that `npx -y @unagents/messenger@0.12.4 mcp` exists. Only the version changes (package.json, devDependency protocol 0.12.4, `plugins/messenger` plugin.json / .mcp.json via `scripts/build-plugin.mjs`, `cli.test.ts` VERSION check). The loader's behaviour is the same as 0.12.3 (client / native / broker spec defaults and env handling are unchanged).

- Use (as bantou does): `npx -y @unagents/messenger@0.12.4 mcp` with env `AGENT_MESSENGER_CLIENT_SPEC=0.12.4`.
- No native `@unagents/messenger-client-<platform>-<arch>@0.12.4` is published, so the loader falls back to the JS client 0.12.4 (`packages/cli/src/commands.ts:29-47` runMcp: optional native install fails → `nodeClient`; `packages/cli/src/pkgs.ts:152-186`).
- Publish with npm dist-tag `release-0.12`; `latest` is not moved.
- The client tarball (`@unagents/messenger-client@0.12.4`) is byte-identical to the previous pack (shasum d2046e169116f9ed6a23a3dca67433c6669713b6).

## Publish record (client・loader 0.12.4)

### Approval

- 2026-12-12, user reply "A": publish 0.12.4 (only the unread notice text fix) to the 0.12 line that bantou uses. Not extended to other sessions.

### Published tarballs

- `@unagents/messenger-client@0.12.4`: shasum d2046e169116f9ed6a23a3dca67433c6669713b6, 14 files.
- `@unagents/messenger@0.12.4` (loader): shasum 29abe587fddab28ce457323269e91dfbd0f08fcc, 8 files.
- Built from commit e7f6505. npm dist-tag `release-0.12`.
- Git tag: `messenger--v0.12.4`.

### Independent check (another host, 0 fixes needed)

- New broker 0.14.2 with client 0.12.4: 4 notices to a fake session socket at intervals of 5, 13 and 16 seconds all arrived with different texts.
- Wake-up 2 seconds after kill: unconfirmed messages were delivered.
- Client 0.12.3 ran with loader 0.12.4.

### Known behaviour

- The notice serial (`通知 N`) is per process and returns to 1 after a restart. The latest id is also in the text, so identical texts are rare.
