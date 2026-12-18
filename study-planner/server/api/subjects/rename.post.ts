import { z } from 'zod'
import { renameSubjectInList } from '#shared/utils/changes'

const name = z.string().trim().min(1).max(64)
const bodySchema = z.object({ from: name, to: name }).refine((b) => b.from !== b.to, { message: 'nothing_to_change' })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { from, to } = await parseBody(event, bodySchema)
  const profile = await loadProfile(profileId)
  const subjects = profile ? renameSubjectInList(profile.subjects, from, to) : undefined

  // Profile list, exams and items change together or not at all.
  const [, exams, items] = await useDb().transaction((txn) => [
    ...renameSubjectQueries(txn, profileId, from, to, subjects),
    ...syncTopicQueries(txn, profileId)
  ])
  const known = (profile?.subjects ?? []).some((s) => s.toLowerCase() === from.toLowerCase())
  if (!known && exams!.length === 0 && items!.length === 0) return fail(event, 404, 'subject_not_found')
  return ok({ subjects: subjects ?? [], examCount: exams!.length, itemCount: items!.length })
})
