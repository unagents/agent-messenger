/**
 * Issue #36 (BR-F): the SDK (`AgentMessenger` methods) and the Nuxt MCP tools (`toMcpToolDefinitions` over
 * `messenger.tools`) go through the same core path across a broker outage. While the broker is down both answer a
 * connection failure (not an empty list, not INVALID_ARGUMENT); after it is back the same messenger works again.
 * Recovery itself is core's (BR-D); nothing here is host logic.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files, a real broker child process.
 */
import type { ChildProcess } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentMessenger } from '@unagents/messenger-core'
import { baseEnv, listenFree, sleep, startBrokerPort } from '../../client/test/helpers.js'
import { toMcpToolDefinitions } from '../src/runtime/server/lib/mcp-defs.js'

interface Result { content: { type: string, text: string }[], isError?: boolean }

async function freeTcpPort(): Promise<number> {
  const s = createServer()
  const port = await listenFree(s)
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

async function freeUdpPort(): Promise<number> {
  const s = createSocket('udp4')
  await new Promise<void>((r) => s.bind(0, '127.0.0.1', () => r()))
  const port = s.address().port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function until(pred: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await pred()) return true
    await sleep(100)
  }
  return pred()
}

function stop(p: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (p.exitCode !== null) return resolve()
    p.once('exit', () => resolve())
    p.kill('SIGTERM')
  })
}

const textOf = (r: Result) => r.content.map((c) => c.text).join('\n')

async function failure(p: Promise<unknown>): Promise<{ code: unknown, message: string } | { resolved: unknown }> {
  try {
    return { resolved: await p }
  }
  catch (e) {
    return { code: (e as { code?: unknown }).code, message: e instanceof Error ? e.message : String(e) }
  }
}

describe('SDK and Nuxt MCP tools across a broker outage (#36)', () => {
  it('both use the same messenger: a connection failure while the broker is down, working again after it is back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'am-host-recovery-nuxt-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const config = join(dir, 'config.json')
    const common = {
      ...baseEnv(),
      HOME: dir,
      AGENT_MESSENGER_BIND: '127.0.0.1',
      AGENT_MESSENGER_DISCOVERY_PORT: String(await freeUdpPort()),
      AGENT_MESSENGER_DISCOVERY_ADDR: '127.0.0.1',
      AGENT_MESSENGER_CONFIG: config,
    }
    const env0 = { ...common, AGENT_MESSENGER_PORT: '0', AGENT_MESSENGER_STATE: join(dir, 'original.json'), AGENT_MESSENGER_BROKER_ID: 'original' }
    const first = await startBrokerPort(env0)
    cleanups.push(() => stop(first.proc))
    const PORT = first.port
    writeFileSync(config, JSON.stringify({ brokers: [`http://127.0.0.1:${PORT}`] }))
    const post = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${PORT}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>)

    const m = new AgentMessenger({
      env: {
        ...common,
        AGENT_MESSENGER_PORT: String(await freeTcpPort()),
        AGENT_MESSENGER_STATE: join(dir, 'local.json'),
        AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: '300',
        // long grace: the outage of this test never reaches the local fallback, the client waits on the same URL
        AGENT_MESSENGER_GRACE_MS: '60000',
        AGENT_MESSENGER_NAME: 'host-recovery-nuxt',
      },
      log: () => {},
    })
    cleanups.push(() => m.close())
    const states: string[] = []
    m.on('state', (e, next) => {
      states.push(e.state)
      next()
    })
    await m.connect()
    const tools = m.tools
    // the Nuxt MCP tools: the module's own mapping over this messenger's ToolSet
    const defs = toMcpToolDefinitions(() => m.tools)
    const nuxt = (name: string, args?: Record<string, unknown>) =>
      (defs.find((d) => d.name === name)!.handler as (a?: Record<string, unknown>) => Promise<Result>)(args)
    const ghost = (await post('/register', { pid: 99999, hostname: 'ghost-host', cwd: '/', name: 'ghost' })).id as string

    // before the outage: tool and method answer from the same broker
    const preList = await nuxt('list_peers')
    expect(preList.isError).not.toBe(true)
    expect(textOf(preList)).toContain('Name: ghost')
    expect((await m.listPeers('all')).some((p) => p.name === 'ghost')).toBe(true)
    expect((await nuxt('send_message', { to: 'ghost', message: 'before outage' })).isError).not.toBe(true)

    // broker down
    await stop(first.proc)
    expect(await until(async () => (await nuxt('list_peers')).isError === true, 8000)).toBe(true)
    for (const [name, args] of [['list_peers', undefined], ['send_message', { to: 'ghost', message: 'during outage' }], ['check_messages', undefined]] as const) {
      const r = await nuxt(name, args as Record<string, unknown> | undefined)
      const t = textOf(r)
      expect(r.isError, name).toBe(true)
      expect(t, name).toMatch(new RegExp(`^Error \\(${name}\\): .*ECONNREFUSED`))
      expect(t, name).not.toMatch(/INVALID_ARGUMENT|Found \d+ peer|No peers|No new messages|Message sent/)
    }
    const sdk = {
      list: await failure(m.listPeers('all')),
      send: await failure(m.send('ghost', 'during outage sdk')),
      check: await failure(m.checkMessages()),
    }
    console.log('SDK_DURING_OUTAGE', JSON.stringify(sdk), 'STATE', m.state().state)
    for (const [k, f] of Object.entries(sdk)) {
      expect('resolved' in f, k).toBe(false)
      const e = f as { code: unknown, message: string }
      expect(e.code, k).not.toBe('INVALID_ARGUMENT')
      expect(e.message, k).toMatch(/ECONNREFUSED/)
    }
    expect(m.state().state).not.toBe('closed')
    expect(m.state().state).not.toBe('failed')

    // broker back on the same port and state: the same messenger and the same tool definitions
    const again = await startBrokerPort({ ...env0, AGENT_MESSENGER_PORT: String(PORT) })
    cleanups.push(() => stop(again.proc))
    expect(await until(async () => (await nuxt('list_peers')).isError !== true, 30000)).toBe(true)
    expect(await until(() => m.state().state === 'connected', 30000)).toBe(true)
    expect(m.tools).toBe(tools)
    const peers = (await post('/list-peers', { scope: 'all', cwd: '/', hostname: 'ghost-host' })) as { name: string, id: string }[]
    const me = peers.find((p) => p.name === 'host-recovery-nuxt')
    expect(me).toBeDefined()
    expect(me!.id).toBe(m.peer.id)

    const upList = await nuxt('list_peers')
    expect(textOf(upList)).toContain('Name: ghost')
    expect((await m.listPeers('all')).some((p) => p.name === 'ghost')).toBe(true)
    const upSend = await nuxt('send_message', { to: 'ghost', message: 'after outage' })
    expect(upSend.isError).not.toBe(true)
    expect(textOf(upSend)).toContain('Message sent to ghost')
    await m.send('ghost', 'after outage sdk')
    expect((await post('/send-message', { to: me!.id, from_id: ghost, from_name: 'ghost', text: 'after recovery', mode: 'pull' })).ok).toBe(true)
    let got = ''
    expect(await until(async () => {
      const r = await nuxt('check_messages')
      got += textOf(r)
      return r.isError !== true && got.includes('after recovery')
    }, 10000)).toBe(true)

    // the sends refused during the outage were not sent later on their own
    await sleep(1500)
    const inbox = (await post('/poll-messages', { id: ghost })).messages as { text: string }[]
    expect(inbox.map((x) => x.text)).toEqual(['before outage', 'after outage', 'after outage sdk'])
    console.log('STATES', states.join(','))
  }, 120_000)
})
