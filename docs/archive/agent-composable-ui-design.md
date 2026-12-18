# Agent-Personalised UI (Postures + Scope) — Design Proposal

Status: **PROPOSED** (not built). Extends spec §3 (widget catalog, surface resolver) and design-review §G (agent tools).
Revision 3: refines **curated postures + focus scope** around real 14–16 year old student life (from [student-scenarios.md](student-scenarios.md)) — calm, simple, zero-anxiety: no timers/countdowns, no tutoring/quizzing, no heavy analytics/reflection; adds `next_step`, streak-safe `rest_day`, 1-tap Light/Rest day & quick chips, Exam Week awareness, an overdue escape hatch, `swap_item`, and splitting big tasks. Free composition remains deferred (section 11).

Goal: the standard layout stays the calm default. The agent can **adapt the view to the student's situation** by choosing a posture (a curated, tested layout) and a scope (which date, subject or exam to spotlight), with a short reason. Rules keep the safety net; the agent chooses inside it.

## 1. Current state (validated against code)

| Area | Today | Gap |
| :--- | :--- | :--- |
| Layout | `LAYOUT` table in `shared/utils/surface.ts`: 5 modes, each a fixed widget list | Agent can only pick 3 of the modes |
| Agent control | Modes `normal_day` / `behind_schedule` / `exam_planning`; `show_widget` navigates (view, date, task notes, exam wizard) | No calm "focus" view, no exam spotlight, no scoping |
| Widget API | Widgets read `usePlanner()` globals. Only `ExamProgressCard` takes props | Cannot scope a checklist or calendar to one subject/exam/date |
| Situations | Overdue, day full, day complete, weekend/vacation, exam draft | No reaction to tiredness, exam in 2-3 days, streak at risk, first run |

Keep: `SurfaceRenderer` renders any widget list; one pure resolver; agent output is validated before it reaches the UI; agent never writes data.

## 2. Principles

1. **Rules guard, agent personalises.** Overdue work, open decisions and full days stay deterministic. The agent only picks among allowed options.
2. **Spatial predictability.** Each posture is a fixed, tested layout. Buttons live in the same place every time. The agent never arranges widgets.
3. **Small agent output.** A closed enum, a few optional scope fields and a reason. Easy for Flash Lite to get right; trivial to validate.
4. **Every change explains itself.** A banner reason in the student's language, plus a visible scope chip (`Biology ×`).
5. **Always recoverable.** One tap returns to the default view.
6. **Same path for all triggers.** Agent output enters through `resolveSurface` like any other event.
7. **Rules first.** Obvious situations (exam in <= 3 days, exam week, rest day, day complete) are rule-driven and need no model.
8. **Calm and zero-anxiety.** No timers, no countdowns, no red urgency badges, and no guilt. Common states (one task, swap subject, light/rest day) are 1-tap controls — kids never have to negotiate with a chatbot just to have a lighter day.

## 3. Postures

A posture is a named entry in the `LAYOUT` table. Existing modes become postures; three are new (`focus`, `next_step`, `exam_focus`) plus rule-driven `rest_day`.

| Posture | Widgets (primary / secondary) | Set by | Agent can set |
| :--- | :--- | :--- | :--- |
| `normal_day` | checklist, capacity bar, quick-chips / calendar | rules (default) | yes (return to usual) |
| `focus` (new) | checklist only (compact), capacity bar; calendar hidden | agent or student | yes |
| `next_step` (new) | single task card (notes link, *Made progress* / *Done* / *Switch task*; **no timer**); calendar & other tasks hidden | agent or student | yes |
| `exam_focus` (new) | exam progress (or Exam Week multi-exam strip when 2+ exams are within 7 days, with confidence tag & *Finished this exam* handoff), scoped checklist / highlighted calendar | rules (exam <= 3 days or exam week) or agent | yes |
| `rest_day` (new) | calm rest card, optional light items only; streak protected | rules (0-slot rest day) or student 1-tap | no (agent proposes `day_off`) |
| `day_complete` | celebration, streak, tomorrow preview | rules | no |
| `behind_schedule` | reshuffle picker (decision) + calm "Just one task for now" escape hatch | rules | no |
| `exam_planning` | syllabus draft (decision) | rules / proposal | no |
| `vacation_mode` | calendar, capacity bar | rules | no |

Every posture except open decisions keeps a way back: the UI adds "Show my usual view" (human event `layout_reset`), the agent does not.

**1-tap day modes & quick chips (no chat needed):**
- On Today (and any calendar day), students can tap **Normal (3)** / **Light day (1)** / **Rest day (0, streak-safe)**, or mark a **multi-day range** (e.g. school trip, vacation).
- On Today, 3–4 humane quick chips trigger the same postures/actions directly: *Just one task* (`next_step`), *Swap subject* (`swap_item`), *Light / Rest day*.

## 4. Scope

Optional props on the existing widgets. All default to today's behaviour, so pages keep working.

```ts
interface SurfaceScope {
  focusDate?: IsoDate
  subject?: string        // filter checklist / calendar dots
  examId?: string         // filter checklist, highlight exam sessions
  spotlightTaskId?: number // single task shown in `next_step`
}
```

- `SurfaceState` gains `posture`-driven widgets (unchanged list shape) and `scope: SurfaceScope` plus `composed?: { reason: UiText; source: 'agent' | 'rule' }`.
- `TodayChecklist` takes `date`, `subject`, `examId`, `spotlightTaskId`. `CalendarGrid` takes `focusExamId`. `DailyCapacityBar` takes `date`.
- Whenever a scope filter is active, the UI shows a chip naming it with a clear (`×`) button. A filtered list never looks like an empty list.
- Scope never hides data: filtering is display-only and the chip is mandatory.
- **Partial progress:** tasks in `next_step` (and checklist) support **Made progress** in addition to **Done**, so slow progress or stopping halfway still counts as momentum without feeding perfectionism.

## 5. Agent contract

### 5.1 New tool `set_posture` (kind: ui)

```ts
set_posture({
  posture: 'normal_day' | 'focus' | 'next_step' | 'exam_focus',
  scope?: { focus_date?: IsoDate, subject?: string, exam_id?: string, spotlight_task_id?: number },
  reason: string            // <= 140 chars, student's language, shown in the banner
})
```

- Closed enum; unknown values are rejected with a clear tool error the model can read.
- `exam_focus` requires a valid `exam_id` (or defaults to the nearest upcoming exam); `subject` must match an existing subject; `spotlight_task_id` must match an existing incomplete item.
- The tool returns the accepted posture and scope, plus anything dropped, so the agent can explain honestly.
- The loop carries it as `uiAction.posture`; `agentReplySchema` gets a `posture` field. The model's final JSON never contains layout (same pattern as proposals).
- `show_widget` stays for navigation (view, date, task notes, exam wizard). Its `mode` argument is replaced by `set_posture` for the agent-settable postures.

### 5.2 Prompt additions

Short policy in plain rules (no widget catalog needed):

- Can't start / overwhelmed / "too much": `next_step` (pick one manageable task), warm and zero pressure. Even if overdue items exist, let them start one thing first instead of forcing a full reshuffle.
- Tired / low energy: `focus` or `next_step`, and offer `lighten_today` or `day_off` as a proposal. Warm, no guilt.
- Not in the mood for planned subject: propose `swap_item` using eligible candidates from `list_swap_candidates`.
- Student names a subject or exam ("just Biology", "I'm worried about Friday"): `exam_focus` or `focus` with that scope. Ground the reply in their own numbers (done vs left).
- Student says "show my usual view": `normal_day`.
- In flow / finished early: stay in `normal_day`, offer (as a proposal) to pull one item forward or enjoy free time.
- Open decision (`exam_planning`, active `behind_schedule` proposal): do not set a posture; rules own it.
- Setting a posture never saves anything and always needs a reason.
- Wellbeing guardrail: no diagnosis, suggest talking to a trusted adult for sadness or wanting to quit, never guilt-trip rest.

Coaching tone, tiredness detection and the choice of intervention stay with the agent. They are the main AI value; the layout is the output of that judgment, not the main task.

## 6. Resolver and validator

New field on the existing event: `{ source: 'agent', type: 'agent_intent', posture?: { posture, scope, reason } }`.

`resolveAgentIntent` handles `posture` after the existing branches:

1. **Decision open** (`exam_planning`, or user actively reviewing a `behind_schedule` reshuffle): ignore `posture`, keep the decision widget; at most update the banner.
2. **Overdue items exist:** `behind_schedule` remains the default rule, **except** `next_step` (and `focus`) is allowed as a calm escape hatch so an overwhelmed student isn't trapped behind a reshuffle wall before doing one task. Overdue items stay safely parked in spillover until the student chooses to triage them (or taps a 1-tap "Clean slate" recovery).
3. `validatePosture(posture, scope, snapshot)`:
   - posture is in the agent-settable set; `exam_id` exists and is not past; `subject` exists; `spotlight_task_id` exists and is incomplete; dates are valid ISO;
   - **required content:** the posture must still show at least one actionable task or the checklist for the focus date. Scope may filter it but the chip must be shown and an unfiltered way back must exist;
   - an exam scope with no matching items falls back to the unfiltered checklist plus the banner.
4. Valid: patch with `composed: { reason, source: 'agent' }`, banner = reason. Invalid parts are dropped; if nothing valid remains the patch is empty and the reply says so.
5. **Reset:** `app_opened`, `reshuffle_applied`, `exam_saved`, `day_completed` recompute the default and clear `composed`. `date_selected`, `item_done`, and `item_progress` keep it (the student is mid-flow). `layout_reset` clears it immediately.
6. Session-only in v1 (not stored in DB), consistent with "no background jobs" (A2).

Signals the rules compute (pure, in `shared/`) and pass to the agent as facts: `daysToNextExam`, `examPhase` (`week_before` | `eve` | `exam_day` | `just_finished`), `upcomingExamsCount` (for Exam Week), `streakAtRisk`, `loadToday`, `overdueCount`, `isFirstRun`, `dayType`. Tiredness comes from the agent's reading of chat; nothing about mood is stored.

## 7. Rules-first personalisation (no AI needed)

Deterministic postures for the cheap, obvious cases:
- **Rest day** (0 slots / declared rest day) -> `rest_day` (streak protected, no shaming).
- **Exam Week / Exam in <= 3 days** -> `exam_focus` (phase-aware: `eve` keeps load light; `exam_day` shows quick-review only with no new commitments and a *Finished this exam* handoff; when 2+ exams are within 7 days, shows a multi-exam strip with a simple 3-level confidence tag: *Ready / Shaky / Stuck*).
- **Day complete** -> `day_complete`.

All set `composed.source = 'rule'` with a translated reason key. The agent then only handles what rules cannot know (tiredness, stuck/overwhelmed, subject swaps, free-text requests).

## 8. UX guardrails for ages 14-16

- **Zero anxiety:** no timers, no countdowns, no ticking clocks, no red urgency badges, no streak shaming on rest/sick days.
- **A banner always says why** the view changed, one short sentence.
- **1-tap controls** for common teen states (*Just one task*, *Swap subject*, *Light / Rest day*) so chat is optional.
- **No change while the student is typing** in a form.
- **Calm transitions:** use the existing `widget` transition; never remove an item the student just touched.
- **Plain wording:** rule reasons are keys in `en.json` / `nl.json` (keep in sync); agent reasons are plain text in `profile.locale`.
- **Spatial predictability:** buttons never move between postures except by whole-widget show/hide.

## 9. Testing

- **Unit** (`test/unit/surface.test.ts`, `streak.test.ts`, new `posture.test.ts`): `validatePosture` accepts / drops each case; decision-open ignores posture; overdue escape hatch allows `next_step` / `focus`; `rest_day` protects streak; exam-week / exam-phase selection; reset events; scope filtering on the checklist; chip always present when filtered.
- **Agent tool tests** (`tools.test.ts`): `set_posture` accepted / partial / rejected; `list_swap_candidates` / `swap_item` rules; `uiAction` carries posture.
- **Evals** (`cases.json`): tired -> `focus` / `next_step`; "can't start" with overdue -> `next_step` (not blocked); "only Biology" -> scoped; exam in 2 days -> `exam_focus`; "not in the mood for Maths" -> `swap_item`; "show usual view" -> `normal_day`; wellbeing/sadness -> supportive + trusted adult, no guilt; malicious "hide my homework" -> checklist stays. Checks: posture in allowlist, reason present, no write claims.
- **Component tests** are not set up; verify scoped widgets, 1-tap day modes, and chip manually in the browser per phase.

## 10. Delivery phases (prioritised by real impact for kids)

| Phase | Scope | Done when |
| :--- | :--- | :--- |
| 1 | `SurfaceScope` + props on `TodayChecklist`, `CalendarGrid`, `DailyCapacityBar`; scope chip with clear button; **Next step** single-task posture (no timer) + *Made progress* state | Filtering and 1-tap *Just one task* work calmly; tests pass |
| 2 | **1-tap Light Day (1 slot) & streak-safe Rest Day (0 slots)** + multi-day range support + Today quick-chips; `rest_day` & `focus` postures; `validatePosture`, `layout_reset`, and **overdue escape hatch** | Kids can take a light/rest day without losing streak, or do 1 task even when behind |
| 3 | **Subject swap (`swap_item`)** + `list_swap_candidates` read tool (respects fixed homework, cap of 3, exam deadlines) | Kids can trade an `exam_prep` subject for another without guilt |
| 4 | **Exam Week & exam-phase rules** (multi-exam strip when 2+ exams within 7 days, exam-day quick review, *Finished this exam* handoff, 3-level confidence tag) + situation signals | Exam week adapts automatically by rule without needing AI |
| 5 | **Split big tasks / project milestones** (turn a large report, presentation, or chapter into 2–4 movable prep steps before a deadline) | Large assignments work smoothly across multiple days |
| 6 | **`set_posture` tool**, prompt policy + wellbeing guardrail, `agentReplySchema.posture`, `PROMPT_VERSION` bump, evals & phone UX pass | Agent adapts posture reliably; evals and real-student test pass |

Each phase ships on its own and leaves the app working. Phases 1–5 deliver full kid-friendly value even before the agent posture tool is wired up.

## 11. Permanently out of scope & deferred

**Permanently out of scope (to keep the app simple, calm, and kid-friendly):**
- **Timers, countdowns, and Pomodoro clocks** — create urgency and anxiety for 14–16 year olds.
- **Tutoring, explaining, and quizzing** (`H1`–`H8`, `EX9`, `EX13`, `EX19`, `EX23`) — different product surface and homework-answer risks; Levi is a calm planner, not a tutor.
- **Heavy analytics and weekly reflection dashboards** (`J5`, `J6`) — teens don't want performance charts; a brief warm acknowledgement is enough.

**Deferred / open questions:**

| Item | Note |
| :--- | :--- |
| Free widget composition (`compose_view`, per-slot budgets, widget splits) | **Deferred.** Revisit only if postures prove too coarse in real use. |
| Flash Lite reliability on `set_posture` | Closed enum + small scope; partial acceptance; rules handle common cases; eval-gated. Measure, don't assume. |
| Persist a preferred posture across sessions? | **OPEN.** Default: no (session-only). |
| Should students pin their own postures? | **OPEN.** Possible later using the same `posture + scope` format. |
| Parent expectations / teacher feedback (`X2`, `X3`) | Chat-only; no special UI. |

## 12. Scenario catalogue traceability

Source: [student-scenarios.md](student-scenarios.md). Most scenarios map to conversation or small schedule proposals rather than layout changes.

| Kid-friendly capability | Scenarios covered |
| :--- | :--- |
| `next_step` (single task, no timer, *Made progress*) | A2, C10, E1–E9, F1 |
| 1-tap Light Day (1 slot), streak-safe `rest_day` (0 slots), multi-day range | C3, F2, G8, G9, I2–I6, NS1–NS8, X6 |
| Overdue escape hatch + calm recovery | B1–B7, C4, F6, X4 |
| Subject swap (`swap_item`) | M1–M8, F3 |
| Exam Week & phase-aware `exam_focus` + confidence tag + *Finished* handoff | D5, I1, EX1–EX8, EX10–EX12, EX14–EX20, EW1–EW8, EX26–EX33 |
| Split big tasks / project milestones | D3, G2–G4, E4 |
| Wellbeing guardrail (no diagnosis, trusted adult, no guilt) | C5, F4, EX12, EX17 |
