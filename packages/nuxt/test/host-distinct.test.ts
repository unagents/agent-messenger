/**
 * Issue #36 (BR-F) closing condition 3, at the Nuxt MCP tools (`toMcpToolDefinitions`, wired as the module's plugin
 * wires it) and the SDK methods of the same `AgentMessenger`: a name conflict, a broker refusal, a send whose answer
 * was lost (accepted or not: unknown, not resent), a send that never left, a messenger not started and an explicit
 * close are different results; and a pushed message whose id repeats across a broker switch is still delivered.
 * Nothing here is host logic: the results come from core through the ToolSet.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files. The lost answer is made by a TCP relay in
 * front of a real broker: the request reaches the broker, the answer is dropped.
 */
import type { ChildProcess } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import type { AddressInfo, Server, Socket } from 'node:net'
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
const poster = (port: number) => (path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>)

type Failure = { code: unknown, message: string } | { resolved: unknown }
async function failure(p: Promise<unknown>): Promise<Failure> {
  try {
    return { resolved: await p }
  }
  catch (e) {
    return { code: (e as { code?: unknown }).code, message: e instanceof Error ? e.message : String(e) }
  }
}

/** A TCP relay to `target`. `dropSendAnswers(true)`: a /send-message request still reaches the target, its answer is dropped. */
async function relay(target: number) {
  let drop = false
  let sendRequests = 0
  let droppedAnswers = 0
  let srv: Server | null = null
  let port = 0
  const socks = new Set<Socket>()
  const handler = (c: Socket) => {
    const u = connect(target, '127.0.0.1')
    socks.add(c)
    socks.add(u)
    let swallow = false
    c.on('error', () => {})
    u.on('error', () => {})
    c.on('data', (d) => {
      if (d.toString('latin1').startsWith('POST /send-message')) {
        sendRequests++
        if (drop) swallow = true
      }
      u.write(d)
    })
    u.on('data', (d) => {
      if (swallow) {
        droppedAnswers++
        c.destroy()
        u.destroy()
        return
      }
      c.write(d)
    })
    c.on('close', () => {
      socks.delete(c)
      u.destroy()
    })
    u.on('close', () => {
      socks.delete(u)
      c.destroy()
    })
  }
  const up = async () => {
    srv = createServer(handler)
    await new Promise<void>((r) => srv!.listen(port, '127.0.0.1', r))
    port = (srv.address() as AddressInfo).port
  }
  const down = () =>
    new Promise<void>((r) => {
      if (!srv) return r()
      const s = srv
      srv = null
      for (const x of socks) x.destroy()
      s.close(() => r())
    })
  await up()
  cleanups.push(down)
  return { port: () => port, up, down, dropSendAnswers: (v: boolean) => void (drop = v), sendRequests: () => sendRequests, droppedAnswers: () => droppedAnswers }
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'am-host-distinct-nuxt-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const common = {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_BIND: '127.0.0.1',
    AGENT_MESSENGER_DISCOVERY_PORT: String(await freeUdpPort()),
    AGENT_MESSENGER_DISCOVERY_ADDR: '127.0.0.1',
  }
  const first = await startBrokerPort({ ...common, AGENT_MESSENGER_CONFIG: join(dir, 'broker-config.json'), AGENT_MESSENGER_PORT: '0', AGENT_MESSENGER_STATE: join(dir, 'original.json'), AGENT_MESSENGER_BROKER_ID: 'original' })
  cleanups.push(() => stop(first.proc))
  const config = join(dir, 'config.json')
  const messenger = async (name: string, brokerPort: number) => {
    writeFileSync(config, JSON.stringify({ brokers: [`http://127.0.0.1:${brokerPort}`] }))
    const m = new AgentMessenger({
      env: {
        ...common,
        AGENT_MESSENGER_CONFIG: config,
        AGENT_MESSENGER_PORT: String(await freeTcpPort()),
        AGENT_MESSENGER_STATE: join(dir, 'local.json'),
        AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: '300',
        AGENT_MESSENGER_GRACE_MS: '60000',
        AGENT_MESSENGER_NAME: name,
      },
      log: () => {},
    })
    cleanups.push(() => m.close().catch(() => {}))
    return m
  }
  return { dir, common, PORT: first.port, messenger }
}

type Handler = (a?: Record<string, unknown>) => Promise<Result>

describe('Nuxt MCP tools and SDK tell the failures apart (#36, closing condition 3)', () => {
  it('name conflict, broker refusal, lost answer, request never sent, not started and explicit close are different results', async () => {
    const NAME = 'host-distinct-nuxt'
    const { PORT, messenger } = await setup()
    const post = poster(PORT)
    const r = await relay(PORT)
    const m = await messenger(NAME, r.port())
    await m.connect()
    // the wiring of the module's plugin (plugins/mcp-tools.ts): the store's current messenger, else closed / not started
    let current: AgentMessenger | undefined = m
    let closed = false
    const defs = toMcpToolDefinitions(() => current?.tools, undefined, () => closed)
    const nuxt = (name: string, args?: Record<string, unknown>) => (defs.find((d) => d.name === name)!.handler as Handler)(args)
    const ghost = (await post('/register', { pid: 99999, hostname: 'ghost-host', cwd: '/', name: 'ghost' })).id as string
    const holder = (await post('/register', { pid: 99998, hostname: 'holder-host', cwd: '/', name: 'held-name' })).id as string
    const hb = setInterval(() => {
      void post('/heartbeat', { id: ghost }).catch(() => {})
      void post('/heartbeat', { id: holder }).catch(() => {})
    }, 500)
    cleanups.push(() => clearInterval(hb))
    const results: Record<string, string> = {}
    const sdk: Record<string, Failure> = {}

    // accepted
    expect((await nuxt('send_message', { to: 'ghost', message: 'accepted' })).isError).not.toBe(true)

    // name conflict: a live holder keeps the name
    const taken = await nuxt('set_name', { name: 'held-name' })
    results.nameConflict = textOf(taken)
    expect(taken.isError).toBe(true)
    expect(results.nameConflict).toContain('NAME_TAKEN')
    sdk.nameConflict = await failure(m.setName('held-name'))
    expect((sdk.nameConflict as { code: unknown }).code).toBe('NAME_TAKEN')

    // broker refusal: the broker answered
    const refused = await nuxt('send_message', { to: 'nobody-here', message: 'refused' })
    results.refusal = textOf(refused)
    expect(refused.isError).toBe(true)
    expect(results.refusal).toMatch(/^Failed to send: /)
    sdk.refusal = await failure(m.send('nobody-here', 'refused sdk'))

    // lost answer: the broker took the request, the answer never came back
    const sentBefore = r.sendRequests()
    r.dropSendAnswers(true)
    const lost = await nuxt('send_message', { to: 'ghost', message: 'lost answer' })
    sdk.unconfirmed = await failure(m.send('ghost', 'lost answer sdk'))
    r.dropSendAnswers(false)
    results.unconfirmed = textOf(lost)
    expect(lost.isError).toBe(true)
    expect(results.unconfirmed).toMatch(/^Failed to send: SEND_UNCONFIRMED: /)
    expect(results.unconfirmed).toContain('may or may not have been accepted; it was not resent')
    expect((sdk.unconfirmed as { code: unknown }).code).toBe('SEND_UNCONFIRMED')
    expect(r.droppedAnswers()).toBe(2)

    // request never sent: nothing listens
    await r.down()
    expect(await until(async () => /ECONNREFUSED/.test(textOf(await nuxt('list_peers'))), 8000)).toBe(true)
    const unsent = await nuxt('send_message', { to: 'ghost', message: 'never sent' })
    results.unsent = textOf(unsent)
    expect(unsent.isError).toBe(true)
    expect(results.unsent).toMatch(/^Error \(send_message\): .*ECONNREFUSED/)
    sdk.unsent = await failure(m.send('ghost', 'never sent sdk'))
    expect('resolved' in sdk.unsent).toBe(false)
    expect((sdk.unsent as { message: string }).message).toMatch(/ECONNREFUSED/)
    console.log('NUXT_RESULTS', JSON.stringify(results), 'SDK', JSON.stringify(sdk))

    // no result reads as another one
    const marks: Record<string, RegExp> = { nameConflict: /NAME_TAKEN/, refusal: /not found/i, unconfirmed: /SEND_UNCONFIRMED/, unsent: /ECONNREFUSED/ }
    for (const [k, t] of Object.entries(results)) {
      for (const [mk, re] of Object.entries(marks)) expect(re.test(t), `${k} vs ${mk}: ${t}`).toBe(k === mk)
      expect(t, k).not.toMatch(/INVALID_ARGUMENT|NOT_CONNECTED|CLOSED/)
    }
    for (const [k, f] of Object.entries(sdk)) {
      const s = JSON.stringify(f)
      expect(/SEND_UNCONFIRMED/.test(s), `sdk ${k}: ${s}`).toBe(k === 'unconfirmed')
      expect(/NAME_TAKEN/.test(s), `sdk ${k}: ${s}`).toBe(k === 'nameConflict')
      expect(/ECONNREFUSED/.test(s), `sdk ${k}: ${s}`).toBe(k === 'unsent')
    }
    expect(m.state().state).not.toBe('closed')
    expect(m.state().state).not.toBe('failed')

    // back: the same messenger works, under its own name; each lost-answer send was made once and nothing was resent
    await r.up()
    expect(await until(async () => (await nuxt('list_peers')).isError !== true, 30000)).toBe(true)
    expect((await nuxt('send_message', { to: 'ghost', message: 'after' })).isError).not.toBe(true)
    await sleep(1500)
    expect(r.sendRequests() - sentBefore).toBe(3)
    const peers = (await post('/list-peers', { scope: 'all', cwd: '/', hostname: 'ghost-host' })) as { name: string, id: string }[]
    expect(peers.filter((p) => p.name === 'held-name').map((p) => p.id)).toEqual([holder])
    expect(peers.some((p) => p.name === NAME)).toBe(true)

    // not started (no messenger in the store): its own answer
    const none = toMcpToolDefinitions(() => undefined, undefined, () => false)
    const notStarted = await (none.find((d) => d.name === 'send_message')!.handler as Handler)({ to: 'ghost', message: 'not started' })
    expect(notStarted.isError).toBe(true)
    expect(textOf(notStarted)).toBe('NOT_CONNECTED: not registered with the broker yet')

    // explicit close: unregistered, and the tools answer CLOSED (not a send failure, not an outage)
    const held = m.tools
    await m.close()
    current = undefined
    closed = true
    const afterClose = await nuxt('send_message', { to: 'ghost', message: 'after close' })
    expect(afterClose.isError).toBe(true)
    expect(textOf(afterClose)).toBe('CLOSED: messenger closed')
    const heldAfterClose = await held.call('send_message', { to: 'ghost', message: 'after close held' }) as Result
    const sdkAfterClose = await failure(m.send('ghost', 'after close sdk'))
    console.log('AFTER_CLOSE held', JSON.stringify(textOf(heldAfterClose)), 'sdk', JSON.stringify(sdkAfterClose))
    expect(heldAfterClose.isError).toBe(true)
    expect(textOf(heldAfterClose)).toContain('CLOSED')
    expect(textOf(heldAfterClose)).not.toMatch(/SEND_UNCONFIRMED|ECONNREFUSED|NAME_TAKEN/)
    expect((sdkAfterClose as { code: unknown }).code).toBe('CLOSED')
    expect(await until(async () => !((await post('/list-peers', { scope: 'all', cwd: '/', hostname: 'ghost-host' })) as { name: string }[]).some((p) => p.name === NAME), 5000)).toBe(true)

    const inbox = (await post('/poll-messages', { id: ghost })).messages as { text: string }[]
    expect(inbox.map((x) => x.text)).toEqual(['accepted', 'lost answer', 'lost answer sdk', 'after'])
  }, 180_000)

  it('a pushed message whose id repeats on the broker switched to is delivered too', async () => {
    const NAME = 'host-distinct-nuxt-switch'
    const { dir, common, PORT, messenger } = await setup()
    const second = await startBrokerPort({ ...common, AGENT_MESSENGER_DISCOVERY: 'off', AGENT_MESSENGER_CONFIG: join(dir, 'second-config.json'), AGENT_MESSENGER_PORT: '0', AGENT_MESSENGER_STATE: join(dir, 'second.json'), AGENT_MESSENGER_BROKER_ID: 'second' })
    cleanups.push(() => stop(second.proc))
    const postA = poster(PORT)
    const postB = poster(second.port)
    const m = await messenger(NAME, PORT)
    const seen: { event: string, json: string }[] = []
    for (const ev of ['message', 'push'] as const) {
      m.on(ev, (e: unknown, next: () => unknown) => {
        seen.push({ event: ev, json: JSON.stringify(e) })
        return next()
      })
    }
    await m.connect()
    const defs = toMcpToolDefinitions(() => m.tools)
    const nuxt = (name: string, args?: Record<string, unknown>) => (defs.find((d) => d.name === name)!.handler as Handler)(args)
    const count = (text: string) => seen.filter((s) => s.event === 'push' && s.json.includes(text)).length

    const ghostA = (await postA('/register', { pid: 99999, hostname: 'ghost-host', cwd: '/', name: 'ghost' })).id as string
    const a = await postA('/send-message', { to: NAME, from_id: ghostA, from_name: 'ghost', text: 'from original', mode: 'push' })
    expect(a.ok).toBe(true)
    expect(await until(() => count('from original') === 1, 10000)).toBe(true)

    const sw = await nuxt('set_broker', { url: `http://127.0.0.1:${second.port}` })
    expect(sw.isError).not.toBe(true)
    expect(await until(async () => ((await postB('/list-peers', { scope: 'all', cwd: '/', hostname: 'ghost-host' })) as { name: string }[]).some((p) => p.name === NAME), 15000)).toBe(true)
    const ghostB = (await postB('/register', { pid: 99999, hostname: 'ghost-host', cwd: '/', name: 'ghost' })).id as string
    const b = await postB('/send-message', { to: NAME, from_id: ghostB, from_name: 'ghost', text: 'from second', mode: 'push' })
    expect(b.ok).toBe(true)
    expect(await until(() => count('from second') === 1, 10000)).toBe(true)
    await sleep(800)
    console.log('SWITCH_SEEN', JSON.stringify(seen), 'ANSWERS', JSON.stringify([a, b]))
    expect(count('from original')).toBe(1)
    expect(count('from second')).toBe(1)
  }, 90_000)
})
