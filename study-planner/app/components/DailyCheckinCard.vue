<script setup lang="ts">
import { effectiveDayType } from '#shared/utils/rules'

interface Row {
  subject: string
  topic: string
  notes: string
}

const { t } = useI18n()
const { snapshot, profile, today, checkinDismissedDate, assistantOpen, addItemsBatch, notify } = usePlanner()

const visible = computed(() => {
  const s = snapshot.value
  if (!s || !today.value) return false
  if (checkinDismissedDate.value === today.value) return false
  // Exception: never prompt on vacation or weekend days (no school).
  if (effectiveDayType(today.value, s.overrides) !== 'school') return false
  const hasSchoolTasksToday = s.items.some(
    (i) => i.scheduledDate === today.value && i.status !== 'spillover' && (i.category === 'homework' || i.category === 'next_day_prep')
  )
  return !hasSchoolTasksToday
})

const subjectOptions = computed(() => [
  ...new Set([...(profile.value?.subjects ?? []), ...(snapshot.value?.exams.map((e) => e.subject) ?? [])])
])

const homeworkRows = ref<Row[]>([{ subject: '', topic: '', notes: '' }])
const prepRows = ref<Row[]>([{ subject: '', topic: '', notes: '' }])
const saving = ref(false)

function addRow(list: Row[]) {
  list.push({ subject: '', topic: '', notes: '' })
}

function removeRow(list: Row[], idx: number) {
  if (list.length > 1) list.splice(idx, 1)
  else list[0] = { subject: '', topic: '', notes: '' }
}

const filledCount = computed(() => {
  const hw = homeworkRows.value.filter((r) => r.subject.trim() && r.topic.trim()).length
  const prep = prepRows.value.filter((r) => r.subject.trim() && r.topic.trim()).length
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
        topicOrSection: r.topic.trim(),
        notes: r.notes.trim()
      })),
    ...prepRows.value
      .filter((r) => r.subject.trim() && r.topic.trim())
      .map((r) => ({
        scheduledDate: today.value,
        subject: r.subject.trim(),
        category: 'next_day_prep' as const,
        topicOrSection: r.topic.trim(),
        notes: r.notes.trim()
      }))
  ]
  const created = await addItemsBatch(entries)
  saving.value = false
  if (created > 0) {
    notify(t('ui.checkin.saved', { count: created }))
    homeworkRows.value = [{ subject: '', topic: '', notes: '' }]
    prepRows.value = [{ subject: '', topic: '', notes: '' }]
  }
}

function openChat() {
  assistantOpen.value = true
}
</script>

<template>
  <section
    v-if="visible"
    class="card space-y-4 border-2 border-indigo-200 bg-indigo-50/40 dark:border-indigo-800 dark:bg-indigo-950/30"
  >
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 class="text-lg font-bold">{{ t('ui.checkin.title') }}</h2>
        <p class="text-sm text-slate-600 dark:text-slate-300">{{ t('ui.checkin.subtitle') }}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button class="btn btn-soft !min-h-9 text-xs" type="button" @click="openChat">{{ t('ui.checkin.viaChat') }}</button>
        <button class="btn btn-soft !min-h-9 text-xs" type="button" @click="checkinDismissedDate = today">{{ t('ui.checkin.skip') }}</button>
      </div>
    </div>

    <datalist id="checkin-subjects">
      <option v-for="s in subjectOptions" :key="s" :value="s" />
    </datalist>

    <div class="grid gap-4 lg:grid-cols-2">
      <div class="space-y-2 rounded-2xl bg-white/80 p-3 dark:bg-slate-800/80">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-bold">{{ t('ui.checkin.homeworkQ') }}</h3>
          <button class="btn btn-soft !min-h-8 !px-2 text-xs" type="button" @click="addRow(homeworkRows)">+ {{ t('ui.checkin.addMore') }}</button>
        </div>
        <div v-for="(row, i) in homeworkRows" :key="i" class="space-y-1.5 rounded-xl bg-slate-50 p-2 dark:bg-slate-900/50">
          <div class="flex gap-2">
            <input v-model="row.subject" class="input !min-h-10 !w-36 shrink-0 text-sm" list="checkin-subjects" :placeholder="t('ui.add.subject')" />
            <input v-model="row.topic" class="input !min-h-10 text-sm" :placeholder="t('ui.checkin.homeworkPlaceholder')" />
            <button v-if="homeworkRows.length > 1" class="btn btn-danger !min-h-10 !px-2.5" type="button" :aria-label="t('ui.remove')" @click="removeRow(homeworkRows, i)">✕</button>
          </div>
          <input v-model="row.notes" class="input !min-h-9 text-xs" :placeholder="t('ui.notes.placeholder')" />
        </div>
      </div>

      <div class="space-y-2 rounded-2xl bg-white/80 p-3 dark:bg-slate-800/80">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-bold">{{ t('ui.checkin.prepQ') }}</h3>
          <button class="btn btn-soft !min-h-8 !px-2 text-xs" type="button" @click="addRow(prepRows)">+ {{ t('ui.checkin.addMore') }}</button>
        </div>
        <div v-for="(row, i) in prepRows" :key="i" class="space-y-1.5 rounded-xl bg-slate-50 p-2 dark:bg-slate-900/50">
          <div class="flex gap-2">
            <input v-model="row.subject" class="input !min-h-10 !w-36 shrink-0 text-sm" list="checkin-subjects" :placeholder="t('ui.add.subject')" />
            <input v-model="row.topic" class="input !min-h-10 text-sm" :placeholder="t('ui.checkin.prepPlaceholder')" />
            <button v-if="prepRows.length > 1" class="btn btn-danger !min-h-10 !px-2.5" type="button" :aria-label="t('ui.remove')" @click="removeRow(prepRows, i)">✕</button>
          </div>
          <input v-model="row.notes" class="input !min-h-9 text-xs" :placeholder="t('ui.notes.placeholder')" />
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
