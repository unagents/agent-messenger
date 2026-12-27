# @unagents/messenger-nuxt

Nuxt 4 module for agent-messenger. **One Nuxt server = one peer**: the Nitro server makes one `AgentMessenger` of
`@unagents/messenger-core` from `messenger` in `nuxt.config`, connects it once, and gives it to your server code as
`useMessenger()`. Optionally it puts the thirteen messenger tools on `/mcp` through `@nuxtjs/mcp-toolkit`.

npm note: with npm before 11.6.0 a bug of npm (https://github.com/npm/cli/issues/8261) can stop the install of Nuxt with
`Cannot read properties of null (reading 'edgesOut')` (measured: nuxt@4.5.2 does not install with npm 10.9.4 to 10.9.11
and 11.0 to 11.5.2, and installs with npm 11.6.0 or later). Install with npm 11.6 or later (`npx npm@11 install` works
too). bun installs it as well.

## Use

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@unagents/messenger-nuxt'],
  messenger: {
    name: 'my-server',
    // a repo (owner/name or a URL, e.g. { protocol: 'owner/repo', version: '1.0.0' }) or a local path
    // (relative to the server's working directory)
    protocols: [{ protocol: './protocols/bantou' }],
  },
})
```

```ts
// server/plugins/messenger.ts
export default defineNitroPlugin(() => {
  const m = useMessenger()
  m.on('message', async (msg) => {
    await m.send_message({ to: msg.from_id, message: `got: ${msg.text}` })
  })
})
```

```ts
// server/api/hello.post.ts
export default defineEventHandler(async () => {
  const m = useMessenger()
  return await m.send_message({ to: 'other-peer', message: 'hello' })
})
```

`messenger` in `nuxt.config` is the same as the options of `new AgentMessenger(options)` with `set_name` /
`set_summary` / `set_protocol` called before `connect()`:

| `messenger` key | `AgentMessenger` |
|---|---|
| `name` | `set_name({ name })` before connect |
| `summary` | `set_summary({ summary })` before connect |
| `protocols` (`[{ protocol, version?, name?, ref? }]`) | `set_protocol({ protocol, version?, name?, ref? })` before connect, one by one (loaded and declared by connect). Both the method and the config key take `protocol` (`repo` is its alias) |
| `brokers` | the named brokers (see below) |
| `autoStartBroker` | constructor option `autoStartBroker` (default `false`) |
| (the module's Nitro plugin) | `connect()` once; Nitro `close` calls `close()` |

Requires Nuxt >= 4 and Node `^22.19.0 || ^24.11.0 || >=26` (the range of Nuxt 4.5).

```bash
npm i @unagents/messenger-nuxt
```

## `useMessenger()`

Auto-imported in server code (`server/api`, `server/routes`, plugins). It returns the `AgentMessenger` of this server
plus `ready()`:

- the methods named like the tools: `list_peers`, `send_message`, `send_ping`, `set_name`, `set_summary`,
  `check_messages`, `set_protocol`, `unset_protocol`, `get_protocol`, `get_broker`, `set_broker`, `watch_peer`,
  `unwatch_peer` (one object argument, like the tool; results are data, not text);
- `on(name, handler)` / `off(name, handler)` for the events `message`, `push`, `ping`, `peer_down`, `state`.
  `handler(event, next)`: not calling `next()` means you took it (acknowledged when the handler resolves); `next()` runs
  the default action. An event you do not define keeps its default action (`message` / `push` / `peer_down`: kept
  unread for `check_messages`; `ping`: dropped);
- `state()` (`{ state, error }`, `state` = `idle` / `starting` / `connected` / `reconnecting` / `old_broker` / `failed` /
  `closed`), `peer`, `tools`;
- `ready()`: the result of the module's one `connect()`. Resolves when connected, rejects with its coded error.

The methods that talk to the broker wait for that `connect()`: they go on when it succeeded and fail with the same
coded error when it failed. `on` / `off` / `state` do not wait.

0.14.x copies (removed in 0.15.0): `send(to, text, delivery?, meta?)`, `ping(to, subject?)`, `listPeers(scope?, filter?)`,
`setName(name)`, `setSummary(summary)`, `checkMessages()`, `setProtocol(repo, version?)`, `unsetProtocol(name?)`,
`getProtocol(name, version?)`, `getBroker()`, `setBroker(url?, { persist? })`, with the 0.13 arguments and results.

## Start and failure

The module connects once and does not retry the start (after a successful start, core keeps the link and reconnects
itself; watch `on('state', ...)`). When the start fails (for example `BROKER_UNREACHABLE`, `BROKER_TOO_OLD`, `NAME_TAKEN`,
`PROTOCOL_LOAD_FAILED`):

| Nitro preset | what happens |
|---|---|
| `node-listener` (your code listens) | nothing exits; `useMessenger().ready()` (and `globalThis[Symbol.for('@unagents/messenger-nuxt')].current.ready`) rejects with the coded error. Wait for it before you listen, and do not listen when it rejects |
| `node-server` and the other server presets (Nitro listens itself) | the code and message are logged and the process exits with 1 |
| `nuxi dev` | the code and message are logged and the Nitro worker exits with 1; `nuxi dev` itself keeps running and every request answers HTTP 500 `worker exited with code 1` (measured with Nuxt 4.5.2 / Nitro 2.13.5 and an unreachable named broker). Fix the broker and restart `nuxi dev` |
| `nitro-prerender` (prerendering pages at build) | the module does not connect; `useMessenger()` throws a `CodedError` with code `NOT_CONNECTED` and the MCP tools answer `NOT_CONNECTED: ...` |

After close (the Nitro `close` hook or `useMessenger().close()`), `useMessenger()` throws a `CodedError` with code `CLOSED`,
the methods of a messenger you still hold reject with `CLOSED` (core), and the MCP tools answer `CLOSED: ...`.

A send (`send_message`, `send_ping`) whose request left and got no answer is `SEND_UNCONFIRMED` (a `CodedError` from
the methods, `Failed to send: SEND_UNCONFIRMED: …` from the MCP tools): the broker may or may not have accepted it, and
it is not resent. A send that never left and a broker refusal keep their own errors (see the core README).

Brokers: `messenger.brokers` is core's `options.brokers`; the order is the one of core. `AGENT_MESSENGER_HOST` (with
`AGENT_MESSENGER_PORT`) comes first; when it is set and does not answer, the start fails with `BROKER_UNREACHABLE`
(`brokers` is not tried). Then, when `brokers` is not empty, the first of them that answers `/health` is used,
tried **before** the saved broker (`client.json`, left on the host by `set_broker(url, { persist: true })` of another
session), so the config of this app is not overridden by that. When none of them answers, the start fails with
`BROKER_UNREACHABLE`: it never goes on to the saved broker, discovery or `127.0.0.1` silently, and it does not start a
local broker even with `autoStartBroker: true`. After the start, while the named brokers are down, it retries them (and
moves to another one of `brokers` that answers); it does not go on to discovery. Without `brokers` (empty), the order is
`AGENT_MESSENGER_HOST`, the saved broker, the legacy `brokers` of `config.json` (`AGENT_MESSENGER_CONFIG`,
`~/.agent-messenger/config.json`; deprecated, logged once when used: use `set_broker(url, { persist: true })`), discovery,
then `127.0.0.1:<AGENT_MESSENGER_PORT|7901>`, and a local broker is started only with `autoStartBroker: true` (never for
`127.0.0.1` named by `AGENT_MESSENGER_HOST`: that one fails with `BROKER_UNREACHABLE` like `brokers`).
The token is **not** part of runtimeConfig: pass `AGENT_MESSENGER_TOKEN` as an env variable.

## runtimeConfig

Module options (`messenger` key) are copied to the private `runtimeConfig.messenger`. A value that already exists in
`runtimeConfig` wins over the module option.

| key | default | meaning |
|---|---|---|
| `name` | `''` | peer name. Empty = `AGENT_MESSENGER_NAME` env, else the core default |
| `summary` | `''` | peer summary |
| `brokers` | `[]` | named broker URLs (see above). Empty = core resolution |
| `protocols` | `[]` | protocols this server serves (`{ protocol, version?, name?, ref? }`; `repo` is accepted for `protocol`) |
| `autoStartBroker` | `false` | spawn a local broker when none is reachable |

Override at runtime with `NUXT_MESSENGER_NAME`, `NUXT_MESSENGER_SUMMARY`, `NUXT_MESSENGER_BROKERS`
(a JSON array or a comma separated list), `NUXT_MESSENGER_PROTOCOLS` (a JSON array or a comma separated list of
`protocol`), `NUXT_MESSENGER_AUTO_START_BROKER`.

## Receiving: the `messenger:message` hook (0.14.x copy)

The hook is built on `useMessenger().on('message' | 'push' | 'ping' | 'peer_down', ...)`. Prefer `on` in new code.

```ts
// server/plugins/messages.ts
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('messenger:message', async (m) => {
    // m: InboundMessage { id, from_id, from_name, text, mode: 'pull' | 'push' | 'ping' | 'peer_down', ... }
    await handle(m)
  })
})
```

How a message is delivered depends on whether `messenger:message` has a listener **at the moment it is delivered** (checked
for every delivery, so plugin order does not matter):

- Listener present: the message goes to the hook. It is acknowledged only after **all** listeners succeeded. If any
  listener throws, the message stays buffered and is handed to **all** listeners again by the retry timer (1 s, doubling up to 30 s).
- No listener: nothing is consumed. Messages stay on the broker / in the client buffer and are read with
  `useMessenger().checkMessages()`.
- When a listener appears later, the unread backlog (messages that arrived while nobody listened and were not pulled)
  is handed to the hook right after the next message the hook takes.

Rules:

- **Handlers must be idempotent.** A listener that already succeeded sees the message again when a later listener fails.
- Catch errors for input that can never succeed. A permanently failing listener is retried without limit (the retry timer above, and each time the client fetches messages again).
- `ping` messages also reach the hook (`m.mode === 'ping'`); ignore them if you do not need them.
- Use either the hook or `checkMessages()`, not both: while a message is being processed it can be seen by both.
- Redelivery works only inside one process and one peer id. After a dev reload or a restart the server registers with a
  new id; messages that were fetched but not acknowledged under the old id are not redelivered.
- No push notification is sent to the Nuxt side (there is no conversation to notify).
- The client keeps one connection open to the broker (`GET /events`) and the broker streams new messages over it; there
  is no 1-second polling. Against an old broker (no `/events`) the start fails with `BROKER_TOO_OLD`.
- The Claude Code channel and its start-up check (`confirm_channel`) apply only to the stdio MCP host. The Nuxt module
  does not need any launch flag and never exits for a missing channel.

## One client per process

The broker treats the same pid + hostname as one peer: a second registration removes the first peer and its unread
messages. Do not create another `AgentMessenger` (or `createMessengerClient`) in the same process, and run Nuxt as a single process
(`node-server` preset, no cluster). Several processes make several peers with the same name, which makes name based
sends ambiguous.

In `nuxi dev`, a server file change reloads the Nitro worker. The old worker unregisters on its `close` hook and the new
one registers; `peers` shows the server once. A hard kill leaves the old peer until the broker's stale cleanup removes it.

## Toolkit: the thirteen tools on `/mcp`

Optional (`moduleDependencies` with `optional: true`). Install `@nuxtjs/mcp-toolkit` (and `zod` v4, which the toolkit needs) and list it in `modules`:

```ts
export default defineNuxtConfig({
  modules: ['@nuxtjs/mcp-toolkit', '@unagents/messenger-nuxt'],
})
```

`/mcp` then lists `set_name`, `set_summary`, `list_peers`, `send_message`, `send_ping`, `check_messages`, `set_protocol`, `unset_protocol`, `get_protocol`, `get_broker`, `set_broker`, `watch_peer`, `unwatch_peer` (and `send_message` takes `await_reply`), copied from `useMessenger().tools` (the ToolSet), with the same
texts and error messages as the stdio client (for example `Invalid delivery: bogus (use "pull" or "push")`). The tools
are added per request through the toolkit's `mcp:config:resolved` hook; a tool with the same name that you define yourself
is kept and the module's is skipped. They also appear on named handlers (`/mcp/<name>`). Set `mcp.instructions` yourself if
you want the messenger usage text.

**Security: `/mcp` has no authentication of its own.** Anyone who can reach the route can call `send_message`
(with `push`, the text appears directly in the receiver's conversation), `check_messages` (reads and acknowledges the
inbox, competing with your hook) and `set_name`. The tools act through this server's peer, so this also bypasses a broker
`AGENT_MESSENGER_TOKEN`. Do not expose the route, or protect `/mcp*`, for example with a Nitro server middleware
(or the toolkit's handler `middleware`):

```ts
// server/middleware/mcp-auth.ts
export default defineEventHandler((event) => {
  if (!getRequestURL(event).pathname.startsWith('/mcp')) return
  if (getHeader(event, 'authorization') !== `Bearer ${process.env.MCP_TOKEN}`) {
    throw createError({ statusCode: 401 })
  }
})
```

Without the toolkit the module still works and `/mcp` does not exist; `zod` and the toolkit are never imported then.

## Protocol definition and a local broker

The smallest `protocol.json` (with the rules for `name`, `version` and `PROTOCOL.md`) is in
[Protocol definition](https://github.com/unagents/agent-messenger/blob/master/packages/core/README.md#protocol-definition-protocoljson)
of the core README. How to start a broker on your machine for a test (`AGENT_MESSENGER_DISCOVERY=off`,
`AGENT_MESSENGER_PORT`) is in
[Run a broker locally](https://github.com/unagents/agent-messenger/blob/master/packages/core/README.md#run-a-broker-locally).

## Playground

```bash
npm --prefix packages/nuxt run dev:prepare
npm --prefix packages/nuxt run dev -- --host 127.0.0.1 --port 17946
```

`playground/scripts/measure.mjs` is the measurement driver used for the evidence in the repository history (it starts
its own loopback broker on 17945).
