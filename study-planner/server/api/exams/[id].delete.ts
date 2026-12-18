import { ExamService } from '../../services'

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const res = await ExamService.deleteExam(profileId, id)
  if (!res.ok) return fail(event, 404, res.error)
  return ok({ deletedId: id })
})
