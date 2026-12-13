import { z } from 'zod'

const bodySchema = z.object({ profileId: z.number().int().positive(), pin: z.string().max(64) })

export default defineApiHandler(async (event) => {
  const { profileId, pin } = await parseBody(event, bodySchema)
  ;(event.context as { logProfileId?: number }).logProfileId = profileId
  // A malformed PIN can never match; treat it as a wrong PIN (no extra signal).
  if (!isValidPinFormat(pin)) return fail(event, 401, 'bad_pin')
  const profile = await checkPinAttempt(profileId, pin)
  setSessionCookie(event, profile.id)
  return ok(profile)
})
