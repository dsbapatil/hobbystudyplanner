import { z } from 'zod'

const bodySchema = z.object({
  message: z.string().max(300),
  route: z.string().max(128).optional(),
  kind: z.enum(['vue', 'unhandledrejection', 'error', 'caught', 'network', 'bad_reply', 'stream', 'render'])
})

/** This route is open to everyone, so one server instance stores at most this many reports per minute. */
const MAX_PER_MINUTE = 60
let minute = 0
let count = 0

/** Browser-side errors, also from the PIN and admin pages. Message is scrubbed; no user text is expected here. */
export default defineApiHandler(async (event) => {
  const b = await parseBody(event, bodySchema)
  const now = Math.floor(Date.now() / 60_000)
  if (now !== minute) {
    minute = now
    count = 0
  }
  if (++count > MAX_PER_MINUTE) return ok({ logged: false })
  void logError(
    { source: 'client', route: b.route?.split('?')[0], code: b.kind, message: b.message, profileId: readSessionProfileId(event) },
    { event }
  )
  return ok({ logged: true })
})
