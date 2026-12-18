import { neonStore } from '../../../harness'

/** Past chats with Levi of the logged-in student, newest first. */
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  return ok({ sessions: await neonStore(useDb()).list(profileId) })
})
