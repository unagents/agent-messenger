import MessengerModule from '../../../src/module'

// e2e fixture: the broker URL is set by the test (test/e2e/helpers.ts) before the build.
// Discovery is off (AGENT_MESSENGER_DISCOVERY=off), so the app reaches only this broker.
export default defineNuxtConfig({
  modules: [MessengerModule],
  devtools: { enabled: false },
  telemetry: false,
  messenger: {
    name: process.env.E2E_NUXT_PEER || 'nuxt-e2e',
    brokers: process.env.E2E_BROKER_URL ? [process.env.E2E_BROKER_URL] : [],
    // a local protocol definition (test/fixtures/basic/protocol), declared by connect (design 6.2 / UC3)
    protocols: process.env.E2E_PROTOCOL_DIR ? [{ protocol: process.env.E2E_PROTOCOL_DIR }] : [],
  },
  compatibilityDate: '2026-10-01',
})
