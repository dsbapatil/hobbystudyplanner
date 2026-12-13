import { z } from 'zod'

const bodySchema = z.object({
  message: z.string().max(300),
  route: z.string().max(128).optional(),
  kind: z.enum(['vue', 'unhandledrejection', 'error'])
})

/** Browser-side crash reports. Message is scrubbed; no user text is expected here. */
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  void logError(
    { source: 'client', route: b.route?.split('?')[0], code: b.kind, message: b.message, profileId },
    { event }
  )
  return ok({ logged: true })
})
