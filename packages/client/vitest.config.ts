import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // the tests import core modules from source (../../core/src/*); resolve the client's
    // `@unagents/messenger-core` imports to the same source so there is one module instance
    alias: [
      { find: /^@unagents\/messenger-core\/channel$/, replacement: fileURLToPath(new URL("../core/src/channel.ts", import.meta.url)) },
      { find: /^@unagents\/messenger-core\/tools$/, replacement: fileURLToPath(new URL("../core/src/tools/index.ts", import.meta.url)) },
      { find: /^@unagents\/messenger-core$/, replacement: fileURLToPath(new URL("../core/src/index.ts", import.meta.url)) },
    ],
  },
  test: {
    // each test file spawns its own broker on a random port; the e2e flows wait up to ~6 s
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
