---
name: db-change
description: Use when adding or changing a table, column, index or constraint in the study planner database, or anything else in study-planner/server/db/schema.sql.
---
# DB change

All paths relative to `study-planner/`.

1. Edit `server/db/schema.sql`. It is re-run in full on every migrate, so every statement must be idempotent: `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, backfills that are no-ops the second time.
2. The scripts split the file on `;`. No semicolons inside a statement, no `DO $$` blocks.
3. Keep it additive. New columns get a `DEFAULT` or are nullable, so the deployed old code keeps working. Do not drop or rename anything without asking the user.
4. A new per-student table gets `profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE`.
5. Check the hard-coded `dropTables` list in `scripts/db-reset.mjs`.
6. Update the code that lists columns by hand:
   - type in `shared/types/planner.ts`
   - mapper and selects in `server/utils/db.ts` (`loadSnapshot`, `loadItem`); DATE columns as `::text`
   - inserts, updates and `RETURNING` in `server/utils/mutations.ts`
   - for study items also `server/api/exams/confirm.post.ts`
   - `fingerprint` in `shared/utils/engine.ts` if scheduling depends on the field
7. Run `npm test` and `npx vue-tsc -b --noEmit`.
8. STOP before touching the database. `npm run db:migrate` uses `DATABASE_URL` from `.env`, which is the real database. Show the user the SQL and run it only after their explicit yes. Never run `db:reset` or `db:reset-legacy` unless the user asks for exactly that.
9. Order of release: migrate first, then deploy the code that uses the change. Tell the user if a migrate is pending.
10. If the schema changed an entity, update `docs/code-map.md`.
