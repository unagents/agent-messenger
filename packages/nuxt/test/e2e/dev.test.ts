import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fixtureDir, tmpDir, waitFor } from './helpers'

// nuxi dev with a named broker nobody answers (design 6.2 table, 形122 (3)): the Nitro worker logs the coded error and
// exits 1; nuxi dev itself keeps running and answers requests with 500.
const NUXI = fileURLToPath(new URL('../../../../node_modules/@nuxt/cli/bin/nuxi.mjs', import.meta.url))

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

describe('nuxi dev with an unreachable named broker', () => {
  let proc: ChildProcess | undefined
  let out = ''
  let base = ''
  let deadUrl = ''
  const dir = `${tmpDir}/dev-${process.pid}`

  beforeAll(async () => {
    mkdirSync(dir, { recursive: true })
    // a port that was free a moment ago: nothing listens there (never 79xx)
    let dead = await freePort()
    while (dead >= 7900 && dead < 8000) dead = await freePort()
    deadUrl = `http://127.0.0.1:${dead}`
    const port = await freePort()
    base = `http://127.0.0.1:${port}`
    const env: Record<string, string | undefined> = {}
    // without vitest's env (VITEST, NODE_ENV=test): nuxi dev then runs as a user starts it
    for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('AGENT_MESSENGER_') && !k.startsWith('VITEST') && k !== 'NODE_ENV' && k !== 'TEST') env[k] = v
    Object.assign(env, {
      AGENT_MESSENGER_DISCOVERY: 'off',
      AGENT_MESSENGER_CLIENT_STATE: `${dir}/no-client-state.json`,
      E2E_BROKER_URL: deadUrl,
      E2E_NUXT_PEER: 'nuxt-e2e-dev',
      NUXT_TELEMETRY_DISABLED: '1',
      CI: '1',
    })
    proc = spawn(process.execPath, [NUXI, 'dev', fixtureDir, '--port', String(port), '--host', '127.0.0.1'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    proc.stdout!.on('data', (d: Buffer) => {
      out += d.toString()
    })
    proc.stderr!.on('data', (d: Buffer) => {
      out += d.toString()
    })
    try {
      await waitFor(() => {
        if (proc!.exitCode !== null) throw new Error(`nuxi dev exited ${proc!.exitCode}`)
        return out.includes('connect failed') || undefined
      }, 90_000, 'connect failed in the nuxi dev log')
    }
    catch (e) {
      throw new Error(`${(e as Error).message}\n${out}`)
    }
  }, 150_000)

  afterAll(async () => {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const gone = new Promise(r => proc!.once('exit', r))
      proc.kill('SIGTERM')
      await Promise.race([gone, new Promise(r => setTimeout(r, 5_000))])
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('logs BROKER_UNREACHABLE with the named URL and connects nowhere else', () => {
    expect(out).toMatch(/connect failed: BROKER_UNREACHABLE: none of the named brokers \(options\.brokers\) is reachable: /)
    expect(out).not.toContain('BROKER_UNREACHABLE: BROKER_UNREACHABLE:')
    expect(out).toContain(deadUrl)
    expect(out).not.toContain('connected as')
  })

  it('nuxi dev keeps running and answers a request with 500', async () => {
    const r = await waitFor(async () => {
      try {
        return await fetch(`${base}/api/broker`)
      }
      catch {
        return undefined
      }
    }, 30_000, 'an HTTP answer from nuxi dev')
    expect(r.status).toBe(500)
    expect(proc!.exitCode).toBeNull()
    expect(proc!.signalCode).toBeNull()
  })
})

// AGENT_MESSENGER_HOST=127.0.0.1 (a port nobody answers) with autoStartBroker: true (design 形123 (5)(9)): the named
// local broker is not started; connect fails with BROKER_UNREACHABLE.
describe('nuxi dev with AGENT_MESSENGER_HOST=127.0.0.1 unreachable and autoStartBroker: true', () => {
  let proc: ChildProcess | undefined
  let out = ''
  let deadPort = 0
  const dir = `${tmpDir}/dev-host-${process.pid}`
  const marker = `${dir}/broker-started`

  beforeAll(async () => {
    mkdirSync(dir, { recursive: true })
    deadPort = await freePort()
    while (deadPort >= 7900 && deadPort < 8000) deadPort = await freePort()
    const port = await freePort()
    const env: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('AGENT_MESSENGER_') && !k.startsWith('VITEST') && !k.startsWith('E2E_') && k !== 'NODE_ENV' && k !== 'TEST') env[k] = v
    Object.assign(env, {
      AGENT_MESSENGER_DISCOVERY: 'off',
      AGENT_MESSENGER_CLIENT_STATE: `${dir}/no-client-state.json`,
      AGENT_MESSENGER_HOST: '127.0.0.1',
      AGENT_MESSENGER_PORT: String(deadPort),
      AGENT_MESSENGER_BROKER_CMD: `touch ${marker}`,
      NUXT_MESSENGER_AUTO_START_BROKER: 'true',
      E2E_NUXT_PEER: 'nuxt-e2e-dev-host',
      NUXT_TELEMETRY_DISABLED: '1',
      CI: '1',
    })
    proc = spawn(process.execPath, [NUXI, 'dev', fixtureDir, '--port', String(port), '--host', '127.0.0.1'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    proc.stdout!.on('data', (d: Buffer) => {
      out += d.toString()
    })
    proc.stderr!.on('data', (d: Buffer) => {
      out += d.toString()
    })
    try {
      await waitFor(() => {
        if (proc!.exitCode !== null) throw new Error(`nuxi dev exited ${proc!.exitCode}`)
        return out.includes('connect failed') || undefined
      }, 90_000, 'connect failed in the nuxi dev log')
    }
    catch (e) {
      throw new Error(`${(e as Error).message}\n${out}`)
    }
  }, 150_000)

  afterAll(async () => {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const gone = new Promise(r => proc!.once('exit', r))
      proc.kill('SIGTERM')
      await Promise.race([gone, new Promise(r => setTimeout(r, 5_000))])
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('logs BROKER_UNREACHABLE and starts no local broker', () => {
    expect(out).toMatch(/connect failed: BROKER_UNREACHABLE: /)
    expect(out).toContain(`127.0.0.1:${deadPort}`)
    expect(out).not.toContain('Starting local broker')
    expect(out).not.toContain('connected as')
    expect(existsSync(marker)).toBe(false)
  })
})
