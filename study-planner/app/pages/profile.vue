<script setup lang="ts">
import type { Locale } from '#shared/types/planner'
import { ApiError } from '~/composables/useApi'

const { t, locale } = useI18n()
const api = useApi()
const { profile, switchLocale, notify } = usePlanner()
const { errorText } = useUiText()

const SUGGESTED_SUBJECTS: Record<Locale, string[]> = {
  nl: ['Wiskunde', 'Nederlands', 'Engels', 'Biologie', 'Natuurkunde', 'Scheikunde', 'Geschiedenis', 'Aardrijkskunde', 'Economie', 'Frans', 'Duits'],
  en: ['Maths', 'English', 'Biology', 'Physics', 'Chemistry', 'History', 'Geography', 'Economics', 'French', 'German']
}

const form = reactive({
  name: '',
  schoolYear: '',
  locale: (locale.value === 'en' ? 'en' : 'nl') as Locale,
  subjects: [] as string[],
  notes: ''
})
const newSubject = ref('')
const loading = ref(true)
const loadFailed = ref('')
const saving = ref(false)
const firstRun = ref(false)

const suggestions = computed(() =>
  SUGGESTED_SUBJECTS[form.locale].filter((s) => !form.subjects.some((existing) => existing.toLowerCase() === s.toLowerCase()))
)

function addSubject(name?: string) {
  const val = (name ?? newSubject.value).trim()
  if (!val) return
  if (!form.subjects.some((s) => s.toLowerCase() === val.toLowerCase())) {
    form.subjects.push(val)
  }
  if (!name) newSubject.value = ''
}

function removeSubject(idx: number) {
  form.subjects.splice(idx, 1)
}

async function load() {
  loading.value = true
  loadFailed.value = ''
  try {
    const { profile: p } = await api.getProfile()
    firstRun.value = !p
    if (p) {
      Object.assign(form, {
        name: p.name,
        schoolYear: p.schoolYear,
        locale: p.locale,
        subjects: [...p.subjects],
        notes: p.notes
      })
    }
  } catch (e) {
    loadFailed.value = errorText(e instanceof ApiError ? e.code : 'network')
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!form.name.trim()) return
  if (newSubject.value.trim()) addSubject()
  saving.value = true
  try {
    const { profile: saved } = await api.putProfile({
      name: form.name.trim(),
      schoolYear: form.schoolYear.trim(),
      locale: form.locale,
      subjects: form.subjects,
      notes: form.notes
    })
    profile.value = saved
    await switchLocale(saved.locale)
    notify(t('ui.profile.saved'))
    await navigateTo('/')
  } catch (e) {
    notify(errorText(e instanceof ApiError ? e.code : 'network'))
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="mx-auto max-w-lg">
    <div v-if="loading" class="h-64 animate-pulse rounded-3xl bg-slate-200 dark:bg-slate-700" aria-busy="true" />
    <div v-else-if="loadFailed" class="card space-y-3 text-center" role="alert">
      <h1 class="text-lg font-bold">{{ t('ui.loadError.title') }}</h1>
      <p class="text-sm text-slate-500">{{ loadFailed }}</p>
      <button class="btn btn-primary" @click="load">{{ t('ui.retry') }}</button>
    </div>
    <form v-else class="card space-y-4" @submit.prevent="save">
      <h1 class="text-xl font-bold">{{ firstRun ? t('ui.profile.welcome') : t('ui.profile.title') }}</h1>

      <div class="space-y-1.5">
        <span class="block text-sm font-semibold">{{ t('ui.language') }}</span>
        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            class="btn"
            :class="form.locale === 'nl' ? 'btn-primary' : 'btn-soft'"
            @click="form.locale = 'nl'; switchLocale('nl')"
          >
            🇳🇱 Nederlands
          </button>
          <button
            type="button"
            class="btn"
            :class="form.locale === 'en' ? 'btn-primary' : 'btn-soft'"
            @click="form.locale = 'en'; switchLocale('en')"
          >
            🇬🇧 English
          </button>
        </div>
      </div>

      <label class="block text-sm font-semibold">{{ t('ui.profile.name') }}<input v-model="form.name" class="input mt-1" required /></label>
      <label class="block text-sm font-semibold">{{ t('ui.profile.schoolYear') }}<input v-model="form.schoolYear" class="input mt-1" placeholder="3 havo" /></label>

      <div class="space-y-2">
        <span class="block text-sm font-semibold">{{ t('ui.profile.subjects') }}</span>
        <div v-if="form.subjects.length > 0" class="flex flex-wrap gap-1.5">
          <span
            v-for="(s, i) in form.subjects"
            :key="s"
            class="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-3 py-1.5 text-xs font-semibold text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200"
          >
            {{ s }}
            <button type="button" class="ml-0.5 rounded-full px-1 hover:bg-indigo-200 dark:hover:bg-indigo-800" :aria-label="t('ui.remove')" @click="removeSubject(i)">✕</button>
          </span>
        </div>
        <div class="flex gap-2">
          <input
            v-model="newSubject"
            class="input"
            :placeholder="t('ui.profile.addSubjectPlaceholder')"
            @keydown.enter.prevent="addSubject()"
          />
          <button class="btn btn-soft shrink-0" type="button" :disabled="!newSubject.trim()" @click="addSubject()">+</button>
        </div>
        <div v-if="suggestions.length > 0" class="flex flex-wrap gap-1.5">
          <button
            v-for="s in suggestions"
            :key="s"
            type="button"
            class="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-200 dark:hover:bg-slate-600"
            @click="addSubject(s)"
          >
            + {{ s }}
          </button>
        </div>
      </div>

      <label class="block text-sm font-semibold">{{ t('ui.profile.notes') }}<textarea v-model="form.notes" class="input mt-1 min-h-24" :placeholder="t('ui.profile.notesHint')" /></label>
      <button class="btn btn-primary w-full" type="submit" :disabled="saving || !form.name.trim()">{{ t('ui.save') }}</button>
    </form>
  </div>
</template>
