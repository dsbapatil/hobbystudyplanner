<script setup lang="ts">
import type { DayType, IsoDate } from '#shared/types/planner'
import { effectiveDayType, visibleItemsOn } from '#shared/utils/rules'

// SpecialDayCard (04-components.md): one day, kept simple — what is planned that day,
// and whether it is a vacation day or a day without studying.
const props = defineProps<{
  date?: IsoDate
}>()

const { t } = useI18n()
const { snapshot, home, today, toggleDone, openTaskBook, setDayTypeRange } = usePlanner()
const { formatDate } = useUiText()

const activeDate = computed<IsoDate>(() => props.date ?? home.value?.focusDate ?? today.value ?? '')
const dayType = computed<DayType>(() => (snapshot.value && activeDate.value ? effectiveDayType(activeDate.value, snapshot.value.overrides) : 'school'))
const isOff = computed(() => dayType.value === 'vacation' || dayType.value === 'rest')
const isPast = computed(() => !!today.value && activeDate.value < today.value)

const tasks = computed(() =>
  snapshot.value && activeDate.value
    ? visibleItemsOn(activeDate.value, snapshot.value)
        .sort((a, b) => a.subject.localeCompare(b.subject) || a.id - b.id)
    : []
)

const subjectColor = (subject: string) => snapshot.value?.exams.find((e) => e.subject === subject)?.color

const saving = ref(false)
async function setDay(type: 'vacation' | 'rest' | 'normal') {
  if (!activeDate.value || saving.value) return
  saving.value = true
  await setDayTypeRange(activeDate.value, activeDate.value, type)
  saving.value = false
}
</script>

<template>
  <section class="card space-y-5" v-bind="uiWidget('SpecialDayCard', { date: activeDate })">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-xl font-extrabold text-slate-900 dark:text-slate-100">
        {{ activeDate ? formatDate(activeDate) : t('ui.nav.calendar') }}
      </h2>
      <span class="rounded-full bg-indigo-100 px-3 py-1 text-xs font-bold text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200">
        {{ t(`ui.dayType.${dayType}`) }}
      </span>
    </div>

    <!-- What is planned this day -->
    <ul v-if="tasks.length" class="space-y-3">
      <li v-for="item in tasks" :key="item.id" v-bind="uiRefs({ taskId: item.id })" class="flex items-center gap-3">
        <button
          type="button"
          class="flex size-10 shrink-0 items-center justify-center rounded-full border-2 text-base transition"
          :class="item.status === 'done' ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 dark:border-slate-500'"
          :aria-label="item.status === 'done' ? t('ui.checklist.untick') : t('ui.checklist.tick')"
          @click="toggleDone(item)"
        >
          <span v-if="item.status === 'done'">✓</span>
        </button>
        <button
          type="button"
          class="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl border-l-8 bg-slate-50 px-4 py-3 text-left hover:bg-slate-100 dark:bg-slate-900/50 dark:hover:bg-slate-700/60"
          :style="{ borderLeftColor: subjectColor(item.subject) ?? '#cbd5e1' }"
          @click="openTaskBook(item.id, 'day')"
        >
          <span class="min-w-0 flex-1">
            <span class="block font-semibold leading-snug break-words" :class="{ 'line-through opacity-60': item.status === 'done' }">{{ item.topicOrSection }}</span>
            <span class="block truncate text-xs text-slate-500 dark:text-slate-400">{{ item.subject }}<template v-if="item.status === 'spillover'">, {{ t('ui.checklist.notFinished').toLowerCase() }}</template></span>
          </span>
          <span aria-hidden="true">📖</span>
        </button>
      </li>
    </ul>
    <p v-else class="rounded-2xl bg-slate-50 py-6 text-center text-sm text-slate-500 dark:bg-slate-900/50 dark:text-slate-400">
      {{ t('ui.specialDay.nothingPlanned') }}
    </p>

    <!-- Make this day a day off, or back to normal -->
    <div v-if="!isPast" class="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-700">
      <p class="text-sm font-bold text-slate-700 dark:text-slate-200">{{ t('ui.specialDay.thisDay') }}</p>
      <div class="grid gap-3" :class="isOff ? 'grid-cols-1' : 'grid-cols-2'">
        <template v-if="!isOff">
          <button
            type="button"
            class="min-h-16 rounded-2xl border-2 border-amber-200 bg-amber-50 px-3 py-2 text-center transition hover:border-amber-400 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/30"
            :disabled="saving"
            @click="setDay('vacation')"
          >
            <span class="block font-bold">{{ t('ui.vacation.vacation') }}</span>
            <span class="block text-xs text-slate-500 dark:text-slate-400">{{ t('ui.vacation.vacationHint') }}</span>
          </button>
          <button
            type="button"
            class="min-h-16 rounded-2xl border-2 border-rose-200 bg-rose-50 px-3 py-2 text-center transition hover:border-rose-400 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/30"
            :disabled="saving"
            @click="setDay('rest')"
          >
            <span class="block font-bold">{{ t('ui.vacation.rest') }}</span>
            <span class="block text-xs text-slate-500 dark:text-slate-400">{{ t('ui.vacation.restHint') }}</span>
          </button>
        </template>
        <button
          v-else
          type="button"
          class="min-h-16 rounded-2xl border-2 border-indigo-200 bg-indigo-50 px-3 py-2 text-center transition hover:border-indigo-400 disabled:opacity-50 dark:border-indigo-800 dark:bg-indigo-950/30"
          :disabled="saving"
          @click="setDay('normal')"
        >
          <span class="block font-bold">{{ t('ui.vacation.normal') }}</span>
          <span class="block text-xs text-slate-500 dark:text-slate-400">{{ t('ui.vacation.normalHint') }}</span>
        </button>
      </div>
    </div>
  </section>
</template>
