import { z } from 'zod'

const PAGE = 25
const querySchema = z.object({ offset: z.coerce.number().int().min(0).default(0) })

/** Read-only rows of one system table. Only names from ADMIN_TABLES ever reach the SQL text. */
export default defineAdminHandler(async (event) => {
  const name = getRouterParam(event, 'name') ?? ''
  if (!isAdminTable(name)) return fail(event, 404, 'not_found')
  const { offset } = parseQuery(event, querySchema)
  const rows = await useDb().query(`SELECT * FROM ${name} ORDER BY ${ADMIN_TABLES[name]} LIMIT $1 OFFSET $2`, [PAGE + 1, offset])
  return ok({ rows: rows.slice(0, PAGE), pageSize: PAGE, hasMore: rows.length > PAGE })
})
