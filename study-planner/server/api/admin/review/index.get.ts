/** The daily reports on Levi, newest first. */
export default defineAdminHandler(async () => {
  const { reports = [], reviewedTo, lastError, claimedUntil = 0 } = await loadReviewState()
  return ok({ reports, reviewedTo: reviewedTo ?? null, lastError: lastError || null, busy: claimedUntil > Date.now() })
})
