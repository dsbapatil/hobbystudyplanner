# 05 Layouts

Status: DRAFT for review. Components in [04-components.md](04-components.md). Today this is `shared/utils/surface.ts` (`resolveSurface`, 8 "modes" and 5 widgets) rendered by `SurfaceRenderer.vue`.

## 1. The idea

A **layout** is a named template with slots. The agent (or a rule) picks a layout name and fills its slots with components from the closed list. The UI validates the choice and renders it. Nothing else is needed to show a screen.

```ts
interface Screen {
  layout: LayoutName
  banner?: { text: string; tone?: 'info' | 'warm' | 'warning' }   // plain text, or a UiText key from a rule
  slots: { primary: ComponentSpec[]; secondary?: ComponentSpec[] }
  source: 'rule' | 'human' | 'agent'
}
```

A layout fixes **where** things go and **what may go there**. The component list fixes **what exists**. The agent chooses within both and can never produce a screen the rules do not allow.

## 2. The closed list of layouts

Eight old modes collapse into a few layouts. `rest_day`, `vacation_mode` and `day_complete` were the same screen as `normal_day` with a different banner, so they become banners.

| Layout | Use | Primary | Secondary |
|---|---|---|---|
| `day` | the usual screen: what to do on a day | `DayChecklist` (1), optional `DayLoad` | `Calendar` (week) |
| `focus` | one thing at a time | `NextStep` or `DayChecklist` (1) | none |
| `proposal` | the student must choose an option | `ProposalCard`, `ExamPlanPreview` or `NeedsDates` (1) | `Calendar` highlighting the affected days, or `DayChecklist` |
| `exam` | one exam | `ExamProgress` (1) | `Calendar`, `DayChecklist` |
| `overview` | the bigger picture | `Calendar` (month or week) | `ExamList`, `Streak` |
| `answer` | Levi answers a question with data | `Message` (1) | `DayChecklist`, `Calendar`, `ExamProgress`, `TopicNotes`, `Rules`, `Commitments` (any one) |
| `setup` | the student's settings | `Rules`, `Commitments`, `LanguageOrder`, `Memories` (any) | none |

Every layout accepts an optional banner. A layout has at most one primary component except `answer` and `setup`. On a narrow screen the order is banner, primary, secondary.

`CheckIn` can be primary in `day` when the school day is over. `DayEditor`, `TaskEditor`, `ExamForm` and `DatePicker` are never placed by layouts; they open as sheets from the component that needs them.

## 3. Who chooses the screen

Three sources, one pure resolver (`resolveScreen(event, state, snapshot) -> Screen`), same inputs always the same output.

| Source | Examples | May replace |
|---|---|---|
| **rule** (code) | app opened, task done, day complete, overdue tasks, a proposal arrives | the screen, unless a decision is open |
| **human** | picked a date, tapped "focus", dragged a task, dismissed a card | anything |
| **agent** | Levi's reply to the student's message | anything the student started; never a background event |

Priority rules:
1. **An open proposal is never replaced by a background event.** App events only change its banner or data. A student action or a new agent reply to the student can replace it.
2. **The agent's layout stays until the student does something else** (clicks, navigates, sends a new message, or taps "usual view"). Then the resolver takes over again.
3. **Invalid choices are dropped, not fixed silently.** An unknown layout, a component not allowed in that slot, a missing id, bad props: the invalid part is dropped, and the rest is shown. If nothing valid remains the screen falls back to `day`. The drop reason is logged to `agent_issues` as `wrong_or_bad_plan`.
4. Every screen shows a way back: "usual view".

## 4. Rule defaults (no AI)

The app works fully without the agent. When nothing else is open:

| Situation | Screen |
|---|---|
| app opened, school day | `day` for today |
| today is a rest day | `day`, banner "rest day" |
| all of today's tasks done | `day`, banner celebrating, optional `CheckIn` |
| tasks are overdue | `day`, banner "you have things to catch up", with a button that calls `propose` |
| engine returns options (any request) | `proposal` |
| engine returns `NEEDS_DATES` | `proposal` with `NeedsDates` |
| student picks a date | `day` for that date |
| student taps focus | `focus` |
| exam added or opened | `exam` |

## 5. How the agent chooses

Levi does not describe screens in prose. It returns one structured `Screen` (see [06-agent-tools.md](06-agent-tools.md)), or nothing when the current screen is fine. Because the agent only gives names, ids and text, there is nothing to render wrong:

```json
{
  "layout": "answer",
  "banner": null,
  "slots": {
    "primary": [{ "name": "Message", "props": { "text": "Friday has two Maths topics and your Chemistry homework." } }],
    "secondary": [{ "name": "DayChecklist", "props": { "date": "2027-01-15" } }]
  }
}
```

When a tool returned a proposal, the app attaches it as the `proposal` screen itself (the agent does not have to name `ProposalCard`), so a proposal can never be forgotten or shown wrongly.

## 6. Pages

Layouts apply to the home page only. The other pages are fixed compositions of components (see [07-pages.md](07-pages.md)). The `setup` layout exists so the agent can show a setting inside a conversation without sending the student to another page.

## 7. What changes from today

| Today | Target |
|---|---|
| `SurfaceMode` (8 modes), `WidgetId` (5), `primaryWidgets`/`secondaryWidgets` | `LayoutName` (7), `ComponentSpec[]` per slot |
| `SurfaceScope` (subject, examId, spotlight) | gone. Components take `subject`, `examId`, `taskId` as their own props |
| `AGENT_POSTURES` (agent may only pick `normal_day`, `focus`, `next_step`) | the agent picks any layout, validated |
| agent has no UI tool; the client reads `agent_intent` | the agent returns a `Screen` (see 06) |
| 20+ `SurfaceEvent` types | a smaller set: opened, task changed, day completed, date selected, proposal received, dismissed, agent reply, reset |
| `behind_schedule` mode with `ReshufflePicker` | a banner and a `propose` button |

## 8. Decisions needed
1. **Catch-up on open.** Overdue tasks: should the app call `propose` automatically when it opens (the student sees options at once), or only show a banner with a button (my proposal: cheaper, and the student is not greeted by a decision)?
2. **Seven layouts enough?** The list is based on today's screens plus Levi answering. Add or drop any?
3. **Can the agent mix layout and components freely** inside the allowed lists (my proposal), or only choose a layout and let the app pick components? Free choice makes "answer" screens possible.
4. **Banner source.** Rule banners use translation keys, agent banners use plain text. Both shown the same way. Fine?
