---
name: verify
description: Use before reporting study planner code work as done, or before a deploy - runs tests, type check and build, and checks the error log.
---
# Verify

Run from `study-planner/`. Stop at the first failure, fix it, start again.

1. `npm test` - all unit tests (no network or DB needed).
2. `npx vue-tsc -b --noEmit` - type check. The `-b` is required: the root `tsconfig.json` only holds references, so without it nothing is checked.
3. `npm run build` - catches SSR, auto-import and Nitro problems the first two miss.
4. UI changed: `npm run dev` and try the flow at http://localhost:3000, in English and Dutch, at phone width. The dev server uses the real database, so do not create or delete the kids' data while trying things.
5. `npm run logs -- --since 24h` - new server errors (read-only on the real DB). `npm run issues -- --since 24h` if Levi was involved.
6. If `server/db/schema.sql` changed: say that a migrate is needed before deploy (skill `db-change`). Do not run it without the user's yes.
7. Report what was run and its result, and name anything skipped. Do not run evals as part of verify (they cost API calls).
