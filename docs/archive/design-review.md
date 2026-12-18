# Study Planner — Design Review & Decisions Log

Status key: **DECIDED** · **OPEN** (still needs an owner call) · **ON DEMAND** (spike, run only if something proves uncertain)

Canonical spec: `study_planner_specification_design.md`. The other copy (`Study Planner Specification & Design1.md`) is an old Google Docs export and should be deleted or archived.

The system has **two parts**, reviewed separately:

1. **The App** (§B, §C): Nuxt frontend + serverless backend + Neon. Must work fully, and be hostable on Vercel, **with or without the agent**.
2. **The Agent** (§G): the Gemini co-pilot. Needs an **ontology**, **knowledge**, **tools** and **prompts** to behave as expected.

The **contract between them** is the closed set of tools, the agent's intent/proposal shapes, and the `agent_intent` surface event. The agent never touches the DB or the UI directly.

---

## A. Already decided

| # | Decision |
| :--- | :--- |
| A1 | Surface is trigger-driven, with three sources: app events, human actions, agent responses. One pure `resolveSurface()` handles every trigger (spec §3.3). |
| A2 | No background jobs and no time-based scheduling. Triggers only fire while the app is open. |
| A3 | Gemini proposes; deterministic code validates and applies. Gemini never emits HTML. |
| A4 | Single student, no user accounts. |
| A5 | **Hobby project: free / open-source tools only.** Hosting is Vercel Hobby + Neon free tier. |
| A6 | **Languages: English and Dutch** for both UI and agent replies (agent replies in `profile.locale`). Rules and the resolver emit translation keys (`UiText`); the UI translates them. Uses `@nuxtjs/i18n`. |

## B. App: stack and architecture

| # | Topic | Status | Decision |
| :--- | :--- | :--- | :--- |
| B1 | Framework | DECIDED | **Nuxt 4 + Vue 3 + TypeScript.** Spec updated (no more Next.js/React). |
| B2 | DB access | DECIDED | **Raw SQL via `@neondatabase/serverless`.** No Drizzle. |
| B3 | Migrations | DECIDED | `server/db/schema.sql`, applied with an `npm run db:migrate` script. |
| B4 | Styling | DECIDED | **Tailwind CSS v4.** |
| B4a | Calendar / effects | DECIDED | FullCalendar v6 (`@fullcalendar/vue3` + daygrid + interaction), rendered client-only; `canvas-confetti`. |
| B5 | Resolver + rules location | DECIDED | Pure TS in `shared/utils/` so client, server and unit tests all import the same code. |
| B6 | Validation | DECIDED | `zod` for API bodies **and** Gemini output. Vitest for unit tests. |
| B7 | API envelope | DECIDED | `{ ok, data \| error }` via small `ok()` / `fail()` helpers in `server/utils/api.ts`. Errors carry a code (e.g. `day_full`, `homework_fixed`) that the UI translates. |
| B8 | "Today" | DECIDED | The client always sends its local `today=YYYY-MM-DD`. The server never computes "today". |
| B9 | Date storage | DECIDED (verify while building) | Keep `DATE` columns. Verify the driver returns `YYYY-MM-DD` strings; if it returns JS `Date`, cast `::text` in queries. |
| B10 | Atomic multi-row writes | DECIDED (verify while building) | `exams/confirm` and `reshuffle/apply` must be all-or-nothing (CTE, `sql.transaction([...])` or `Pool`). Run spike S1 only if this proves awkward. |
| B11 | Secrets | DECIDED | Nuxt `runtimeConfig`, server-only (`DATABASE_URL`, `GEMINI_API_KEY`, `APP_PIN`). |
| B12 | Gemini chat history | DECIDED | Not stored. The client sends the last ~6 messages with each request. |
| B13 | Hosting | DECIDED | Vercel Hobby + Neon free tier. |

## C. App: product rules

| # | Topic | Status | Decision |
| :--- | :--- | :--- | :--- |
| C1 | **Status meanings** | DECIDED | `pending` = to do on its date. `done` = finished. `spillover` = parked on the catch-up list: keeps its original date, is **not** counted toward any day's cap, shows in a "Catch-up" list until rescheduled (→ `pending` with a new date) or deleted. |
| C2 | **Daily cap** | DECIDED | **3 items/day ≈ 2 hours (about 40 min per item). Hard block** for manual adds and drags; reshuffle options may never exceed it. `calendar_days.max_slots` can override per date. Parked items use no slot. |
| C3 | **Deterministic reshuffle options** (shown instantly on load, `exam_prep` only) | DECIDED | Built from the overdue items, ordered by nearest exam date: **(1) Fill next free slots**: earliest days with space, from tomorrow (or today if space), strictly before the exam. **(2) Spread it out**: at most 1 extra item/day across the days before the exam. **(3) Park it**: mark as `spillover`. An option that can't place every item says so ("2 of 3 fit before Friday"). Gemini can explain on request. |
| C4 | **No room before exam** | DECIDED | Never break the cap automatically. Show "Not enough room before <exam>" and offer: park it, or let the student pick a day (explicit override). |
| C5 | **`homework`** | DECIDED | Must be done on its own day: **fixed to that date, never moved or reshuffled**. School days only. Overdue homework is **auto-parked** to the catch-up list. |
| C5a | **`next_day_prep`** | DECIDED | **Optional.** Uses a slot but is never required for "day complete" or the streak. School days only. Overdue ones are **auto-parked**. |
| C5b | **`exam_prep`** | DECIDED | The **only category that is reshuffled.** Strictly before the exam date. Any day type. |
| C5c | **Overdue handling on app open** | DECIDED | Auto-park overdue homework + `next_day_prep`, then show reshuffle options for overdue `exam_prep`. "Didn't finish" reshuffles only **today's** pending `exam_prep`. |
| C6 | **Toggling a day to vacation/weekend that already has homework/prep** | DECIDED | Those items move to `spillover` with an explanatory banner. They no longer use slots. |
| C7 | **Study on exam day?** | DECIDED | `exam_prep` **strictly before** the exam date. |
| C8 | **Streak** | DECIDED | Computed, not stored: consecutive days up to yesterday (plus today if complete) where the day had at least one required item and every required non-spillover item was `done`. `next_day_prep` is not required. Days with no required items neither break nor extend the streak. |
| C9 | **Exam edit/delete** | DECIDED | The student sets exam name/title, subject and date. Add `PATCH /api/exams/[id]` and `DELETE /api/exams/[id]`. Moving the date earlier makes later items overdue → reshuffle. Deleting deletes its pending items. Superseded for edits (Dec 2026): `PATCH /api/exams/[id]` is removed, exam edits go through `/api/agenda/propose` + `/schedule`. |
| C10 | **Syllabus split: who picks dates?** | DECIDED | **Gemini only splits topics.** **Deterministic code assigns dates** (round-robin into free slots before the exam, respecting cap and day types). |
| C11 | **Subjects & colors** | DECIDED | Free-text subject. Color from a fixed 8-colour palette, assigned per subject name (stored on `exams.color`, derived for homework). No subjects table. (The student profile lists subjects, but this does not create a subjects table.) |
| C12 | **Agent intents (closed list)** | DECIDED | `plan_exam`, `reshuffle`, `add_item`, `lighten_today`, `chat_only`. Anything else falls back to `chat_only`. |
| C13 | **Gemini failure** | DECIDED | Chat shows a friendly error. Every non-AI flow (deterministic reshuffle, manual exam entry) keeps working. |
| C14 | **Editing past days** | DECIDED | Allowed (ticking late is common). A past day becoming fully done counts toward the streak. |
| C15 | **Day-type toggle** | DECIDED | Single date from the capacity bar; date range from the calendar. Weekend → school is allowed. Superseded (Dec 2026): `POST /api/days/type` is removed, day changes are `set_day` through `/api/agenda/propose` + `/schedule`. |
| C16 | **PIN lock** | DECIDED | **In v1.** `APP_PIN` env var, `POST /api/auth/pin`, httpOnly cookie, checked in server middleware (`server/middleware/pin.ts`). |
| C17 | **Calendar views** | DECIDED | Month on desktop, week (list-ish) on phones. Rejected drag-moves revert with a short toast explaining why (e.g. `day_full`, `homework_fixed`). |
| C18 | **Manual exam entry** | DECIDED | "+ Add Exam" works without AI: topics one per line → deterministic split → same `SyllabusDraftCard`. |
| C19 | **Student profile** | DECIDED | New 4th table `student_profile` (single row: name, school_year, locale `en`\|`nl`, subjects, notes), `GET/PUT /api/profile`, a small profile page and first-run form. Type `StudentProfile` already exists in `shared/types/planner.ts`. |

## G. Agent: ontology, knowledge, tools, prompts

### G1. Architecture

| # | Topic | Status | Decision |
| :--- | :--- | :--- | :--- |
| G1.1 | Call style | DECIDED | **Tool-calling loop** (Gemini function calling, server-side, max ~4 steps per message). |
| G1.2 | Write safety | DECIDED | Tools are **read**, **propose** and **UI** only. **No write tools.** Every change is a proposal the student applies with a click; the App APIs validate again. |
| G1.3 | Where it runs | DECIDED | `server/agent/{prompts,tools,loop,evals}/`, exposed via `POST /api/ai/copilot`. Stateless: the client sends recent history (~6 messages) + `today`. |
| G1.4 | Output contract | DECIDED | Final reply is always `{ replyText, intent, proposal? }`. The client turns it into an `agent_intent` event for `resolveSurface`. |

### G2. Ontology

| Concept | Definition / constraints |
| :--- | :--- |
| **Day** | Date + `day_type` (school / weekend / vacation, default by weekday) + capacity 3 slots (≈2 h), overridable via `max_slots`. |
| **StudyItem** | One ~40-min unit: subject, category, topic, scheduled date, status, optional exam. |
| **Category** | `homework` (school days only, fixed to its date, never moved), `next_day_prep` (school days only, optional), `exam_prep` (any day, linked to an exam, strictly before `exam_date`, the only reshuffled category). |
| **Status** | `pending`, `done`, `spillover` (parked, uses no slot; see C1). |
| **Exam** | Subject, title, `exam_date` (hard deadline), color. Has many `exam_prep` items. Editable and deletable. |
| **Overdue** | A `pending` item with date < today. |
| **StudentProfile** | Name, school year, locale (`en`\|`nl`), subjects, notes. |
| **Proposal** | A set of moves or new items that the student must approve. Kinds: `exam_plan`, `reshuffle_options` (2–3), `new_item`, `lighten_today`. |
| **Surface mode** | normal_day, behind_schedule, exam_planning, vacation_mode, day_complete. |

### G3. Knowledge (in context for each request)

| Source | Status | Decision |
| :--- | :--- | :--- |
| Rules (cap, day masks, deadline, status meanings) | DECIDED | Static in the system prompt, generated from the same constants as the App code. |
| Schedule snapshot | DECIDED | Compact summary each request: today, next 14 days (type, load x/3), upcoming exams, overdue count. Details via read tools. |
| Student profile | DECIDED | **Required** in agent context (name, school year, locale, subjects, notes). |
| Study technique tips | DECIDED | The agent may give **light study tips** (e.g. spaced repetition, active recall). Scope is study planning only; it politely declines anything else. |

### G4. Tools (closed list; each validated with zod, unit-testable without Gemini)

| Tool | Kind | Purpose |
| :--- | :--- | :--- |
| `get_schedule(from, to)` | read | Days, types, loads and items in a range. |
| `get_exams()` | read | Upcoming exams with prep progress (done/total). |
| `get_overdue()` | read | Overdue items. |
| `find_free_slots(before_date, count)` | read | Deterministic free-slot finder (same code the App uses). |
| `propose_exam_plan(subject, title, exam_date, topics[])` | propose | Agent supplies the topic split; **code assigns dates** (C10); returns the draft. |
| `propose_reshuffle(item_ids?)` | propose | Returns the 2–3 deterministic options (C3) for `exam_prep`; the agent explains them. |
| `propose_item(date, subject, category, topic)` | propose | A single new item, pre-checked against the rules. |
| `propose_lighten_day(date)` | propose | Moves 1–2 `exam_prep` items from a day to later free slots (never homework). |
| `show_widget(mode)` | UI | Ask the resolver to switch mode (validated against the catalog). |

### G5. Prompts

| # | Topic | Status | Decision |
| :--- | :--- | :--- | :--- |
| G5.1 | System prompt sections | DECIDED | Role & tone (friendly, short, encouraging, age 14–16) → student profile → ontology & rules → tool-use policy (look up before proposing, never claim something is saved) → output contract → scope limits. |
| G5.2 | Scope / safety | DECIDED | Study planning only; politely declines anything else; no medical/personal advice. Light study tips allowed. "I'm stressed/tired" → empathetic one-liner + `lighten_today` offer. |
| G5.3 | Language | DECIDED | English or Dutch; replies in `profile.locale`. |
| G5.4 | Prompt storage | DECIDED | Versioned TS files in `server/agent/prompts/` (no external prompt manager in v1). |

### G6. Agent evaluation

| # | Decision |
| :--- | :--- |
| G6.1 | DECIDED. A small **eval set** (`server/agent/evals/*.json`): ~15 utterances (English and Dutch) + a fixed schedule snapshot → expected intent, expected tool calls, and rule checks (no proposal breaks the cap/deadline/homework rule). Run by script against real Gemini; separate from unit tests. |
| G6.2 | DECIDED. Unit tests cover the tools and reply/proposal validation with a **mocked Gemini**, so they run offline in Vitest. |

---

## D. Spikes: ON DEMAND

The owner said not to over-research. **Run a spike only if something proves uncertain while building.** Throwaway scripts in `study-planner/spikes/`, not shipped. Secrets are loaded with `node --env-file=.env`; values are never printed.

| # | Question | Status | Pass criterion | Needs |
| :--- | :--- | :--- | :--- | :--- |
| S1 | Neon driver behaviour | ON DEMAND | Report `DATE` return type; prove an atomic exam+items insert works (CTE and/or `sql.transaction`); measure latency | `DATABASE_URL`; throwaway schema or Neon branch |
| S2 | Gemini structured output | ON DEMAND | One syllabus-split call with `responseSchema` returns schema-valid JSON; latency well under the Vercel Hobby function limit | `GEMINI_API_KEY` |
| S3 | Nuxt 4 shared code + Vitest | ON DEMAND | A function in `shared/utils` is imported by app, server and a Vitest test | none |
| S4 | FullCalendar in Nuxt | ON DEMAND | Renders inside `<ClientOnly>`; `eventDrop` + `revert()` works; confetti imports client-only | none |
| S5 | Gemini tool-calling loop | ON DEMAND | Model calls ≥2 mock tools in sequence for "Plan my Bio test Friday, ch 1–3", then returns the final structured reply | `GEMINI_API_KEY` |

## E. Findings

_To be filled in if any spike is run._

## Owner decisions (resolve O1-O4 and the remaining open list)

| # | Topic | Status | Decision |
| :--- | :--- | :--- | :--- |
| O1 | `lighten_today` and homework | DECIDED | "Lighten today" only moves `exam_prep` items; homework is fixed. |
| O2 | Homework entry date | DECIDED | Homework is entered on the date it will be done (no "due next school day"). |
| O3 | Auto-park persistence | DECIDED | Auto-park on app open is persisted to the DB. |
| O4 | Next-day-prep-only days and streak | DECIDED | A day with only `next_day_prep` items neither breaks nor extends the streak. |
| O5 | Cap override | DECIDED | The cap override is only an explicit student choice in the "no room before exam" case; everything automatic respects the hard cap. |
| O6 | API `error` | DECIDED | `error` is a stable code string (`day_full`, `homework_fixed`, `bad_pin`, `not_found`, `validation`, ...); the UI translates it. |

No OPEN items remain.

## F. Development plan

| Phase | Scope | Notes |
| :--- | :--- | :--- |
| **1. Shared logic + tests** *(done, 77 tests passing)* | `shared/types/planner.ts`; `shared/utils/{dates,rules,slots,reshuffle,exam-plan,streak,surface}.ts`; Vitest | **Unit tests available at the end of Phase 1.** App and Agent both depend on this. |
| **2. Database, API, PIN** *(in progress)* | `server/db/schema.sql` (4 tables) + `db:migrate`; `server/utils/{db,api}.ts`; all routes (items, days, exams incl. PATCH/DELETE, reshuffle, profile, surface/init); PIN middleware + `POST /api/auth/pin` | App works without the agent after this phase's UI. |
| **3. UI** | Widgets, `SurfaceRenderer.vue`, composables, profile page + first-run form, FullCalendar (client-only), confetti, `@nuxtjs/i18n` (en/nl), Tailwind v4 | |
| **4. Agent** | Profile context, tools, prompts, tool-calling loop, `POST /api/ai/copilot`, `CornerAssistant`, evals | Mocked-Gemini unit tests + eval script. |
| **5. Polish + deploy** | Streak display, transitions, mobile checks, Vercel Hobby deploy (`DATABASE_URL`, `GEMINI_API_KEY`, `APP_PIN`) | |
