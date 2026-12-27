import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setup, useTestContext } from '@nuxt/test-utils/e2e'
import type { AgentMessenger, InboundMessage } from '@unagents/messenger-core'
import { fixtureDir, peerNames, sleep, startCorePeer, startTestBroker, waitFor, type TestBroker } from './helpers'

// bun lives in a dedicated dir of the work tree (E2E_BUN overrides): `npm i bun` in <repo>/.bun-tool
const BUN = process.env.E2E_BUN || fileURLToPath(new URL('../../../../.bun-tool/node_modules/.bin/bun', import.meta.url))
const hasBun = existsSync(BUN)
const NUXT_PEER = 'nuxt-e2e-bun'

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })
}

// skipped with the reason when bun is not installed
describe.skipIf(!hasBun)(`node-server output run by bun (${hasBun ? BUN : 'bun not found: install it in .bun-tool or set E2E_BUN'})`, async () => {
  let broker: TestBroker
  let other: { peer: AgentMessenger, inbox: InboundMessage[] }
  let proc: ChildProcess | undefined
  let base = ''

  beforeAll(async () => {
    broker = await startTestBroker('bun')
    process.env.E2E_NUXT_PEER = NUXT_PEER
  }, 30_000)

  // build only; the server is started by bun below
  await setup({ rootDir: fixtureDir, server: false, build: true, nuxtConfig: { nitro: { preset: 'node-server' } }, setupTimeout: 240_000 })

  beforeAll(async () => {
    const out = useTestContext().nuxt!.options.nitro.output!.dir!
    const port = await freePort()
    base = `http://127.0.0.1:${port}`
    proc = spawn(BUN, [`${out}/server/index.mjs`], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    proc.stdout!.on('data', () => {})
    proc.stderr!.on('data', () => {})
    other = await startCorePeer(broker.url, 'core-peer-bun')
    await waitFor(async () => (await peerNames(other.peer)).includes(NUXT_PEER) || undefined, 30_000, 'bun nuxt peer registered')
  }, 60_000)

  afterAll(async () => {
    if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
    await other?.peer.close()
    await broker?.close()
  })

  it('runs under bun', async () => {
    const r = await fetch(`${base}/api/broker`)
    expect(((await r.json()) as { url: string }).url).toBe(broker.url)
  })

  it('server route sends, the core peer receives', async () => {
    const text = `from-bun-${Date.now()}`
    const r = await fetch(`${base}/api/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: 'core-peer-bun', text }) })
    expect(r.ok).toBe(true)
    const got = await waitFor(() => other.inbox.find(m => m.text === text), 15_000, 'core peer receives')
    expect(got.from_name).toBe(NUXT_PEER)
  })

  it('stopping the bun process removes its registration from the broker', async () => {
    expect(await peerNames(other.peer)).toContain(NUXT_PEER)
    const exited = new Promise(r => proc!.once('exit', r))
    proc!.kill('SIGTERM')
    await Promise.race([exited, sleep(10_000)])
    await waitFor(async () => !(await peerNames(other.peer)).includes(NUXT_PEER) || undefined, 10_000, 'bun nuxt peer unregistered')
  })
})
