# @unagents/messenger-core

agent-messenger core: one `AgentMessenger` = one peer on an agent-messenger broker. It registers a name, talks to
other peers (pull / push messages, pings, watches), declares protocols, and can put the messenger tools on your own MCP
server. Node built-in APIs only, zero runtime dependencies. Node >= 20 (bun works too).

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

## Several names in one process

Give each `AgentMessenger` its own `instanceId` (an integer 1 to 400): `new AgentMessenger({ brokers, instanceId: 2 })`.
Without it the registration uses `process.pid`, and a second messenger of the same process replaces the first one's
registration.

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
