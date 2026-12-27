import { describe, expect, it } from 'vitest'
import { createHooks } from 'hookable'

// Assumptions about hookable 5.x that the module relies on (hook ack semantics; public callHookWith).

describe('hookable 5.x', () => {
  it('callHook runs listeners serially; a throwing listener rejects and skips the rest', async () => {
    const hooks = createHooks<{ m: (x: number) => void | Promise<void> }>()
    const calls: string[] = []
    hooks.hook('m', () => {
      calls.push('1')
    })
    hooks.hook('m', () => {
      calls.push('2')
      throw new Error('boom')
    })
    hooks.hook('m', () => {
      calls.push('3')
    })
    await expect(hooks.callHook('m', 1)).rejects.toThrow('boom')
    expect(calls).toEqual(['1', '2'])
  })

  it('callHook with no listener resolves immediately', async () => {
    const hooks = createHooks<{ m: () => void }>()
    await expect(hooks.callHook('m')).resolves.toBeUndefined()
  })

  it('callHookWith hands the caller a copy of the listeners (0 / 1 / 0 after removal)', () => {
    const hooks = createHooks<{ m: () => void }>()
    const count = () => hooks.callHookWith((list) => list.length, 'm')
    expect(count()).toBe(0)
    const off = hooks.hook('m', () => {})
    expect(count()).toBe(1)
    off()
    expect(count()).toBe(0)
  })
})
