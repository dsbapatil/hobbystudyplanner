/** "Run now": reviews everything since the last report. At most one AI call. */
export default defineAdminHandler(async (event) => {
  const outcome = await runReview(event, { byHand: true })
  if (outcome === 'not_now') return fail(event, 409, 'review_busy')
  if (outcome === 'over_budget') return fail(event, 409, 'over_budget')
  if (outcome === 'failed') return fail(event, 503, 'ai_unavailable')
  return ok({ outcome })
})
