import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentMessenger, CLOSED, NOT_CONNECTED } from '@unagents/messenger-core'
import { getStore, startMessenger } from '../src/runtime/server/lib/lifecycle'
import type { MessengerEntry } from '../src/runtime/server/lib/lifecycle'
import { useMessenger } from '../src/runtime/server/utils/useMessenger'

const calls: { fn: string, args: unknown[] }[] = []

const NAMES = ['send', 'ping', 'listPeers', 'setName', 'setSummary', 'checkMessages', 'setProtocol', 'unsetProtocol', 'getProtocol', 'getBroker', 'setBroker',
  'send_message', 'list_peers', 'send_ping', 'set_name', 'set_summary', 'check_messages', 'set_protocol', 'unset_protocol', 'get_protocol', 'get_broker', 'set_broker', 'watch_peer', 'unwatch_peer']

function fakeMessenger(): AgentMessenger {
  const o: Record<string, unknown> = { peer: { id: 'p1' } }
  for (const n of NAMES) {
    o[n] = async (...args: unknown[]) => {
      calls.push({ fn: n, args })
      return { fn: n }
    }
  }
  o.on = (...args: unknown[]) => {
    calls.push({ fn: 'on', args })
    return () => {}
  }
  o.state = () => ({ state: 'connected', error: null })
  return o as unknown as AgentMessenger
}

let saved: MessengerEntry | undefined
let release!: () => void
let fail!: (e: unknown) => void

function install(m: AgentMessenger = fakeMessenger()): MessengerEntry {
  const ready = new Promise<void>((res, rej) => {
    release = res
    fail = rej
  })
  ready.catch(() => {})
  const entry = { messenger: m, ready, stop: async () => {} }
  getStore().current = entry
  return entry
}

let savedClosed: boolean | undefined

beforeEach(() => {
  saved = getStore().current
  savedClosed = getStore().closed
  calls.length = 0
})

afterEach(() => {
  getStore().current = saved
  getStore().closed = savedClosed
})

describe('useMessenger: the AgentMessenger plus ready() (design 6.2)', () => {
  it('throws the core code NOT_CONNECTED when the plugin is not loaded (or prerender: the plugin does not start)', () => {
    getStore().current = undefined
    getStore().closed = undefined
    let err: unknown
    try {
      useMessenger()
    }
    catch (e) {
      err = e
    }
    expect((err as { code?: unknown }).code).toBe(NOT_CONNECTED)
    expect((err as Error).message).toMatch(/^NOT_CONNECTED: /)
  })

  it('throws the core code CLOSED after close (useMessenger().close() and the Nitro close hook share entry.stop)', async () => {
    const m = fakeMessenger() as unknown as Record<string, unknown>
    m.connect = async () => {}
    m.close = async () => {}
    const entry = startMessenger({ options: {}, create: () => m as unknown as AgentMessenger, log: () => {} })
    await entry.ready
    expect(useMessenger()).toBeDefined()
    await useMessenger().close()
    let err: unknown
    try {
      useMessenger()
    }
    catch (e) {
      err = e
    }
    expect((err as { code?: unknown }).code).toBe(CLOSED)
    expect((err as Error).message).toMatch(/^CLOSED: /)
    // the next start (HMR, a new worker) clears the mark
    const again = startMessenger({ options: {}, create: () => m as unknown as AgentMessenger, log: () => {} })
    await again.ready
    expect(useMessenger()).toBeDefined()
    await again.stop()
  })

  it('the tool-named methods wait for the connect, then call the messenger with the same arguments', async () => {
    install()
    const m = useMessenger()
    const p = m.send_message({ to: 'x', message: 'hi' })
    await new Promise((r) => setTimeout(r, 5))
    expect(calls).toEqual([])
    release()
    await expect(p).resolves.toEqual({ fn: 'send_message' })
    expect(calls).toEqual([{ fn: 'send_message', args: [{ to: 'x', message: 'hi' }] }])
  })

  it('a failed connect: ready() and the methods reject with the same coded error', async () => {
    install()
    const m = useMessenger()
    const err = Object.assign(new Error('down'), { code: 'BROKER_UNREACHABLE' })
    fail(err)
    await expect(m.ready()).rejects.toBe(err)
    await expect(m.list_peers()).rejects.toBe(err)
    expect(calls).toEqual([])
  })

  it('on / state / peer do not wait', () => {
    install()
    const m = useMessenger()
    const h = () => {}
    m.on('message', h)
    expect(calls).toEqual([{ fn: 'on', args: ['message', h] }])
    expect(m.state()).toEqual({ state: 'connected', error: null })
    expect(m.peer.id).toBe('p1')
  })

  it('close() goes through the entry stop (the same clean-up as the Nitro close hook)', async () => {
    const entry = install()
    let stops = 0
    ;(entry as { stop: () => Promise<void> }).stop = async () => {
      stops++
      getStore().current = undefined
    }
    await useMessenger().close()
    expect(stops).toBe(1)
    expect(calls.some((c) => c.fn === 'close')).toBe(false)
    expect(getStore().current).toBeUndefined()
  })

  it('returns the same object for the same messenger', () => {
    install()
    expect(useMessenger()).toBe(useMessenger())
  })

  it('on a real AgentMessenger: on() before connect is allowed (no broker I/O)', () => {
    const real = new AgentMessenger({ log: () => {} })
    install(real)
    const off = useMessenger().on('message', async () => {})
    expect(typeof off).toBe('function')
    off()
    expect(useMessenger().state().state).toBe('idle')
    expect(NOT_CONNECTED).toBe('NOT_CONNECTED')
  })
})

describe('useMessenger 0.14.x copies (camelCase)', () => {
  beforeEach(() => {
    install()
    release()
  })

  it('passes meta through send', async () => {
    const meta = { protocol: 'p', version: '1.0.0' }
    await useMessenger().send('x', 'hi', 'push', meta)
    expect(calls).toEqual([{ fn: 'send', args: ['x', 'hi', 'push', meta] }])
  })

  it('passes the protocol filter through listPeers', async () => {
    await useMessenger().listPeers('repo', { protocol: 'p', version: '1.0.0' })
    expect(calls).toEqual([{ fn: 'listPeers', args: ['repo', { protocol: 'p', version: '1.0.0' }] }])
  })

  it('delegates setProtocol / unsetProtocol / getProtocol', async () => {
    const m = useMessenger()
    await m.setProtocol('github:o/r', 'v1.0.0')
    await m.unsetProtocol('p')
    await m.unsetProtocol()
    await m.getProtocol('p', '1.0.0')
    expect(calls).toEqual([
      { fn: 'setProtocol', args: ['github:o/r', 'v1.0.0'] },
      { fn: 'unsetProtocol', args: ['p'] },
      { fn: 'unsetProtocol', args: [] },
      { fn: 'getProtocol', args: ['p', '1.0.0'] },
    ])
  })

  it('delegates getBroker / setBroker', async () => {
    const m = useMessenger()
    await m.getBroker()
    await m.setBroker('10.0.0.2', { persist: true })
    await m.setBroker()
    expect(calls).toEqual([
      { fn: 'getBroker', args: [] },
      { fn: 'setBroker', args: ['10.0.0.2', { persist: true }] },
      { fn: 'setBroker', args: [] },
    ])
  })

  it('delegates setName / setSummary / checkMessages / ping', async () => {
    const m = useMessenger()
    await m.setName('n')
    await m.setSummary('s')
    await m.checkMessages()
    await m.ping('x', 'sub')
    expect(calls.map((c) => c.fn)).toEqual(['setName', 'setSummary', 'checkMessages', 'ping'])
  })
})
