import { defineConfig } from 'vitest/config'

// e2e: @nuxt/test-utils/e2e builds test/fixtures/basic and runs it against a real broker (test/e2e/helpers.ts).
// No aliases here: the fixture is built by Nuxt itself, not by the unit-test stubs of vitest.config.ts.
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
})
