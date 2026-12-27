import type { InboundMessage } from '@unagents/messenger-core'
import type { MessengerProtocolOption } from '../server/lib/options'

declare module 'nitropack/types' {
  interface NitroRuntimeHooks {
    /**
     * 0.14.x copy, built on `useMessenger().on('message' | 'push' | 'ping' | 'peer_down')`. Fired for inbound messages
     * while at least one listener exists (acked when the listeners resolve); without a listener messages are left for
     * `check_messages()`.
     */
    'messenger:message': (message: InboundMessage) => void | Promise<void>
  }
}

declare module '@nuxt/schema' {
  interface RuntimeConfig {
    messenger: { name: string, summary: string, brokers: string[], protocols: MessengerProtocolOption[], autoStartBroker: boolean }
  }
}

export {}
