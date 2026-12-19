# 04 Components

Status: DRAFT for review. Services in [02-services.md](02-services.md), placement in [05-layouts.md](05-layouts.md). An earlier, finer-grained version is in `docs/archive/design-v1-04-components.md`.

## 1. The idea

A component is a named, self-contained piece of UI with a typed props contract. The agent picks names from this closed list. The layout decides where they go.

```ts
interface ComponentSpec { name: ComponentName; props: <that component's props> }
```

1. **Props are references and options, never data.** A date, an exam id, a task id, a `view`. The component loads what it shows from the services through `usePlanner`. The agent cannot show a wrong number, and the component stays correct when data changes.
2. **A component does not know where it is shown.** It never decides between a modal, a page or a side panel. The layout does. A component must work at full width, half width and inside a modal.
3. **A component may combine several services.** Its table row says which.
4. **Components never change the layout and never call the agent.** They show data and emit actions. An action calls a service, the snapshot reloads, and the layout resolver decides what the screen looks like next.
5. **Plain text only.** There is no `Message` component. Levi's words go in the layout's `banner` or in the chat. No HTML.
6. Each component has a zod props schema in `shared/ui/components.ts`. It validates what the agent sends. A component with invalid props is dropped, never rendered half-broken.

## 2. The closed list

| Component | Props | Reads | Actions |
|---|---|---|---|
| `Calendar` | `view` (`week` / `month`), `from?`, `subject?`, `examId?`, `highlightTaskIds?` | Agenda, Calendar (days) | select a day, drag a task to another day (`updateTask date`), open a task's notes. Vocab is a language badge next to the day number, not a draggable task. Homework is not in the grid, only in the day's task list. The Calendar page has a Month / Week switch (Month first) |
| `DayChecklist` | `date`, `subject?`, `examId?` | Agenda | mark done, edit (name, subject, date), "I didn't finish everything" (the engine moves the rest), open notes |
| `ExamProgressCard` | `examId` | Exam, Agenda | open plan, open notes |
| `ExamManager` | none | Exam, Agenda | add, edit, delete an exam, edit its topics |
| `AgendaOptions` | `proposalId` | the proposal (agent session or UI memory, not the DB) | choose an option, dismiss, give dates |
| `TaskBookCard` | `topicId` or `taskId`, optional `scope` (`day` / `exam` / `subject`) | Topic, Agenda | open a note, edit the study note (text, formula blocks via `NoteFormulaBlock`, diagram blocks via `NoteDiagramBlock`, and AI note helper); with `scope` it opens as a book: that day's / exam's / subject's tasks on the left, the note on the right |
| `RichNoteView` | `topicId` or `taskId` | Topic | none. Renders a topic's notes (structured text/formula/diagram blocks or markdown). |
| `SpecialDayCard` | `date?` (default: next special day) | Calendar (days, commitments) | set a day's type or remark, add or remove a commitment |
| `ProfileCard` | none | Student, Calendar (rules) | edit name, subjects, vocab languages and their order, session settings, rules, memories |

### `AgendaOptions` is every proposal

One component for every answer from the engine ([03-scheduling-engine.md](03-scheduling-engine.md)):
- **Up to 3 options.** Each shows the requested change, the knock-on moves (from, to), extra minutes, a mark when it uses `extended` or `max`, and which one is recommended.
- **Exam plan.** When the proposal is for an exam, each option also lists its topics by date so the student can confirm or change topics. This replaces `SyllabusDraftCard` and `ExamDatesPreview`.
- **No room, no dates.** The engine returns `NEEDS_DATES`. The component shows the reason and a date picker, then asks again.
- **Over capacity, dates given.** One option flagged as over capacity.
- **Short first, details on request.** Each option card shows at most two lines of what makes it different (what every option does is listed once above them, "In every option"), the "Best fit" mark, a mark when it uses `extended` or `max`, and "Something to check" when it has warnings. The calendar of the picked option stays on the right of the options (below them in a narrow space); the day-by-day list opens with "Show day by day".
- **Told per day, with a calendar.** The details list what happens per day ("Sat 19 Dec · tomorrow": subject + topic, "from Fri 18 Dec" / "New" / "No day left"), not as a list of topic names (`ProposalDayList`). Next to it (below it in a narrow space such as Levi's chat) the picked option is drawn as a small calendar (`ProposalPreview`) from this week to the last day it touches (and the test day of any exam it touches). Days that change are outlined, with new/moved-here tasks ringed, tasks moving away faded, ⚠️ on days that get too full, and 📝 on test days. Tapping a day in the list or the calendar shows how far away it is, its day type, study time before → after against its budget, and everything on it (tasks, tests, activities). Both are built in the browser by `buildProposalPreview` (`shared/utils/proposal-preview.ts`), which simulates the option with `planChanges`.
- **Vocab is never moved.** A vocab session (kind `vocab`, or an older "Vocab practice" saved as exam prep) that a change displaces is cancelled, and the cancellation is not listed on the card. The replan solver keeps vocab sessions fixed.
- **Levi says it is thinking.** While the engine works out a hand-made change, a Levi bubble ("No worries! Let me think what we can do…") shows bottom right.
- **Levi explains the choices.** When the card opens as a modal (hand changes), it asks the Levi agent through the normal chat (`useLeviExplain`, `/api/ai/copilot` with the card as `openProposal`) to explain each option in a plain sentence and say which one he would pick. His answer shows in a bubble on top of the card and stays in the chat, so the student can ask more there. Only the text is used; the card works the same without it (AI off or failing). In the chat the card has no extra bubble: Levi already talks about it there.

Hand changes that always show the card, even when the plan fits as asked: adding an exam, changing an exam's date or topics, adding one topic, marking days (vacation / no studying / back to normal), "I didn't finish" and "Catch me up". Other hand edits are saved silently when nothing else has to change (`pickSilentOption`).

### What the agent cannot show

`NextStep`, the streak, the daily check-in and the PIN pad stay in the usual screen (`default` layout) or on their pages. The agent does not pick them.

## 3. Where today's components go

| Today | Becomes |
|---|---|
| `CalendarGrid` | `Calendar` (adds `view`) |
| `TodayChecklist` | `DayChecklist` |
| `ExamProgressCard` | `ExamProgressCard` |
| `ExamManager` | `ExamManager` |
| `AgendaOptions`, `ReshufflePicker`, `SyllabusDraftCard`, `ExamDatesPreview` | `AgendaOptions` |
| `TaskBookModal` | `TaskBookCard` (no modal inside; the layout provides it) |
| `RichNoteView` | `RichNoteView` |
| `HandChangeSheet`, day-type and capacity editors | `SpecialDayCard` and the drag in `Calendar` |
| profile page content, `ItemMetaEditor`, memories | `ProfileCard` (task description edit moves into `DayChecklist` and `Calendar`) |
| `NextStepCard`, `DailyCheckinCard`, `ValMascot`, `PinPad`, `CornerAssistant` | not agent-selectable; stay as page parts |

## 4. Rules for every component
1. Props are a zod schema. No prop carries schedule data.
2. The component loads its data itself and handles loading and empty states.
3. It writes only on a student action, through a service.
4. All text uses i18n keys. `en.json` and `nl.json` stay in step.
5. Made for 14 to 16 year olds: one clear primary action, no tuning controls, no minutes to type.
6. Adding a component means: a schema, a registry entry, a row in the table above.

## 5. Decisions needed
1. **Rules in `ProfileCard`.** The student's `never`/`avoid`/`prefer` rules show as plain sentences in `ProfileCard`. Alternative: `SpecialDayCard`, which already covers days and commitments. Proposal: `ProfileCard`, since a rule is a standing preference, not a day.
2. **`RichNoteView` vs `TaskBookCard`.** `TaskBookCard` browses a subject's topics and opens a note; `RichNoteView` renders one note. Does the agent ever need to show `RichNoteView` alone, or only inside `TaskBookCard`? Proposal: keep it in the list; it is cheap and lets Levi show a note while answering.
