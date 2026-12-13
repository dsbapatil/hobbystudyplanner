export default defineApiHandler((event) => {
  clearSessionCookie(event)
  return ok({ loggedOut: true })
})
