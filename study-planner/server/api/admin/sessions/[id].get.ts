import { z } from 'zod'

/** One chat with everything stored about it: turns, tool results, state and debug logs. */
export default defineAdminHandler(async (event) => {
  const id = z.guid().parse(getRouterParam(event, 'id'))
  const [sessions, turns, logs] = await useDb().transaction((tx) => [
    tx`SELECT s.id, COALESCE(p.name, 'Deleted profile ' || s.profile_id) AS student, s.state, s.created_at, s.updated_at
       FROM agent_sessions s LEFT JOIN student_profile p ON p.id = s.profile_id WHERE s.id = ${id}`,
    tx`SELECT turn_index, user_text, reply, contents, tool_results, created_at FROM agent_turns WHERE session_id = ${id} ORDER BY turn_index`,
    tx`SELECT id, turn_index, step, kind, data, created_at FROM agent_debug_logs WHERE session_id = ${id} ORDER BY id LIMIT 500`
  ])
  if (!sessions![0]) return fail(event, 404, 'not_found')
  return ok({ session: sessions![0], turns: turns!, logs: logs! })
})
