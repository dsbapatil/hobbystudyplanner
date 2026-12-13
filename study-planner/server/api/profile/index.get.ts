export default defineApiHandler(async (event) => ok({ profile: await loadProfile(requireProfileId(event)) }))
