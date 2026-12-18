# Code map

Where things live. Read this before grepping. Paths are relative to `study-planner/`. Update it when flows or files move.

## Ontology

Types are in `shared/types/planner.ts`, tables in `server/db/schema.sql`. Everything a rule needs is in one `ScheduleSnapshot`, built by `loadSnapshot` (`server/utils/db.ts`).

| Entity | Table | TS type | Relations / notes |
|---|---|---|---|
| Profile | `student_profile` (+ `student_memories`) | `StudentProfile`, `StudentMemory` | owns all rows via `profile_id`; `settings` JSONB = `StudentSettings`, `vocab_languages` text[] |
| Exam | `exams` | `Exam` | has `study_items.exam_id`; `snapshot.exams` |
| Study item (task) | `study_items` | `StudyItem` / `Task` | `kind` (`homework` \| `vocab` \| `exam_prep` \| `revision`), `language` (vocab), `status`, `topic_id`, `description`, `est_minutes`; `snapshot.items` |
| Revision task | `study_items` (`kind = 'revision'`) | `StudyItem` | explicit kind, fixed to the day before its exam (`isRevisionItem` in `shared/utils/workload.ts`) |
| Topic | `topics`, `exam_topics`; `study_items.topic_id` | `Topic` | `snapshot.topics`; synced by `syncTopicQueries` (`server/utils/mutations.ts`) and managed by `TopicService` |
| Calendar day | `calendar_days`, PK `(profile_id, date)` | `CalendarDayOverride` stored, `DayInfo` computed | `day_type` (`school` \| `weekend` \| `vacation` \| `rest`), `session` (`normal` \| `extended` \| `max`), `remark` |
| Commitment | `commitments` | `Commitment` | weekly (`weekday`) XOR one-off (`date`); eats study minutes; `snapshot.commitments` |
| Agenda rule | `agenda_rules` | `snapshot.rules[]` | `never`/`avoid`/`prefer` + condition expression (`task.kind`, `day.session`, etc. in `shared/utils/agenda-rules.ts`) |
| Services | `server/services/{student,topic,exam,calendar,agenda,engine}.ts` | `ServiceResult<T>` | DB read/write layer shared by `/api/**` routes and agent tools |
| Screen / Layout | `shared/ui/components.ts`, `shared/utils/screen.ts` | `Screen`, `ComponentSpec` | 5 layouts (`default`, `single`, `side_by_side`, `stacked`, `modal`) and 9 validated reference-only components |
| Default tasks | `shared/utils/default-tasks.ts`, `ensureDefaultTasks` (`db.ts`) | `DefaultTaskDraft` | idempotent default homework (80m/school day) and vocab (15m/non-rest day, language rotation) generation on init |
| Proposal / Option | not stored | `ProposedChange[]`, `AgendaOption`, `ProposeResult` (`shared/utils/engine.ts`) | up to 3 options (`a`/`b`/`c`) with `status` (`CONFIRM` \| `OPTIONS` \| `NEEDS_DATES` \| `BLOCKED`) and `impact` (`usesExtended`, `usesMax`); no `pinned` or `override` |
| Chat | `agent_sessions`, `agent_turns`, `agent_debug_logs` | `AgentStore` (`server/harness/store.ts`) | `neonStore` in prod, `memoryStore` in tests/evals; 12 tools in `server/agent/tools/index.ts` |

## Flows

- **Page load**: `app/pages/index.vue` -> `usePlanner().init` -> `useApi().init` -> `server/api/init.get.ts` (`loadSnapshot`, `autoParkMoves`, `computeStreak`) -> `applyData` (`resolveHome` `opened` gives the focus date and banner) -> `SurfaceRenderer` (default layout: `DayChecklist` + `Calendar`, or the `Screen` Levi chose) -> `app/components/widgets/*`.
- **Change by hand** (add exam, edit exam, day type / session / commitments, check-in): component -> `usePlanner` mutation -> `saveChanges` -> `POST /api/agenda/propose` -> `pickSilentOption` (`shared/utils/hand-edit.ts`): exactly what was asked, no warnings, no knock-on = `POST /api/agenda/schedule` straight away; otherwise `activeProposal` -> `AgendaOptions.vue` in the unified `modal` layout (`app.vue`, the same card as Levi's) -> schedule, or Cancel. One hand change at a time (`handBusy`).
- **Granular task edits** (drag on `Calendar`, tick, park, rename, description, notes): `usePlanner().moveItem` | `toggleDone` | `parkItem` | `updateItem` | `updateItemNotes` -> `server/api/items/[id].patch.ts` (`AgendaService.updateTask`, hard rules only) -> `reload` + `dispatch`.
- **Topic notes & browser**: `TaskBookCard.vue` + `RichNoteView.vue` (side by side on `/notes`, or `TaskBookCard` in the unified `modal` layout from any page) -> `server/api/topics/[id].{patch,delete}.ts` (`TopicService`).
- **Levi turn**: `CornerAssistant.vue` -> `api.copilotStream` (SSE) -> `server/api/ai/copilot.post.ts` -> `runLevi` (`server/agent/levi.ts`, on `server/harness/`) -> `executeTool` (`server/agent/tools/index.ts`) -> `validateProposalGuardrails` -> `CopilotReply`.
- **Levi proposes -> card -> save**: tool `propose` (`tools/propose.ts`) -> reply `proposedChanges` (+ `proposeParams`) -> `CornerAssistant` `handleAgendaReply` -> `propose` -> `POST /api/agenda/propose` -> `propose` in `shared/utils/engine.ts` (`checkAgenda` repairs + `findOptions` alternatives; writes nothing) -> card -> `applyOption` -> `usePlanner().scheduleAgenda` -> `POST /api/agenda/schedule` (fingerprint check, `planSchedule` -> `planChanges` -> `applySteps`, one transaction). `agenda_changed` makes the client propose again.
- **"Yes, do it" in chat**: `CornerAssistant` sends the visible card as `openProposal` (`describeCard`) -> tool `schedule` (`tools/schedule.ts`) only returns `applyOption: { id }` -> client `handleAgendaReply` calls `applyOption` -> same `/api/agenda/schedule` path. The server agent never writes.
- **New exam (via Exams page or Levi)**: `ExamManager.vue` (`usePlanner().addExam`) or Levi tool `propose` op `add_exam` (subject, title, examDate, ordered topics) -> `planChange` (`shared/utils/changes.ts`, dates and revision day by code via `planWithRevision`) -> `AgendaOptions` in the unified `modal` layout -> `POST /api/agenda/schedule` (`insert_exam` step in `server/utils/mutations.ts`).
- **Scheduling defaults**: topics are split into sessions of 2 and spread towards the test (`placeSessions` in `exam-plan.ts`, `crowded` in `day-score.ts`); revision is 1-2 days before its test (`findRevisionDay`); vocab is 3-4x a week, never twice a day per language (`addVocabPractice`); 25/26 Dec and 1 Jan are rest days unless overridden (`isPublicHoliday` in `rules.ts`).
- **Catch-up (button)**: overdue exam prep (`overdueExamPrep` in `shared/utils/home.ts`) puts a banner and a "Catch me up" button in `SurfaceRenderer` -> `usePlanner().catchUp` (and `didntFinish` for "I didn't finish") -> `saveChanges` -> the same propose -> schedule path and options card as every other change.
- **Catch-up / lighten / replan (Levi)**: no separate tool any more: Levi sends the plain request through `propose` and the engine (`shared/utils/engine.ts`, solver in `shared/utils/replan.ts`) returns up to 3 options.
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
| Home banner, focus date, assistant prompt | `shared/utils/home.ts` `resolveHome` | `home.test.ts` |
| Order of tasks in the day checklist | `shared/utils/checklist.ts` `groupBySubject` | `subject-grouping.test.ts` |
| Calendar look / drag behaviour | `app/components/widgets/Calendar.vue` | manual in browser |
| Chat UI | `app/components/CornerAssistant.vue` | manual in browser |
| Proposal card (Levi and hand changes) | `app/components/AgendaOptions.vue`, `app/composables/useAgendaText.ts` (modal in `app/app.vue`) | manual in browser |
| When a hand change asks first | `shared/utils/hand-edit.ts` `pickSilentOption` | `hand-edit.test.ts` |
| UI text | `i18n/locales/en.json` and `nl.json` | manual, both languages |
| Text of a change line on the card | `shared/utils/change-summary.ts` `summarizeChange` (not i18n) | `engine.test.ts`, `changes.test.ts` |
| Streak | `shared/utils/streak.ts` | `streak.test.ts` |
| PIN / session | `server/middleware/pin.ts`, `server/utils/session.ts`, `server/utils/pin.ts` | `auth.test.ts` |

## Gotchas

- The only Levi loop is `runLevi` in `server/agent/levi.ts` (the old `loop.ts` was removed).
- `MAX_STEPS` and other limits: read `server/agent/config.ts`; numbers quoted in docs drift.
- Agenda-affecting writes all check the student's `never` rules: `/api/agenda/schedule` (`planSchedule`), items PATCH (`planChanges` with `checkRules`), `/api/exams/confirm` (`shared/utils/hand-edit.ts`). Deleting an exam and renaming a subject have their own routes without a rule check. Do not add a write route that skips this.
- A new field on `StudyItem` must be added to every hand-written column list: `loadSnapshot` and `loadItem` (`db.ts`), `insertItemQuery` / `updateItemQuery` (`mutations.ts`), the `RETURNING` and select in `exams/confirm.post.ts`, `mapItem`, and `fingerprint` if scheduling depends on it.
- `loadSnapshot` only loads commitments that are weekly or dated today or later.
- Items with `id <= 0` in a snapshot are not-yet-saved rows from the change being planned; engine code skips them.
- `db-migrate.mjs` and `db-reset.mjs` split `schema.sql` on `;`: no semicolons inside a statement, no `DO $$` blocks. `db-reset.mjs` has its own hard-coded `dropTables` list.
- Root `tsconfig.json` has `"files": []` and only references: type check with `npx vue-tsc -b --noEmit`; without `-b` it checks nothing.
- `test/unit/**` runs in plain node without Nuxt: no auto-imports, no `.vue` tests. Put testable logic in `shared/`.
