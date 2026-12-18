import { StudentService } from '../../services'

export default defineApiHandler(async (event) => {
  const res = await StudentService.getProfileRef(requireProfileId(event))
  if (!res.ok) return fail(event, 401, 'pin_required')
  return ok(res.data)
})
