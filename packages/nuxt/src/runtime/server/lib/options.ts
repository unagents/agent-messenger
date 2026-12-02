import type { AgentMessengerOptions } from '@unagents/messenger-core'

/** One entry of `messenger.protocols` (the same shape as core `set_protocol`; `repo` is the older alias of `protocol`). */
export interface MessengerProtocolOption {
  /** The repo or local path of the protocol. */
  protocol: string
  version?: string
  /** The protocol in the repo's `.protocol/protocol.json` index. */
  name?: string
  /** The git ref to read. */
  ref?: string
}

type CoreProtocol = NonNullable<AgentMessengerOptions['protocols']>[number]

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined
}

function toBrokers(v: unknown): string[] | undefined {
  let list: string[] = []
  if (Array.isArray(v)) {
    list = v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter((x) => x !== '')
  }
  else if (typeof v === 'string') {
    list = v.split(',').map((x) => x.trim()).filter((x) => x !== '')
  }
  // `[]` would hide the config-file stage of the broker resolution; leave it undefined instead.
  return list.length > 0 ? list : undefined
}

/**
 * `messenger.protocols` (array, or a JSON string from `NUXT_MESSENGER_PROTOCOLS`) to core `protocols`.
 * Each entry is `{ protocol, version?, name?, ref? }` (or a plain string = `protocol`); `repo` is accepted as `protocol`.
 * Passed to core under `protocol` as is (core reads `protocol`; `repo` is its alias, design 形121 (1)).
 */
export function toProtocols(v: unknown): CoreProtocol[] | undefined {
  let list: unknown = v
  if (typeof v === 'string') {
    const s = v.trim()
    if (s === '') return undefined
    try {
      list = JSON.parse(s)
    }
    catch {
      list = s.split(',').map((x) => x.trim()).filter((x) => x !== '')
    }
  }
  if (!Array.isArray(list)) return undefined
  const out: CoreProtocol[] = []
  for (const e of list) {
    const o = (typeof e === 'string' ? { protocol: e } : e) as Record<string, unknown> | null
    if (!o || typeof o !== 'object') continue
    const protocol = str(o.protocol) ?? str(o.repo)
    if (!protocol) continue
    const p: CoreProtocol = { protocol }
    const version = str(o.version)
    const name = str(o.name)
    const ref = str(o.ref)
    if (version) p.version = version
    if (name) p.name = name
    if (ref) p.ref = ref
    out.push(p)
  }
  return out.length > 0 ? out : undefined
}

/**
 * Map the private `runtimeConfig.messenger` to the options of `new AgentMessenger(options)` (design 6.2 / UC3 reading 7:
 * `name`・`summary`・`protocols` = `set_name`・`set_summary`・`set_protocol` before connect).
 * Empty values become `undefined` so the core defaults (env, config file, discovery) still apply.
 * `env` / `log` / `config` are intentionally not taken from the config.
 */
export function toMessengerOptions(rc: unknown): AgentMessengerOptions {
  const c = (rc ?? {}) as Record<string, unknown>
  const o: AgentMessengerOptions = {
    name: str(c.name),
    summary: str(c.summary),
    brokers: toBrokers(c.brokers),
    autoStartBroker: c.autoStartBroker === true || c.autoStartBroker === 'true',
  }
  const protocols = toProtocols(c.protocols)
  if (protocols) o.protocols = protocols
  return o
}

/** @deprecated 0.14.x copy of the 0.13 name. */
export const toClientOptions = toMessengerOptions
