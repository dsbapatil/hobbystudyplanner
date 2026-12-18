# 04 Components

Status: DRAFT for review. Services in [02-services.md](02-services.md). Today's components are in `app/components/` and `app/components/widgets/`.

## 1. The idea

A component is a named, self-contained piece of UI with a small typed contract. The layout (see [05-layouts.md](05-layouts.md)) says where components go, and the agent chooses names from a closed list. The agent never sends data or HTML.

```text
ComponentSpec = { name: ComponentName, props: <that component's props> }
```

- **Props are references and options**, never data: a date, an exam id, a task id, a view name, a proposal id. The component loads what it shows from the services (through `usePlanner`). So the agent cannot show a wrong number, and a component stays correct when the data changes.
- **Text from the agent** (a message, a question, a reason) goes in a `message` prop as plain text in the student's language. Never HTML or markdown with links.
- **A component may combine several services.** It declares which in its table row, so the contract is visible. For example ExamProgress reads ExamService and AgendaService.
- **Components never change layout or call the agent.** They show data and emit actions. An action calls a service, the snapshot reloads, and the layout resolver decides what the page looks like next.

Each component has a zod props schema in `shared/ui/components.ts`. The same schema validates what the agent sends, and a component with invalid props is dropped, never rendered half-broken.

## 2. The closed list

### Show the schedule
| Component | Props | Reads | Actions |
|---|---|---|---|
| `DayChecklist` | `date`, `subject?`, `examId?` | Agenda | mark done, park (`updateTask status`), open notes |
| `Calendar` | `view` (`week`/`month`), `from?`, `subject?`, `examId?`, `highlightTaskIds?` | Agenda, Calendar (days, commitments) | select a day, drag a task to a day (`updateTask date`), set a day's type |
| `DayLoad` | `date` | Agenda (load, session, capacity), Calendar | none. Bar of minutes vs the day's session, shows `normal` / `extended` / `max`. |
| `NextStep` | `date?`, `taskId?` | Agenda | start, switch to another task, done |
| `Streak` | none | Agenda | none |

### Show exams and notes
| Component | Props | Reads | Actions |
|---|---|---|---|
| `ExamList` | none | Exam, Agenda | add, open, delete |
| `ExamProgress` | `examId` | Exam, Agenda | open plan, change date |
| `TopicNotes` | `topicId` or `taskId` | Topic | edit the study note |

### Show a proposal (answers from the engine)
| Component | Props | Reads | Actions |
|---|---|---|---|
| `ProposalCard` | `proposalId`, `message?` | the proposal (agent session / UI memory, not the DB) | choose option, dismiss |
| `ExamPlanPreview` | `proposalId` | the proposal, Exam | choose option, change topics, dismiss |
| `NeedsDates` | `message` | none | pick dates, then re-propose |

`ProposalCard` shows up to 3 options. Each shows the requested change, the knock-on moves (from, to), extra minutes, and a flag when it uses `extended` or `max`. The recommended one is marked.

### Show the student's setup
| Component | Props | Reads | Actions |
|---|---|---|---|
| `Rules` | none | Calendar (rules) | remove a rule |
| `Commitments` | none | Calendar | add, remove |
| `Memories` | none | Student | forget |
| `LanguageOrder` | none | Student (vocab languages) | reorder, add, remove |

### Talk to the student
| Component | Props | Reads | Actions |
|---|---|---|---|
| `Message` | `text`, `tone?` (`info`/`warm`/`warning`) | none | none. Plain text only. |
| `CheckIn` | `date` | Agenda | answer, then done |
| `Mascot` | `mood` | none | none |

### Input
| Component | Props | Writes through |
|---|---|---|
| `TaskEditor` | `taskId` | `AgendaService.updateTask` (date, description, status). No minutes. |
| `DayEditor` | `date` | `CalendarService.setDay`, which triggers the engine |
| `ExamForm` | `examId?` | `ExamService` |
| `DatePicker` | `purpose` | returns dates to the caller (used by `NeedsDates`) |

Chat (the corner assistant) and the PIN pad are part of the page chrome, not components the agent picks.

## 3. Where today's components go

| Today | Becomes |
|---|---|
| `TodayChecklist` | `DayChecklist` |
| `CalendarGrid` | `Calendar` (adds `view`) |
| `NextStepCard` | `NextStep` |
| `ExamProgressCard`, `ExamManager` | `ExamProgress`, `ExamList`, `ExamForm` |
| `AgendaOptions`, `ReshufflePicker` | `ProposalCard` (one component for every proposal) |
| `SyllabusDraftCard`, `ExamDatesPreview` | `ExamPlanPreview` |
| `DailyCheckinCard` | `CheckIn` |
| `TaskBookModal`, `RichNoteView`, `ItemMetaEditor` | `TopicNotes`, `TaskEditor` |
| `HandChangeSheet` | `DayEditor` and the drag in `Calendar` |
| `ValMascot` | `Mascot` |
| new | `DayLoad`, `Streak`, `NeedsDates`, `Rules`, `Commitments`, `Memories`, `LanguageOrder`, `Message`, `DatePicker` |

`ReshufflePicker` and the old reshuffle strategies disappear: every change is a proposal now.

## 4. Rules for every component
1. Props are a zod schema. No prop carries schedule data.
2. A component loads its own data through the services and shows a loading and an empty state.
3. A component never writes without a student action, and never changes the layout.
4. All text uses i18n keys, or `message` text the agent wrote in the student's language. Both `en.json` and `nl.json` stay in step.
5. Built for 14 to 16 year olds: one clear primary action, no tuning controls, no minutes to type.
6. Adding a component means: a schema, a registry entry, a row in this table. Nothing else needs to change for the agent to use it.

## 5. Decided
- `DayChecklist` is the name (it takes a `date`).
- One `Calendar` with a `view` prop (`week` / `month`).
- `Rules`, `Commitments`, `Memories` and `LanguageOrder` are components, and the agent may show them only in layouts that allow them (see 05).
- `Message` is plain text only. Today Levi's chat bubbles are already plain text (`{{ m.text }}` in `CornerAssistant.vue`, no `v-html`), and the prompt says "plain text, no JSON, no code fences, no HTML". Only student notes (`RichNoteView`) render markdown, and they escape raw HTML first. Emphasis, if wanted, comes from the `tone` prop, not from markup in the text.
