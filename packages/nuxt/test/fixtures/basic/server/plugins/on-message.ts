import { defineNitroPlugin } from 'nitropack/runtime'

// The AgentMessenger API (design 6.2 / UC3): `useMessenger().on('message', …)` in a Nitro plugin.
// It calls next(), so the module's `messenger:message` relay (and the default action) still get the message.
export const onReceived: { id: number, from: string, text: string }[] = []

export default defineNitroPlugin(() => {
  const m = useMessenger()
  m.on('message', async (e, next) => {
    onReceived.push({ id: e.id, from: e.from_name, text: e.text })
    await next()
  })
})
