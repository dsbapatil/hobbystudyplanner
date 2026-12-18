# server/

Nitro API, DB access, auth. Agent code has its own file in `agent/CLAUDE.md`.

## Route checklist
- Wrap in `defineApiHandler`; return `ok(data)` or `fail(event, status, code)` / `failAt(...)` from `utils/api.ts`.
- First thing: `requireProfileId(event)`. Every query filters on `profile_id`, including ids that came from the client.
- Validate input with zod: `parseBody` / `parseQuery` / `parseId`. Dates: `isoDateSchema`; the client supplies `today`.
- Re-validate on the server with the functions in `../shared/utils/` even if the client already checked.
- Error codes are stable strings the UI translates. New code: add it to both locale files.
- New public (no cookie) route: it must be allowed in `middleware/pin.ts`. Default is protected.

## DB
- No new direct write routes for tasks, exam dates or days: those go through `api/agenda/*`, which checks the student's own rules.
- `useDb()` is Neon over HTTP: tagged templates, values as `${}` parameters, never string-built SQL.
- There are no interactive transactions. `sql.transaction((txn) => [q1, q2])` sends a fixed list, so you cannot branch on the result of q1. Plan first, then write.
- Multi-row or multi-table writes go in one transaction. Planned changes are written with `applySteps` in `utils/mutations.ts`; add query builders there.
- Select DATE columns as `::text`; map rows with the `map*` functions in `utils/db.ts`.
- Writes that change an item's subject or topic text also need `syncTopicQueries` in the same transaction.
- `db/schema.sql` is re-run in full on every migrate: idempotent statements only. Use the `db-change` skill.

## Logging
- Errors: `logError()` from `utils/error-log.ts`. Agent behaviour problems: `logAgentIssue()` from `utils/agent-issues.ts`.
- Never log user messages, names, notes, task text or PINs. Counts, ids and error codes are fine.

## Test
- No DB or route tests exist: unit tests run without network. Put logic worth testing in `shared/` or in a pure function and test that in `../test/unit/`.
- `npm run logs` and `npm run issues` read the real DB (read-only) to see what failed.
