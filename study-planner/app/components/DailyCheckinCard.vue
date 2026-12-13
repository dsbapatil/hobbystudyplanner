<script setup lang="ts">
import { effectiveDayType } from '#shared/utils/rules'

interface Row {
  subject: string
  topic: string
}

const { t } = useI18n()
const { snapshot, profile, today, checkinDismissedDate, dismissCheckin, assistantOpen, addItemsBatch, notify } = usePlanner()

const visible = computed(() => {
  const s = snapshot.value
  if (!s || !today.value) return false
  if (checkinDismissedDate.value === today.value) return false
  // Exception: never prompt on vacation days.
  if (effectiveDayType(today.value, s.overrides) === 'vacation') return false
  const hasSchoolTasksToday = s.items.some(
    (i) => i.scheduledDate === today.value && i.status !== 'spillover' && (i.category === 'homework' || i.category === 'next_day_prep')
  )
  return !hasSchoolTasksToday
})

const subjectOptions = computed(() => [
  ...new Set([...(profile.value?.subjects ?? []), ...(snapshot.value?.exams.map((e) => e.subject) ?? [])])
])

const homeworkRows = ref<Row[]>([{ subject: '', topic: '' }])
const prepRows = ref<Row[]>([{ subject: '', topic: '' }])
const showPrep = ref(false)
const saving = ref(false)

function addRow(list: Row[]) {
  list.push({ subject: '', topic: '' })
}

function removeRow(list: Row[], idx: number) {
  if (list.length > 1) list.splice(idx, 1)
  else list[0] = { subject: '', topic: '' }
}

function pickSubject(list: Row[], subject: string) {
  const empty = list.find((r) => !r.subject.trim())
  if (empty) empty.subject = subject
  else list.push({ subject, topic: '' })
}

const filledCount = computed(() => {
  const hw = homeworkRows.value.filter((r) => r.subject.trim() && r.topic.trim()).length
  const prep = showPrep.value ? prepRows.value.filter((r) => r.subject.trim() && r.topic.trim()).length : 0
  return hw + prep
})

async function saveAll() {
  if (!today.value || filledCount.value === 0) return
  saving.value = true
  const entries = [
    ...homeworkRows.value
      .filter((r) => r.subject.trim() && r.topic.trim())
      .map((r) => ({
        scheduledDate: today.value,
        subject: r.subject.trim(),
        category: 'homework' as const,
        topicOrSection: r.topic.trim()
      })),
    ...(showPrep.value
      ? prepRows.value
          .filter((r) => r.subject.trim() && r.topic.trim())
          .map((r) => ({
            scheduledDate: today.value,
            subject: r.subject.trim(),
            category: 'next_day_prep' as const,
            topicOrSection: r.topic.trim()
          }))
      : [])
  ]
  const created = await addItemsBatch(entries)
  saving.value = false
  if (created > 0) {
    notify(t('ui.checkin.saved', { count: created }))
    homeworkRows.value = [{ subject: '', topic: '' }]
    prepRows.value = [{ subject: '', topic: '' }]
    showPrep.value = false
  }
}

function openChat() {
  assistantOpen.value = true
}
</script>

<template>
  <section
    v-if="visible"
    class="card space-y-3 border-2 border-indigo-200 bg-indigo-50/40 dark:border-indigo-800 dark:bg-indigo-950/30"
  >
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 class="text-lg font-bold">{{ t('ui.checkin.title') }}</h2>
        <p class="text-sm text-slate-600 dark:text-slate-300">{{ t('ui.checkin.subtitle') }}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button class="btn btn-soft !min-h-11 text-xs" type="button" @click="openChat">{{ t('ui.checkin.viaChat') }}</button>
        <button class="btn btn-soft !min-h-11 text-xs" type="button" @click="dismissCheckin(today)">{{ t('ui.checkin.skip') }}</button>
      </div>
    </div>

    <datalist id="checkin-subjects">
      <option v-for="s in subjectOptions" :key="s" :value="s" />
    </datalist>

    <div class="space-y-2.5 rounded-2xl bg-white/80 p-3 dark:bg-slate-800/80">
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-sm font-bold">{{ t('ui.checkin.homeworkQ') }}</h3>
        <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" @click="addRow(homeworkRows)">+ {{ t('ui.checkin.addMore') }}</button>
      </div>

      <div v-if="subjectOptions.length > 0" class="flex flex-wrap gap-1.5">
        <button
          v-for="s in subjectOptions"
          :key="s"
          type="button"
          class="rounded-full bg-indigo-100 px-3 py-1.5 text-xs font-semibold text-indigo-800 transition hover:bg-indigo-200 dark:bg-indigo-900/50 dark:text-indigo-200 dark:hover:bg-indigo-900"
          @click="pickSubject(homeworkRows, s)"
        >
          + {{ s }}
        </button>
      </div>

      <div v-for="(row, i) in homeworkRows" :key="i" class="flex flex-col gap-2 rounded-xl bg-slate-50 p-2 sm:flex-row dark:bg-slate-900/50">
        <input v-model="row.subject" class="input sm:!w-40 sm:shrink-0" list="checkin-subjects" :placeholder="t('ui.add.subject')" />
        <input v-model="row.topic" class="input flex-1" :placeholder="t('ui.checkin.homeworkPlaceholder')" />
        <button v-if="homeworkRows.length > 1" class="btn btn-danger !px-3" type="button" :aria-label="t('ui.remove')" @click="removeRow(homeworkRows, i)">✕</button>
      </div>
    </div>

    <div>
      <button
        class="btn btn-soft !min-h-11 text-xs"
        type="button"
        @click="showPrep = !showPrep"
      >
        {{ showPrep ? t('ui.checkin.hidePrep') : t('ui.checkin.addTomorrowPrep') }}
      </button>

      <div v-if="showPrep" class="mt-2 space-y-2.5 rounded-2xl bg-white/80 p-3 dark:bg-slate-800/80">
        <div class="flex items-center justify-between gap-2">
          <h3 class="text-sm font-bold">{{ t('ui.checkin.prepQ') }}</h3>
          <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" @click="addRow(prepRows)">+ {{ t('ui.checkin.addMore') }}</button>
        </div>

        <div v-if="subjectOptions.length > 0" class="flex flex-wrap gap-1.5">
          <button
            v-for="s in subjectOptions"
            :key="s"
            type="button"
            class="rounded-full bg-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-800 transition hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-100"
            @click="pickSubject(prepRows, s)"
          >
            + {{ s }}
          </button>
        </div>

        <div v-for="(row, i) in prepRows" :key="i" class="flex flex-col gap-2 rounded-xl bg-slate-50 p-2 sm:flex-row dark:bg-slate-900/50">
          <input v-model="row.subject" class="input sm:!w-40 sm:shrink-0" list="checkin-subjects" :placeholder="t('ui.add.subject')" />
          <input v-model="row.topic" class="input flex-1" :placeholder="t('ui.checkin.prepPlaceholder')" />
          <button v-if="prepRows.length > 1" class="btn btn-danger !px-3" type="button" :aria-label="t('ui.remove')" @click="removeRow(prepRows, i)">✕</button>
        </div>
      </div>
    </div>

    <div class="flex justify-end">
      <button class="btn btn-primary" type="button" :disabled="saving || filledCount === 0" @click="saveAll">
        {{ t('ui.checkin.save', { count: filledCount }) }}
      </button>
    </div>
  </section>
</template>
