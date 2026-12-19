import { z } from 'zod'

const bodySchema = z.object({ pin: z.string().trim().min(1).max(64) })

export default defineApiHandler(async (event) => {
  const { pin } = await parseBody(event, bodySchema)
  await loginAdmin(event, pin)
  return ok({ admin: true })
})
