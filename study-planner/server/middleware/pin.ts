// Every /api/** route needs a valid session cookie, except the public auth routes and the browser error reports.
// /api/admin/** has its own login: defineAdminHandler (server/utils/admin-auth.ts) checks it in every route.
const PUBLIC = new Set(['/api/auth/profiles', '/api/auth/pin', '/api/auth/logout', '/api/errors/client'])

export default defineEventHandler(async (event) => {
  const path = (event.path.split('?')[0] ?? '').replace(/\/+$/, '')
  if (!path.startsWith('/api/') || PUBLIC.has(path) || path.startsWith('/api/admin/')) return
  const id = readSessionProfileId(event)
  if (id === null) return fail(event, 401, 'pin_required')
  const rows = await useDb()`SELECT 1 FROM student_profile WHERE id = ${id}`
  if (rows.length === 0) return fail(event, 401, 'pin_required')
  event.context.profileId = id
})
