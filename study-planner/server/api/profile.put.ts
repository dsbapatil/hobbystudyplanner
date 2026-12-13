import { z } from 'zod'

const profileSchema = z.object({
  name: z.string().trim().min(1).max(64),
  schoolYear: z.string().trim().max(32).default(''),
  locale: z.enum(['en', 'nl']),
  subjects: z.array(z.string().trim().min(1).max(64)).max(30).default([]),
  notes: z.string().max(2000).default('')
})

export default defineApiHandler(async (event) => {
  const p = await parseBody(event, profileSchema)
  const rows = await useDb()`
    INSERT INTO student_profile (id, name, school_year, locale, subjects, notes)
    VALUES (1, ${p.name}, ${p.schoolYear}, ${p.locale}, ${p.subjects}::text[], ${p.notes})
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, school_year = EXCLUDED.school_year,
      locale = EXCLUDED.locale, subjects = EXCLUDED.subjects, notes = EXCLUDED.notes
    RETURNING name, school_year, locale, subjects, notes`
  return ok({ profile: mapProfile(rows[0]!) })
})
