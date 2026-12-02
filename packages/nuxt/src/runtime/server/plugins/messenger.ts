import { defineNitroPlugin, useRuntimeConfig } from 'nitropack/runtime'
import { toMessengerOptions } from '../lib/options'
import { connectsIn, failureModeOf, startMessenger } from '../lib/lifecycle'
import type { HookCaller } from '../lib/lifecycle'

export default defineNitroPlugin((nitroApp) => {
  // `import.meta.preset` is replaced by Nitro with the build preset: no connect while prerendering (design 形122 (3))
  if (!connectsIn(import.meta.preset)) return
  const entry = startMessenger({
    // info lines go to stdout: Nuxt's console wrapper would label console.error output as ERROR
    options: { ...toMessengerOptions(useRuntimeConfig().messenger), log: (m) => console.log(`[agent-messenger] ${m}`) },
    hooks: nitroApp.hooks as unknown as HookCaller,
    // `import.meta.preset` is replaced by Nitro with the build preset (design 6.2 table)
    failure: failureModeOf(import.meta.preset),
  })
  nitroApp.hooks.hookOnce('close', () => entry.stop())
})
