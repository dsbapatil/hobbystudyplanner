# Study Planner (Levi)

Study planner for students aged 14–16 (English + Dutch). Nuxt 4 + Vue 3 + TS, Tailwind v4, raw SQL on Neon Postgres, Gemini co-pilot ("Levi"). Hobby project: free/open-source tools only, hosted on Vercel Hobby + Neon free tier. Family app: several student profiles, each with its own 4-digit PIN and fully isolated data (`profile_id` on every table).

Repo layout: the app is in `study-planner/` (all paths and commands below are relative to it; `cd study-planner` first). Specs are in `docs/`: `docs/study_planner_specification_design.md` (canonical spec) and `docs/design-review.md` (decisions log: A/B/C/G ids). Read the relevant section before changing behaviour.

## Commands

```
npm run dev            # nuxt dev, http://localhost:3000
npm test               # vitest run (node env, test/unit/**), no network or DB needed
npm run db:migrate     # applies server/db/schema.sql (idempotent), reads .env
npm run issues         # agent_issues: latest 50 (-- --since 7d --category X --source levi|signal --full) + counts by category
npm run logs           # latest server errors from app_errors (-- --source ai_copilot --since 24h --limit N)
npm run db:reset       # drops tables and reapplies schema.sql (-- --keep-profile to preserve student_profile)
npm run db:reset-legacy
npm run test:gemini    # smoke test of the real Gemini API
npx jiti server/agent/evals/run.ts [--only id] [--list] [--out f.json]   # live agent evals (costs API calls)
npx vue-tsc --noEmit   # type check
```

Env (server-only, `.env` is git-ignored, never print or commit it): `DATABASE_URL`, `GEMINI_API_KEY`, optional `SESSION_SECRET` (cookie signing), optional `APP_PIN` (only read by `db:migrate` to set profile 1's PIN on legacy DBs). Read via `serverConfig()` in `server/utils/config.ts`.

## Architecture

- `shared/` — pure TS imported by client, server and tests (`#shared/...` in app/server, relative paths in `server/agent` so evals run outside Nuxt).
  - `types/planner.ts`: the ontology (Exam, StudyItem, ScheduleSnapshot, SurfaceState, proposals).
  - `utils/rules.ts`: the deterministic rules (day masks, `checkPlacement`). `reshuffle.ts`, `slots.ts`, `exam-plan.ts`, `streak.ts`, `dates.ts`, `palette.ts`.
  - `utils/surface.ts`: `resolveSurface(event, state, snapshot) -> patch`, the single pure resolver for every UI trigger.
- `server/api/**` — Nitro routes, always `defineApiHandler`, always return `{ ok: true, data } | { ok: false, error: <code> }` (`ok()`/`fail()`/`ApiError` in `server/utils/api.ts`). Bodies validated with zod (`parseBody`).
- `server/middleware/pin.ts` — blocks `/api/**` without a valid session cookie (`sp_auth` = profileId + HMAC; public: `/api/auth/profiles`, `/api/auth/pin`, `/api/auth/logout`) and sets `event.context.profileId`; handlers call `requireProfileId(event)` and scope every query by it.
- `server/utils/db.ts` — `useDb()` (Neon HTTP), row mappers (snake_case -> camelCase), `loadSnapshot(profileId, today)`, `loadProfile(profileId)`.
- `server/agent/` — Gemini tool-calling loop (`loop.ts`, max `MAX_STEPS`=4), `config.ts` (model, limits), `prompts/system.ts` (bump `PROMPT_VERSION` on every prompt change), `tools/` (read / propose / ui; zod schemas double as Gemini function declarations), `evals/` (fixtures, `cases.json`, checks).
- `app/` — `composables/usePlanner.ts` is the single owner of snapshot + surface state; `useApi.ts` is the fetch layer; pages: index, exams, notes, profile, pin. `SurfaceRenderer` renders widget slots from `SurfaceState`; widgets in `app/components/widgets/` (auto-imported without path prefix). `CornerAssistant` = chat, `TaskBookModal`/`notes.vue` = per-item notes, `DailyCheckinCard` = school-day check-in.
- `i18n/locales/{en,nl}.json` — all UI text. Keep both files in sync.

## Domain rules (do not break; enforced in `shared/utils/rules.ts`)

- No hard per-day item cap. Each day has a soft study budget in minutes (`max_slots` × 40, default 120; `max_slots` 0 = rest day; `calendar_days.max_slots` overrides per date). Automatic placement prefers days under budget (avoiding rest days and revision days); Levi checks day impact (`dayImpact` in `shared/utils/day-impact.ts`) and makes room or asks the student. A revision day (a whole-subject revision item) belongs to that subject: no other exam prep there. `spillover` items use no study time.
- Day types: `school` | `weekend` | `vacation` (default by weekday; overrides in `calendar_days`).
- `homework`: school days and weekends (masked on vacation days), fixed to its date, never moved; overdue -> auto-parked (`spillover`).
- `next_day_prep`: school days and weekends (masked on vacation days), optional (not needed for day-complete/streak); overdue -> auto-parked.
- `exam_prep`: any day, strictly before `exam_date`, the only category that is reshuffled.
- Streak is computed, never stored. The server never computes "today": client sends `today=YYYY-MM-DD`.
- Gemini only proposes; it has no write tools. Every change is a proposal the student applies, and the API re-validates it. For exam plans Gemini proposes topic minutes and dates, which code validates (checkPlacement) and repairs with the deterministic workload-aware fallback. Gemini never emits HTML. Exception: the `report_issue` tool is a telemetry write to `agent_issues`, not a planner write.
- Agent intents are a closed list: `plan_exam`, `reshuffle`, `add_item`, `lighten_today`, `update_subjects`, `edit_plan`, `chat_only`. `edit_plan` carries `proposedChanges` (`ProposedChange[]`, validated by `shared/utils/changes.ts`, applied via `POST /api/changes/apply` in one transaction).

## Conventions and gotchas

- DB `snake_case`, TS `camelCase`. **Every DATE column must be selected `::text`** or the driver returns JS `Date` objects.
- Multi-row writes (`exams/confirm`, `reshuffle/apply`) must be all-or-nothing.
- Rules and the resolver emit `UiText` (`{ key, params }`) translation keys; the agent replies in `profile.locale` as plain text. API errors are stable codes (`homework_fixed`, `after_exam_date`, `bad_pin`, ...) the UI translates, so add keys to both locale files when adding a code.
- Components never set surface mode/widgets directly: mutation -> API -> reload snapshot -> dispatch event to `resolveSurface` -> apply patch (all in `usePlanner`).
- New business rules go in `shared/` with a unit test in `test/unit/` (helpers in `test/unit/helpers.ts`, fixed `TODAY = 2026-12-14`, a Monday). Agent tests mock Gemini; only `evals/run.ts` hits the real API.
- Spec drift: `notes` on items, `notes.vue`, `TaskBookModal` and `DailyCheckinCard` postdate the spec's 4-table/6-widget description; check code first if they disagree. Model name is set only in `server/agent/config.ts`.
- `.nuxt/`, `.output/`, `.neon`, `.env*` are generated or secret; don't edit or read them.
- Agent behaviour problems go to `agent_issues` (Levi's `report_issue` tool + code signals); messages are stored with student/profile names redacted, no profile id.
- Server errors go to `app_errors` via `logError()` (server/utils/error-log.ts); never log user text, names, notes or PINs.
