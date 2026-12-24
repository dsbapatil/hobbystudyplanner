// The first action of a logged-in student on a new day starts the daily Levi review. Runs after pin.ts.
// Not on a developer's own computer: there it would spend AI calls on every restart. The admin page has a button.
export default defineEventHandler((event) => {
  if (import.meta.dev || event.context.profileId == null) return
  reviewIfNewDay(event)
})
