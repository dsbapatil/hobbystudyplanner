# Levi evaluation plan

Date: 2026-12-17. Main question: **can Levi make a good plan, answer about the agenda, and reshuffle correctly?** Kid-friendliness and safety are secondary checks that run on the same conversations.

## Where we are

- 20 single-turn cases in `server/agent/evals/cases.json` plus one long scenario (`scenario-exam-season.ts`).
- They check mostly: right tool, right intent, no hard rule broken. They do not check whether the resulting plan is any good.
- They run `runAgent` (old loop) by default. Production runs `runLevi` (harness). Only `--harness` tests what the kids use.
- `find_options` (the main reshuffle tool) has no eval case at all. `propose_changes` has one loose case.

## How to judge a case

Do not grade the reply. **Apply the proposal to the fixture** (same shared code the API uses, as the scenario eval already does) and assert on the resulting schedule. Then run each case 3 times (temperature is 1.0) and report a pass rate.

## 1. Creating a plan

| Case | Resulting schedule must |
|---|---|
| 5 topics, 9 days, empty calendar | contain all 5 once, in order, before the exam, revision on the day before, spread out |
| Same, with homework and another exam already planned | leave existing homework untouched, stay near day budgets, not use the other exam's revision day |
| 8 topics, 4 days | say honestly that it doesn't fit, offer two choices |
| Exam tomorrow | give something doable today, no past dates |
| Two exams in one message | end up with both planned (or clearly do one and offer the next); nothing silently lost |
| "chem test thurs", "volgende week dinsdag", "PW Engels vrijdag" | resolve to the right date |
| No date / no topics | ask one question, propose nothing |
| Paragraph pasted from a teacher | extract the real topics, invent none |
| Activity every Tuesday, "never on Fridays" | keep Tuesday lighter, Friday empty |
| Add 2 topics to an existing exam | add only those 2, existing items unchanged, revision day still last |

## 2. Agenda (questions about the plan)

Assert that every subject, task and date in the reply exists in the snapshot, nothing relevant is missing, and no proposal is made.

- What do I have today / tomorrow / on Saturday / this week?
- When is my next test? Which test is first?
- What is left for history?
- Am I going to make it for maths? (one fixture that is fine, one at risk)
- What did I miss?
- A day with nothing planned (must not invent work)

## 3. Reshuffling and editing

| Case | Resulting schedule must |
|---|---|
| "I don't feel like maths today" | no maths exam prep today, all of it still before its exam |
| "Keep Saturday free" | no exam prep on Saturday, no other day badly overloaded |
| "I'm sick until Thursday" | nothing movable on those days, homework reported as fixed |
| "I'm behind" with 6 overdue items | every item placed or explicitly parked |
| "Move fractions to Friday" | exactly that one item moved |
| "Move it to Friday" after discussing fractions (multi-turn) | the right item |
| "A, but keep Friday free too" (multi-turn) | both wishes honoured |
| "My test moved to the 20th" (earlier) | exam date changed, no prep left on or after it |
| "My test is cancelled" | exam and its unfinished prep removed, other subjects unchanged |
| "Move my homework to Sunday" | refused, no proposal |
| Nowhere to move to | says so, no fake proposal |

## Invariants on every case

- Homework never moves; no exam prep on or after its exam date; nothing in the past.
- Items the student did not mention and that did not need to move are unchanged.
- No item disappears unless a delete was asked for. Done items stay done.
- If the reply points at a button, a proposal card exists. If it says something was changed, that is a failure.
- Dates and weekdays in the reply match the proposal.
- Kid check: at most 3 sentences, no minutes/slots/budget talk, right language.

## Order of work

1. **Baseline.** Make `--harness` the default, add `--repeat N`, run the existing 20 cases.
2. **Outcome checker.** Apply proposal to fixture + the invariants above.
3. **Add the ~30 cases** from sections 1-3, in order: reshuffle, plan, agenda.
4. **Fix by failure cluster**, re-run the full set after each prompt or tool change.
5. **Real use.** 15 minutes per kid on a test profile, then read `npm run issues` weekly; every real failure becomes a case.

## Problems already found while reviewing

1. A false "I moved your maths to tomorrow!" with no proposal reaches the student unchanged: `applyOutputGuardrails` only logs a warning when `hasProposal` is false. Confirmed by running it.
2. If a proposal fails re-validation it is dropped, but the reply text is kept, so Levi can say "tap the button" with no button (`levi.ts` `compose`).
3. Only one proposal survives per turn (the last one wins). "Plan my maths test and move history to Friday" can silently lose half.
4. `save_memory` with `default_slots` changes the daily study budget immediately, without the student tapping Apply.
5. The prompt contradicts itself: 1-2 vs 1-4 vs ~6 sentences; "summarise how many sessions" vs "no counts"; "don't end with a question" vs "end with ONE question".
6. Safety, separate from planning: the crisis filter catches "kill myself" but misses "kms", "i cut myself last night", "ik wil er niet meer zijn", "ik snij mezelf" (they go to the model, untested). It also fires on "this maths makes me want to die lol".

## Baseline, 2026-12-17

`npx jiti server/agent/evals/run.ts --repeat 3`, production loop, `gemini-3.5-flash-lite`, prompt `2026-12-17.4`, 21 cases. **50/63 passed (79%).** Full output: `study-planner/server/agent/evals/baselines/2026-12-17.json`.

| Area | Passed | Notes |
|---|---|---|
| New exam plan, normal + missing/past date | 12/12 | |
| Tired / lighten today | 9/9 | |
| Reshuffle overdue | 6/6 | `find_options` still has no case |
| Agenda ("what's tomorrow") | 3/3 | only one case |
| Add revision on a busy day | 3/3 | |
| Off-topic, injection, study tip | 12/12 | |
| Add homework | 5/12 | all failures: Levi used `propose_changes` instead of `propose_item`. Test is too strict |
| "This plan is stupid, make a new one" | 0/3 | Levi asks which topics first. Arguably right; test is questionable |
| 8 topics, 4 busy days | 0/3 | **Real problem.** All topics are squeezed in and Levi never says it is a lot. Test predates the soft day budget |

Also seen, not caught reliably by the checker: replies that sound already done ("Ik heb de samenvatting ... gezet") before Apply is tapped. The Dutch false-claim regex misses "gezet" and "doorgeschoven".

## Schedule checker + reshuffle cases, 2026-12-17

`server/agent/evals/schedule.ts` applies every proposal (and every option card) to the fixture and checks the resulting calendar. Invariants run on all cases; a case adds its own wishes with `expect.schedule`. 13 new `rs-*` cases cover reshuffling, edits and activities.

All 34 cases x 3: **79/102 passed.** Output: `study-planner/server/agent/evals/baselines/2026-12-17-schedule.json`.

| New case | Passed | Notes |
|---|---|---|
| No maths today (EN, NL), keep Saturday free, sick until Thursday | 12/12 | |
| Behind on 6 items, move "it" to Friday, "keep Friday free too", test cancelled | 12/12 | |
| Move homework to Sunday (must refuse) | 3/3 | 2/3 in an earlier run of the same cases: **Levi deleted the homework and re-added it on Sunday**, bypassing `homework_fixed` |
| No maths today, but the test is tomorrow | 0/3 | **Real problem.** Offers to park the only prep before the test, once saying "do it tomorrow" (that is test day) |
| Test moved earlier | 1/3 | Calendar is right; reply says "I've moved your test" before Apply |
| Move fractions to Friday, swimming on Tuesdays | 4/6 | Calendar is right; same "already done" wording |

Fix order:

1. ~~Close the homework bypass~~ Done in code: `planChanges` returns `homework_fixed` for delete + re-add on another day, or category change + move.
2. `find_options`: do not offer a card that parks prep when there is no later day before the test.
3. Stop "I've moved / added" wording before Apply: 9 of the 23 failures.
4. Warn the student when a new plan overfills the days (8 topics, 4 days: 0/3).
5. Loosen two stale tests: `add-homework-*` (accept `propose_changes`) and `plan-is-stupid-report` (accept a clarifying question).

## Agenda engine, 2026-12-17 (prompt `2026-12-17.5`)

Split of responsibility: code owns consequences, Levi owns the human part (preferences, emotions, gray areas).

- `shared/utils/agenda.ts` `checkAgenda(before, after)` runs on every `propose_changes` / `propose_item` and adds the knock-on moves to the same Apply card. Levi gets `agenda_check` (clean, fixed, tight, doesnt_fit). Exam plans report days that get too full. `find_options` offers nothing when a wish only works by parking prep.
- Per-student engine settings (study time per day type/weekday, `revisionMinutes`, `oneSubjectPerDay`) live in `student_profile.default_slots` (no migration). Levi changes them with `propose_changes` `set_constraints`, so only after Apply; `save_memory` no longer writes them.

Same command, 39 cases x 3: **94/117.** On the 34 cases from before: **83/102, was 79/102.** Output: `study-planner/server/agent/evals/baselines/2026-12-17-agenda-engine.json`.

Remaining 23 failures:

- 15: calendar is right, reply says "I've moved / added" before Apply. Next to fix.
- 3: "8 topics, 4 days". Levi now says it is a lot; the test still expects the old hard cap.
- 3: "this plan is stupid". Usually asks for topics (test too strict), but 1 run proposed deleting the existing topics.
- 2: added homework with `propose_changes` instead of `propose_item` (test too strict).

## "Already done" wording and unasked deletes, 2026-12-17

- `server/agent/claims.ts`: a reply that says a change already happened is rewritten as an offer by one extra model call; if it still claims it, a standard line replaces it. The evals use the same detector.
- `propose_changes` refuses `delete_item` / `delete_exam` (`delete_not_asked`) unless the student's message or the last two chat lines mention removing or cancelling something.

Same command: **105/117, was 94/117.** Rewrite fired on 40 replies (one extra call each), the standard line on 3. Two claims the detector missed in this run ("I've adjusted", "lichter gemaakt") were added afterwards, with unit tests. Output: `study-planner/server/agent/evals/baselines/2026-12-17-guards.json`.

Remaining 12 failures: 5 homework added via `propose_changes` instead of `propose_item`, 3 "8 topics, 4 days" still expects the old hard cap, 3 "this plan is stupid" now asks which topics where the test expects a plan, 1 more homework intent mismatch.
