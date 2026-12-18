# Code map

Where things live. Read this before grepping. Paths are relative to `study-planner/`. Update it when flows or files move.

## Ontology

Types are in `shared/types/planner.ts`, tables in `server/db/schema.sql`. Everything a rule needs is in one `ScheduleSnapshot`, built by `loadSnapshot` (`server/utils/db.ts`).

| Entity | Table | TS type | Relations / notes |
|---|---|---|---|
| Profile | `student_profile` (+ `student_memories`) | `StudentProfile`, `StudentMemory` | owns all rows via `profile_id`; `default_slots` JSONB = `DefaultSlots` / `EngineConstraints`, surfaced as `snapshot.defaultSlots` |
| Exam | `exams` | `Exam` | has `study_items.exam_id`; `snapshot.exams` |
| Study item (task) | `study_items` | `StudyItem` | category `ItemCategory`, status `ItemStatus`, `exam_id` only for `exam_prep` (which takes the exam's subject); `snapshot.items` |
| Revision task | `study_items` (no own column) | `StudyItem` | recognised by name/category: `isRevisionItem`, `revisionDates` in `shared/utils/workload.ts` |
| Topic | `topics`, `exam_topics`; `study_items.topic_id` | none (not in the snapshot) | derived from `subject` + `topic_or_section` by `syncTopicQueries` (`server/utils/mutations.ts`) |
| Calendar day | `calendar_days`, PK `(profile_id, date)` | `CalendarDayOverride` stored, `DayInfo` computed | `snapshot.overrides`; no row = weekday default |
| Commitment | `commitments` | `Commitment` | weekly (`weekday`) XOR one-off (`date`); eats study minutes; `snapshot.commitments` |
| Agenda rule | `agenda_rules` | `snapshot.rules[]` | `never`/`avoid`/`prefer` + condition expression; built-ins: `BUILTIN_RULES`, `DEFAULT_RULES` in `shared/utils/agenda-rules.ts`. Of the defaults only `SAME_SUBJECT_RULE` and `VOCAB_SPREAD_RULE` are enforced, both soft, by `day-score.ts`. Task type (vocab / revision / topic) = `taskType` in `workload.ts` |
| Proposal | not stored (client state `agendaCard`) | `ProposedChange[]` | one change = one `op`; zod twin: `proposedChangeSchema` in `shared/utils/changes-schema.ts` |
| Option | not stored | `AgendaOption` / `ProposeResult` (`shared/utils/engine.ts`) | up to 3 (`a`/`b`/`c`), with `warnings`, `needsOverride`, `overrideIndexes`; guarded by `fingerprint` |
| Reshuffle option | not stored | `ReshuffleOption`, `ItemMove` | older catch-up path, separate from `AgendaOption` |
| Pinned | `study_items.pinned` | `StudyItem.pinned` | set when the student overrides a rule (`resolveItemPatch`, `planChanges`); engine, reshuffle and replan never move it |
| Chat | `agent_sessions`, `agent_turns`, `agent_debug_logs` | `AgentStore` (`server/harness/store.ts`) | `neonStore` in prod, `memoryStore` in tests/evals |

## Flows

- **Page load**: `app/pages/index.vue` -> `usePlanner().init` -> `useApi().init` -> `server/api/surface/init.get.ts` (`loadSnapshot`, `autoParkMoves`, `computeStreak`, `resolveSurface`) -> `applyData` -> `SurfaceRenderer` -> `app/components/widgets/*`.
- **Change by hand** (add, edit, drag, delete a task; exam edit; day type / capacity; check-in): component -> `usePlanner` mutation -> `saveChanges` -> `POST /api/agenda/propose` -> `pickSilentOption` (`shared/utils/hand-edit.ts`): exactly what was asked, no warnings, no knock-on = `POST /api/agenda/schedule` straight away; otherwise `handCard` -> `HandChangeSheet.vue` (`AgendaOptions.vue`, the same card as Levi's) -> schedule, or Cancel (a drag snaps back). One hand change at a time (`handBusy`).
- **Tick / park / notes**: `usePlanner().toggleDone` | `parkItem` | `updateItemNotes` -> `server/api/items/[id].patch.ts` (status and notes only) -> `reload` + `dispatch`.
- **Levi turn**: `CornerAssistant.vue` -> `api.copilotStream` (SSE) -> `server/api/ai/copilot.post.ts` -> `runLevi` (`server/agent/levi.ts`, on `server/harness/`) -> `executeTool` (`server/agent/tools/index.ts`) -> `validateProposalGuardrails` -> `CopilotReply`.
- **Levi proposes -> card -> save**: tool `propose_changes` (`tools/propose.ts`) -> reply `proposedChanges` (+ `proposeParams`) -> `CornerAssistant` `handleAgendaReply` -> `propose` -> `POST /api/agenda/propose` -> `propose` in `shared/utils/engine.ts` (`checkAgenda` repairs + `findOptions` alternatives; writes nothing) -> card -> `applyOption` -> `usePlanner().scheduleAgenda` -> `POST /api/agenda/schedule` (fingerprint check, `planSchedule` -> `planChanges` -> `applySteps`, one transaction). `agenda_changed` makes the client propose again.
- **"Yes, do it" in chat**: `CornerAssistant` sends the visible card as `openProposal` (`describeCard`) -> tool `schedule` (`tools/schedule.ts`) only returns `applyOption: { id, override }` -> client `handleAgendaReply` calls `applyOption` -> same `/api/agenda/schedule` path. The server agent never writes.
- **New exam plan (wizard)**: `SyllabusDraftCard.vue` -> `api.planExam` -> `server/api/exams/plan.post.ts` -> `planExam` / `validateAiPlan` (`shared/utils/exam-plan-ai.ts`, prompt in `server/agent/prompts/exam-plan.ts`) -> review -> `usePlanner().saveExam` (card first if `checkExamPlanRules` finds a `never` conflict) -> `server/api/exams/confirm.post.ts` (same check; `needs_override` without `override`).
- **New exam plan (via Levi)**: tool `propose_exam_plan` -> `payload.syllabusDraft` -> same `SyllabusDraftCard` -> confirm endpoint.
- **Scheduling defaults**: topics are split into sessions of 2 and spread towards the test (`placeSessions` in `exam-plan.ts`, `crowded` in `day-score.ts`); revision is 1-2 days before its test (`findRevisionDay`); vocab is 3-4x a week, never twice a day per language (`addVocabPractice`); 25/26 Dec and 1 Jan are rest days unless overridden (`isPublicHoliday` in `rules.ts`).
- **Catch-up / reshuffle (button)**: `TodayChecklist` `didnt_finish_clicked` -> `resolveSurface` -> `buildReshuffleOptions` (`shared/utils/reshuffle.ts`) -> `ReshufflePicker.vue` -> `usePlanner().applyReshuffle` (card first if `checkReshuffleRules` finds a `never` conflict) -> `server/api/reshuffle/apply.post.ts` (`validateMoves` + same check; `needs_override` without `override`).
- **Catch-up / replan (Levi)**: tool `find_options` (`tools/replan.ts`), modes `catch_up` -> `catchUpOptions`, `lighten` -> `lightenDay` (both in `tools/propose.ts`), `replan` -> `shared/utils/replan.ts`.
- **Rule evaluation**: hard placement = `checkPlacement` (`rules.ts`). Rule language = `validateCondition` / `buildContext` / `evaluateRules` (`agenda-rules.ts`). Knock-on moves = `checkAgenda` (`agenda.ts`). Candidate days = `listPlacementDays`, `findFirstFreeDate` (`slots.ts`). Minutes/budgets = `dayLoadMinutes`, `dayBudgetMinutes` (`workload.ts`). Warn about a full day = `dayImpact` (`day-impact.ts`). All in `shared/utils/`.

## To change X, edit Y, test in Z

Tests are in `test/unit/`.

| Change | Edit | Test |
|---|---|---|
| Where a task may be placed | `shared/utils/rules.ts` `checkPlacement` | `rules.test.ts` |
| Which day auto-placement picks | ranking: `shared/utils/day-score.ts`; candidate days: `shared/utils/slots.ts` | `slots.test.ts`, `subject-grouping.test.ts` |
| Knock-on moves after a change | `shared/utils/agenda.ts` `checkAgenda` | `agenda.test.ts` |
| Options on the card (count, ranking) | `shared/utils/engine.ts` `propose` | `engine.test.ts` |
| Week rebalancing / avoid a subject or day | `shared/utils/replan.ts` | `replan.test.ts` |
| How good a day is for exam prep (budget, rules, one subject per day, vocab spread, revision days) | `shared/utils/day-score.ts`, the only place; callers must not add their own day preferences | `one-subject-per-day.test.ts`, `vocab-spread.test.ts` |
| Catch-up moves, auto-park | `shared/utils/reshuffle.ts` | `reshuffle.test.ts` |
| New rule variable or operator | `shared/utils/agenda-rules.ts` `VARIABLES`, `RuleContext`, `buildContext` | `agenda-rules.test.ts` |
| Day budget / task minutes | `shared/utils/workload.ts` | `exam-plan-workload.test.ts`, `day-impact.test.ts` |
| Exam plan spread, revision day, vocab | `shared/utils/exam-plan.ts` | `exam-plan.test.ts`, `exam-revision.test.ts` |
| AI topic minutes/dates and their repair | `shared/utils/exam-plan-ai.ts`, `server/agent/prompts/exam-plan.ts` | `exam-plan-workload.test.ts` |
| New change op | see skill `.claude/skills/add-change-op/SKILL.md` | `changes.test.ts`, `engine.test.ts` |
| Per-student engine setting | `DefaultSlots` (types), `constraintsSchema` (`changes-schema.ts`), `parseDefaultSlots` (`db.ts`) | `changes.test.ts` |
| New Levi tool | `server/agent/tools/*.ts`, register in `tools/index.ts` `TOOLS`, label in `server/agent/progress.ts` | `agent/tools.test.ts`, `agent/progress.test.ts` |
| Levi prompt / tone | `server/agent/prompts/system.ts` (+ `PROMPT_VERSION`), `server/agent/ontology.ts`, `server/agent/skills/index.ts` | `agent/levi.test.ts`, evals |
| What Levi sees each turn | `server/agent/context.ts` | `agent/context.test.ts` |
| Levi claims "done" wrongly | `server/agent/claims.ts`, `server/agent/guardrails.ts` | `agent/claims.test.ts` |
| Model, steps, timeouts | `server/agent/config.ts` | `agent/client-retry.test.ts` |
| New column / table | `server/db/schema.sql`; skill `.claude/skills/db-change/SKILL.md` | `npx vue-tsc -b --noEmit` + touched tests |
| New API route | `server/api/**`, client method in `app/composables/useApi.ts`, mutation in `app/composables/usePlanner.ts` | logic in `shared/` with a unit test |
| Which widgets show when | `shared/utils/surface.ts` `resolveSurface` | `surface.test.ts` |
| Order of tasks in the day checklist | `shared/utils/checklist.ts` `groupBySubject` | `subject-grouping.test.ts` |
| Calendar look / drag behaviour | `app/components/widgets/CalendarGrid.vue` | manual in browser |
| Chat UI | `app/components/CornerAssistant.vue` | manual in browser |
| Proposal card (Levi and hand changes) | `app/components/AgendaOptions.vue`, `app/composables/useAgendaText.ts`, `app/components/HandChangeSheet.vue` | manual in browser |
| When a hand change asks first | `shared/utils/hand-edit.ts` `pickSilentOption` | `hand-edit.test.ts` |
| UI text | `i18n/locales/en.json` and `nl.json` | manual, both languages |
| Text of a change line on the card | `shared/utils/change-summary.ts` `summarizeChange` (not i18n) | `engine.test.ts`, `changes.test.ts` |
| Streak | `shared/utils/streak.ts` | `streak.test.ts` |
| PIN / session | `server/middleware/pin.ts`, `server/utils/session.ts`, `server/utils/pin.ts` | `auth.test.ts` |

## Gotchas

- The live Levi loop is `runLevi` in `server/agent/levi.ts`. `server/agent/loop.ts` `runAgent` only runs with `LEVI_LOOP=classic`, but has parallel logic: behaviour changes often need both.
- `MAX_STEPS` and other limits: read `server/agent/config.ts`; numbers quoted in docs drift.
- Agenda-affecting writes all check the student's `never` rules: `/api/agenda/schedule` (`planSchedule`), items PATCH (`planChanges` with `checkRules`), `/api/exams/confirm` and `/api/reshuffle/apply` (`shared/utils/hand-edit.ts`). Deleting an exam and renaming a subject have their own routes without a rule check. Do not add a write route that skips this.
- Two different "options" systems: `AgendaOption` (engine card, `/api/agenda/*`) and `ReshuffleOption` (`ReshufflePicker`, `/api/reshuffle/apply`).
- A new field on `StudyItem` must be added to every hand-written column list: `loadSnapshot` and `loadItem` (`db.ts`), `insertItemQuery` / `updateItemQuery` (`mutations.ts`), the `RETURNING` and select in `exams/confirm.post.ts`, `mapItem`, and `fingerprint` if scheduling depends on it.
- `loadSnapshot` only loads commitments that are weekly or dated today or later.
- Items with `id <= 0` in a snapshot are not-yet-saved rows from the change being planned; engine code skips them.
- `db-migrate.mjs` and `db-reset.mjs` split `schema.sql` on `;`: no semicolons inside a statement, no `DO $$` blocks. `db-reset.mjs` has its own hard-coded `dropTables` list.
- Root `tsconfig.json` has `"files": []` and only references: type check with `npx vue-tsc -b --noEmit`; without `-b` it checks nothing.
- `test/unit/**` runs in plain node without Nuxt: no auto-imports, no `.vue` tests. Put testable logic in `shared/`.
