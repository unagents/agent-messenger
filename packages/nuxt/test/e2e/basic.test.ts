import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { $fetch, setup, startServer, stopServer } from '@nuxt/test-utils/e2e'
import type { AgentMessenger } from '@unagents/messenger-core'
import type { InboundMessage } from '@unagents/messenger-core'
import { fileURLToPath } from 'node:url'
import { fixtureDir, peerNames, startCorePeer, startTestBroker, waitFor, type TestBroker } from './helpers'

const NUXT_PEER = 'nuxt-e2e'
// test/fixtures/basic/protocol: the local protocol definition named in nuxt.config messenger.protocols
const PROTOCOL = 'nuxt-e2e-proto'
const PROTOCOL_DIR = fileURLToPath(new URL('../fixtures/basic/protocol', import.meta.url))
let broker: TestBroker
let other: { peer: AgentMessenger, inbox: InboundMessage[] }

// Registered before setup(): the broker (and E2E_BROKER_URL) exist when setup() builds the fixture.
beforeAll(async () => {
  broker = await startTestBroker('basic')
  process.env.E2E_NUXT_PEER = NUXT_PEER
  process.env.E2E_PROTOCOL_DIR = PROTOCOL_DIR
}, 30_000)
afterAll(async () => {
  await other?.peer.close()
  await broker?.close()
})

describe('messenger-nuxt e2e (current API, real broker)', async () => {
  await setup({ rootDir: fixtureDir, setupTimeout: 240_000 })

  beforeAll(async () => {
    other = await startCorePeer(broker.url, 'core-peer')
    await waitFor(async () => (await peerNames(other.peer)).includes(NUXT_PEER) || undefined, 20_000, 'nuxt peer registered')
  }, 30_000)

  it('connects to the broker named in nuxt.config (not 79xx)', async () => {
    const info = await $fetch<{ url: string, id: string, discovered: unknown[] }>('/api/broker')
    expect(info.url).toBe(broker.url)
    expect(info.id).toBe('e2e-basic')
    // discovery off reached the server process
    expect(info.discovered).toEqual([])
  })

  it('server route sends, the core peer receives', async () => {
    const text = `from-nuxt-${Date.now()}`
    const r = await $fetch<{ ok?: boolean }>('/api/send', { method: 'POST', body: { to: 'core-peer', text } })
    expect(r).toBeTruthy()
    const got = await waitFor(() => other.inbox.find(m => m.text === text), 15_000, 'core peer receives')
    expect(got.from_name).toBe(NUXT_PEER)
  })

  it('core peer sends, the Nitro hook messenger:message receives', async () => {
    const text = `to-nuxt-hook-${Date.now()}`
    await other.peer.send_message({ to: NUXT_PEER, message: text })
    const got = await waitFor(async () => (await $fetch<{ from: string, text: string }[]>('/api/received')).find(m => m.text === text), 15_000, 'hook receives')
    expect(got.from).toBe('core-peer')
  })

  // The AgentMessenger API (feature/nuxt-core): useMessenger() is core's AgentMessenger, messenger.protocols in nuxt.config.
  it("useMessenger() is an AgentMessenger: m.on('message', …) in a Nitro plugin receives from the core peer", async () => {
    const text = `to-nuxt-on-${Date.now()}`
    await other.peer.send_message({ to: NUXT_PEER, message: text })
    const got = await waitFor(async () => (await $fetch<{ from: string, text: string }[]>('/api/on-received')).find(m => m.text === text), 15_000, "on('message') receives")
    expect(got.from).toBe('core-peer')
  })

  it('await useMessenger().send_message({ to, message }) from a server route reaches the core peer', async () => {
    const text = `from-nuxt-send-message-${Date.now()}`
    const r = await $fetch<unknown>('/api/send-message', { method: 'POST', body: { to: 'core-peer', message: text } })
    expect(r).toBeTruthy()
    const got = await waitFor(() => other.inbox.find(m => m.text === text), 15_000, 'core peer receives')
    expect(got.from_name).toBe(NUXT_PEER)
  })

  it('nuxt.config messenger.protocols: the Nuxt peer is listed with the protocol (list_peers({ protocol }))', async () => {
    const peers = await other.peer.list_peers({ scope: 'all', protocol: PROTOCOL })
    expect(peers.map(p => (p as { name?: string }).name)).toContain(NUXT_PEER)
    const none = await other.peer.list_peers({ scope: 'all', protocol: 'no-such-protocol' })
    expect(none.map(p => (p as { name?: string }).name)).not.toContain(NUXT_PEER)
  })

  it('core peer sends, useMessenger().checkMessages() returns it (no hook listener)', async () => {
    const idOf = async () => (await other.peer.list_peers({ scope: 'all' })).find(p => p.name === NUXT_PEER)?.id
    const before = await idOf()
    await startServer({ env: { E2E_NO_LISTENER: '1' } })
    // a new peer id (not the old entry of the stopped process)
    await waitFor(async () => { const id = await idOf(); return id && id !== before ? id : undefined }, 20_000, 'nuxt peer re-registered')
    const text = `to-nuxt-pull-${Date.now()}`
    await other.peer.send_message({ to: NUXT_PEER, message: text })
    const got = await waitFor(async () => (await $fetch<{ text: string, from_name: string }[]>('/api/check')).find(m => m.text === text), 15_000, 'checkMessages returns')
    expect(got.from_name).toBe('core-peer')
  })

  it('stopping the Nuxt process removes its registration from the broker', async () => {
    expect(await peerNames(other.peer)).toContain(NUXT_PEER)
    await stopServer()
    await waitFor(async () => !(await peerNames(other.peer)).includes(NUXT_PEER) || undefined, 10_000, 'nuxt peer unregistered')
  })
})
