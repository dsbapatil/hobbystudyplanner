<script setup lang="ts">
import type { Locale } from '#shared/types/planner'
import { ApiError } from '~/composables/useApi'

const { t } = useI18n()
const api = useApi()
const { profile, switchLocale, notify } = usePlanner()
const { errorText } = useUiText()

const form = reactive({ name: '', schoolYear: '', locale: 'en' as Locale, subjectsText: '', notes: '' })
const loading = ref(true)
const loadFailed = ref('')
const saving = ref(false)
const firstRun = ref(false)

async function load() {
  loading.value = true
  loadFailed.value = ''
  try {
    const { profile: p } = await api.getProfile()
    firstRun.value = !p
    if (p) Object.assign(form, { name: p.name, schoolYear: p.schoolYear, locale: p.locale, subjectsText: p.subjects.join(', '), notes: p.notes })
  } catch (e) {
    loadFailed.value = errorText(e instanceof ApiError ? e.code : 'network')
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!form.name.trim()) return
  saving.value = true
  try {
    const { profile: saved } = await api.putProfile({
      name: form.name.trim(),
      schoolYear: form.schoolYear.trim(),
      locale: form.locale,
      subjects: form.subjectsText.split(',').map((s) => s.trim()).filter(Boolean),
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
    <form v-else class="card space-y-3" @submit.prevent="save">
      <h1 class="text-xl font-bold">{{ firstRun ? t('ui.profile.welcome') : t('ui.profile.title') }}</h1>
      <label class="block text-sm font-semibold">{{ t('ui.profile.name') }}<input v-model="form.name" class="input mt-1" required /></label>
      <label class="block text-sm font-semibold">{{ t('ui.profile.schoolYear') }}<input v-model="form.schoolYear" class="input mt-1" placeholder="3 havo" /></label>
      <label class="block text-sm font-semibold">
        {{ t('ui.language') }}
        <select v-model="form.locale" class="input mt-1" @change="switchLocale(form.locale)">
          <option value="en">English</option>
          <option value="nl">Nederlands</option>
        </select>
      </label>
      <label class="block text-sm font-semibold">{{ t('ui.profile.subjects') }}<input v-model="form.subjectsText" class="input mt-1" :placeholder="t('ui.profile.subjectsHint')" /></label>
      <label class="block text-sm font-semibold">{{ t('ui.profile.notes') }}<textarea v-model="form.notes" class="input mt-1 min-h-24" :placeholder="t('ui.profile.notesHint')" /></label>
      <button class="btn btn-primary w-full" type="submit" :disabled="saving || !form.name.trim()">{{ t('ui.save') }}</button>
    </form>
  </div>
</template>
