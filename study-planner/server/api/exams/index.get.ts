import { z } from 'zod'
import { ExamService } from '../../services'

const querySchema = z.object({ today: isoDateSchema })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today } = parseQuery(event, querySchema)
  const res = await ExamService.listExams(profileId, today)
  if (!res.ok) return fail(event, 400, res.error)
  return ok({ exams: res.data })
})
