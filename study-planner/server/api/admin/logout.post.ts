export default defineApiHandler((event) => {
  logoutAdmin(event)
  return ok({ loggedOut: true })
})
