import { z } from 'zod'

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
  const rows = await useDb()`
    INSERT INTO student_profile (name, locale, subjects, pin_hash)
    VALUES (${name}, 'en', '{}'::text[], ${hashPin(pin)})
    RETURNING id, name`
  const row = rows[0]!
  setSessionCookie(event, Number(row.id))
  return ok({ id: Number(row.id), name: row.name as string })
})
