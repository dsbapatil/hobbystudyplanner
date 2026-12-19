import { z } from 'zod'

const bodySchema = z.object({ text: promptTextSchema })

/** Levi uses the new text from the next message on. */
export default defineAdminHandler(async (event) => {
  const { text } = await parseBody(event, bodySchema)
  return ok({ custom: await saveCustomPrompt(text) })
})
