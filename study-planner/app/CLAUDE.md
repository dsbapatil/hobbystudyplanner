# app/

Nuxt client: pages, components, composables.

## Kids-first UX
Users are 14-16 years old. Check every UI change against this.
- Plain words, short sentences, friendly tone. No jargon ("slot budget", "constraint", "reshuffle strategy").
- Few controls. One obvious next action per screen; no tuning knobs or settings the app can decide itself.
- Big touch targets (at least 44px, e.g. `!min-h-11` on buttons). Must work on a phone.
- Never guilt the student about missed or unfinished work.
- Nothing changes the plan without the student seeing it and saying yes.
- All text exists in English and Dutch: `../i18n/locales/en.json` and `nl.json`. Dutch is often longer; check it fits.

## Patterns
- `<script setup lang="ts">`, Tailwind v4, shared classes such as `btn`, `btn-primary`, `btn-soft`, `val-card`. Style for dark mode too (`dark:`).
- State and mutations go through `composables/usePlanner.ts`; HTTP goes through `composables/useApi.ts`. Components do not call `$fetch` for planner data.
- Components never set surface mode or widgets directly: `dispatch(event)` and let `shared/utils/surface.ts` decide.
- A mutation is: api call, `reload()`, then `dispatch`. Failures go through `run()` in usePlanner, which shows a translated toast.
- Error codes are translated, never shown raw.
- Anything that adds, moves, edits or deletes a task, edits an exam date or changes a day goes through `saveChanges` in usePlanner (propose -> card if needed -> schedule). No client-side rule veto in components: the card offers "Do it anyway".
- `components/widgets/*` are auto-imported without a path prefix.

## Traps
- "Today" comes from the client's local date (`localIsoDate` / `today` from usePlanner), not from `toISOString()`.
- Pages are server-rendered and hydrated: guard `window`, `localStorage` and viewport checks with `onMounted`.
- FullCalendar warns about event or option keys it does not know; put custom data in `extendedProps`.
- The proposal card is `AgendaOptions.vue`, shared by Levi's chat and `HandChangeSheet.vue`. Levi gets the card back as text (`describeCard`, via `useAgendaText`): changing what it shows changes what "yes" refers to.

## Check
- No component tests. Run the app (`npm run dev`) and try it, both languages, phone width.
- `npx vue-tsc -b --noEmit` for types.
