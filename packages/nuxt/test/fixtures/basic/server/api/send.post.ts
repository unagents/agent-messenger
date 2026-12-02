export default defineEventHandler(async (event) => {
  const { to, text } = await readBody<{ to: string, text: string }>(event)
  return await useMessenger().send(to, text)
})
