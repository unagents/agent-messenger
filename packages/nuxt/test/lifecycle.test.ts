import { describe, expect, it } from 'vitest'
import { BROKER_UNREACHABLE, CodedError } from '@unagents/messenger-core'
import type { AgentMessenger } from '@unagents/messenger-core'
import { HOOK_EVENTS, connectsIn, failureModeOf, getStore, startMessenger } from '../src/runtime/server/lib/lifecycle'
import type { HookCaller } from '../src/runtime/server/lib/lifecycle'

interface Fake {
  messenger: AgentMessenger
  events: string[]
  handlers: Map<string, unknown[]>
  connects: () => number
}

function fake(name: string, opts: { fail?: Error, events?: string[], closeDelayMs?: number } = {}): Fake {
  const events = opts.events ?? []
  const handlers = new Map<string, unknown[]>()
  let connects = 0
  const messenger = {
    peer: { id: `${name}-id` },
    async connect() {
      connects++
      events.push(`${name}:connect`)
      if (opts.fail) throw opts.fail
    },
    async close() {
      if (opts.closeDelayMs) await new Promise((r) => setTimeout(r, opts.closeDelayMs))
      events.push(`${name}:close`)
    },
    async set_broker(a: { url: string }) {
      events.push(`${name}:pin ${a.url}`)
      return { url: a.url }
    },
    on(n: string, h: unknown) {
      const l = handlers.get(n) ?? []
      l.push(h)
      handlers.set(n, l)
      return () => {
        l.splice(l.indexOf(h), 1)
      }
    },
  } as unknown as AgentMessenger
  return { messenger, events, handlers, connects: () => connects }
}

const hooks: HookCaller = { callHookWith: () => undefined }

const base = () => ({
  options: {},
  log: () => {},
  global: {},
  env: {},
})

describe('startMessenger (design 6.2: one connect, no retry loop)', () => {
  it('does not retry a failed first connect: ready() rejects with the same coded error (lifecycle 0.13 :51 reversed)', async () => {
    const err = new CodedError('Broker at http://x is not reachable', BROKER_UNREACHABLE)
    const f = fake('a', { fail: err })
    const logs: string[] = []
    const e = startMessenger({ ...base(), create: () => f.messenger, log: (m) => logs.push(m), failure: 'reject' })
    await expect(e.ready).rejects.toBe(err)
    await new Promise((r) => setTimeout(r, 20))
    expect(f.connects()).toBe(1)
    expect(logs).toEqual([`connect failed: ${BROKER_UNREACHABLE}: Broker at http://x is not reachable`])
    await e.stop()
  })

  it('node-server style (exit): a failed connect logs the code and exits 1', async () => {
    const f = fake('a', { fail: new CodedError('down', BROKER_UNREACHABLE) })
    const exits: number[] = []
    const e = startMessenger({ ...base(), create: () => f.messenger, failure: 'exit', exit: (c) => exits.push(c) })
    await expect(e.ready).rejects.toThrow('down')
    expect(exits).toEqual([1])
  })

  it('node-listener style (reject): a failed connect does not exit', async () => {
    const f = fake('a', { fail: new Error('down') })
    const exits: number[] = []
    const e = startMessenger({ ...base(), create: () => f.messenger, failure: 'reject', exit: (c) => exits.push(c) })
    await expect(e.ready).rejects.toThrow('down')
    expect(exits).toEqual([])
  })

  it('failureModeOf: node-listener rejects, other presets exit', () => {
    expect(failureModeOf('node-listener')).toBe('reject')
    expect(failureModeOf('node-server')).toBe('exit')
    expect(failureModeOf('nitro-dev')).toBe('exit')
    expect(failureModeOf(undefined)).toBe('exit')
  })

  it('connectsIn: prerender does not connect, the other presets do', () => {
    expect(connectsIn('nitro-prerender')).toBe(false)
    expect(connectsIn('node-server')).toBe(true)
    expect(connectsIn('nitro-dev')).toBe(true)
    expect(connectsIn(undefined)).toBe(true)
  })

  it('a successful connect resolves ready and logs the peer id', async () => {
    const f = fake('a')
    const logs: string[] = []
    const e = startMessenger({ ...base(), create: () => f.messenger, log: (m) => logs.push(m) })
    await e.ready
    expect(logs).toEqual(['connected as a-id'])
    await e.stop()
  })

  it('stop() is idempotent, closes once and empties the store', async () => {
    const f = fake('a')
    const g = {}
    const e = startMessenger({ ...base(), global: g, create: () => f.messenger })
    await e.ready
    expect(getStore(g).current).toBe(e)
    await Promise.all([e.stop(), e.stop()])
    await e.stop()
    expect(f.events.filter((x) => x === 'a:close')).toHaveLength(1)
    expect(getStore(g).current).toBeUndefined()
  })

  it('a second start in the same global closes the old messenger before connecting the new one', async () => {
    const events: string[] = []
    const g = {}
    const a = fake('a', { events, closeDelayMs: 20 })
    const b = fake('b', { events })
    const e1 = startMessenger({ ...base(), global: g, create: () => a.messenger })
    await e1.ready
    const e2 = startMessenger({ ...base(), global: g, create: () => b.messenger })
    await e2.ready
    expect(events).toEqual(['a:connect', 'a:close', 'b:connect'])
    expect(getStore(g).current).toBe(e2)
    await e2.stop()
  })

  it('a failure after stop() neither logs nor exits', async () => {
    let fail!: (e: Error) => void
    const m = { ...fake('a').messenger, connect: () => new Promise<void>((_, rej) => (fail = rej)), close: async () => {} } as unknown as AgentMessenger
    const exits: number[] = []
    const logs: string[] = []
    const e = startMessenger({ ...base(), create: () => m, failure: 'exit', exit: (c) => exits.push(c), log: (l) => logs.push(l) })
    await new Promise((r) => setTimeout(r, 5))
    await e.stop()
    fail(new Error('closed'))
    await expect(e.ready).rejects.toThrow('closed')
    expect(exits).toEqual([])
    expect(logs).toEqual([])
  })

  it('with hooks: defines the relay on message・push・ping・peer_down, and stop() removes it', async () => {
    const f = fake('a')
    const e = startMessenger({ ...base(), create: () => f.messenger, hooks })
    expect(HOOK_EVENTS).toEqual(['message', 'push', 'ping', 'peer_down'])
    for (const n of HOOK_EVENTS) expect(f.handlers.get(n)).toHaveLength(1)
    expect(f.handlers.has('state')).toBe(false)
    await e.stop()
    for (const n of HOOK_EVENTS) expect(f.handlers.get(n)).toHaveLength(0)
  })

  it('without hooks: defines no event (default actions)', async () => {
    const f = fake('a')
    const e = startMessenger({ ...base(), create: () => f.messenger })
    expect(f.handlers.size).toBe(0)
    await e.stop()
  })
})

describe('named brokers (no silent fallback to 127.0.0.1)', () => {
  it('none reachable: BROKER_UNREACHABLE and connect is not called', async () => {
    const f = fake('a')
    const e = startMessenger({ ...base(), options: { brokers: ['10.0.0.1:7999', 'http://10.0.0.2:7998'] }, create: () => f.messenger, health: async () => false })
    await expect(e.ready).rejects.toMatchObject({ code: BROKER_UNREACHABLE })
    expect(f.connects()).toBe(0)
  })

  it('pins the first reachable one before connect', async () => {
    const f = fake('a')
    const seen: string[] = []
    const e = startMessenger({
      ...base(),
      options: { brokers: ['10.0.0.1:7999', '10.0.0.2:7998'] },
      create: () => f.messenger,
      health: async (u) => {
        seen.push(u)
        return u.includes('10.0.0.2')
      },
    })
    await e.ready
    expect(seen).toEqual(['http://10.0.0.1:7999', 'http://10.0.0.2:7998'])
    expect(f.events).toEqual(['a:pin http://10.0.0.2:7998', 'a:connect'])
    await e.stop()
  })

  it('AGENT_MESSENGER_HOST wins: no pin, core resolves', async () => {
    const f = fake('a')
    const e = startMessenger({ ...base(), env: { AGENT_MESSENGER_HOST: '10.0.0.9' }, options: { brokers: ['10.0.0.1'] }, create: () => f.messenger, health: async () => false })
    await e.ready
    expect(f.events).toEqual(['a:connect'])
    await e.stop()
  })
})
