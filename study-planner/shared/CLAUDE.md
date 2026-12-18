# shared/

Pure TypeScript used by client, server, agent, evals and unit tests. This is where business rules live.

## Rules
- No Nuxt, Vue, h3, DB or network imports. No `process.env`.
- Import siblings with relative paths (`../types/planner`, `./dates`): this code also runs under jiti and plain vitest.
- Never read the clock in rule code. "Today" is `snapshot.today` or an argument.
- Dates are `IsoDate` strings (`YYYY-MM-DD`). Use `utils/dates.ts` (`addDays`, `daysBetween`, `weekday`, `dateRange`), not local `Date` maths.
- Functions take a `ScheduleSnapshot` and return a new value; do not mutate the snapshot or its items.
- Same input, same output: stable sorting, no randomness. `fingerprint` and option de-duplication rely on it.

## Patterns
- Expected failures are returned as `{ ok: false, error: '<code>' }`, not thrown.
- Student-facing text from rules is `UiText` (`{ key, params }`); add the key to both files in `../i18n/locales/`.
- Exception: change summaries on proposal cards are built as text per locale in `utils/change-summary.ts`.
- A new `ProposedChange` shape exists twice: the type in `types/planner.ts` and the zod schema in `utils/changes-schema.ts`. Change both.
- Minutes (`utils/workload.ts`) are the real capacity measure. `maxSlots` is converted into a soft budget.

## Traps
- `pinned` items are never moved by automatic code. Any new mover must filter them out.
- Items with `id <= 0` are unsaved rows of the change being planned.
- In rule conditions, every comparison with `null` is false, including `!=` (`day.days_to_exam` without an exam).
- `planChanges` validates each change against the snapshot left by the previous one: order matters.
- Student rules are only enforced when `checkRules: true` is passed (see `planSchedule`).

## Test
- Every rule change gets a case in `../test/unit/<file>.test.ts`.
- Build snapshots with the helpers in `../test/unit/helpers.ts`; `TODAY` is Monday 2026-12-14.
- One file: `npx vitest run test/unit/agenda.test.ts` (from `study-planner/`).
