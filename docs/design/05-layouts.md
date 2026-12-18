# 05 Layouts

Status: DRAFT for review. Components in [04-components.md](04-components.md). Today this is `shared/utils/surface.ts` (`resolveSurface`, 8 modes, 5 widgets) rendered by `SurfaceRenderer.vue`. An earlier version with 7 meaning-based layouts is in `docs/archive/design-v1-05-layouts.md`.

## 1. The idea

A **layout** is a shape. It says how many components there are and how they are arranged, not what they mean. The agent or a rule chooses a layout and names the components. The UI validates and renders it.

```ts
interface Screen {
  layout: 'default' | 'single' | 'side_by_side' | 'stacked' | 'modal'
  components: ComponentSpec[]                            // count must match the layout
  banner?: { text: string; tone?: 'info' | 'warm' | 'warning' }   // plain text or a UiText key
  source: 'rule' | 'human' | 'agent'
}
```

## 2. The five layouts

| Layout | Components | Arrangement | Example |
|---|---|---|---|
| `default` | defined by the app | the usual screen, designed in code (today's checklist, calendar, next step, streak and so on) | normal student dashboard |
| `single` | 1 | fills the main content area | `ExamManager` |
| `side_by_side` | 2 | two columns on a wide screen, stacked on a narrow one | `Calendar` + `ExamProgressCard` |
| `stacked` | 2 | one above the other | `ExamProgressCard` + `AgendaOptions` |
| `modal` | 1 | one component over the current screen, with a close button | `TaskBookCard` |

Rules:
1. **Unique components.** The same component name appears at most once in one screen. There is no use case for two calendars.
2. **Any component in any layout.** A component never dictates its placement. `AgendaOptions` alone in `single` is fine (for example when Levi reorganises the week), and so is `TaskBookCard` in a modal, a page or beside another component.
3. **Order matters.** In `side_by_side` the first is left, in `stacked` the first is on top. On a narrow screen the order is banner, then components in the given order.
4. **Banner.** Any layout may carry a short plain-text banner. This is where Levi's one-line message goes. There is no `Message` component.
5. **Modal.** Closing it returns to the screen underneath. A modal never opens on top of another modal.

## 3. Who chooses the screen

One pure resolver, `resolveScreen(event, state, snapshot) -> Screen`: same inputs, same output.

| Source | Examples | May replace |
|---|---|---|
| **rule** (code) | app opened, task done, day complete, overdue tasks, a proposal arrives | the screen, unless a decision is open |
| **human** | picked a date, dragged a task, opened an exam, closed a card | anything |
| **agent** | Levi's reply to the student's own message | anything the student started; never a background event |

Priority rules:
1. **An open proposal is never replaced by a background event.** App events only change its banner or data. A student action or a new agent reply can replace it.
2. **The agent's screen stays until the student does something else** (clicks, navigates, sends a new message, or taps "usual view"). Then the resolver takes over again.
3. **Invalid choices are dropped, not fixed silently.** Wrong component count for the layout, an unknown component, a duplicate, bad props: the whole screen is rejected, Levi is told why (so it can retry once), and the app falls back to `default`. The failure is logged to `agent_issues` as `wrong_or_bad_plan`.
4. Every non-default screen shows a way back: "usual view".

## 4. Rule defaults (no AI)

The app works fully without the agent.

| Situation | Screen |
|---|---|
| app opened | `default` for today |
| today is a rest day, a vacation day, or all tasks are done | `default` with a banner |
| tasks are overdue | `default` with a banner and a "catch up" button that calls `propose` |
| the engine returns options (any request) | `single` with `AgendaOptions`, or `side_by_side` / `stacked` with the calendar or checklist the options affect |
| the engine returns `NEEDS_DATES` | `single` with `AgendaOptions` (it shows the date picker) |
| student picks a date | `default` for that date |
| exam added or opened | `side_by_side`: `ExamProgressCard` + `Calendar` |
| student opens a topic's notes | `modal` with `TaskBookCard` |

When a tool returned a proposal, the app attaches it to the screen itself. The agent does not have to name `AgendaOptions`, so a proposal can never be forgotten or shown wrongly.

## 5. How the agent chooses

Levi does not describe screens in prose. It returns one structured `Screen`, or nothing when the current one is fine (see [06-agent-tools.md](06-agent-tools.md)). It gives only names, ids and text, so there is nothing to render wrongly:

```json
{
  "layout": "side_by_side",
  "banner": { "text": "Friday is full: two Maths topics and your Chemistry homework.", "tone": "info" },
  "components": [
    { "name": "DayChecklist", "props": { "date": "2027-01-15" } },
    { "name": "Calendar", "props": { "view": "week", "from": "2027-01-11" } }
  ]
}
```

## 6. Pages

Layouts apply to the home page and to anything the agent shows over it. The other pages (exams, notes, profile, PIN) are fixed compositions of components (see [07-pages.md](07-pages.md)). A `modal` lets the agent show a page's content without sending the student there.

## 7. What changes from today

| Today | Target |
|---|---|
| `SurfaceMode` (8 modes) and `WidgetId` (5), `primaryWidgets` / `secondaryWidgets` | 5 layouts and a flat `components` list |
| `SurfaceScope` (subject, examId, spotlight) | gone. Components take `subject`, `examId`, `taskId` as their own props |
| `AGENT_POSTURES`: the agent may only pick `normal_day`, `focus` or `next_step` | the agent picks any layout and any components, validated |
| the agent has no UI tool; the client reads `agent_intent` | the agent returns a `Screen` |
| 20+ `SurfaceEvent` types | a short list: opened, task changed, day completed, date selected, proposal received, dismissed, agent reply, reset |
| `behind_schedule` mode with `ReshufflePicker` | a banner and a "catch up" button |
| `rest_day`, `vacation_mode`, `day_complete`, `focus`, `next_step`, `normal_day` | all `default`, differing only by banner or by the app's own screen logic |

## 8. Decisions needed
1. **Catch-up on open.** Overdue tasks: show a banner with a button (my proposal, so the student is not greeted by a decision), or call `propose` automatically and show options at once?
2. **Focus mode.** Today `focus` and `next_step` are modes. They stay inside `default` (the app decides), not agent-selectable. Is that fine, or should the agent be able to ask for "one task at a time"? It would need `NextStep` in the component list.
3. **Rejected screens.** On an invalid agent screen the app falls back to `default` and tells Levi once so it can retry. Or fall back silently? Proposal: tell Levi once.
