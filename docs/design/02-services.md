# 02 Services

Status: DRAFT for review. Builds on [01-data-model.md](01-data-model.md) and `adaptive-study-scheduling-rules.md`.

A service is a set of plain functions in `server/services/<name>.ts`. Each takes `(profileId, input)` and returns a result. Three callers use the same functions and nothing else touches the DB:

```text
UI  -> /api/** route (validates body with zod) -> service
Levi -> agent tool (validates args with zod)    -> service
tests -> service directly
```

Pure logic (rules, placement, the solver, streak, day load) stays in `shared/` and is called by the services. Services do the DB reads and writes and run multi-row changes in one transaction.

Every method returns `{ ok: true, data } | { ok: false, error: <code> }`. Error codes are stable (`homework_window`, `after_exam_date`, `in_past`, `agenda_changed`, `bad_pin` ...) and the UI translates them.

## 1. Services and who owns what

| Service | Owns | Today |
|---|---|---|
| **StudentService** | profile, settings, languages, memories, auth | `api/profile`, `api/auth`, `memories` |
| **TopicService** | topics and their study notes | implicit in `study_items` and `notes.vue` |
| **ExamService** | exams and their scope (topics) | `api/exams/*` |
| **CalendarService** | days, commitments, rules | `set_day`, `add_commitment`, `set_rule` changes |
| **AgendaService** | tasks: read, manual edits, mark done | `api/items/[id]`, `loadSnapshot` |
| **EngineService** | `propose`, `schedule`, default-task generation | `api/agenda/*`, `reshuffle/apply`, `exams/plan` |

Rule of thumb: a change that can move other tasks goes through **EngineService**. A change that only touches one row goes straight to its own service.

## 2. EngineService (the only place that reschedules)

```text
propose(request, params?)  -> { assessment, options[] }     writes nothing
schedule(option)            -> { changes applied }          one transaction
generateDefaults(horizon?)  -> homework and vocab tasks     idempotent
```

**`propose`** turns a request into up to 3 complete options. The request is a list of `ProposedChange` (add, update or remove a task, set an exam's scope, change an exam date, set a day, add a commitment, set a rule). Each option holds the requested changes first, then every knock-on move, so nothing is left hanging. Options only contain placements that follow the hard and soft rules below; if nothing fits, the assessment says why and what would help. `params` are one-off limits ("not Saturday", "max 120 min this week") and are never saved. See [03-scheduling-engine.md](03-scheduling-engine.md).

**`schedule`** receives the whole chosen option (a proposal carries all its details, so the server stores nothing between the two calls). It re-validates the option against the current agenda. If the agenda changed since the proposal it returns `agenda_changed` and a fresh proposal. Every option the engine builds already respects the soft rules, so there is no override on `schedule`.

**`generateDefaults`** creates the default homework (one per school day) and vocab (one per generated day, language by rotation) tasks, from today to the horizon (until the last exam date, at least 14 days). It skips dates that already have one, never writes into the past, and runs on login or day change and after any change to days, exams or languages.

Who applies an option: the student (button), or Levi when the student says yes ("do A"). Levi never applies on its own.

## 3. Hard rules, soft rules, and the two paths

| | Hard rules | Soft rules |
|---|---|---|
| What | never in the past; exam prep and revision strictly before the exam; homework only inside its window; one task at most 240 min | day session length, the student's `never`/`avoid`/`prefer` rules, subject grouping, one subject per day |
| Why | keep the data valid | recommendations |
| Enforced by | every operation: manual, engine, agent. A violation returns an error code. Not overridable. | the engine only |

| Path | Soft rules | Written |
|---|---|---|
| Engine: `propose` then `schedule` | applied; options never break one | after the student picks an option |
| Granular ops: `addTask`, `updateTask`, `removeTask` | not applied | straight away |

There is no `override` flag and no pinning. A task the student placed can still appear in a later option as a move; the student sees it and chooses. If the student insists ("put it on Saturday anyway"), the UI or Levi makes a granular edit. The UI may show a hint about a heavy day (from `getDay`), but it never blocks.

## 4. AgendaService

| Method | Input | Notes |
|---|---|---|
| `getAgenda` | `from`, `to`, `today` | tasks, day info (type, session, capacity, load) and exams for the range. The UI and Levi both read this. |
| `getDay` | `date`, `today` | one day with its tasks, load, free minutes |
| `addTask` | `date`, `kind`, `topicId?`, `examId?`, `description?` | |
| `updateTask` | `taskId`, `date?`, `description?`, `status?` | one method for the drag, a text edit and marking done. `status` is `pending`, `done` or `spillover`. The student never sets minutes. |
| `removeTask` | `taskId` | |

Overdue homework and vocab are auto-parked as `spillover`. Granular ops check the hard rules only.

## 5. CalendarService

Days, commitments and rules shape the agenda, so each change that could move tasks is a request to **EngineService.propose** and only writes after `schedule`. The methods below prepare and run that request.

| Method | Input | Writes |
|---|---|---|
| `setDay` | `date`, `type?`, `session?`, `remark?` | `calendar_days`. Making a day `rest` moves its exam prep off it. |
| `listCommitments` / `addCommitment` / `removeCommitment` | name, minutes, weekday or date | `commitments` |
| `listRules` / `setRule` / `removeRule` | action, condition, remark | `agenda_rules`. The condition is validated by the rule parser before saving. |

## 6. ExamService

| Method | Input | Notes |
|---|---|---|
| `listExams` | none | with each exam's scope and progress |
| `addExam` | subject, title, date, color, topics[] | creates the exam and its scope, then asks EngineService for the plan |
| `updateExam` | `examId`, date? title? color? | a date change replans through EngineService |
| `setScope` | `examId`, topics[] | adds or removes topics. New topics are scheduled, removed unfinished ones are deleted. |
| `deleteExam` | `examId` | deletes unfinished tasks and keeps finished ones as history (`exam_id` becomes null) |

Gemini can draft the topic list and a rough minute split for an exam. Code validates it and the deterministic engine decides the dates, as today.

## 7. TopicService and StudentService

| Method | Notes |
|---|---|
| `TopicService.list` / `get` | by subject, with the study note |
| `TopicService.update` | rename or edit `study_note`. A rename updates every task and exam scope that uses it. |
| `TopicService.delete` | only when no pending task uses it |
| `StudentService.get` / `update` | name, school year, locale, subjects, vocab languages (ordered), settings (session lengths, one subject per day). Changing languages or settings triggers `generateDefaults` and a `propose`. |
| `StudentService.listMemories` / `saveMemory` / `forgetMemory` | Levi's long-term facts |
| `StudentService.login` / `logout` / `setPin` | PIN and session cookie. Never reachable from an agent tool. |
| `StudentService.renameSubject` | updates topics, exams and tasks in one transaction |

## 8. REST API endpoints

Every route is a thin zod-validated wrapper over its service (`server/api/**` → `server/services/**`). Schedule-affecting writes go through **EngineService** (`propose` → `schedule`); granular single-row edits hit their resource directly.

| Service | Endpoint | Method | Notes |
|---|---|---|---|
| **Bootstrap** | `GET /api/init?today=` | `loadSnapshot` + `generateDefaults` + `parkTasks` + `StudentService.get` | Single SPA bootstrap call |
| **EngineService** | `POST /api/agenda/propose` | `propose` | Writes nothing; returns up to 3 options + fingerprint |
| **EngineService** | `POST /api/agenda/schedule` | `schedule` | Re-checks fingerprint & rules; applies in one transaction |
| **AgendaService** | `GET /api/agenda?today=&from=&to=` | `getAgenda` | Days (type, session, capacity, load, tasks) + exams |
| **AgendaService** | `POST /api/tasks` | `addTask` | Granular create (hard rules only) |
| **AgendaService** | `PATCH /api/tasks/[id]` | `updateTask` | Granular drag, edit, mark done, park (hard rules only) |
| **AgendaService** | `DELETE /api/tasks/[id]` | `removeTask` | Granular delete |
| **TopicService** | `GET /api/topics?subject=` | `listTopics` | Topics and their lasting `study_note` |
| **TopicService** | `PATCH /api/topics/[id]` | `updateTopic` | Rename topic or edit `study_note` |
| **TopicService** | `DELETE /api/topics/[id]` | `deleteTopic` | Cascade-deletes linked tasks |
| **ExamService** | `GET /api/exams?today=` | `listExams` | Exams with prep progress |
| **ExamService** | `DELETE /api/exams/[id]` | `deleteExam` | Deletes unfinished tasks; keeps finished history |
| **CalendarService** | `GET /api/calendar/setup?today=` | `getSetup` | Rules, commitments, next 60d overrides, languages, settings |
| **StudentService** | `GET /api/student` | `getStudent` | Current student profile |
| **StudentService** | `PUT /api/student` | `updateStudent` | Profile, subjects, vocab languages, settings (+ `generateDefaults`) |
| **StudentService** | `POST /api/student/pin` | `setStudentPin` | Change PIN |
| **StudentService** | `POST /api/student/subjects/rename` | `renameStudentSubject` | Renames across profile, topics, exams, tasks |
| **StudentService** | `GET /api/student/memories` | `listStudentMemories` | Levi's saved memories |
| **StudentService** | `DELETE /api/student/memories/[id]` | `forgetStudentMemory` | Remove one memory |
| **StudentService (auth)** | `/api/auth/{profiles,pin,logout,me}` | auth helpers | PIN login & session cookie (never reachable from Levi) |

Not domain services: `/api/ai/*` (agent chat, sessions, feedback, note-helper) and `POST /api/errors/client` (error logging).

## 9. Decided
- Setting a day to `rest` (or any day, commitment or rule change that can move tasks) triggers the engine: it proposes, the student chooses, then `schedule` applies it.
- `generateDefaults` runs on login and after any relevant change. No scheduler.
- Deleting a topic cascade-deletes its tasks.
