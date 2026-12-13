import { z } from 'zod'

const defaultSlotsSchema = z
  .object({
    school: z.number().int().min(0).max(20).optional(),
    weekend: z.number().int().min(0).max(20).optional(),
    vacation: z.number().int().min(0).max(20).optional()
  })
  .optional()

const profileSchema = z.object({
  name: z.string().trim().min(1).max(64),
  schoolYear: z.string().trim().max(32).default(''),
  locale: z.enum(['en', 'nl']),
  subjects: z.array(z.string().trim().min(1).max(64)).max(30).default([]),
  notes: z.string().max(2000).default(''),
  defaultSlots: defaultSlotsSchema
})

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const p = await parseBody(event, profileSchema)
  const slotsJson = JSON.stringify(p.defaultSlots ?? {})
  const [rows, memories] = await Promise.all([
    useDb()`
      UPDATE student_profile SET name = ${p.name}, school_year = ${p.schoolYear}, locale = ${p.locale},
        subjects = ${p.subjects}::text[], notes = ${p.notes}, default_slots = ${slotsJson}::jsonb
      WHERE id = ${profileId}
      RETURNING name, school_year, locale, subjects, notes, default_slots`,
    loadMemories(profileId)
  ])
  if (rows.length === 0) return fail(event, 401, 'pin_required')
  return ok({ profile: mapProfile(rows[0]!, memories) })
})
