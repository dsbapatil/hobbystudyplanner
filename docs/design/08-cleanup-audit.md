# 08 Cleanup audit (draft for review)

Goal: one clean, legacy-free core (services, APIs, components, layouts), a UI that works and suits 14-16 year olds, then Levi. Nothing in this document has been changed in code yet. Counts come from reading `study-planner/` on 2026-12-18, including the uncommitted API refactor in the working tree.

## 1. Findings

### 1.1 APIs (30 routes)

| Group | Routes | Verdict |
|---|---|---|
| Schedule (the core) | `agenda/propose`, `agenda/schedule` | Keep. These are the two write paths for anything that moves the schedule. |
| Resource writes | `tasks` (POST), `tasks/[id]` (PATCH, DELETE), `topics/[id]` (PATCH, DELETE), `exams/[id]` (DELETE) | Keep, but check each against propose/schedule: a task or topic edit that can move other work should go through propose, not a bare PATCH. |
| Reads not yet called by the UI | `agenda` GET, `calendar/setup` GET, `exams` GET, `topics` GET, `student/memories` GET | Keep. They are in the new design (`02-services.md`) and will be used later. The UI loads through `init` for now. Not legacy. |
| Bootstrap | `init` GET | Keep, but it also writes (tops up default tasks, parks overdue items). A GET that writes is surprising: split into a read plus an explicit "refresh day" call. |
| Auth | `auth/profiles` (GET, POST), `auth/pin`, `auth/me`, `auth/logout` | Keep. |
| Profile | `student` GET/PUT, `student/pin`, `student/subjects/rename`, `student/memories/[id]` DELETE | `student/pin` (change PIN) sits next to `auth/pin` (log in): rename to `auth/pin/change`. `memories` and `subjects/rename` are agent-era features: decide in section 3. |
| Agent | `ai/copilot`, `ai/feedback`, `ai/note-helper`, `ai/sessions` (3) | Leave untouched until the agent phase. |
| Telemetry | `errors/client` | Keep. |

### 1.2 Services (7 files, small)

`agenda`, `calendar`, `engine`, `exam`, `student`, `topic`, `index`. The naming is mixed (`getAgenda`, `proposeAgenda`, `listExams`, `forgetStudentMemory`, `renameStudentSubject`). Target is one verb set per resource: `list`, `get`, `add`, `update`, `remove`, plus `propose` and `schedule` on the engine. `server/utils/` holds three PIN files (`pin.ts`, `pin-auth.ts`, `session.ts`) plus `middleware/pin.ts`: one auth module would do.

### 1.3 Components and pages

- 13 components plus 3 widgets, 6 pages, no `layouts/` folder; `app.vue` (209 lines) carries the shell and modals.
- `usePlanner.ts` is 859 lines with about 87 top-level functions: it is the real legacy hotspot (state, API calls, modal wiring and agent chat mixed together). `CornerAssistant.vue` (894 lines) is the second.
- `NoteDiagramBlock.vue` and `NoteFormulaBlock.vue` are internal sub-components of `TaskBookCard.vue` (used by kids to insert/edit formulas and diagrams without raw LaTeX/Mermaid).
- Agent-driven, safe to park until the agent phase: `CornerAssistant`, `SurfaceRenderer` (the home page renders through it), `DailyCheckinCard`, `ValMascot`.
- Pages are thin (9 to 32 lines) except `pin.vue` (233): good.

### 1.4 Engine (for reference)

Tested and stable (597 tests pass). Open gaps from the design review stay open: `NEEDS_DATES` never returned, no `over_capacity` warning, vocab with no day is deleted rather than blocked, homework never moves to relieve a day, rest day on an exam eve is not refused.

## 2. Target architecture (decided)

Two independent parts.

**Core app (no agent code):**
1. Register a student and log in (`auth/*`, `student`).
2. Add, update, delete: exams, subjects, topics, notes, agenda tasks (`exams`, `subjects`, `topics`, `tasks`, with notes as part of a topic), plus the read routes already in `02-services.md`.
3. Creating an exam and adding or changing its scope (topics, dates) goes through the engine: `agenda/propose` to get options, `agenda/schedule` to apply the chosen one. Single-row edits that cannot move other work (text, minutes, done) stay direct.
- Services: `engine`, `student`, `exam`, `subject`, `topic`, `task`, `calendar`; verbs `list`, `get`, `add`, `update`, `remove`, plus `propose` and `schedule`.
- UI: one `default` layout, pages Today, Calendar, Exams, Notes, Me; `usePlanner` split into `useSchedule`, `useSession`, `useNotes`. Kids first: one primary action per screen, plain English and Dutch, phone width first.

**Agent module (Levi), complete and independent:**
- Owns its own memories, context, sessions, prompts, tools, skills and their routes (`ai/*`, `student/memories`), its own UI (corner assistant, check-in card, mascot, surface renderer) and its own tests.
- Talks to the core only through the same services and the engine (`propose`, `schedule`), never through UI code. The core runs with the module switched off.

## 3. Decisions

1. Unused GET routes: keep, they belong to the new design (`02-services.md`).
2. Memories: agent module. `subjects/rename` becomes core subject management.
3. Notes: core, part of topics.
4. Date-moving edits and exam scope changes: through propose and schedule.
5. Agent UI: moved out of the core UI into the agent module; the core is cleaned first, Levi afterwards.

## 4. Next steps

1. Move memories out of `StudentService`/`student/*` into the agent module (route stays under the agent's namespace).
2. Add `subject` service and routes (list, rename, delete) and check topics, notes and tasks have the full set.
3. Wire exam create and scope add/update through propose then schedule in the UI (`ExamManager`).
4. Extract the agent UI and `usePlanner`'s agent chat into the agent module; split `usePlanner`; add the `default` layout.
5. Kids-first pass at phone width, English and Dutch.
