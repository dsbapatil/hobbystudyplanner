# 07 Pages

Status: DRAFT for review. Components in [04-components.md](04-components.md), layouts in [05-layouts.md](05-layouts.md), services in [02-services.md](02-services.md). Today's pages are `app/pages/{index,exams,notes,profile,pin}.vue` and the shell `app/app.vue`.

## 1. The idea

A page is a route plus a **fixed composition** of components, written with the same five layouts. Pages are how the student browses and manages. Levi is how they ask for changes (see [06-agent-tools.md](06-agent-tools.md)), and it can show any component over any page, in a `modal` or by replacing the home screen.

```ts
interface Page { path: string; title: UiText; screen: Screen }   // the same Screen as 05, always source: 'human'
```

Rules:
1. A page contains only components from the list in 04, plus its own chrome (title, filters, the PIN pad). No page has logic of its own beyond choosing which components to show.
2. A page loads its data through the components. It calls services only through them.
3. The corner assistant (Levi's chat) is on every page except PIN. It can show a `modal` over the page, and it does not change the page underneath.
4. The student can always get back to the usual home screen.

## 2. The pages

| Path | Page | Screen | Components |
|---|---|---|---|
| `/` | Home | `default`, or whatever the resolver / Levi chose | app-defined: `DayChecklist`, `Calendar` (week), next step, streak, daily check-in |
| `/calendar` | Calendar | `side_by_side` | `Calendar` (month, wide) + `SpecialDayCard` |
| `/exams` | Exams | `side_by_side` | `ExamManager` + `ExamProgressCard` (the selected exam) |
| `/notes` | Notes | `side_by_side` | `TaskBookCard` (subjects, topics, search) + `RichNoteView` (the selected note) |
| `/profile` | Profile | `single` | `ProfileCard` |
| `/pin` | Sign in | none | PIN pad and profile list (page chrome, not a component) |

On a narrow screen `side_by_side` stacks: the list first, then the detail. The detail can also open as a `modal` so the student does not lose their place.

### Home (`/`)
The only page with the resolver. `default` is today's dashboard built in code: today's checklist, the week calendar, and the next-step, streak and check-in parts. The resolver and Levi can replace it with any `Screen`, and there is always a "usual view" button to return.

### Calendar (`/calendar`) NEW
The month view had to share the home page with the checklist. A page of its own gives `Calendar` room and lets `SpecialDayCard` sit beside it for rest days, holidays and commitments. Dragging a task to another day is a granular edit (`updateTask date`) with the hard rules only.

### Exams (`/exams`)
`ExamManager` lists upcoming and past exams (the time filter stays) and adds or edits one. Selecting an exam shows its `ExamProgressCard`. Adding or changing an exam calls the engine and opens `AgendaOptions` in a `modal` with the plan options.

### Notes (`/notes`)
`TaskBookCard` browses topics by subject with search and a "only with notes" filter and lets the student rename or delete a topic (deleting removes its tasks). Selecting one shows `RichNoteView` and edits the study note with text, formula (`NoteFormulaBlock`) and diagram (`NoteDiagramBlock`) blocks (including plain-words AI generation via `/api/ai/note-helper`). The URL keeps `?subject=` so Levi and other pages can link into it.

### Profile (`/profile`)
`ProfileCard` holds, in this order: name and school year, subjects (add, rename, remove), vocab languages and their order, study session settings and "one subject per day", notes for Levi, what Levi remembers, the student's rules as plain sentences, and the PIN change. First run shows only the welcome fields.

### Sign in (`/pin`)
Unchanged: profile list, create profile with a 4-digit PIN, PIN pad. A wrong PIN shakes; too many tries lock the profile for a while. No other page is reachable without the session cookie.

## 3. Navigation
Bottom bar on a phone, header links on a wide screen: **Home, Calendar, Exams, Notes, Profile**. The profile avatar opens Profile. Five items fit a phone bar. Today's bar has Home, Exams, Notes and a profile icon, so Calendar is the one addition.

## 4. What changes from today
| Today | Target |
|---|---|
| `index.vue` renders `DailyCheckinCard` + `SurfaceRenderer` | same, with `SurfaceRenderer` rendering a `Screen` ([05](05-layouts.md)) |
| month calendar only inside the home page's secondary slot | its own `/calendar` page |
| `exams.vue` mixes list, filter, progress and a manage sheet | `ExamManager` + `ExamProgressCard` |
| `notes.vue` has its own list, search, edit and delete code | `TaskBookCard` + `RichNoteView` |
| `profile.vue` (377 lines) holds forms, rules and PIN change inline | `ProfileCard` |
| `TaskBookModal` opened from several pages | `TaskBookCard` in a `modal` layout |
| hand edits via `HandChangeSheet` | `SpecialDayCard` and the drag in `Calendar` |

## 5. Decisions needed
1. **A `/calendar` page.** Add it (my proposal), or keep the month view on the home screen only?
2. **Bottom bar.** Five items on a phone is the limit. Is Home, Calendar, Exams, Notes, Profile right, or should Profile stay only as the header avatar (four items)?
3. **Exam changes.** After adding or editing an exam, the plan options open in a `modal` over the Exams page (my proposal), or the student is taken to the home screen?
4. **Student rules.** Shown and removable in `ProfileCard` as sentences (decided in 04). Adding one happens through Levi only; there is no form for writing an expression.
