export default defineApiHandler(async () => ok({ profile: await loadProfile() }))
