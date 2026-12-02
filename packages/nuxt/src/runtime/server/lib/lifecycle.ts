import { AgentMessenger, BROKER_UNREACHABLE, CLOSED, CodedError, NOT_CONNECTED, createBrokerClient, loadConfig, normalizeBrokerUrl } from '@unagents/messenger-core'
import type { AgentMessengerOptions, InboundMessage, MessageEventName } from '@unagents/messenger-core'

const STORE_KEY = Symbol.for('@unagents/messenger-nuxt')

/** The four message events the `messenger:message` hook receives (design 5.16, nuxt module). */
export const HOOK_EVENTS: readonly MessageEventName[] = ['message', 'push', 'ping', 'peer_down']

export interface MessengerEntry {
  readonly messenger: AgentMessenger
  /** The result of the one `connect()` (design 6.2): resolves when connected, rejects with its coded error. */
  readonly ready: Promise<void>
  /** Idempotent: removes the hook handlers and calls `close()`. */
  stop(): Promise<void>
}

export interface MessengerStore {
  current?: MessengerEntry
  /** Set when the current entry was closed (Nitro `close` or `useMessenger().close()`); cleared by the next start. */
  closed?: boolean
}

/** The core code for "no messenger here" (design 6.2): CLOSED after close, else NOT_CONNECTED (not started, prerender). */
export function absentCode(store: MessengerStore = getStore()): typeof CLOSED | typeof NOT_CONNECTED {
  return store.closed ? CLOSED : NOT_CONNECTED
}

/** The coded error `useMessenger()` throws without a messenger (same message form as core: `CODE: text`). */
export function absentError(store: MessengerStore = getStore()): CodedError {
  const code = absentCode(store)
  const text = code === CLOSED ? 'messenger closed' : 'messenger not started (module plugin not loaded, or prerender)'
  return new CodedError(`${code}: ${text}`, code)
}

export function getStore(g: object = globalThis): MessengerStore {
  const holder = g as Record<symbol, MessengerStore | undefined>
  return (holder[STORE_KEY] ??= {})
}

/** The public part of a hookable 5 instance the relay uses (`callHookWith` is public API; no private table). */
export interface HookCaller {
  callHookWith: (caller: (hooks: ((...a: unknown[]) => unknown)[], args: unknown[]) => unknown, name: 'messenger:message', ...args: unknown[]) => unknown
}

/** What a failed start does (design 6.2 table): `exit` = log and exit 1 (Nitro listens itself), `reject` = only `ready()` rejects. */
export type StartupFailure = 'exit' | 'reject'

/** `node-listener` hands listening to the app (it waits for `ready()`); every other preset listens right after the plugins. */
export function failureModeOf(preset: string | undefined): StartupFailure {
  return preset === 'node-listener' ? 'reject' : 'exit'
}

/** Prerender (`nitro-prerender`) builds pages only: it does not connect (design 形122 (3)). */
export function connectsIn(preset: string | undefined): boolean {
  return preset !== 'nitro-prerender'
}

export interface StartDeps {
  options: AgentMessengerOptions
  /** Defaults to `new AgentMessenger(o)` (replaced in tests). */
  create?: (o: AgentMessengerOptions) => AgentMessenger
  /** The Nitro hooks: the `messenger:message` relay (copy of 0.13.x, built on `on`). */
  hooks?: HookCaller
  failure?: StartupFailure
  exit?: (code: number) => void
  /** Reachability of a named broker (defaults to the core broker client's `/health`). */
  health?: (url: string) => Promise<boolean>
  env?: Record<string, string | undefined>
  log?: (msg: string) => void
  global?: object
}

function errText(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code
  const msg = e instanceof Error ? e.message : String(e)
  return typeof code === 'string' ? `${code}: ${msg}` : msg
}

/**
 * The `messenger:message` relay as an `on` handler (design 5.16 / 6.2): while the hook has a listener the message goes to
 * it (no `next()`: acked when the listeners resolve; a throwing listener leaves it for redelivery). Without a listener it
 * calls `next()`, the default action (kept for `check_messages`), so nothing is consumed that nobody listens to.
 */
function serial(list: ((...a: unknown[]) => unknown)[], args: unknown[]): Promise<void> {
  return list.reduce<Promise<void>>((p, h) => p.then(async () => {
    await h(...args)
  }), Promise.resolve())
}

export function hookRelay(hooks: HookCaller, onBacklog?: () => void) {
  // a message the default action kept while nobody listened: handed to the hook after the next one it takes
  let backlog = false
  return async (event: InboundMessage, next: () => Promise<void>): Promise<unknown> => {
    let took = false
    const r = await hooks.callHookWith((list, args) => {
      if (list.length === 0) {
        backlog = true
        return next()
      }
      took = true
      return serial(list, args)
    }, 'messenger:message', event)
    if (took && backlog && onBacklog) {
      backlog = false
      onBacklog()
    }
    return r
  }
}

/**
 * Named brokers (`messenger.brokers`) without `AGENT_MESSENGER_HOST`: pin the first reachable one before connect, and fail
 * with BROKER_UNREACHABLE when none answers, instead of going on to discovery and the local 127.0.0.1 broker.
 */
async function pinNamedBroker(m: AgentMessenger, deps: StartDeps): Promise<void> {
  const brokers = deps.options.brokers
  if (!brokers || brokers.length === 0) return
  const cfg = loadConfig(deps.env ?? process.env)
  if (cfg.host) return
  const client = createBrokerClient(cfg.token)
  const health = deps.health ?? (async (url: string) => (await client.health(url, 1500)) !== null)
  const urls = brokers.map((b) => normalizeBrokerUrl(b, cfg.port))
  for (const url of urls) {
    if (await health(url)) {
      await m.set_broker({ url })
      return
    }
  }
  throw new CodedError(`None of the configured brokers is reachable: ${urls.join(', ')}`, BROKER_UNREACHABLE)
}

export function startMessenger(deps: StartDeps): MessengerEntry {
  const log = deps.log ?? ((m: string) => console.log(`[messenger-nuxt] ${m}`))
  const create = deps.create ?? ((o: AgentMessengerOptions) => new AgentMessenger(o))
  const failure = deps.failure ?? 'reject'
  const exit = deps.exit ?? ((code: number) => process.exit(code))
  const store = getStore(deps.global)
  const prev = store.current

  const messenger = create(deps.options)
  const offs: (() => void)[] = []
  if (deps.hooks) {
    // redeliverKept runs after this delivery (one dispatch at a time in core); kept again = still unread
    const relay = hookRelay(deps.hooks, () => {
      setTimeout(() => {
        if (!stopPromise) messenger.redeliverKept().catch((e: unknown) => log(`redeliver failed: ${errText(e)}`))
      }, 0)
    })
    for (const n of HOOK_EVENTS) offs.push(messenger.on(n, relay))
  }
  let stopPromise: Promise<void> | undefined

  const run = async (): Promise<void> => {
    // The broker evicts a peer with the same pid+hostname on register, so never register two at once (HMR).
    if (prev) await prev.stop()
    await pinNamedBroker(messenger, deps)
    await messenger.connect()
    log(`connected as ${messenger.peer.id ?? '?'}`)
  }

  const ready = run().catch((e: unknown) => {
    if (stopPromise) throw e
    log(`connect failed: ${errText(e)}`)
    if (failure === 'exit') exit(1)
    throw e
  })
  // The entry keeps the rejection for ready(); no unhandled rejection from the plugin itself.
  ready.catch(() => {})

  const entry: MessengerEntry = {
    messenger,
    ready,
    stop(): Promise<void> {
      stopPromise ??= (async () => {
        for (const off of offs.splice(0)) off()
        try {
          await messenger.close()
        }
        catch (e) {
          log(`close failed: ${errText(e)}`)
        }
        if (store.current === entry) {
          store.current = undefined
          store.closed = true
        }
      })()
      return stopPromise
    },
  }
  store.current = entry
  store.closed = false
  return entry
}
