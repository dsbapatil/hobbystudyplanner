import { StudentService } from '../../services'

export default defineApiHandler(async (event) => {
  const res = await StudentService.getStudent(requireProfileId(event))
  if (!res.ok) return fail(event, 404, res.error)
  return ok({ profile: res.data })
})
