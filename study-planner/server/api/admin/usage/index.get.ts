import { usageReport } from '../../../agent/usage'

/** What Levi and the note buttons used and cost, and the limits. `report` is null while the table is missing. */
export default defineAdminHandler(async () => {
  const [rows, limits] = await Promise.all([loadUsageRows(), loadLimits()])
  return ok({ report: rows && usageReport(rows, dutchDay()), limits })
})
