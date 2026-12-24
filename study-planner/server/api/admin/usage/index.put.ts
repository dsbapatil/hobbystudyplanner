import { z } from 'zod'

const bodySchema = z.object({
  monthlyBudget: z.number().min(0).max(1000),
  pauseAtBudget: z.boolean(),
  perDay: z.number().int().min(0).max(1000)
})

/** The new limits count from the next question on. */
export default defineAdminHandler(async (event) => {
  const limits = await parseBody(event, bodySchema)
  await saveLimits(limits)
  return ok({ limits })
})
