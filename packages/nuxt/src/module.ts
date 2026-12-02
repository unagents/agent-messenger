import { addServerImports, addServerPlugin, createResolver, defineNuxtModule, hasNuxtModule } from '@nuxt/kit'
import type { MessengerProtocolOption } from './runtime/server/lib/options'

export type { MessengerProtocolOption }

/**
 * `messenger` in `nuxt.config` = the options of `new AgentMessenger(options)` (design 6.2 / UC3 reading 7):
 * `name`・`summary`・`protocols` are `set_name`・`set_summary`・`set_protocol` before the one `connect()`.
 */
export interface ModuleOptions {
  /** Peer name shown in `peers` (= `set_name` before connect). Empty = `AGENT_MESSENGER_NAME` env or the core default. */
  name: string
  /** Peer summary (= `set_summary` before connect). */
  summary: string
  /** Named broker URLs. When set (and `AGENT_MESSENGER_HOST` is not), the first reachable one is used; none reachable = start fails with BROKER_UNREACHABLE (no fallback to 127.0.0.1). */
  brokers: string[]
  /** Protocols this server serves (= `set_protocol({ protocol, version?, name?, ref? })` before connect, loaded and declared by connect). */
  protocols: MessengerProtocolOption[]
  /** Spawn a local broker when none is reachable. Default off. */
  autoStartBroker: boolean
}

const TOOLKIT = '@nuxtjs/mcp-toolkit'

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name: '@unagents/messenger-nuxt',
    configKey: 'messenger',
    compatibility: { nuxt: '>=4.0.0' },
  },
  // The toolkit is optional: not installed by this module; when the app uses it, the tools are put on `/mcp`.
  moduleDependencies: {
    [TOOLKIT]: { optional: true },
  },
  defaults: {
    name: '',
    summary: '',
    brokers: [],
    protocols: [],
    autoStartBroker: false,
  },
  setup(options, nuxt) {
    const { resolve } = createResolver(import.meta.url)

    // Per-key merge (no defu: it concatenates arrays). An existing runtimeConfig value wins.
    const rc = (nuxt.options.runtimeConfig.messenger ?? {}) as Partial<ModuleOptions>
    nuxt.options.runtimeConfig.messenger = {
      name: rc.name ?? options.name,
      summary: rc.summary ?? options.summary,
      brokers: rc.brokers ?? options.brokers,
      protocols: rc.protocols ?? options.protocols,
      autoStartBroker: rc.autoStartBroker ?? options.autoStartBroker,
    }

    addServerPlugin(resolve('./runtime/server/plugins/messenger'))
    addServerImports([{ name: 'useMessenger', from: resolve('./runtime/server/utils/useMessenger') }])
    addServerImports([{ name: 'MessengerApi', from: resolve('./runtime/server/utils/useMessenger'), type: true }])

    // An optional moduleDependency is not installed by Nuxt, so whether the app uses the toolkit is read once every
    // module is in (independent of the order in `modules`). The adapter (zod / the toolkit import) is bundled only then.
    nuxt.hook('modules:done', () => {
      if (hasNuxtModule(TOOLKIT, nuxt)) addServerPlugin(resolve('./runtime/server/plugins/mcp-tools'))
    })

    const typesPath = resolve('./runtime/types/nuxt.d.ts')
    nuxt.hook('prepare:types', ({ references }) => {
      references.push({ path: typesPath })
    })
    nuxt.hook('nitro:prepare:types', ({ references }) => {
      references.push({ path: typesPath })
    })
  },
})
