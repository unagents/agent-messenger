import { mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { startBroker, type BrokerHandle } from '@unagents/messenger-broker'
import { AgentMessenger } from '@unagents/messenger-core'
import type { InboundMessage, ProtocolPeer } from '@unagents/messenger-core'

export const fixtureDir = fileURLToPath(new URL('../fixtures/basic', import.meta.url))
/** Scratch dir inside the package (gitignored): broker state, the client state path. */
export const tmpDir = fileURLToPath(new URL('../../.tmp/e2e', import.meta.url))

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

export interface TestBroker {
  url: string
  handle: BrokerHandle
  close(): Promise<void>
}

/**
 * A real broker of this repo (packages/broker) on a random free port of 127.0.0.1 (never 79xx),
 * discovery off, state under .tmp. Sets the env the fixture (and its server process) reads.
 */
export async function startTestBroker(tag: string): Promise<TestBroker> {
  const dir = `${tmpDir}/${tag}-${process.pid}`
  mkdirSync(dir, { recursive: true })
  for (const k of Object.keys(process.env)) if (k.startsWith('AGENT_MESSENGER_')) delete process.env[k]
  process.env.AGENT_MESSENGER_DISCOVERY = 'off'
  // a broker saved with set_broker(persist) on this host must not steer the test
  process.env.AGENT_MESSENGER_CLIENT_STATE = `${dir}/no-client-state.json`
  const handle = await startBroker({ port: 0, bind: '127.0.0.1', discovery: false, id: `e2e-${tag}`, stateFile: `${dir}/broker.json` })
  if (handle.port >= 7900 && handle.port < 8000) {
    await handle.close()
    throw new Error(`random port ${handle.port} is in 79xx; rerun`)
  }
  const url = `http://127.0.0.1:${handle.port}`
  process.env.E2E_BROKER_URL = url
  return {
    url,
    handle,
    async close() {
      await handle.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** Another peer on the same broker: core's AgentMessenger, received messages collected. */
export async function startCorePeer(url: string, name: string): Promise<{ peer: AgentMessenger, inbox: InboundMessage[] }> {
  const peer = new AgentMessenger({ name, brokers: [url], log: () => {} })
  const inbox: InboundMessage[] = []
  peer.on('message', (m) => {
    inbox.push(m)
  })
  await peer.connect()
  return { peer, inbox }
}

export async function waitFor<T>(fn: () => Promise<T | undefined> | T | undefined, timeoutMs = 15_000, what = 'condition'): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const v = await fn()
    if (v !== undefined && v !== false) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(200)
  }
}

export async function peerNames(peer: AgentMessenger): Promise<string[]> {
  const list: ProtocolPeer[] = await peer.list_peers({ scope: 'all' })
  return list.map(p => (p as { name?: string }).name ?? '')
}
