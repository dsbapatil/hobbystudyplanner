<script setup lang="ts">
import type { DayType, IsoDate, StudySession } from '#shared/types/planner'
import { effectiveDayType, effectiveSession, findOverride } from '#shared/utils/rules'

const props = defineProps<{
  date?: IsoDate
}>()

const { t, locale } = useI18n()
const { snapshot, home, today, setDay, addCommitment, deleteCommitment } = usePlanner()
const { formatDate } = useUiText()

const activeDate = computed<IsoDate>(() => props.date ?? home.value?.focusDate ?? today.value ?? '')
const endDate = ref<IsoDate>('')
watch(activeDate, (d) => { endDate.value = d }, { immediate: true })

const currentDayType = computed<DayType>(() => (snapshot.value && activeDate.value ? effectiveDayType(activeDate.value, snapshot.value.overrides) : 'school'))
const currentSession = computed<StudySession>(() => (snapshot.value && activeDate.value ? effectiveSession(activeDate.value, snapshot.value.overrides) : 'normal'))
const currentRemark = computed(() => (snapshot.value && activeDate.value ? findOverride(activeDate.value, snapshot.value.overrides)?.remark ?? '' : ''))

const remarkInput = ref('')
const savingDay = ref(false)
watch(currentRemark, (v) => { remarkInput.value = v }, { immediate: true })

const DAY_TYPES: DayType[] = ['school', 'weekend', 'vacation', 'rest']
const SESSIONS: StudySession[] = ['normal', 'extended', 'max']

async function applyDay(patch: { dayType?: DayType; session?: StudySession; remark?: string }) {
  if (!activeDate.value || savingDay.value) return
  const to = endDate.value && endDate.value >= activeDate.value ? endDate.value : activeDate.value
  savingDay.value = true
  await setDay(activeDate.value, to, patch)
  savingDay.value = false
}

// Commitments
const commitments = computed(() => snapshot.value?.commitments ?? [])
const newName = ref('')
const newMinutes = ref(60)
const newMode = ref<'date' | 'weekly'>('weekly')
const newWeekday = ref(3)
const savingCommitment = ref(false)

const weekdayNames = computed(() => {
  const f = new Intl.DateTimeFormat(locale.value, { weekday: 'short', timeZone: 'UTC' })
  // 2024-01-07 is a Sunday
  return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2024, 0, 7 + i))))
})

async function createCommitment() {
  if (!newName.value.trim() || savingCommitment.value) return
  savingCommitment.value = true
  const ok = await addCommitment({
    name: newName.value.trim(),
    minutes: Math.min(720, Math.max(15, Number(newMinutes.value) || 60)),
    weekday: newMode.value === 'weekly' ? newWeekday.value : null,
    date: newMode.value === 'date' ? activeDate.value : null
  })
  savingCommitment.value = false
  if (ok) newName.value = ''
}

async function removeCommitment(id: number) {
  await deleteCommitment(id)
}
</script>

<template>
  <section class="card space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-lg font-extrabold text-slate-900 dark:text-slate-100">
        {{ activeDate ? formatDate(activeDate) : t('ui.nav.calendar') }}
      </h2>
      <span class="rounded-full bg-indigo-100 px-3 py-1 text-xs font-bold text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200">
        {{ t(`ui.dayType.${currentDayType}`) }} · {{ t(`ui.session.${currentSession}`) }}
      </span>
    </div>

    <!-- Optional end date for multi-day ranges (e.g. Dec 25-28 rest days) -->
    <label class="block text-xs font-semibold text-slate-500 dark:text-slate-400">
      {{ t('ui.vacation.to') }}
      <input v-model="endDate" type="date" class="input mt-1 text-sm" :min="activeDate" />
    </label>

    <!-- Day type -->
    <div class="space-y-2">
      <p class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{{ t('ui.vacation.dayType') }}</p>
      <div class="flex flex-wrap gap-2">
        <button
          v-for="dt in DAY_TYPES"
          :key="dt"
          type="button"
          class="min-h-10 rounded-full border px-3.5 text-sm font-semibold transition"
          :class="currentDayType === dt ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'"
          :disabled="savingDay"
          @click="applyDay({ dayType: dt })"
        >
          {{ t(`ui.dayType.${dt}`) }}
        </button>
      </div>
    </div>

    <!-- Study session -->
    <div v-if="currentDayType !== 'rest'" class="space-y-2">
      <p class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{{ t('ui.specialDay.session') }}</p>
      <div class="flex flex-wrap gap-2">
        <button
          v-for="s in SESSIONS"
          :key="s"
          type="button"
          class="min-h-10 rounded-full border px-3.5 text-sm font-semibold transition"
          :class="currentSession === s ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'"
          :disabled="savingDay"
          @click="applyDay({ session: s })"
        >
          {{ t(`ui.session.${s}`) }}
        </button>
      </div>
    </div>

    <!-- Remark -->
    <form class="flex gap-2" @submit.prevent="applyDay({ remark: remarkInput.trim() })">
      <input v-model="remarkInput" class="input min-w-0 flex-1 text-sm" maxlength="120" :placeholder="t('ui.specialDay.remarkPlaceholder')" />
      <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="submit" :disabled="savingDay">{{ t('ui.save') }}</button>
    </form>

    <!-- Commitments -->
    <div class="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
      <h3 class="text-sm font-bold text-slate-800 dark:text-slate-200">{{ t('ui.specialDay.commitments') }}</h3>
      <ul v-if="commitments.length" class="space-y-1.5">
        <li v-for="c in commitments" :key="c.id" class="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm dark:bg-slate-900/50">
          <span class="min-w-0 truncate">
            <strong>{{ c.name }}</strong> · {{ c.minutes }}m
            <span class="text-xs text-slate-500">({{ c.weekday != null ? t('ui.specialDay.every', { day: weekdayNames[c.weekday] }) : c.date }})</span>
          </span>
          <button class="btn btn-danger !min-h-8 !px-2.5 text-xs" type="button" @click="removeCommitment(c.id)">{{ t('ui.remove') }}</button>
        </li>
      </ul>
      <form class="grid grid-cols-1 gap-2 sm:grid-cols-2" @submit.prevent="createCommitment">
        <input v-model="newName" class="input text-sm" maxlength="64" :placeholder="t('ui.specialDay.activityPlaceholder')" />
        <input v-model.number="newMinutes" class="input text-sm" type="number" min="15" max="720" step="15" :placeholder="t('ui.specialDay.minutes')" />
        <select v-model="newMode" class="input text-sm">
          <option value="weekly">{{ t('ui.specialDay.weekly') }}</option>
          <option value="date">{{ t('ui.specialDay.onDate', { date: activeDate || '' }) }}</option>
        </select>
        <select v-if="newMode === 'weekly'" v-model.number="newWeekday" class="input text-sm">
          <option v-for="(label, idx) in weekdayNames" :key="label" :value="idx">{{ t('ui.specialDay.every', { day: label }) }}</option>
        </select>
        <button class="btn btn-primary !min-h-10 text-xs sm:col-span-2" type="submit" :disabled="savingCommitment || !newName.trim()">
          {{ t('ui.specialDay.addActivity') }}
        </button>
      </form>
    </div>
  </section>
</template>
