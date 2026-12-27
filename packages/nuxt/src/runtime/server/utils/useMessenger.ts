import type { AgentMessenger } from '@unagents/messenger-core'
import { absentError, getStore } from '../lib/lifecycle'

/**
 * The `AgentMessenger` of this Nitro process (one server = one peer, design 6.2), plus `ready()`.
 * The methods that talk to the broker wait for the one `connect()` of the plugin: they go on when it succeeded and fail
 * with its coded error when it failed. `on`・`off`・`state`・`peer`・`tools` are the messenger's own (no wait).
 * `close()` goes through the same clean-up as the Nitro `close` hook (relay handlers off, store cleared; design 形122 (4)).
 */
export type MessengerApi = AgentMessenger & {
  /** The result of the plugin's `connect()`: resolves when connected, rejects with its `MessengerError` (code). */
  ready(): Promise<void>
}

/** Methods that do not wait for the connect (local state, event handlers, lifecycle). */
const NO_WAIT = new Set<PropertyKey>(['on', 'off', 'state', 'close', 'connect', 'attach', 'instructions', 'onMessage', 'streamState', 'streamError', 'protocols', 'setDefaultAction', 'redeliverKept', 'startChannelConfirm'])

const proxies = new WeakMap<object, MessengerApi>()

/**
 * Throws the core coded error when there is no messenger: `CLOSED` after close, `NOT_CONNECTED` before the plugin started
 * one or while prerendering (design 6.2; the core methods use the same codes).
 */
export function useMessenger(): MessengerApi {
  const store = getStore()
  const entry = store.current
  if (!entry) throw absentError(store)
  const m = entry.messenger
  let api = proxies.get(m)
  if (!api) {
    const ready = (): Promise<void> => entry.ready
    api = new Proxy(m, {
      get(target, key) {
        if (key === 'ready') return ready
        if (key === 'close') return () => entry.stop()
        const v = Reflect.get(target, key, target) as unknown
        if (typeof v !== 'function') return v
        const fn = v as (...a: unknown[]) => unknown
        if (NO_WAIT.has(key)) return fn.bind(target)
        return async (...a: unknown[]) => {
          await entry.ready
          return fn.apply(target, a)
        }
      },
    }) as MessengerApi
    proxies.set(m, api)
  }
  return api
}
