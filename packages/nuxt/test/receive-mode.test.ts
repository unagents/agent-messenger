import { describe, expect, it } from 'vitest'
import { createHooks } from 'hookable'
import type { InboundMessage } from '@unagents/messenger-core'
import { hookRelay } from '../src/runtime/server/lib/lifecycle'
import type { HookCaller } from '../src/runtime/server/lib/lifecycle'

// The `messenger:message` hook as an `on` handler (design 5.16 / 6.2), on a real hookable 5 instance via its public
// `callHookWith` only. With a listener the hook takes the message (next() not called = acked by core); without one the
// default action runs (next(): kept for check_messages).

type Hooks = { 'messenger:message': (m: InboundMessage) => void | Promise<void> }

const msg = (id: number) => ({ id, from_id: 'x', text: `m${id}` }) as unknown as InboundMessage

function setup() {
  const hooks = createHooks<Hooks>()
  let backlogs = 0
  const relay = hookRelay(hooks as unknown as HookCaller, () => {
    backlogs++
  })
  let nexts = 0
  const next = async () => {
    nexts++
  }
  return { hooks, relay, next, nexts: () => nexts, backlogs: () => backlogs }
}

describe('messenger:message relay (hook vs default action per delivery)', () => {
  it('no listener: calls next() (default action keeps the message)', async () => {
    const s = setup()
    await s.relay(msg(1), s.next)
    expect(s.nexts()).toBe(1)
  })

  it('a listener gets the message and next() is not called', async () => {
    const s = setup()
    const got: unknown[] = []
    s.hooks.hook('messenger:message', (m) => {
      got.push(m)
    })
    await s.relay(msg(1), s.next)
    expect(got).toEqual([msg(1)])
    expect(s.nexts()).toBe(0)
  })

  it('a listener added later is used from the next delivery', async () => {
    const s = setup()
    await s.relay(msg(1), s.next)
    const got: unknown[] = []
    s.hooks.hook('messenger:message', (m) => {
      got.push(m)
    })
    await s.relay(msg(2), s.next)
    expect(got).toEqual([msg(2)])
    expect(s.nexts()).toBe(1)
    // the kept backlog (msg 1) is handed again after the hook took msg 2 (redeliverKept), once
    expect(s.backlogs()).toBe(1)
    await s.relay(msg(3), s.next)
    expect(s.backlogs()).toBe(1)
  })

  it('removing the last listener returns to the default action', async () => {
    const s = setup()
    const off = s.hooks.hook('messenger:message', () => {})
    off()
    await s.relay(msg(1), s.next)
    expect(s.nexts()).toBe(1)
  })

  it('listeners run serially; a throwing listener rejects (core keeps the message for redelivery)', async () => {
    const s = setup()
    const calls: string[] = []
    s.hooks.hook('messenger:message', async () => {
      await new Promise((r) => setTimeout(r, 5))
      calls.push('1')
    })
    s.hooks.hook('messenger:message', () => {
      calls.push('2')
      throw new Error('boom')
    })
    s.hooks.hook('messenger:message', () => {
      calls.push('3')
    })
    await expect(s.relay(msg(1), s.next)).rejects.toThrow('boom')
    expect(calls).toEqual(['1', '2'])
    expect(s.nexts()).toBe(0)
  })

  it('removeAllHooks is seen at the next delivery (no private table read)', async () => {
    const s = setup()
    s.hooks.hook('messenger:message', () => {})
    s.hooks.removeAllHooks()
    await s.relay(msg(1), s.next)
    expect(s.nexts()).toBe(1)
  })

  it('beforeEach / afterEach observers of hookable still see the call', async () => {
    const s = setup()
    const seen: string[] = []
    s.hooks.beforeEach((e) => {
      seen.push(`before ${e.name}`)
    })
    s.hooks.afterEach((e) => {
      seen.push(`after ${e.name}`)
    })
    s.hooks.hook('messenger:message', () => {})
    await s.relay(msg(1), s.next)
    expect(seen).toEqual(['before messenger:message', 'after messenger:message'])
  })
})
