export default defineEventHandler(async (event) => {
  const { to, message } = await readBody<{ to: string, message: string }>(event)
  return await useMessenger().send_message({ to, message })
})
