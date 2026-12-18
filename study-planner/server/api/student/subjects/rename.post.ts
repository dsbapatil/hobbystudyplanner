import { z } from 'zod'
import { StudentService } from '../../../services'

const name = z.string().trim().min(1).max(64)
const bodySchema = z.object({ from: name, to: name }).refine((b) => b.from !== b.to, { message: 'nothing_to_change' })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { from, to } = await parseBody(event, bodySchema)
  const res = await StudentService.renameStudentSubject(profileId, from, to)
  if (!res.ok) return fail(event, 404, res.error)
  return ok(res.data)
})
