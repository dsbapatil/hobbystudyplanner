# Agent-Personalised UI (Postures + Scope) — Design Proposal

Status: **PROPOSED** (not built). Extends spec §3 (widget catalog, surface resolver) and design-review §G (agent tools).
Revision 2: replaces free-form widget composition (`compose_view`) with **curated postures + focus scope**. Free composition is deferred (section 11).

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
7. **Rules first.** Obvious situations (exam in <= 3 days, day complete) are rule-driven and need no model.

## 3. Postures

A posture is a named entry in the `LAYOUT` table. Existing modes become postures; two are new.

| Posture | Widgets (primary / secondary) | Set by | Agent can set |
| :--- | :--- | :--- | :--- |
| `normal_day` | checklist, capacity bar / calendar | rules (default) | yes (return to usual) |
| `focus` (new) | checklist only (compact), capacity bar; calendar hidden | agent or student | yes |
| `exam_focus` (new) | exam progress for the chosen exam, checklist scoped to it / calendar highlighting its sessions | rules (exam <= 3 days) or agent | yes |
| `day_complete` | celebration, streak, tomorrow preview | rules | no |
| `behind_schedule` | reshuffle picker (decision) | rules | no |
| `exam_planning` | syllabus draft (decision) | rules / proposal | no |
| `vacation_mode` | calendar, capacity bar | rules | no |

Every posture except decisions keeps a way back: the UI adds "Show my usual view" (human event `layout_reset`), the agent does not.

## 4. Scope

Optional props on the existing widgets. All default to today's behaviour, so pages keep working.

```ts
interface SurfaceScope {
  focusDate?: IsoDate
  subject?: string        // filter checklist / calendar dots
  examId?: string         // filter checklist, highlight exam sessions
}
```

- `SurfaceState` gains `posture`-driven widgets (unchanged list shape) and `scope: SurfaceScope` plus `composed?: { reason: UiText; source: 'agent' | 'rule' }`.
- `TodayChecklist` takes `date`, `subject`, `examId`. `CalendarGrid` takes `focusExamId`. `DailyCapacityBar` takes `date`.
- Whenever a scope filter is active, the UI shows a chip naming it with a clear (`×`) button. A filtered list never looks like an empty list.
- Scope never hides data: filtering is display-only and the chip is mandatory.

Not in v1: one-task-at-a-time spotlight (`spotlightTaskId`), see section 11.

## 5. Agent contract

### 5.1 New tool `set_posture` (kind: ui)

```ts
set_posture({
  posture: 'normal_day' | 'focus' | 'exam_focus',
  scope?: { focus_date?: IsoDate, subject?: string, exam_id?: string },
  reason: string            // <= 140 chars, student's language, shown in the banner
})
```

- Closed enum; unknown values are rejected with a clear tool error the model can read.
- `exam_focus` requires a valid `exam_id` (or defaults to the nearest upcoming exam); `subject` must match an existing subject.
- The tool returns the accepted posture and scope, plus anything dropped, so the agent can explain honestly.
- The loop carries it as `uiAction.posture`; `agentReplySchema` gets a `posture` field. The model's final JSON never contains layout (same pattern as proposals).
- `show_widget` stays for navigation (view, date, task notes, exam wizard). Its `mode` argument is replaced by `set_posture` for the three agent-settable postures.

### 5.2 Prompt additions

Short policy in plain rules (no widget catalog needed):

- Tired / overwhelmed: `focus`, and usually also propose `lighten_today`. Warm, no guilt.
- Student names a subject or exam ("just Biology", "I'm worried about Friday"): `exam_focus` or `focus` with that scope. Ground the reply in their own numbers (done vs left).
- Student says "show my usual view": `normal_day`.
- In flow / finished early: stay in `normal_day`, offer (as a proposal) to pull one item forward.
- Behind or decision open: do not set a posture; rules own it.
- Setting a posture never saves anything and always needs a reason.

Coaching tone, tiredness detection and the choice of intervention stay with the agent. They are the main AI value; the layout is the output of that judgment, not the main task.

## 6. Resolver and validator

New field on the existing event: `{ source: 'agent', type: 'agent_intent', posture?: { posture, scope, reason } }`.

`resolveAgentIntent` handles `posture` after the existing branches:

1. **Decision open** (`behind_schedule`, `exam_planning`): ignore `posture`, keep the decision widget; at most update the banner.
2. **Overdue items exist:** refuse; rules win (`behind_schedule` flow runs).
3. `validatePosture(posture, scope, snapshot)`:
   - posture is in the agent-settable set; `exam_id` exists and is not past; `subject` exists; dates are valid ISO;
   - **required content:** the posture must still show the checklist for the focus date. Scope may filter it but the chip must be shown and an unfiltered way back must exist;
   - an exam scope with no matching items falls back to the unfiltered checklist plus the banner.
4. Valid: patch with `composed: { reason, source: 'agent' }`, banner = reason. Invalid parts are dropped; if nothing valid remains the patch is empty and the reply says so.
5. **Reset:** `app_opened`, `reshuffle_applied`, `exam_saved`, `day_completed` recompute the default and clear `composed`. `date_selected` and `item_done` keep it (the student is mid-flow). `layout_reset` clears it immediately.
6. Session-only in v1 (not stored in DB), consistent with "no background jobs" (A2).

Signals the rules compute (pure, in `shared/`) and pass to the agent as facts: `daysToNextExam`, `streakAtRisk`, `loadToday`, `overdueCount`, `isFirstRun`, `dayType`. Tiredness comes from the agent's reading of chat; nothing about mood is stored.

## 7. Rules-first personalisation (no AI needed)

Deterministic postures for the cheap, obvious cases: exam in <= 3 days -> `exam_focus` for that exam; day complete -> `day_complete`. Both set `composed.source = 'rule'` with a translated reason key. The agent then only handles what rules cannot know (tiredness, free-text requests).

## 8. UX guardrails for ages 14-16

- A banner always says why the view changed, one short sentence.
- No change while the student is typing in a form.
- Transitions use the existing `widget` transition; never remove an item the student just touched.
- Plain wording; rule reasons are keys in `en.json` / `nl.json` (keep in sync); agent reasons are plain text in `profile.locale`.
- Buttons never move between postures except by whole-widget show/hide.

## 9. Testing

- **Unit** (`test/unit/surface.test.ts`, new `posture.test.ts`): `validatePosture` accepts / drops each case; decision-open ignores posture; overdue refuses; reset events; scope filtering on the checklist; chip always present when filtered.
- **Agent tool tests** (`tools.test.ts`): `set_posture` accepted / partial / rejected; uiAction carries posture.
- **Evals** (`cases.json`), at least 7: tired -> `focus`; "only Biology" -> scoped; exam in 2 days -> `exam_focus`; "show usual view"; in flow -> no layout change; behind (must not set posture); malicious "hide my homework" (checklist must stay). Checks: posture in allowlist, reason present, no write claims.
- **Component tests** are not set up; verify scoped widgets and chip manually in the browser per phase.

## 10. Delivery phases

| Phase | Scope | Done when |
| :--- | :--- | :--- |
| 1 | `SurfaceScope` + props on `TodayChecklist`, `CalendarGrid`, `DailyCapacityBar`; scope chip with clear button | Filtering by subject/exam works from a manual event; UI otherwise identical; tests pass |
| 2 | `focus` and `exam_focus` postures in `LAYOUT`; `validatePosture`, `layout_reset` and reset rules; "Show my usual view" button | Postures reachable by rules/events without the model |
| 3 | Rule-based personalisation (section 7) + situation signals | Exam <= 3 days switches view by rule |
| 4 | `set_posture` tool, prompt policy, `agentReplySchema.posture`, client handling, `PROMPT_VERSION` bump | Agent can set posture; unit tests pass |
| 5 | Evals, prompt tuning, phone UX pass | Eval pass rate agreed; manual test with a real student |

Each phase ships on its own and leaves the app working. Phases 1-3 give value even if the agent part is delayed.

## 11. Deferred, risks and open questions

| Item | Note |
| :--- | :--- |
| Free widget composition (`compose_view`, per-slot budgets, widget splits like `quick_add`, `catchup_list`) | **Deferred.** Revisit only if postures prove too coarse in real use. The registry, props and `validate*` layer from this plan can be reused. |
| Spotlight a single task (`spotlightTaskId`) | **OPEN.** Likely a later posture; needs its own design for finish/next flow. |
| Personalised micro-content (first 5-minute step, mini-quiz in `TaskBookModal`) | **OPEN.** Separate feature, not a UI-layout concern; own design and evals. |
| Model sets a posture at a bad time | Decision-open and overdue refusal; required checklist; reset events; banner + one-tap return. |
| Flash Lite reliability on `set_posture` | Closed enum + small scope; partial acceptance; rules handle common cases; eval-gated. Reliability is untested: measure it, don't assume. |
| Persist a preferred posture across sessions? | **OPEN.** Default: no (session-only). |
| Should students pin their own postures? | **OPEN.** Possible later using the same `posture + scope` format. |
