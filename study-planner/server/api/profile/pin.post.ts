import { z } from 'zod'
import { StudentService } from '../../services'

const bodySchema = z.object({ currentPin: z.string().max(64), newPin: z.string().max(64) })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { currentPin, newPin } = await parseBody(event, bodySchema)
  if (!isValidPinFormat(newPin)) return fail(event, 400, 'bad_pin_format')
  if (!isValidPinFormat(currentPin)) return fail(event, 401, 'bad_pin')
  await checkPinAttempt(profileId, currentPin)
  await StudentService.setStudentPin(profileId, newPin)
  return ok({ changed: true })
})
