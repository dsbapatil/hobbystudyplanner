# Flexible Study Planner — Requirements & Design Specification

**Target Audience:** Students aged 14–16  
**Deployment Target:** Vercel (Free Hobby Plan) + Neon Serverless Postgres + Gemini API  
**Stack:** Nuxt 4 + Vue 3 + TypeScript (free / open-source tools only, hobby project)  
**Languages:** English and Dutch (UI and agent replies)  
**UI Paradigm:** Hybrid Co-Pilot & Declarative Generative UI (Standard Anchor Workspace + Corner AI Assistant + Dynamic Widget Composition)

---

## 0. Core Engineering Principles

1. **Simplicity (No Overengineering):** No minute-level time tracking, no multi-user auth complexity, and no heavy background job queues. Every feature maps directly to a clear daily study action.
2. **Consistency:** Uniform naming (`snake_case` in DB, `camelCase` in TypeScript), predictable REST API routes, uniform widget props, and standardized JSON response shapes (`{ ok: boolean, data?, error? }`).
3. **Kid-Friendly UX (Ages 14–16):** Visual calendar grid, clear color-coding by subject, low-friction check-ins, clear explanations when the layout adapts, and immediate visual rewards (animated ticks, progress bar, confetti).
4. **Human-Understandable & Maintainable:** Strict separation between deterministic scheduling rules (server code), reusable UI widgets (bounded catalog), and natural-language/planning assistance (Gemini API).

---

## 1. Functional & Non-Functional Requirements

### 1.1 Core Functional Requirements

* **FR-1 — Visual Day-Grid Calendar:** Display a monthly/weekly day-by-day calendar where each date shows its planned study items color-coded by subject, exam deadlines, and day type (`school`, `weekend`, `vacation`).
* **FR-2 — Daily Study Budget (the "3-item cap"):** In plain words: **a day can hold at most 3 study items, which is about 2 hours of studying (roughly 40 minutes per item).** The app does not track minutes; it only counts items. The cap is a **hard block**: a 4th item cannot be added or dragged onto a full day, and reshuffle options never exceed it. A specific date can override the cap via `max_slots` in `calendar_days`. Items parked on the catch-up list (`spillover`) do not use a slot.
* **FR-3 — Three Activity Categories:**
  * `homework`: A school assignment that must be done **on its own day**. It is fixed to that date and is **never moved or reshuffled**. School days only. If it becomes overdue it is **auto-parked** to the catch-up list.
  * `next_day_prep`: Quick preparation for tomorrow's classes. **Optional**: it uses a slot, but it is never required for "day complete" or the streak. School days only. If overdue it is **auto-parked**.
  * `exam_prep`: Topic or section revision tied to an exam. The **only category that is reshuffled**. Must be scheduled **strictly before** the exam date. Allowed on any day type.
* **FR-4 — School Day vs. Vacation / Weekend Rules:**
  * Calendar dates have a `day_type` (`school`, `weekend`, or `vacation`).
  * On `weekend` and `vacation` days, `homework` and `next_day_prep` are blocked and hidden (they are school-day only), so all slots can go to `exam_prep`.
* **FR-5 — Exam-Driven AI Plan Generator:** A student can enter (or chat) a subject, an `exam_date`, and syllabus topics/sections. Gemini splits the input into discrete `exam_prep` items and distributes them across available days on or before `exam_date`.
* **FR-6 — Overdue Handling & Interactive Reshuffling:**
  * On app open: overdue `homework` and `next_day_prep` are **auto-parked** (`spillover`, catch-up list) with an explanatory banner. Then, if any `exam_prep` item is overdue, the app shows the reshuffle flow.
  * The student's "Didn't finish" action reshuffles **only today's pending `exam_prep`** items.
  * Because the exam date is a hard deadline, the app generates **2–3 concrete reshuffle options** (fill next free slots, spread out, park on catch-up list) and lets the student apply one with a single click. Options never break the daily cap or place an item on/after the exam date.
* **FR-9 — Exam Management:** The student sets an exam's name/title, subject and date, and can **edit or delete** exams. Moving the date earlier makes items now after it overdue, which triggers a reshuffle. Deleting an exam deletes its pending items.
* **FR-10 — Student Profile:** A single profile (name, school year, language, subjects, notes) is entered on a first-run form and editable on a profile screen. It is always part of the agent's context.
* **FR-11 — Bilingual UI (English + Dutch):** All UI text and agent replies are available in English and Dutch. Agent replies use `profile.locale`. Rules and the resolver emit translation keys (`UiText`) and the UI translates them.
* **FR-12 — PIN Lock:** The public URL is protected by a simple PIN (`APP_PIN`) stored as an httpOnly cookie and checked in server middleware.
* **FR-7 — Hybrid Dynamic UI Surface & Corner AI Co-Pilot:**
  * The page loads a familiar default workspace with a compact AI assistant docked in the corner.
  * The surface is **trigger-driven**: any trigger can change which widgets are visible, how they are arranged, and what data they show. Three trigger sources exist:
    1. **App events** — page load, item marked done, day filled to capacity, all items for the day completed, item saved/moved.
    2. **Human actions** — ticking items, toggling day type, dragging items, clicking quick chips, opening a date.
    3. **Agent responses** — the Gemini co-pilot's reply can carry a UI change (switch mode, show a draft or reshuffle options) alongside its chat text.
  * All triggers flow through **one resolver** that combines the trigger, the current state, and the schedule data into a surface update. The scenarios in §3.3 are examples of resolver rules, not a closed list; new scenarios are added as new rules.
  * Triggers only fire while the app is open. There are **no background jobs and no time-based scheduling** (no cron, no timers).
  * Whenever the layout adapts automatically, a brief, friendly banner explains *why* so the student never feels confused.
* **FR-8 — Completion Satisfaction & Progress Tracking:**
  * Ticking off an item updates `status = 'done'`, plays a checkbox animation, updates the daily 2-hour progress bar, and fires a confetti burst (`canvas-confetti`).
  * Completing all items for a day triggers a celebratory "Day Complete" burst and increments the student's study streak.

### 1.2 Non-Functional Requirements

* **NFR-1 — Security:** `GEMINI_API_KEY`, `DATABASE_URL` and `APP_PIN` stay strictly server-side in Vercel environment variables.
* **NFR-2 — Responsiveness:** Works smoothly on desktop browsers, tablets, and phones.
* **NFR-3 — Zero Maintenance Hosting:** Runs on Vercel Hobby + Neon Free Tier with zero server administration.

---

## 2. High-Level Design (HLD)

### 2.1 System Architecture

The application uses a **3-layer serverless architecture** driven by a shared reactive `SurfaceState`:

```
┌────────────────────────────────────────────────────────────────────┐
│                       Browser (Student UI)                         │
│                                                                    │
│  ┌──────────────────────────────────────────┐  ┌────────────────┐  │
│  │        Dynamic Surface Renderer          │  │     Corner     │  │
│  │  • Top Banner Slot                       │  │   Assistant    │  │
│  │  • Primary Focus Slot                    │◄─┼─► (Co-Pilot)   │  │
│  │  • Secondary / Calendar Slot             │  │                │  │
│  └────────────────────┬─────────────────────┘  └───────┬────────┘  │
└───────────────────────┼────────────────────────────────┼───────────┘
                        │     Shared SurfaceState        │
                        └───────────────┬────────────────┘
                                        │ JSON over HTTPS (/api/*)
┌───────────────────────────────────────▼────────────────────────────┐
│            Vercel Serverless API Layer (Nuxt 4 / Nitro)            │
│                                                                    │
│  ┌──────────────────────────┐      ┌────────────────────────────┐  │
│  │   Deterministic Engine   │      │     Gemini AI Service      │  │
│  │  • 3-item/day (2hr) cap  │      │  • Tool-calling loop       │  │
│  │  • School/Vacation mask  │      │    (read/propose/UI tools) │  │
│  │  • Exam-date ceiling     │      │  • Syllabus topic split    │  │
│  │  • Startup backlog check │      │  • Reshuffle explanations  │  │
│  │  • PIN middleware        │      │  (profile in context)      │  │
│  └────────────┬─────────────┘      └─────────────┬──────────────┘  │
└───────────────┼──────────────────────────────────┼─────────────────┘
                │ Raw SQL (@neondatabase/serverless) │ @google/genai
┌───────────────▼────────────────┐   ┌─────────────▼─────────────────┐
│    Neon Serverless Postgres    │   │       Google Gemini API       │
│  • calendar_days               │   │    (gemini-2.5-flash)         │
│  • exams                       │   └───────────────────────────────┘
│  • study_items                 │
│  • student_profile             │
└────────────────────────────────┘
```

### 2.2 Separation of Responsibilities

* **Deterministic Code handles:** Date math, enforcing the 3-item (2-hour) daily cap, blocking `homework`/`next_day_prep` on weekends/vacations, verifying `scheduled_date < exam_date`, auto-parking overdue homework/prep, assigning dates for exam plans, PIN checks, and saving database updates.
* **Bounded Widget Catalog handles:** Visual presentation and user input using 6 consistent, pre-built components. Gemini never generates raw HTML/CSS.
* **Gemini AI handles:** Splitting syllabus text into bite-sized topics, explaining the deterministic reshuffle options, interpreting natural-language chat commands, light study tips, and selecting appropriate surface modes. Scope is **study planning only**; it politely declines anything else. It has read/propose/UI tools only (no write tools) and replies in the student's language (`profile.locale`).

---

## 3. Modular Component Catalog & Scenario Combinations

### 3.1 The 6 Bounded Widgets ("Lego Bricks")

Every widget adheres to uniform styling, subject color tokens, and predictable props:

| Widget ID | Component Name | Purpose & Display | Key User Interactions |
| :--- | :--- | :--- | :--- |
| `capacity_bar` | `DailyCapacityBar` | Shows progress toward the **2-hour daily cap** (0/3 to 3/3 slots) and current day type (`School`, `Weekend`, `Vacation`). | Switch selected date's `day_type` (`School` ↔ `Vacation`). |
| `today_checklist` | `TodayChecklist` | Displays study items for the focused date grouped by category (hiding `homework` and `next_day_prep` on weekends/vacations). | Tick item `done` (tick + confetti), mark `spillover`, or add a quick item. |
| `reshuffle_picker` | `ReshufflePicker` | Displays 2–3 side-by-side replan cards when items spill over or days exceed capacity before `exam_date`. | One-click **Apply Plan** or **Dismiss / Keep As-Is**. |
| `syllabus_draft` | `SyllabusDraftCard` | Shows AI-generated `exam_prep` items mapped to recommended dates on or before `exam_date`. | Edit/remove draft items, adjust dates, or click **Save to Calendar**. |
| `calendar_grid` | `CalendarGrid` | FullCalendar DayGrid showing monthly/weekly dates, day types, exam deadlines, and color-coded study items. | Click any date to inspect/edit items, or drag-and-drop items across dates. |
| `corner_assistant` | `CornerAssistant` | Docked corner chat & notification co-pilot with quick-action chips and AI status notes. | Type natural-language requests (*"Plan Bio exam"*, *"I'm tired today"*) or click quick prompts. |

### 3.2 Surface Layout Slots

The main workspace consists of **3 predictable layout slots** plus the docked `CornerAssistant`:

1. **`bannerSlot` (Optional):** Context badge explaining why the view adapted (e.g., *"Adjusted: 2 topics from yesterday need a spot before Friday's Biology exam"*).
2. **`primarySlot` (Left / Top Focus):** Main active task or decision widget.
3. **`secondarySlot` (Right / Main Grid):** Supporting calendar or schedule context.

### 3.3 Trigger-Driven Surface Composition

Every UI change follows one pipeline:

```
Trigger  →  Surface Resolver  →  SurfaceState patch  →  SurfaceRenderer
```

#### Trigger sources

| Source | Examples | Where it originates |
| :--- | :--- | :--- |
| **App events** | `app_opened`, `item_done`, `item_moved`, `day_full`, `day_completed`, `exam_saved`, `reshuffle_applied` | Emitted by the client after a page load or after an API call returns |
| **Human actions** | `day_type_toggled`, `date_selected`, `add_exam_clicked`, `didnt_finish_clicked`, `draft_dismissed` | Widget interactions |
| **Agent responses** | `agent_intent` carrying `targetMode` + `payload` (syllabus draft, reshuffle options) | `/api/ai/copilot` reply |

There are no time-based triggers. A state that depends on the date (e.g. overdue items, an approaching exam) is evaluated when `app_opened` fires.

#### Resolver rules

* The resolver is a **pure, deterministic function**: `resolveSurface(event, currentState, scheduleData) → SurfacePatch`.
* It holds an ordered list of **rules**. Each rule matches on event type and/or data conditions and returns a patch: mode, banner, slot widgets, and widget payload.
* **Priority** settles conflicts, from highest to lowest: an open decision widget the student is using (draft or reshuffle) → behind schedule → exam planning → day complete → vacation/weekend → normal day. A lower-priority rule never replaces an open decision widget; it only updates the banner or the assistant message.
* **Agent intents go through the same resolver.** The agent's payload is validated (3-slot cap, day-type mask, `date <= exam_date`, widget IDs from the catalog) before it can reach the surface. Invalid parts are dropped, and the assistant says so.
* Every patch that changes the layout includes a `bannerMessage` explaining why.

#### Example scenarios (rules, not a closed list)

| Scenario | Trigger | `bannerSlot` | `primarySlot` | `secondarySlot` | `CornerAssistant` Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Normal Day** *(Default)* | Page load with no overdue items | Hidden (or Streak badge) | `DailyCapacityBar` + `TodayChecklist` | `CalendarGrid` | Minimized / ready with quick chips (*"+ Add Exam"*, *"Wrap Up Day"*). |
| **2. Behind Schedule** | Startup check finds overdue `exam_prep` (overdue homework/prep were already auto-parked), or student clicks *"Didn't finish"* (today's pending `exam_prep` only) | Catch-up alert explaining overdue items & nearest `exam_date` | `ReshufflePicker` + `TodayChecklist` (overdue highlighted) | `CalendarGrid` (target days highlighted) | Expands briefly with a friendly nudge & summary of options. |
| **3. New Exam Planning** | Student clicks *"+ Add Exam"* or chats *"I have a Math test Friday on Ch. 4–5"* | Draft plan badge | `SyllabusDraftCard` | `CalendarGrid` (shows open slots before `exam_date`) | Guides syllabus refinement (*"Want lighter days before Thursday?"*). |
| **4. Vacation / Weekend** | Selected date or current day is `weekend` or `vacation` | *"Vacation Mode: Homework & Next-Day Prep hidden"* | `DailyCapacityBar` + `TodayChecklist` (`exam_prep` only) | `CalendarGrid` | Suggests using open 2-hour slots for upcoming exams. |
| **5. Day Complete** | All items for today marked `done` | Celebration banner + updated streak | `DailyCapacityBar` (100%) + `TodayChecklist` (completed) | `CalendarGrid` | Fires celebratory message & optional preview of tomorrow. |

---

## 4. Tech Stack

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Full-Stack Framework** | **Nuxt 4 + Vue 3 + TypeScript** | Single codebase for frontend UI + `server/api/*` (Nitro) serverless routes; zero-config deployment on Vercel. |
| **Styling** | **Tailwind CSS v4** | Fast, consistent utility styling with clean color tokens for subjects and statuses. |
| **Calendar UI** | **FullCalendar v6 (`@fullcalendar/vue3` + `daygrid` + `interaction`)** | Reliable day-grid view with drag-and-drop date movement. Rendered client-only (`<ClientOnly>`). |
| **Completion Effects** | **`canvas-confetti`** | Tiny, dependency-free confetti bursts upon completing tasks and days. |
| **Database** | **Neon (Serverless Postgres)** | Free tier on Vercel Marketplace; scales to zero. |
| **Query Layer** | **Raw SQL via `@neondatabase/serverless`** (no ORM) | Only 4 tables; fewer moving parts. Schema lives in `server/db/schema.sql`, applied with `npm run db:migrate`. |
| **Validation** | **zod** | One library for API bodies and Gemini output. |
| **Unit tests** | **Vitest** | Tests the shared pure rules/resolver and agent tools (mocked Gemini) offline. |
| **AI SDK** | **`@google/genai`** | Official Google GenAI SDK: function calling (tool loop) and JSON Schema outputs. |
| **i18n** | **`@nuxtjs/i18n`** | English + Dutch UI. |
| **Hosting** | **Vercel Hobby + Neon free tier** | Free; hobby project, free/open-source tools only. |

---

## 5. Pre-Requisites & Setup Checklist

1. **Accounts (All Free Tier):**
   * GitHub account (to host the repository and trigger automatic Vercel deployments).
   * Vercel account (Hobby plan).
   * Google AI Studio account to generate a `GEMINI_API_KEY`.
2. **Local Development Tools (Windows):**
   * Node.js (v20 LTS or newer) and `npm`.
   * Git and VS Code.
3. **Environment Variables (`.env` locally & Vercel Project Settings):**
   * `DATABASE_URL` — Provided automatically when linking Neon via Vercel Marketplace (exposed to code through Nuxt `runtimeConfig`, server-only).
   * `GEMINI_API_KEY` — Your Gemini API key from Google AI Studio.
   * `APP_PIN` — A simple 4-digit PIN. After `POST /api/auth/pin` succeeds, an httpOnly cookie is set and server middleware blocks all other `/api/*` calls without it, so only the student can edit the schedule or use Gemini quota on the public URL.

---

## 6. Detailed Design

### 6.1 Database Schema (4 Tables Only)

Defined in `server/db/schema.sql`, applied with `npm run db:migrate`. Dates stay `DATE`; **verify** that the Neon driver returns them as `YYYY-MM-DD` strings. If it returns JS `Date` objects, cast in queries (`date::text`). The server never computes "today" (the client sends it).

#### 1. `calendar_days`
Stores overrides for specific dates (defaults are inferred automatically: Mon–Fri = `school`, Sat–Sun = `weekend`).

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `date` | `DATE` | `PRIMARY KEY` | Format `YYYY-MM-DD` |
| `day_type` | `VARCHAR(16)` | `NOT NULL` | `'school' \| 'weekend' \| 'vacation'` |
| `max_slots` | `INT` | `DEFAULT 3` | 3 slots ≈ 2 hours max study (about 40 min each); per-date override |

#### 2. `exams`
Stores fixed exam milestones.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `SERIAL` | `PRIMARY KEY` | |
| `subject` | `VARCHAR(64)` | `NOT NULL` | e.g., `"Biology"`, `"Math"` |
| `title` | `VARCHAR(128)` | `NOT NULL` | e.g., `"Unit 2 Cell Biology Test"` |
| `exam_date` | `DATE` | `NOT NULL` | Hard deadline: related `exam_prep` must be strictly before it |
| `color` | `VARCHAR(16)` | `NOT NULL` | Hex color for calendar badges |

#### 3. `study_items`
Stores every daily study unit (no minutes).

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `SERIAL` | `PRIMARY KEY` | |
| `scheduled_date` | `DATE` | `NOT NULL` | Assigned study day |
| `subject` | `VARCHAR(64)` | `NOT NULL` | Subject name |
| `category` | `VARCHAR(20)` | `NOT NULL` | `'homework' \| 'next_day_prep' \| 'exam_prep'` |
| `topic_or_section` | `VARCHAR(200)` | `NOT NULL` | e.g., `"Ch. 4.2 Mitosis Diagrams"` |
| `status` | `VARCHAR(16)` | `DEFAULT 'pending'` | `'pending' \| 'done' \| 'spillover'` |
| `exam_id` | `INT` | `FK -> exams.id (NULLABLE)` | Required when `category = 'exam_prep'` |
| `created_at` | `TIMESTAMP` | `DEFAULT NOW()` | |

Status meanings: `pending` = to do on its date; `done` = finished; `spillover` = parked on the catch-up list (keeps its original date, uses no slot, shown until rescheduled to `pending` with a new date, or deleted).

#### 4. `student_profile`
Single row (enforce with `id INT PRIMARY KEY CHECK (id = 1)`). Always part of the agent's context.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `INT` | `PRIMARY KEY CHECK (id = 1)` | Single-row table |
| `name` | `VARCHAR(64)` | `NOT NULL` | |
| `school_year` | `VARCHAR(32)` | | e.g. `"Year 3"` |
| `locale` | `VARCHAR(2)` | `NOT NULL DEFAULT 'en'` | `'en' \| 'nl'`; UI language and agent reply language |
| `subjects` | `TEXT[]` (or `JSONB`) | | Student's subjects |
| `notes` | `TEXT` | | Free-form (preferences, tone) |

### 6.2 Shared Reactive `SurfaceState` Contract

```typescript
export type SurfaceMode =
  | 'normal_day'
  | 'behind_schedule'
  | 'exam_planning'
  | 'vacation_mode'
  | 'day_complete';

export type WidgetId =
  | 'capacity_bar'
  | 'today_checklist'
  | 'reshuffle_picker'
  | 'syllabus_draft'
  | 'calendar_grid';

export interface SurfaceState {
  mode: SurfaceMode;
  bannerMessage: UiText | null;   // translation key + params, translated by the UI
  primaryWidgets: WidgetId[];
  secondaryWidgets: WidgetId[];
  assistantPrompt: UiText | null;
  activePayload?: {
    reshuffleOptions?: ReshuffleOption[];
    syllabusDraft?: DraftStudyItem[];
  };
}

// Every trigger, from any source, is one of these events
export type SurfaceEvent =
  // App events
  | { source: 'app'; type: 'app_opened' }
  | { source: 'app'; type: 'item_done' | 'item_moved'; itemId: number }
  | { source: 'app'; type: 'day_full' | 'day_completed'; date: string }
  | { source: 'app'; type: 'exam_saved' | 'reshuffle_applied' }
  // Human actions
  | { source: 'human'; type: 'date_selected' | 'day_type_toggled'; date: string }
  | { source: 'human'; type: 'add_exam_clicked' | 'didnt_finish_clicked' | 'draft_dismissed' }
  // Agent responses
  | { source: 'agent'; type: 'agent_intent'; targetMode?: SurfaceMode; payload?: SurfaceState['activePayload']; replyText: string };

export type SurfacePatch = Partial<SurfaceState>;

// Pure and deterministic: same inputs always give the same patch
export function resolveSurface(
  event: SurfaceEvent,
  current: SurfaceState,
  data: ScheduleSnapshot // today, day types, items, exams
): SurfacePatch;
```

### 6.3 Consistent API Contract

Every endpoint returns the exact same envelope:

```typescript
type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };
```

Implemented with small `ok(data)` / `fail(status, code)` helpers in `server/utils/api.ts`. The `error` value is a **stable error code** (e.g. `day_full`, `homework_fixed`, `day_type_blocked`, `after_exam_date`, `bad_pin`) that the UI translates into English or Dutch. The client always sends its local `today`.

| Method & Route | Purpose | Request Body / Params | Response Data |
| :--- | :--- | :--- | :--- |
| `POST /api/auth/pin` | PIN login; sets httpOnly cookie. All other `/api/*` routes require it (middleware) | `{ pin }` | `{ authenticated: true }` |
| `GET /api/profile` | Read the student profile (null before first run) | — | `{ profile \| null }` |
| `PUT /api/profile` | Create/update the student profile | `{ name, school_year, locale, subjects, notes }` | `{ profile }` |
| `GET /api/surface/init` | Startup check: auto-parks overdue homework/prep, loads schedule, finds overdue `exam_prep`, returns initial `SurfaceState` | `?today=YYYY-MM-DD&from=...&to=...` | `{ surfaceState, days, exams, items, streak, profile }` |
| `POST /api/items` | Add a single study item (validates day type, category rules & hard 3-slot limit) | `{ scheduled_date, subject, category, topic_or_section, exam_id? }` | `{ item }` (or error `day_full`, `day_type_blocked`, `after_exam_date`) |
| `PATCH /api/items/[id]` | Toggle `done`/`pending` or drag-move `scheduled_date` (`homework` cannot be moved: `homework_fixed`) | `{ status?, scheduled_date? }` | `{ item, dayCompleted: boolean }` |
| `DELETE /api/items/[id]` | Remove an item | — | `{ deletedId }` |
| `POST /api/days/type` | Mark a date or range as `vacation` or `school` | `{ startDate, endDate, day_type }` | `{ updatedDates }` |
| `POST /api/ai/copilot` | Unified AI endpoint for corner chat, exam syllabus splitting, and reshuffle proposals | `{ message, today, context }` | `{ replyText, surfacePatch?, actionType }` |
| `POST /api/exams/confirm` | Save confirmed `SyllabusDraftCard` items + exam record in one transaction | `{ subject, title, exam_date, color, items[] }` | `{ exam, createdItems }` |
| `PATCH /api/exams/[id]` | Edit exam title/subject/date. Moving the date earlier makes later `exam_prep` items overdue, which triggers a reshuffle | `{ title?, subject?, exam_date? }` | `{ exam, overdueItemIds }` |
| `DELETE /api/exams/[id]` | Delete an exam and its pending items | — | `{ deletedId, deletedItemCount }` |
| `POST /api/reshuffle/apply` | Apply the student's chosen `ReshufflePicker` option in one transaction | `{ moves: Array<{ itemId, newDate, newStatus? }> }` | `{ updatedCount }` |

### 6.4 Core Business Logic & Gemini Integration

#### A. Deterministic Rules (`shared/utils/rules.ts`, `slots.ts`, `reshuffle.ts`, `exam-plan.ts`, `streak.ts`, `surface.ts`)
Pure TypeScript in `shared/` so client, server and Vitest import the same code. Rules and the resolver emit translation keys (`UiText`) rather than finished sentences.
1. **Effective Day Type:** If `date` exists in `calendar_days`, use its `day_type`; otherwise Saturday/Sunday = `'weekend'`, Monday–Friday = `'school'`.
2. **Category Rules:**
   * `homework`: school days only; **fixed to its date, never moved or reshuffled** (moves rejected with `homework_fixed`). Overdue homework is auto-parked to `spillover`.
   * `next_day_prep`: school days only; uses a slot but is **optional** (not needed for "day complete" or the streak). Overdue ones are auto-parked.
   * `exam_prep`: any day type; must be **strictly before** `exam_date`; the only category that is reshuffled.
   * On `'weekend'` or `'vacation'` days, `homework` and `next_day_prep` are hidden and blocked on creation. Toggling a day with such items to weekend/vacation parks them (`spillover`) with an explanatory banner.
3. **Daily Cap (3 items ≈ 2 hours):** Count items on `scheduled_date` where `status !== 'spillover'` against `max_slots` (default 3). At the limit the day is full and further adds/drags are **hard-blocked** (`day_full`). Reshuffle options never exceed the cap; if there is no room before the exam the app says so and offers to park the item or let the student explicitly pick a day.
4. **Streak:** Computed, not stored: consecutive days up to yesterday (plus today if complete) where the day had at least one required item (`homework`, `exam_prep`) and every required non-spillover item was `done`. `next_day_prep` is ignored. Days with no required items neither break nor extend the streak.
5. **Surface Resolver (`resolveSurface`, see §3.3 and §6.2):**
   * Handles every trigger: app events, human actions and agent responses.
   * On `app_opened`, overdue `homework` and `next_day_prep` are first auto-parked. Then, if any `exam_prep` item has `scheduled_date < today` and `status === 'pending'`, it sets `mode = 'behind_schedule'`, puts `reshuffle_picker` in `primaryWidgets`, and shows 2–3 deterministic options straight away (fill next free slots, spread out, park). Gemini can explain them on request. "Didn't finish" reshuffles only today's pending `exam_prep`.
   * The client calls the resolver after every event and merges the returned patch into `SurfaceState`. API responses (e.g. `dayCompleted: true` from `PATCH /api/items/[id]`) are turned into app events, which then go to the resolver.

#### B. Gemini Agent (`server/utils/gemini.ts`, `server/agent/`)
Using `@google/genai` with `gemini-2.5-flash`, `POST /api/ai/copilot` runs a **server-side tool-calling loop** (Gemini function calling, max ~4 steps per message). The prompt always includes the **student profile** and a compact schedule snapshot. Tools are **read** (`get_schedule`, `get_exams`, `get_overdue`, `find_free_slots`), **propose** (`propose_exam_plan`, `propose_reshuffle`, `propose_item`, `propose_lighten_day`) and **UI** (`show_widget`). There are **no write tools**: every change is a proposal the student applies with a click, and the normal APIs validate it again.

The final reply is validated with zod as `{ replyText, intent, proposal? }`:
* `replyText`: Short, encouraging teen-friendly message in `profile.locale` (English or Dutch). May include light study tips; anything outside study planning is politely declined.
* `intent`: One of `plan_exam`, `reshuffle`, `add_item`, `lighten_today`, `chat_only` (anything else falls back to `chat_only`).
* `proposal`: Exam plan (Gemini only splits topics; **code assigns dates**), reshuffle options (2–3), a new item, or a lighten-day move set, all respecting the cap and the category rules.

Chat history is not stored; the client sends the last ~6 messages plus its local `today`. The client wraps the reply as an `agent_intent` event and sends it through `resolveSurface`. Gemini can propose a UI change but never applies one directly. If Gemini fails, chat shows a friendly error and all non-AI flows keep working.

### 6.5 Project Folder Structure (Nuxt 4)

```
study-planner/
├── app/
│   ├── app.vue                         # App shell, theme, PIN gate
│   ├── pages/
│   │   ├── index.vue                   # Surface renderer + CornerAssistant host
│   │   └── profile.vue                 # Student profile (also first-run form)
│   ├── components/
│   │   ├── SurfaceRenderer.vue         # Maps WidgetId[] into banner/primary/secondary slots
│   │   └── widgets/                    # DailyCapacityBar, TodayChecklist, ReshufflePicker,
│   │                                   # SyllabusDraftCard, CalendarGrid (client-only), CornerAssistant
│   └── composables/
│       ├── useSurface.ts               # SurfaceState + resolver wiring
│       └── useApi.ts                   # Fetch wrapper for the { ok, data | error } envelope
├── shared/                             # Pure TS, imported by client, server and tests
│   ├── types/planner.ts                # SurfaceState, StudentProfile, UiText, API types
│   └── utils/
│       ├── dates.ts
│       ├── rules.ts                    # Day type, category rules, cap
│       ├── slots.ts                    # Free-slot finder
│       ├── reshuffle.ts                # Deterministic options
│       ├── exam-plan.ts                # Assigns dates to split topics
│       ├── streak.ts
│       └── surface.ts                  # resolveSurface
├── server/
│   ├── api/**                          # Routes listed in §6.3
│   ├── utils/{db,api,gemini}.ts        # Neon client, ok/fail helpers, Gemini client
│   ├── agent/{prompts,tools,loop,evals}/
│   ├── middleware/pin.ts               # PIN cookie check
│   └── db/schema.sql                   # 4 tables, applied by `npm run db:migrate`
├── i18n/locales/{en,nl}.json
├── test/unit/**
├── vitest.config.ts
├── nuxt.config.ts
├── package.json
└── .env
```

---

## 7. Phased Development Plan

Spikes S1–S5 (see `design-review.md`) are **on demand**: run one only if something proves uncertain while building.

### Phase 1: Shared Types, Rules & Resolver + Vitest *(in progress)*
* `shared/types/planner.ts`, and `shared/utils/{dates,rules,slots,reshuffle,exam-plan,streak,surface}.ts`.
* Vitest unit tests for all of it. **Unit tests are available at the end of Phase 1.**

### Phase 2: Database, API Routes & PIN
* `server/db/schema.sql` (4 tables) + `npm run db:migrate`; `server/utils/{db,api}.ts`.
* Routes in §6.3 (items, days, exams incl. PATCH/DELETE, reshuffle, profile, surface/init), `server/middleware/pin.ts` and `POST /api/auth/pin`.

### Phase 3: UI Widgets, Surface Renderer, i18n & Tailwind
* Widgets, `SurfaceRenderer.vue`, `useSurface`/`useApi`, profile page and first-run form, FullCalendar (client-only), confetti.
* `@nuxtjs/i18n` with `en.json` and `nl.json`; Tailwind v4 styling.

### Phase 4: Agent
* Profile context, tools, prompts, tool-calling loop, `POST /api/ai/copilot`, `CornerAssistant`, and the eval set (`server/agent/evals`). Unit tests use a mocked Gemini.

### Phase 5: Polish & Vercel Deploy
* Streak display, transitions, mobile checks, then deploy to Vercel Hobby with `DATABASE_URL`, `GEMINI_API_KEY` and `APP_PIN`.
