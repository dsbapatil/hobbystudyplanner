import { z } from 'zod'
import { StudentService } from '../../services'

const bodySchema = z.object({
  name: z.string().trim().min(1).max(64),
  pin: z.string().regex(PIN_REGEX, 'bad_pin_format')
})

// Public: anyone who can reach the app can create a profile (single-family hobby app).
export default defineApiHandler(async (event) => {
  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success) {
    const pinIssue = parsed.error.issues.some((i) => i.path[0] === 'pin')
    return fail(event, 400, pinIssue ? 'bad_pin_format' : 'validation')
  }
  const { name, pin } = parsed.data
  const res = await StudentService.createStudent(name, pin)
  if (!res.ok) return fail(event, 500, res.error)
  setSessionCookie(event, res.data.id)
  return ok(res.data)
})
