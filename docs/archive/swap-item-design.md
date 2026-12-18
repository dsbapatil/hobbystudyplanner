# Mood-Based Swap (`swap_item`) — Design Proposal

Status: **PROPOSED** (not built). Source scenarios: [student-scenarios.md](student-scenarios.md) section 7 (M1-M8), plus A6, F3, M4. Related: [agent-composable-ui-design.md](agent-composable-ui-design.md) section 12.

Goal: when the student says "I can't do Maths now, can I do something else?", Levi proposes a **real, rule-valid exchange** of planned work, or explains honestly why none exists. Gemini picks and explains; code decides what is allowed. The student applies it.

## 1. What can actually move (validated against `shared/utils/rules.ts`)

| Category | Movable? | Consequence for swap |
| :--- | :--- | :--- |
| `homework` | **No.** Fixed to its date (`homework_fixed`) | Never swapped. Can only be *done first* (no data change) |
| `next_day_prep` | **No** by design: tied to the next school day | Same as homework; optional anyway |
| `exam_prep` | **Yes**, any day, strictly before `exam_date`, within the day cap | The only swappable category |

Items have no order inside a day. So the scenarios split into three outcomes:

| Outcome | Data change? | Example |
| :--- | :--- | :--- |
| **A. Order only** | None | Today has Maths (exam prep) + French homework. Student wants French first. Levi just says so; the next-step view (UI doc) can spotlight it. |
| **B. Swap** | Two items exchange dates | Today: Maths prep. Thursday: Biology prep. Swap them. |
| **C. Pull forward** | One item moves to today | Today has a free slot; student wants Biology now. |

Everything else is not a swap: lighten the day or park uses `lighten_today`; "not Maths at all" cannot drop the item (it can still be parked as `spillover`, existing flow).

## 2. Rules (pure, in `shared/utils/swap.ts`, tested in `test/unit/swap.test.ts`)

```ts
interface SwapCandidate {
  id: string                    // stable: `${aId}-${bId}` or `pull-${bId}`
  kind: 'swap' | 'pull_forward'
  moves: ItemMove[]             // 2 moves (swap) or 1 (pull_forward), status 'pending'
  slackAfter: { itemId: number; days: number }[]  // days between new date and its exam
  reason: UiText                // rule-generated, translation key
}

swapCandidates(snapshot, aItemId, opts?: { subject?: string; max?: number }): SwapCandidate[]
```

Given item A (`exam_prep`, `pending`, date d1 >= today), B must be:

1. `exam_prep`, `pending`, a different item, date d2 >= today and d2 != d1; optionally a given `subject`.
2. After the swap, A on d2 and B on d1 both pass `checkPlacement`: before their own exam date, category allowed on the day type, past dates refused.
3. **Cap-neutral:** a swap exchanges one slot for one slot. It must not fail with `day_full` just because the other item has not left yet (see section 3).
4. **Hard stop:** A's exam is in <= 2 days, or A's exam day is today or tomorrow: not swappable (priority wins). Overdue work also blocks (rules own that flow).

`pull_forward`: B moves to d1 = today only when today has a free slot (`checkPlacement` with the existing load).

**Ranking (deterministic, no model):** keep every candidate that passes; sort by (1) smallest worst-case drop in slack for the exam that gets pushed later, (2) smaller date distance, (3) stable id. Return at most 3. The agent chooses among these; it cannot add one.

Soft guard against avoidance (B5, F6): not enforceable without history. See section 7.

## 3. Validation gap to fix first

`validateMoves` reserves slots in order. A swap of A (to d2) and B (to d1) can fail: moving A into d2 when d2 is full counts B's slot, because B has not moved yet. Fix, with tests:

- Add an atomic mode: check each moved item against a **virtual snapshot** where every item in the set already sits on its new date (own-slot subtraction already exists in `checkPlacement`), but keep the `homework_fixed` check against the **real** current dates.
- `server/api/reshuffle/apply.post.ts` re-validates with the same mode, so apply stays all-or-nothing (existing single `UPDATE ... unnest`). No new endpoint needed.
- Regression tests: existing reshuffle behaviour unchanged; a swap into a full day succeeds; a one-way move into a full day still fails.

## 4. Agent contract

New read tool and propose tool, same pattern as the existing tools (zod schema = Gemini declaration, agent cannot write).

```ts
list_swap_candidates({ item_id?: number, subject?: string, date?: IsoDate })
// -> { item: {...}, candidates: SwapCandidate[], blocked?: { code: string } }
//    item defaults to the first pending exam_prep item on `date` (default today)
//    blocked codes: 'homework_fixed' | 'exam_too_close' | 'no_candidate' | 'day_complete'

propose_swap({ candidate_id: string, message: string })
// -> proposal payload; code re-derives the candidate from the snapshot and re-validates
```

- `propose_swap` accepts only a `candidate_id` produced by the list tool. Unknown or stale id is a tool error the model can read; nothing is guessed.
- A new intent `swap_item` joins the closed list. The reply carries `proposal.kind = 'swap'`, `moves`, and the rule `reason`. The agent's own text is the empathy and the "why this one"; it never invents dates.
- If `blocked`, the agent explains in the student's language and offers only valid alternatives: do-it-first order, `lighten_today`, or park.

## 5. UX

### 5.1 Entry points (same card, same options)

| Entry | Who builds the options | Model needed |
| :--- | :--- | :--- |
| **"Not feeling this?" button** on each checklist row (`TodayChecklist`) | Rules (`swapCandidates` + order-only + lighten) | **No**: works instantly, without Gemini |
| Free text in chat ("I don't feel like History") | Agent (`swap_item` intent) attaches the same card; its text is one warm sentence | Yes |

The button sends a human event (`item_not_feeling`, `itemId`) through `resolveSurface`. Rules produce the card; the model only adds empathy text if the student opens the chat. The button shows only for pending items on the focus date, never for done items.

### 5.2 The choice card (`SwapChoiceCard`, in the primary slot or inline in chat)

At most 3 options, each applied in one tap, plus a quiet **Not now** (changes nothing, Levi does not push):

1. **Swap**: mini before/after, e.g. `Today: History -> Biology` and `Thursday: Biology -> History`, moved item highlighted, **Apply** button. Shown only if a valid candidate exists. A `pull_forward` candidate looks the same ("Add Biology to today").
2. **Do another one first**: no data change; highlights another item on today's list. The main option when the item is homework (fixed).
3. **Make today lighter**: the existing `lighten_today` proposal flow.

Never show a disabled or empty swap. If no swap exists, one line says so ("Homework stays on its day") and options 2 and 3 remain.

### 5.3 Preview, undo, mood

- **Preview before apply:** both affected days side by side with capacity dots, so nothing changes unseen.
- **Undo toast after apply** ("Swapped. Undo", about 10 s). Undo submits the inverse moves through the same atomic validation and `reshuffle/apply`. If the inverse is no longer valid (another change filled the day), the toast says so and does nothing. No new endpoint.
- **Optional mood chips** (skippable, never blocking): Tired, Bored, Stressed, Stuck. They only reorder options and change tone: tired -> lighter first; bored or stressed -> swap first; stuck -> smaller-step suggestion (chat only). The chip is not stored (section 7).

### 5.4 Exam-close wording

If the item's exam is within 2 days (hard stop in section 2), the card offers no swap and says, for example: "History is close to your test, so I'd keep it today. Want a shorter start?" Options: **Do a 10-minute start** (chat guidance, no data change), **Do another one first**, **Not now**. No guilt, no lecture.

### 5.5 General

- After apply: reload snapshot; the existing `reshuffle_applied` event resets the view.
- Reuse the existing proposal surface where practical (`ReshufflePicker` with options, or the new `SwapChoiceCard`; decide in implementation). The widget lives in `app/components/widgets/`.
- Copy is neutral and no-guilt. Rule reasons are `en.json` / `nl.json` keys (keep in sync); add keys and codes `exam_too_close`, `no_swap_candidate`, `swap_undone`, `undo_unavailable`.
- Mobile first: single column; before/after is two stacked rows on narrow screens.

## 6. Scenario mapping

| ID | Outcome |
| :--- | :--- |
| M1, M2, M5, M6, M8 | Swap or pull_forward if candidate exists; else order-only advice or `lighten_today` |
| M4 (challenge me) | Prefer pull_forward of the hardest or soonest-exam item |
| F3 (skip French) | Swap if French is `exam_prep`; if homework, explain it is fixed; never silently drop |
| A6 (study ahead) | `pull_forward` (reuses this flow) |
| M3, M7 (creative, reading) | No schedule change; chat suggestion tied to an existing item's `notes` |
| E7 (switching subjects) | Order-only guidance |

## 7. Open questions

| Question | Proposal |
| :--- | :--- |
| Detect repeated postponement (B5)? | Add `study_items.moved_count` (incremented on every date change). Used to warn "this has moved 3 times" and to rank. Needs a migration and a rules/test change. **OPEN.** |
| Swap across more than two items? | No, v1 is pairs only. |
| Swap involving `spillover` (parked) items? | Parked items are catch-up, not scheduled; excluded in v1. |
| Does a swap change the streak? | No: required items are unchanged; exam_prep is not required for day-complete today. Confirm in a test. |
| Mood stored? | No. Mood comes from chat only; nothing about it is persisted. |

## 8. Testing

- **Unit** (`swap.test.ts`, fixed `TODAY = 2026-12-14`): homework never swappable; B past its exam date refused; A exam <= 2 days blocked; swap into a full day allowed; vacation/weekend masks; ranking order stable; max 3.
- **Validation** (`reshuffle.test.ts`): atomic mode cases from section 3; no regression.
- **Tools** (`tools.test.ts`): `list_swap_candidates` shapes and blocked codes; `propose_swap` rejects unknown or stale ids; agent cannot write.
- **Surface** (`surface.test.ts`): `item_not_feeling` yields the card with rule options for movable, fixed and exam-close items; never fires for done items; a decision-open state ignores it.
- **Undo**: inverse moves valid after a swap; refused cleanly when the target day has since filled.
- **Evals** (`cases.json`): "I don't want Maths" with a candidate (expects swap proposal); with only homework (expects no proposal and an honest reason); exam tomorrow (expects block); "can I do tomorrow's work now" (expects pull_forward); distress phrasing (supportive reply, no schedule pressure).

## 9. Phases

| Phase | Scope | Done when |
| :--- | :--- | :--- |
| 1 | `validateMoves` atomic mode + tests | Swap-shaped moves validate; reshuffle unchanged |
| 2 | `swapCandidates` rules + tests | All rule cases pass |
| 3 | `list_swap_candidates` / `propose_swap`, intent `swap_item`, prompt policy, `PROMPT_VERSION` bump | Tool tests pass with mocked Gemini |
| 4 | `SwapChoiceCard`, row button + `item_not_feeling` event in `resolveSurface` (rules only, no model), preview, undo toast, mood chips, exam-close wording, i18n keys | Row button produces the card without Gemini; swap and undo work end to end in the browser |
| 5 | Chat entry (agent attaches the card), evals, wording pass; decide on `moved_count` | Agreed eval pass rate |

Each phase leaves the app working. Phases 1-2 are pure code with no model.
