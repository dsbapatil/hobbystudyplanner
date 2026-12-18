# 02 Services

Builds on [01-data-model.md](01-data-model.md). Engine details are in [03-scheduling-engine.md](03-scheduling-engine.md).

A service is a set of plain functions in `server/services/<name>.ts` (`student`, `topic`, `exam`, `calendar`, `agenda`, `engine`, plus `direct` for plain saves). Routes, Levi's tools and tests all call the same functions, and every call returns `{ ok: true, data } | { ok: false, error: <code> }`. Error codes are stable (`in_past`, `after_exam_deadline`, `homework_window`, `rest_day_homework`, `agenda_changed`, `bad_pin` ...) and the UI translates them.

## 1. The rules

1. **The engine (`propose`, then `schedule`) runs only when:**
   - Levi the agent calls it.
   - An exam is created, its date changes, or topics are added or changed for it.
   - A day type or session, or a new commitment, is set. The engine proposes moves only if tasks must leave that day; otherwise it saves silently.
2. **Everything else is a plain list, get, add, edit or delete** that checks the hard rules only (never in the past, prep before the exam, homework inside its window, 240 min per task, `rest_day_homework`). No options, no soft rules.
3. **The app never creates homework.** Only the student adds it. The "Homework today?" card reminds them on school days that have none. Default vocab tasks are still generated.
4. **A day with unfinished homework cannot become a rest day.** The error is `rest_day_homework`: the student must finish or remove the homework first. Finished homework does not block.

Soft rules (session length, `never`/`avoid`/`prefer`, subject grouping) are applied by the engine only. There is no override flag and no pinning.

## 2. Things, operations and the engine

| Thing | Operations | Engine? |
|---|---|---|
| Exam: create, date change | add, change date | yes |
| Exam: title, subject, color | edit | no |
| Exam: delete | delete (unfinished tasks go, finished stay as history) | no |
| Topics for an exam | add or change | yes |
| Topics and notes | list, add, rename, edit note, delete | no |
| Tasks | list, add, edit, done, delete, move to another day, bulk add, bulk move | no |
| Day type or session | set | yes, proposes only if tasks must leave that day |
| Commitment: add | add | yes, same rule |
| Commitment, rule: delete | delete | no |
| Rule: add | only through Levi (validated by the rule parser) | yes |
| Day remark | set | no |
| Profile (name, languages, settings, PIN, subject rename) | get, update | no |
| Levi's schedule requests | `propose`, `schedule` | yes |

Default vocab tasks are topped up by `GET /api/init`; overdue homework and vocab are parked as `spillover` there. No homework is generated.

## 3. Endpoints

All under `server/api/`. Each is a thin zod-validated wrapper over a service.

**Engine**
- `POST /api/agenda/propose`: up to 3 options, writes nothing.
- `POST /api/agenda/schedule`: re-checks the agenda, applies the chosen option in one transaction.

**Agenda and tasks**
- `GET /api/init?today=`: bootstrap snapshot, tops up vocab, parks overdue.
- `GET /api/agenda`: days, tasks and exams for a range.
- `POST /api/tasks`, `PATCH /api/tasks/[id]`, `DELETE /api/tasks/[id]`: add, edit (date, text, done), delete.
- `POST /api/tasks/batch`: bulk add (max 50).
- `PATCH /api/tasks/move`: bulk move to one day (max 100).

**Exams**
- `GET /api/exams`
- `PATCH /api/exams/[id]`: title, subject, color only.
- `DELETE /api/exams/[id]`

**Topics**
- `GET /api/topics`, `POST /api/topics`, `PATCH /api/topics/[id]`, `DELETE /api/topics/[id]`

**Calendar**
- `GET /api/calendar/setup`: rules, commitments, day overrides, languages, settings.
- `PATCH /api/calendar/days`: day remark only (type and session go through propose and schedule).
- `DELETE /api/calendar/commitments/[id]`, `DELETE /api/calendar/rules/[id]`

**Student and auth**
- `GET /api/student`, `PUT /api/student`, `POST /api/student/pin`, `POST /api/student/subjects/rename`
- `/api/auth/{profiles (GET, POST), pin, logout, me}`: PIN login and session cookie, never reachable from Levi.

**Not domain services:** `/api/ai/*` (chat, sessions, feedback, note-helper, memories) and `POST /api/errors/client`.
