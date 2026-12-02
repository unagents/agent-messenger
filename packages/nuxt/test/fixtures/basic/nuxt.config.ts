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
  },
  compatibilityDate: '2026-10-01',
})
