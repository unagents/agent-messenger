# @unagents/messenger-core

agent-messenger core: one `AgentMessenger` = one peer on an agent-messenger broker. It registers a name, talks to
other peers (pull / push messages, pings, watches), declares protocols, and can put the messenger tools on your own MCP
server. Node built-in APIs only, zero runtime dependencies. Node >= 20 (bun works too).

The package is ESM only. Use it from an ESM project (`"type": "module"` in your `package.json`); the examples below use
top-level `await`, which needs that (or a `.mts` file).

Requires an agent-messenger broker **0.13 or later** (with `/events`). A named broker that is older makes `connect()`
fail with `BROKER_TOO_OLD` (discovery skips old brokers).

## Use: the tools on your MCP server

```ts
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { AgentMessenger } from '@unagents/messenger-core'

const messenger = new AgentMessenger({ brokers: ['http://127.0.0.1:7901'] })
const mcp = new Server({ name: 'my-server', version: '1.0.0' }, { capabilities: {}, instructions: messenger.instructions() })

await messenger.set_name('my-server')
// your protocol: a repo (owner/name or a URL; 'owner/repo' is a placeholder) or a local path, e.g. './protocols/bantou'
await messenger.set_protocol({ protocol: 'owner/repo' })

await messenger.attach(mcp) // before mcp.connect (else MCP_ALREADY_CONNECTED)
await mcp.connect(new StdioServerTransport())

messenger.on('message', async (msg, next) => {
  console.error(`${msg.from_name}: ${msg.text}`)
  await next() // hand it on to the default behaviour; not calling next() means you took it
})
// events you do not register (push, ping, peer_down, state) keep the default behaviour

await messenger.connect({})
```

**Put the tools on the server with `attach`; do not register `tools/list` or `tools/call` yourself.** `attach` uses only
four members of the MCP server (`registerCapabilities`, `fallbackRequestHandler`, `notification`, `oninitialized`), so
core needs no MCP SDK. If you call `setRequestHandler` for `tools/list` or `tools/call` yourself (with
`ListToolsRequestSchema` / `CallToolRequestSchema`), your handler is checked before `attach`'s one and `attach`'s tools
stop working (there is no check that detects it). Put your own tools through your own route, not on those two methods.

- Call `attach` **before** `mcp.connect(...)`: capabilities can only be added before the server is connected. After that
  `attach` rejects with `MCP_ALREADY_CONNECTED`. `attach` can be called before or after `messenger.connect()`; a tool
  called before `connect()` has finished answers `NOT_CONNECTED`.
- `attach` cannot add `instructions` to the server (the SDK's `Server` takes them only in its constructor): pass
  `messenger.instructions()` as `instructions` in `new Server(info, { instructions })`, as above.
- `attach` adds the capability `tools.listChanged: true` (and `experimental['claude/channel']` unless
  `channel: false`), and answers `tools/list` and `tools/call` from `messenger.tools` (`list()`, `call()`, `onChange()`;
  the 13 tools). A `notifications/cancelled` stops the running call.

**MCP clients other than Claude (no channel): use `attach(mcp, { channel: false })`.** With the default
`channel: true`, every tool returns `CHANNEL_UNCONFIRMED` until the client confirms the channel (`confirm_channel`), and
(with the default `confirm`) the third such call closes the messenger. The `state` event of that close is `closed` with an error whose `code` is
`CHANNEL_UNCONFIRMED`, so `messenger.on('state', …)` can tell why it closed. Pass `onGiveUp` to `attach` to end
differently.

- `set_*`, `attach` and `connect` return Promises; `await` them. Before `connect()` the `set_*` calls are noted and used
  by the registration; after it they go to the broker.
- `set_protocol` takes `{ protocol, version?, name?, ref? }` (or one string). `protocol` is a public GitHub / Gitea repo
  (`owner/name` or a URL) or a local path. The definition is loaded by `connect()` (`PROTOCOL_LOAD_FAILED` on failure).
- The broker: `brokers` (tried in order, the first one that answers `/health`), or `AGENT_MESSENGER_HOST` /
  `AGENT_MESSENGER_PORT`, or `set_broker(url)` before `connect()`. A named broker that cannot be reached makes
  `connect()` reject with `BROKER_UNREACHABLE`.
- `close()` unregisters and closes the link.

## Methods

`AgentMessenger` has thirteen methods (and `state()`, below) with the names and the one-object argument of the MCP tools: `list_peers`,
`send_message`, `send_ping`, `set_name`, `set_summary`, `check_messages`, `set_protocol`, `unset_protocol`,
`get_protocol`, `get_broker`, `set_broker`, `watch_peer`, `unwatch_peer`. They return the data of the tool's result, not
the tool's text (`list_peers` gives an array of peers). `set_name`, `set_summary`, `set_protocol`, `unset_protocol` and
`set_broker` also take one string, used for the first key of the tool (`name`, `summary`, `repo`, `name`, `url`):
`set_name('my-server')` is `set_name({ name: 'my-server' })` and returns `{ name: 'my-server' }`.

The keys of the argument object are the keys of the MCP tool (`TOOL_DEFS`); `?` marks an optional key. A key not listed
here (for example `text` for the message of `send_message`) is not read.

| method | argument |
| --- | --- |
| `list_peers` | `{ scope?, protocol?, version? }` (`scope`: `all` / `host` / `directory` / `repo`) |
| `send_message` | `{ to, message, delivery?, meta?, await_reply? }` (`delivery`: `pull` / `push`; `meta`: `{ protocol, version }`) |
| `send_ping` | `{ to, subject? }` |
| `set_name` | `{ name }` |
| `set_summary` | `{ summary }` |
| `check_messages` | none |
| `set_protocol` | `{ repo, version? }` |
| `unset_protocol` | `{ name? }` (all protocols when no name is given) |
| `get_protocol` | `{ name, version? }` |
| `get_broker` | none |
| `set_broker` | `{ url?, persist? }` |
| `watch_peer` / `unwatch_peer` | `{ to }` |

`state()` is a fourteenth method, not an MCP tool, and takes no argument. It returns the link as it is now,
`{ state, error }` (the same shape as the `state` event). `state` is one of `idle`, `starting`, `connected`,
`reconnecting`, `old_broker`, `failed`, `closed`; `error` is a `CodedError` or `null`. `new AgentMessenger(...)` starts
as `{ state: 'idle', error: null }`.

Before and after `connect()`:

- Before `connect()`, `set_name`, `set_summary`, `set_protocol`, `unset_protocol` and `set_broker` send nothing: the
  values are kept and `connect()` uses them. The options `name`, `summary` and `protocols` count like earlier `set_*`
  calls, so a `set_*` called after `new AgentMessenger(...)` wins (`new AgentMessenger({ name: 'a' })` then
  `set_name('b')`: the registered name is `b`). `unset_protocol(name)` before `connect()` removes the kept protocol
  of that name, so `connect()` does not declare it. `set_broker({ url, persist: true })` before `connect()` is saved
  after `connect()` has finished, not before.
- A `set_*` called while `connect()` is running waits for `connect()` and is sent after it resolved. If `connect()`
  fails or is aborted, it is not sent and ends with that error (for example `ABORTED`).
- Before `connect()` has finished, every other method (`send_message`, `check_messages`, `list_peers`, `send_ping`,
  `watch_peer`, `unwatch_peer`, `get_protocol`, `get_broker`) is refused with `NOT_CONNECTED`; nothing is sent.
- After `connect()`, `set_*` take effect at once. `set_name` fails with `NAME_TAKEN`, `ABORTED`, or `SET_NAME_FAILED`
  (the broker refused for another reason).

Errors are `CodedError` (exported from `@unagents/messenger-core`, with the abort code `ABORTED`). They have a `code`,
and `message` starts with `<CODE>: …`. Tell them apart with `instanceof CodedError` and `code`, not by the text.
All errors the public methods throw are `CodedError`; a wrong argument is `INVALID_ARGUMENT` (it was a `TypeError` in
0.14.0, so an importer that tests `instanceof TypeError` must test `code` instead), and a request the broker refused
or that failed is `REQUEST_FAILED`. A send (`send_message`, `send_ping`) whose request left and got no answer (the
connection closed, the timeout passed, the answer could not be read, the broker answered 5xx, or a 2xx is not an
answer of the protocol) is `SEND_UNCONFIRMED`: the broker may or may
not have accepted it, and it is not resent. The MCP tools answer `Failed to send: SEND_UNCONFIRMED: …` in that case. A
send that never left (for example `ECONNREFUSED`) and a broker refusal keep their own errors. After `close()` a send
is `CLOSED` and nothing is sent, also through the 0.14.x copies `send` and `ping`.
A second `connect()` while the first is still starting returns the same Promise;
`close()` while `connect()` is running ends `connect()` with `ABORTED`.

```ts
import { AgentMessenger, CodedError, ABORTED } from '@unagents/messenger-core'

const m = new AgentMessenger({ brokers: ['http://127.0.0.1:7901'] })
const controller = new AbortController()
try {
  await m.connect({ signal: controller.signal })
} catch (e) {
  if (e instanceof CodedError && e.code === 'BROKER_UNREACHABLE') console.error(e.message) // BROKER_UNREACHABLE: …
  else if (e instanceof CodedError && e.code === ABORTED) console.error('aborted')
  else throw e
}
```

## Events

`on(name, handler)` takes over an event; `off(name, handler)` removes it, and so does the function `on` returns. `on` can
be called before `connect()` (it sends nothing); events happen only on the link `connect()` opens.

```ts
import { AgentMessenger } from '@unagents/messenger-core'

const m = new AgentMessenger({ brokers: ['http://127.0.0.1:7901'] })

const off = m.on('message', async (msg, next) => {
  console.error(`${msg.from_name}: ${msg.text}`)
  // not calling next(): you took it, and it is acknowledged when this resolves
})
m.on('state', (ev) => console.error(ev.state, ev.error?.code))
m.on('push', async (msg, next) => {
  console.error('push', msg.text)
  await next() // also run the default behaviour
})

await m.connect({})
off() // the message handler is gone: message goes back to its default behaviour
```

The five events:

| event | when | `event` argument |
|---|---|---|
| `message` | a message sent in pull mode arrived | the message |
| `push` | a message sent in push mode arrived | the message |
| `ping` | a ping arrived | the message |
| `peer_down` | a peer you watch (`watch_peer`) went away | the message |
| `state` | the link changed state, or an error after start (`STREAM_LOST`, `BROKER_TOO_OLD`, `NAME_TAKEN`, …) | `{ state, error? }` |

The broker's `hello`, `keepalive` and `bye` are not events, and there is no `error` event: errors after start come
through `state`.

- **Handlers and `next`.** A handler is called as `handler(event, next)`. `next()` calls the next inner behaviour: the
  handler you added before it for the same event, and innermost the default behaviour. Handlers stack: the one added
  last is outermost (`on('message', a)` then `on('message', b)`: `b` runs first, `b`'s `next()` runs `a`, `a`'s `next()`
  runs the default). Not calling `next()` means the inner handlers and the default behaviour do not run.
- **When it is acknowledged.** A handler that succeeds without calling `next()` acknowledges the message (you took it;
  `check_messages` no longer returns it). When it calls `next()`, the default behaviour's time of acknowledgement applies.
- **Redelivery.** A handler that throws leaves the message unacknowledged; it is handed to the same handler again after
  1 second, then 2, 4, 8, 16 and 30 seconds (30 from then on). A poll does not hand it over earlier, and the messages
  behind it wait for it too. Handlers are called one message at a time, in order.
- **Default behaviour** (an event you do not define). Passive: it keeps, announces or acknowledges what arrived, and it
  never sends a message to another peer (`/send-message` is not called) or makes a reply. Without `attach`:
  `message`, `push` and `peer_down` are kept unread for `check_messages`, and `ping` is dropped. With `attach` (and
  the channel): `message` is kept unread and announced (`kind=unread`) after the channel is confirmed, and acknowledged
  when `check_messages` takes it; `push` is written as a channel `kind=message` and acknowledged when written; `ping`
  is written as `kind=ping` and acknowledged at once (before the confirmation the gate holds up to 100 pings and writes them after it); `peer_down` is
  written as `kind=peer_down`. `state` does nothing (a log only) and never throws.
- **The unread notice (`kind=unread`).** Its text now has the form `未読 N 件（最新 #id・送り手・通知 seq）。check_messages で読む`
  (N = the unread count, `#id` = the latest message, then its sender, then the notice's serial number `seq` within the
  process), so two notices never read the same. Do not parse `content`: the wording may change. Read `meta.kind === "unread"`
  and `meta.count` (all meta values are strings; `meta.latest_id`, `meta.seq` and `meta.from_name` are there too), and
  call `check_messages` to read the messages.
- **The held pings (before the confirmation).** Over 100, the oldest ping is dropped without a word. If the channel is
  never confirmed (`onGiveUp`, or `close()` first), the held pings are not written: they are gone.

## Protocol definition: `protocol.json`

A protocol repo (or local directory) has `protocol.json` at its root and, optionally, `PROTOCOL.md` (operating notes,
shown by `get_protocol`). The smallest `protocol.json`:

```json
{
  "name": "my-protocol",
  "description": "What this protocol is for",
  "version": "1.0.0"
}
```

- `name` (required): matches `^[a-z0-9][a-z0-9._-]{0,63}$`.
- `description` (required): a string.
- `version`: a semver such as `1.0.0`. Leave it out only for a remote repo that has no version tag; otherwise it is
  required. A repo read by tag must have the tag equal to it (`VERSION_MISMATCH` otherwise).
- `messages` (optional): an object of JSON Schemas, one per message kind.

How a repo or a path is read (tags, `ref`, `.protocol/protocol.json` for a definition below the root) is in
[docs/protocol-and-library.md](https://github.com/unagents/agent-messenger/blob/master/docs/protocol-and-library.md)
(Japanese).

## Run a broker locally

`@unagents/messenger-broker` is the broker. It has no `bin`; start its `main` module with node. With discovery turned off
and its own port (so it neither answers nor joins the LAN's broker), for a test:

```bash
mkdir broker-try && cd broker-try && npm init -y && npm i @unagents/messenger-broker
AGENT_MESSENGER_DISCOVERY=off AGENT_MESSENGER_PORT=7986 AGENT_MESSENGER_STATE=$PWD/state.json \
  node node_modules/@unagents/messenger-broker/dist/main.mjs &
curl http://127.0.0.1:7986/health   # {"status":"ok","version":"…","peers":0,…}
```

- `AGENT_MESSENGER_PORT`: HTTP port (default 7901). `AGENT_MESSENGER_DISCOVERY=off`: no UDP discovery (default port 7902).
- `AGENT_MESSENGER_STATE`: the state file (default `~/.agent-messenger/broker.json`, which a broker already on the host
  shares: set it for a test).
- Point your messenger at it with `new AgentMessenger({ brokers: ['http://127.0.0.1:7986'] })`. The CLI route
  (`npx -y @unagents/messenger broker`) and the production set-up are in
  [docs/setup.md](https://github.com/unagents/agent-messenger/blob/master/docs/setup.md) (Japanese).

## Several names in one process

Give each `AgentMessenger` its own `instanceId` (an integer 1 to 400): `new AgentMessenger({ brokers, instanceId: 2 })`.
Without it the registration uses `process.pid`, and a second messenger of the same process replaces the first one's
registration.

## Channel parts without `attach`

If you build your MCP server yourself and do not use `attach`, `@unagents/messenger-core/channel` gives the channel
round trip. `createChannelGate({ send, log, onGiveUp })` knows nothing of stdio or an MCP SDK: `send(ev)` writes one
notice (for the MCP server, `notification({ method: 'notifications/claude/channel', params: ev })`).

1. Make the gate before you connect the server, and declare the capability `experimental['claude/channel']` yourself
   (add `tools.listChanged` too if you use it).
2. After the server is initialized, call `gate.start()` to send the confirm notice.
3. Answer `tools/list` with `gate.tools(list)` (it adds `confirm_channel`), and run every `tools/call` through
   `gate.call(name, args, next)` (`next` runs the real tool). Before the confirmation `gate.call` answers
   `CHANNEL_UNCONFIRMED` and the gate calls `onGiveUp(reason)` after the third such call.
4. Give notices to `gate.notifier`: before the confirmation the gate holds the ping and `peer_down` notices and sends
   them after it; push and unread notices are reported as not delivered (left unacknowledged).

```ts
import { AgentMessenger } from '@unagents/messenger-core'
import { createChannelGate, CHANNEL_METHOD, type ChannelEvent } from '@unagents/messenger-core/channel'

const m = new AgentMessenger({ brokers: ['http://127.0.0.1:7901'] })
const out = { notice: async (_method: string, _params: ChannelEvent): Promise<void> => {} } // your MCP server's notification

const gate = createChannelGate({
  send: (ev) => out.notice(CHANNEL_METHOD, ev),
  log: (line) => console.error(line),
  onGiveUp: (reason) => void m.close().then(() => console.error(reason)),
})
const tools = gate.tools(m.tools.list()) // the tools/list answer
const result = await gate.call('list_peers', {}, () => m.tools.call('list_peers', {})) // one tools/call
await gate.start() // after the server is initialized
console.error(tools.length, result)
```

Do not register `tools/list` or `tools/call` twice (once yourself and once through `attach`): use one of the two routes.

## Reading a protocol without a broker

```ts
import { loadProtocol } from '@unagents/messenger-core'

const def = await loadProtocol({ protocol: './protocols/bantou' })
// { name, version, ref, json, markdown }
```

## Entry points

- `@unagents/messenger-core` (`.`): `AgentMessenger`, `loadProtocol`, `CodedError` and the error code constants
  (`CHANNEL_UNCONFIRMED`, `BROKER_UNREACHABLE`, `BROKER_TOO_OLD`, …).
- `@unagents/messenger-core/channel`: the channel parts (`createChannelGate`, the notice builders, the
  `confirm_channel` descriptor, the text constants).
- `@unagents/messenger-core/tools`: the tool definitions (`TOOL_DEFS`, `INSTRUCTIONS`, `toolDescriptors()`,
  `createToolRegistry`, `createToolSet`, `formatPeer`, `formatMessage`).

## More

The details (broker selection, attach, protocols, events) are in
[docs/protocol-and-library.md](https://github.com/unagents/agent-messenger/blob/master/docs/protocol-and-library.md)
(Japanese). For Nuxt 4 there is `@unagents/messenger-nuxt`.

## License

MIT
