# 00 Overview

Start here. This is the target design for the study planner (Levi). It is implemented in `study-planner/`. If the two disagree, fix whichever is wrong.

## The seven parts

```text
        student                                    Levi (Gemini)
           |                                           |
           v                                           v
   07 PAGES  ---- 05 LAYOUTS ---- 04 COMPONENTS ---- 06 AGENT TOOLS
                        \               |               /
                         \              v              /
                          +----- 02 SERVICES ---------+
                                       |
                    +------------------+------------------+
                    v                                     v
        03 SCHEDULING ENGINE                       01 DATA MODEL
        (pure rules and solver)                    (tables and types)
```

| # | Doc | Answers | One line |
|---|---|---|---|
| 01 | [data-model](01-data-model.md) | What do we store? | Student, topic, exam, task (4 kinds), day, commitment, rule, memory. Capacity in minutes, sessions `normal` / `extended` / `max`. |
| 02 | [services](02-services.md) | Who may read or change what? | 6 services. The engine runs only on a short list of triggers (Levi; exam create, date or topics; day type, session or new commitment). Everything else is a plain edit. |
| 03 | [scheduling-engine](03-scheduling-engine.md) | How are dates chosen? | `propose` then `schedule`. Hard rules, soft rules, a placement ladder, a cost-based solver, at most 3 options. |
| 04 | [components](04-components.md) | What can the UI show? | 9 components. Props are references, never data. |
| 05 | [layouts](05-layouts.md) | How is it arranged? | 5 layouts: `default`, `single`, `side_by_side`, `stacked`, `modal`. |
| 06 | [agent-tools](06-agent-tools.md) | What can Levi do? | 12 tools. Levi reads, asks the engine, shows a screen. It never writes the schedule. |
| 07 | [pages](07-pages.md) | Where does the student go? | Home, Calendar, Exams, Notes, Profile, Sign in. |

Source for durations and exam behaviour: [adaptive-study-scheduling-rules.md](../adaptive-study-scheduling-rules.md). It is the input to 01 and 03.

## Where to look for what

| If you want to know... | Read |
|---|---|
| a column, a task kind, a day type | 01 |
| why a task landed on a day, or why there is no room | 03 |
| which function changes X | 02 |
| what a screen contains, or which component to add | 04, 05 |
| what Levi may call, and what it must not do | 06 |
| which pages exist | 07 |
| test scenarios for students | `docs/student-scenarios.md` |

## Rules that hold everywhere

1. **Code decides, Levi suggests.** Dates, minutes, rules and validation are code. Levi supplies intent, topic names and words.
2. **The engine runs only on a short list of triggers:** Levi calls it; an exam is created, its date changes, or its topics change; a day type or session or a new commitment is set (it proposes moves only if tasks must leave that day, otherwise it saves silently). Levi never writes. Everything else (tasks, drags, bulk moves, done, delete, notes, remarks, profile) is a plain edit that checks only the hard rules. See [02-services.md](02-services.md).
3. **No override flag, no pinning, no minutes typed by the student.** The one exception is `direct: true` on `propose`, used only when the student insists (06-agent-tools).
4. **Props are references, never data.** A component loads its own data, so Levi cannot show a wrong number.
5. **Plain text from Levi.** No HTML. At most one emoji.
6. **Every table is scoped by `profile_id`.** The server never computes "today"; the client sends it.
7. **Built for 14 to 16 year olds.** One clear action per screen, no tuning controls.

## Open items (all docs)

| Doc | Item | Working assumption |
|---|---|---|
| 01 | Does a day's session include homework and vocab? | Yes. A school day with homework is that homework (added by the student) + vocab + about one topic; a second topic needs `extended`. |
| 01 | How far ahead are default vocab tasks generated? | Until the last exam date, at least 14 days, topped up on login. |
| 01 | Deleting a generated vocab task | Gone for that day only. |
| 07 | A `/calendar` page | Add it. |
| 07 | Phone navigation | Five items: Home, Calendar, Exams, Notes, Profile. |
| 07 | After adding or editing an exam | Plan options open in a `modal` over the Exams page. |
| 07 | Adding a student rule | Through Levi only; no form. |

## Suggested order to build (done, kept for history)

1. **Engine core** (03): minutes and sessions, `kind`, hard and soft rules, `propose` without override. Pure code with unit tests, no UI change.
2. **Data model** (01): migrate `study_items` to `task`, add `kind`, `session`, `language`, drop `pinned` and `max_slots`, add default vocab generation.
3. **Services** (02): move route logic into `server/services/`, one service at a time.
4. **Agent tools** (06): replace three propose tools with `propose`, add `get_setup` and `show_screen`. Update the evals.
5. **Components and layouts** (04, 05): merge components, introduce `Screen` and the resolver.
6. **Pages** (07): `/calendar`, then the thinner Exams, Notes and Profile pages.

Each step ends with `npm test`, `npx vue-tsc -b --noEmit` and the `verify` skill.

## Archive
Older documents are in `docs/archive/`: the first specification, the design review log, and earlier designs for swap, personalised UI and Levi evaluation. They are history, not guidance.
