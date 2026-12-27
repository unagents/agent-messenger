import { defineNitroPlugin } from 'nitropack/runtime'

// Received messages through the hook. E2E_NO_LISTENER=1 (set at server start) = pull mode (checkMessages).
export const received: { id: number, from: string, text: string }[] = []

export default defineNitroPlugin((nitroApp) => {
  if (process.env.E2E_NO_LISTENER === '1') return
  nitroApp.hooks.hook('messenger:message', (m) => {
    received.push({ id: m.id, from: m.from_name, text: m.text })
  })
})
