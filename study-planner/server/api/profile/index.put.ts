import { z } from 'zod'
import { constraintsSchema } from '#shared/utils/changes-schema'
import { StudentService } from '../../services'
import { ensureDefaultTasks } from '../../utils/db'

const profileSchema = z.object({
  name: z.string().trim().min(1).max(64),
  schoolYear: z.string().trim().max(32).default(''),
  locale: z.enum(['en', 'nl']),
  subjects: z.array(z.string().trim().min(1).max(64)).max(30).default([]),
  vocabLanguages: z.array(z.string().trim().min(1).max(64)).max(15).default([]),
  notes: z.string().max(2000).default(''),
  settings: constraintsSchema.optional(),
  today: isoDateSchema.optional()
})

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today, ...p } = await parseBody(event, profileSchema)
  const res = await StudentService.updateStudent(profileId, p)
  if (!res.ok) return fail(event, res.error === 'pin_required' ? 401 : 400, res.error)
  // Languages or settings may have changed: top up default homework and vocab now (02-services.md).
  if (today) await ensureDefaultTasks(profileId, await loadSnapshot(profileId, today))
  return ok({ profile: res.data })
})
