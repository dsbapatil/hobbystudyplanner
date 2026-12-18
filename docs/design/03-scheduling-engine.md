# 03 Scheduling engine

Status: DRAFT for review. Numbers and rules come from `adaptive-study-scheduling-rules.md` (the source for durations and exam behaviour). Data in [01-data-model.md](01-data-model.md), callers in [02-services.md](02-services.md). The algorithm itself is the existing solver in `shared/utils/replan.ts`, `day-score.ts` and `engine.ts`, kept and extended.

## 1. What the engine is

A set of pure functions in `shared/` with no DB, clock or randomness. Same input, same output.

```text
propose(snapshot, request, params?)  -> { status, options[] }     writes nothing
applyOption(snapshot, option)        -> validated list of changes  (schedule() writes them)
defaultTasks(snapshot, horizon)      -> vocab tasks to create (never homework)
```

Gemini never schedules. It can draft an exam's topic list; code decides every date.

## 2. Numbers

| Thing | Minutes |
|---|---|
| Homework | 80 |
| Vocab | 10 |
| Exam prep, one topic | 40 |
| Revision | 80 |
| Normal session: school day / weekend, vacation, holiday | 130 / 170 |
| Extended session (school days, near exams) | 170 |
| Day before an exam | 170 |
| Maximum, last resort | 240 |

All are defaults in `student.settings` and the code reads them from there, not from constants.

Day capacity = session length of that day minus its commitments. Day load = sum of the pending tasks' `est_minutes`. A rest day has capacity 0.

## 3. Rules

**Hard** (never broken, by any operation):
1. Nothing in the past.
2. `exam_prep` and `revision` strictly before the exam; `revision` exactly on the day before it.
3. Homework only inside its window: from its school day's evening up to the day before the next school day.
4. Vocab for a language only up to and including that language's exam date.
5. One task at most 240 minutes. No task kinds that do not exist (`next_day_prep` is gone).

**Soft** (only the engine applies them; options never break them):
1. Stay within the day's session. Escalate only when needed (section 5).
2. Nothing on a rest day. Vocab moves inside its window. A day with unfinished homework cannot become a rest day (`rest_day_homework`), so homework never has to leave one.
3. Student rules (`never`, `avoid`, `prefer`, section 7).
4. One subject per day: keep a subject's topics together, avoid alternating subjects inside a day (Biology / Physics / Biology / Physics days, not every day mixed).
5. The day before an exam is that exam's revision day: no other subject's exam prep on it.
6. Keep an exam's topics in their original order.
7. At most one vocab task per day; spread each language evenly.

How good a day is for a task is decided in one place, `shared/utils/day-score.ts`, as a penalty. Lower is better.

## 4. Requests the engine handles

Every request is a list of changes. The engine finds a complete answer for all of them.

| Request | What is placed or moved |
|---|---|
| add exam / change scope | the exam's topics, plus its revision on the day before |
| change exam date | unfinished exam tasks of that exam |
| add exam-prep task, with or without a date | that task |
| set a day to `rest` | everything on that day that is not allowed there moves off it. This runs the engine: options only if tasks must leave the day, otherwise it saves silently. Refused with `rest_day_homework` while unfinished homework is on that day. |
| set a day `school`/`weekend`/`vacation` | homework windows and session length change; tasks that no longer fit are moved (options only if something must move) |
| add commitment | capacity shrinks; overflow moves |
| set / remove a rule | tasks now breaking a `never` rule move |
| `params` (one request only, never saved) | excluded dates, weekdays, max minutes per day |

The engine runs only on the triggers in [02-services.md](02-services.md) section 1. Dragging, bulk moves, done, delete and other direct edits do not come here.

## 5. Algorithm

### 5.1 Placing new tasks (rules doc section 4)

For each task to place, in the exam's topic order, build candidates in this order and stop collecting once enough good ones exist:

1. **Empty slot.** A day where the task fits in the remaining session, preferring days that keep the subject together. If the student gave a date, that date first.
2. **Move something.** If no day fits, find an existing movable task that can go to another allowed day and frees room. Prefer moving tasks of subjects with later exams.
3. **Extend** a school-day session to 170. Choose days near the exam, working backwards from it.
4. **Maximum** 240, only if nothing above works. Weekends and holidays before school days. Always shown in the option so the student sees the cost.
5. If nothing works:
   - **No date given:** no proposal. Status `NEEDS_DATES`: the engine says there is no room and asks the student for dates (or what to drop). It does not guess.
   - **Dates given:** the request is followed as asked, as a single option flagged as over capacity. This is the one place an option may break a soft rule; hard rules still hold.
   - **Homework or vocab with no allowed day in its window** (e.g. all rest days): `BLOCKED` with the reason.

With a requested date, two groups of options: keep that date (steps 1, 2, 3 in order), and other dates (the same ladder on other days).

### 5.2 Knock-on moves (the solver)

After tasks are placed, the engine searches for a complete schedule where nothing is left broken. This is the existing hill-climbing solver:

1. **Movable set:** pending exam-prep tasks of future exams. Homework moves only inside its window. Everything else (done tasks, revision, tasks the engine was not asked about) stays.
2. **Allowed days per task:** from today to the day before the exam, minus days that break a hard rule or a `never` rule, or are excluded by `params`.
3. **Start:** current dates, or the nearest allowed day where they are no longer allowed.
4. **Cost** = penalties for: minutes over the day's session, uneven days, subjects mixed on a day, each moved task and how far it moved, topics out of order, another subject's revision or exam day, student `avoid` / `prefer` matches, and a very large penalty for anything left unplaced.
5. **Steps** tried per task: move to a nearby allowed day, swap with a later task, or cascade (push to the next allowed day and push whatever overflows there, up to 12 hops). Keep the cheapest improvement, repeat until nothing improves or 150 rounds.
6. **Three styles** run with different weights: `balanced`, `least_change` (a move is expensive), `light_days` (overload and uneven days are expensive). Identical results collapse into one.

### 5.3 Result

At most 3 options (2 to 3 when there are that many different ones; fewer when the rest would be identical or worse), one marked recommended by the engine: the lowest-cost `balanced` result that uses neither `extended` nor `max`, otherwise the cheapest. When Levi calls `propose`, it receives all options and says which it recommends to the student, so the agent decides the recommendation in conversation. The UI card shows the engine's pick. Each option lists the requested changes first, then the knock-on moves, and reports its cost: affected days, extra minutes, tasks moved, whether it uses `extended` or `max`.

```ts
interface ProposeResult {
  status: 'CONFIRM' | 'OPTIONS' | 'NEEDS_DATES' | 'BLOCKED'   // CONFIRM: one option, nothing else moves
  options: Option[]                           // max 3
  blocked?: { reason: UiText; hint?: UiText }
}
interface Option {
  id: string
  recommended: boolean
  changes: ProposedChange[]                   // requested, then impacted
  impact: { affectedDays: IsoDate[]; additionalMinutes: number; moved: number; usesExtended: boolean; usesMax: boolean }
}
```

`schedule` applies one option as is. It re-checks the hard rules and the agenda fingerprint before writing.

## 6. Default tasks (vocab)

`defaultTasks` runs on login and after any change to days, exams, languages or settings. It only adds what is missing and never writes into the past.

- **Homework:** never generated. Only the student adds it (80 minutes by default). Its window is that evening to the day before the next school day: Friday's homework can be done Friday, Saturday or Sunday and not on Monday. Overdue homework becomes `spillover`. The "Homework today?" card reminds the student on school days with no homework.
- **Vocab:** one per generated day, 10 minutes. `language` is the next in the rotation of `student.vocab_languages` (EN; EN, NL; EN, NL, FR ...). A language stops after its exam date. A language without an exam continues to the horizon. Overdue vocab becomes `spillover`. This is the only vocab the app plans: an exam's plan holds only the topics the student listed (a topic about vocabulary is a normal topic) plus its revision.
- **Horizon:** until the last exam date, at least 14 days ahead.

If vocab or student-added homework no longer fits a day, the engine may move it inside its window like any other movable task.

## 7. Rule expressions (student rules)

A rule is an action and a condition, checked for a task on a candidate day:

```text
<never | avoid | prefer> : <condition>
```

`never` removes the day, `avoid` scores it worse, `prefer` scores it better. Operators: `== != < <= > >= and or not`. Nothing else.

| Variable | Meaning |
|---|---|
| `task.subject`, `task.topic` | strings |
| `task.kind` | `homework`, `vocab`, `exam_prep`, `revision` |
| `task.minutes` | estimate |
| `day.date`, `task.date` | candidate date, task's own date |
| `day.weekday`, `day.type` | `mon`..`sun`; `school`, `weekend`, `vacation`, `rest` |
| `day.session` | `normal`, `extended`, `max` |
| `day.minutes` | load on that day including this task |
| `day.subjects`, `day.exam_subjects` | distinct subjects that day |
| `day.days_from_today`, `day.days_to_exam` | `1` = the day before the exam |

Levi writes the expression, code validates it (known variables and operators only), and the student sees it as a sentence in their language. Examples:

```text
"no Maths on Fridays"       never:  task.subject == "Maths" and day.weekday == "fri"
"max 30 min on Wednesdays"  never:  day.weekday == "wed" and day.minutes > 30
"Physics at the weekend"    prefer: task.subject == "Physics" and day.type == "weekend"
```

The built-in hard rules in section 3 are code, not student rules. The built-in soft rules in section 3 are the engine's defaults. A student rule never needs to repeat them.

## 8. What changes from the current code

| Area | Change |
|---|---|
| Day budget | `max_slots × 40` becomes session minutes (130 / 170 / 170 / 240) |
| Categories | `category` becomes `kind`; `next_day_prep` removed; revision is explicit |
| Homework | no longer fixed to its date; moves inside its window |
| Vocab | a task kind with a language and a rotation, not a name match |
| `pinned` | removed. The replan solver and auto-parking no longer skip pinned items |
| Override | removed from `propose` and `schedule` |
| Options | never contain a rule-breaking request. Today the request as asked is always an option, with warnings |
| Escalation | new: `extended` then `max` as explicit steps with a flag in the option |
| Kept | `replan.ts` cost search and three styles, `day-score.ts`, `agenda-rules.ts`, fingerprint check in `schedule` |

## 9. Decided
- A rest day takes nothing. Vocab moves inside its window; if no allowed day exists the request is `BLOCKED` with the reason. A day with unfinished homework cannot become a rest day (`rest_day_homework`).
- The day before an exam holds that exam's revision plus any homework and the default vocab, and no other exam prep.
- The engine marks a recommended option (lowest-cost without `extended` or `max`). When called by Levi, Levi decides what to recommend.
- At most 3 options.
- No room at all: without dates, `NEEDS_DATES` (no proposal); with dates, the request as asked, flagged as over capacity.
