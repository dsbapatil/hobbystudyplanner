<script setup lang="ts">
import type { Locale, StudentMemory, StudentSettings } from '#shared/types/planner'
import { DEFAULT_SUBJECTS } from '#shared/utils/palette'
import { DEFAULT_STUDENT_SETTINGS } from '#shared/utils/workload'
import { ApiError } from '~/composables/useApi'

// Full ProfileCard component (04-components.md, 07-pages.md):
// name, school year, subjects (add/rename/remove), vocabLanguages (ordered), session settings + oneSubjectPerDay,
// notes for Levi, memories, student rules as plain sentences, and PIN change.
const { t, locale } = useI18n()
const api = useApi()
const { profile, snapshot, reload, switchLocale, notify, saveProfile, renameSubject, removeMemory, removeRule } = usePlanner()
const { errorText } = useUiText()

const rules = computed(() => snapshot.value?.rules?.filter((r) => r.remark.trim()) ?? [])
const removingRule = ref(false)

async function deleteRule(rule: { id: number; remark: string }) {
  if (removingRule.value || !window.confirm(t('ui.profile.rules.confirm', { rule: rule.remark }))) return
  removingRule.value = true
  await removeRule(rule)
  removingRule.value = false
}

const form = reactive({
  name: '',
  schoolYear: '',
  locale: (locale.value === 'en' ? 'en' : 'nl') as Locale,
  subjects: [...DEFAULT_SUBJECTS] as string[],
  vocabLanguages: [] as string[],
  notes: '',
  schoolSessionMinutes: DEFAULT_STUDENT_SETTINGS.schoolSessionMinutes,
  weekendSessionMinutes: DEFAULT_STUDENT_SETTINGS.weekendSessionMinutes,
  extendedSessionMinutes: DEFAULT_STUDENT_SETTINGS.extendedSessionMinutes,
  maxSessionMinutes: DEFAULT_STUDENT_SETTINGS.maxSessionMinutes,
  oneSubjectPerDay: true
})
const memories = ref<StudentMemory[]>([])
const newSubject = ref('')
const newVocabLang = ref('')
const loading = ref(true)
const loadFailed = ref('')
const saving = ref(false)
const firstRun = ref(false)

const suggestions = computed(() =>
  DEFAULT_SUBJECTS.filter((s) => !form.subjects.some((existing) => existing.toLowerCase() === s.toLowerCase()))
)

function addSubject(name?: string) {
  const val = (name ?? newSubject.value).trim()
  if (!val) return
  if (!form.subjects.some((s) => s.toLowerCase() === val.toLowerCase())) form.subjects.push(val)
  if (!name) newSubject.value = ''
}

function addVocabLang() {
  const val = newVocabLang.value.trim()
  if (!val) return
  if (!form.vocabLanguages.some((l) => l.toLowerCase() === val.toLowerCase())) form.vocabLanguages.push(val)
  newVocabLang.value = ''
}

function moveVocabLang(idx: number, delta: -1 | 1) {
  const target = idx + delta
  if (target < 0 || target >= form.vocabLanguages.length) return
  const item = form.vocabLanguages[idx]!
  form.vocabLanguages.splice(idx, 1)
  form.vocabLanguages.splice(target, 0, item)
}

function removeVocabLang(idx: number) {
  form.vocabLanguages.splice(idx, 1)
}

function usage(subject: string) {
  const key = subject.trim().toLowerCase()
  const exams = snapshot.value?.exams.filter((e) => e.subject.trim().toLowerCase() === key).length ?? 0
  const items = snapshot.value?.items.filter((i) => i.subject.trim().toLowerCase() === key).length ?? 0
  return { exams, items }
}

function removeSubject(idx: number) {
  const name = form.subjects[idx]
  if (!name) return
  const u = usage(name)
  if ((u.exams > 0 || u.items > 0) && !window.confirm(t('ui.profile.removeWarn', { subject: name, exams: u.exams, items: u.items }))) return
  form.subjects.splice(idx, 1)
}

const renamingIdx = ref<number | null>(null)
const renameDraft = ref('')
const renameBusy = ref(false)

function startRename(idx: number) {
  renamingIdx.value = idx
  renameDraft.value = form.subjects[idx] ?? ''
}

async function commitRename() {
  const idx = renamingIdx.value
  if (idx == null || renameBusy.value) return
  const from = form.subjects[idx]
  const to = renameDraft.value.trim()
  if (!from || !to || to === from) {
    renamingIdx.value = null
    return
  }
  if (form.subjects.some((s, i) => i !== idx && s.toLowerCase() === to.toLowerCase())) {
    notify(t('ui.profile.renameDuplicate'))
    return
  }
  const u = usage(from)
  const saved = !firstRun.value && !!profile.value?.subjects.includes(from)
  if (saved) {
    if (!window.confirm(t('ui.profile.renameConfirm', { from, to, exams: u.exams, items: u.items }))) return
    renameBusy.value = true
    const res = await renameSubject(from, to)
    renameBusy.value = false
    if (!res) return
    notify(t('ui.profile.renamed', { exams: res.examCount, items: res.itemCount }))
  }
  form.subjects[idx] = to
  renamingIdx.value = null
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
        subjects: p.subjects.length > 0 ? [...p.subjects] : [...DEFAULT_SUBJECTS],
        vocabLanguages: [...(p.vocabLanguages ?? [])],
        notes: p.notes,
        schoolSessionMinutes: p.settings?.schoolSessionMinutes ?? DEFAULT_STUDENT_SETTINGS.schoolSessionMinutes,
        weekendSessionMinutes: p.settings?.weekendSessionMinutes ?? DEFAULT_STUDENT_SETTINGS.weekendSessionMinutes,
        extendedSessionMinutes: p.settings?.extendedSessionMinutes ?? DEFAULT_STUDENT_SETTINGS.extendedSessionMinutes,
        maxSessionMinutes: p.settings?.maxSessionMinutes ?? DEFAULT_STUDENT_SETTINGS.maxSessionMinutes,
        oneSubjectPerDay: p.settings?.oneSubjectPerDay !== false
      })
      memories.value = p.memories ? [...p.memories] : []
    } else {
      form.subjects = [...DEFAULT_SUBJECTS]
      form.vocabLanguages = []
      memories.value = []
    }
  } catch (e) {
    loadFailed.value = errorText(e instanceof ApiError ? e.code : 'network')
  } finally {
    loading.value = false
  }
}

async function deleteSavedMemory(id: number) {
  const ok = await removeMemory(id)
  if (ok) {
    memories.value = memories.value.filter((m) => m.id !== id)
    notify(t('ui.profile.memoryRemoved'))
  }
}

async function save() {
  if (!form.name.trim()) return
  if (newSubject.value.trim()) addSubject()
  if (newVocabLang.value.trim()) addVocabLang()
  saving.value = true
  try {
    const settings: StudentSettings = {
      ...(profile.value?.settings ?? {}),
      schoolSessionMinutes: form.schoolSessionMinutes,
      weekendSessionMinutes: form.weekendSessionMinutes,
      extendedSessionMinutes: form.extendedSessionMinutes,
      maxSessionMinutes: form.maxSessionMinutes,
      oneSubjectPerDay: form.oneSubjectPerDay
    }
    const saved = await saveProfile({
      name: form.name.trim(),
      schoolYear: form.schoolYear.trim(),
      locale: form.locale,
      subjects: form.subjects,
      vocabLanguages: form.vocabLanguages,
      notes: form.notes,
      settings
    })
    if (!saved) return
    notify(t('ui.profile.saved'))
    if (firstRun.value) await navigateTo('/')
  } catch (e) {
    notify(errorText(e instanceof ApiError ? e.code : 'network'))
  } finally {
    saving.value = false
  }
}

const pinForm = reactive({ current: '', next: '', confirm: '' })
const pinError = ref('')
const pinSaving = ref(false)
const isPin = (s: string) => /^\d{4}$/.test(s)
const pinValid = computed(() => isPin(pinForm.current) && isPin(pinForm.next) && isPin(pinForm.confirm))

async function submitPin() {
  if (!pinValid.value) return
  if (pinForm.next !== pinForm.confirm) {
    pinError.value = t('ui.pin.mismatch')
    return
  }
  pinSaving.value = true
  pinError.value = ''
  try {
    await api.changePin(pinForm.current, pinForm.next)
    pinForm.current = pinForm.next = pinForm.confirm = ''
    notify(t('ui.pin.changed'))
  } catch (e) {
    pinError.value = errorText(e instanceof ApiError ? e.code : 'network')
  } finally {
    pinSaving.value = false
  }
}

onMounted(() => {
  void load()
  if (!snapshot.value) reload().catch(() => {})
})
</script>

<template>
  <div class="space-y-4">
    <div v-if="loading" class="h-64 animate-pulse rounded-3xl bg-slate-200 dark:bg-slate-700" aria-busy="true" />
    <div v-else-if="loadFailed" class="card space-y-3 text-center" role="alert">
      <h1 class="text-lg font-bold">{{ t('ui.loadError.title') }}</h1>
      <p class="text-sm text-slate-500">{{ loadFailed }}</p>
      <button class="btn btn-primary" type="button" @click="load">{{ t('ui.retry') }}</button>
    </div>

    <template v-else>
      <form class="card space-y-4" @submit.prevent="save">
        <h1 class="text-xl font-bold">{{ firstRun ? t('ui.profile.welcome') : t('ui.profile.title') }}</h1>

        <div class="space-y-1.5">
          <span class="block text-sm font-semibold">{{ t('ui.language') }}</span>
          <div class="grid grid-cols-2 gap-2">
            <button type="button" class="btn" :class="form.locale === 'nl' ? 'btn-primary' : 'btn-soft'" @click="form.locale = 'nl'; switchLocale('nl')">
              🇳🇱 Nederlands
            </button>
            <button type="button" class="btn" :class="form.locale === 'en' ? 'btn-primary' : 'btn-soft'" @click="form.locale = 'en'; switchLocale('en')">
              🇬🇧 English
            </button>
          </div>
        </div>

        <label class="block text-sm font-semibold">{{ t('ui.profile.name') }}<input v-model="form.name" class="input mt-1" required /></label>
        <label class="block text-sm font-semibold">{{ t('ui.profile.schoolYear') }}<input v-model="form.schoolYear" class="input mt-1" placeholder="3 havo" /></label>

        <!-- Subjects -->
        <div class="space-y-2">
          <span class="block text-sm font-semibold">{{ t('ui.profile.subjects') }}</span>
          <div v-if="form.subjects.length > 0" class="flex flex-wrap gap-1.5">
            <template v-for="(s, i) in form.subjects" :key="s">
              <form v-if="renamingIdx === i" class="inline-flex items-center gap-1" @submit.prevent="commitRename" @keydown.esc="renamingIdx = null">
                <input v-model="renameDraft" class="input !min-h-9 !w-36 text-xs" :aria-label="t('ui.profile.renameSubject')" />
                <button class="btn btn-primary !min-h-9 !px-3 text-xs" type="submit" :disabled="renameBusy || !renameDraft.trim()">{{ t('ui.save') }}</button>
                <button class="btn btn-soft !min-h-9 !px-2.5 text-xs" type="button" @click="renamingIdx = null">✕</button>
              </form>
              <span v-else class="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-3 py-1.5 text-xs font-semibold text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200">
                {{ s }}
                <button type="button" class="rounded-full px-1 hover:bg-indigo-200 dark:hover:bg-indigo-800" :aria-label="t('ui.profile.renameSubject')" @click="startRename(i)">✎</button>
                <button type="button" class="ml-0.5 rounded-full px-1 hover:bg-indigo-200 dark:hover:bg-indigo-800" :aria-label="t('ui.remove')" @click="removeSubject(i)">✕</button>
              </span>
            </template>
          </div>
          <div class="flex gap-2">
            <input v-model="newSubject" class="input" :placeholder="t('ui.profile.addSubjectPlaceholder')" @keydown.enter.prevent="addSubject()" />
            <button class="btn btn-soft shrink-0" type="button" :disabled="!newSubject.trim()" @click="addSubject()">+</button>
          </div>
          <div v-if="suggestions.length > 0" class="flex flex-wrap gap-1.5">
            <button v-for="s in suggestions" :key="s" type="button" class="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-200" @click="addSubject(s)">
              + {{ s }}
            </button>
          </div>
        </div>

        <!-- Ordered vocab languages -->
        <div v-if="!firstRun" class="space-y-2">
          <span class="block text-sm font-semibold">{{ t('ui.profile.vocabLanguages') }}</span>
          <p class="text-xs text-slate-500 dark:text-slate-400">{{ t('ui.profile.vocabLanguagesHint') }}</p>
          <ul v-if="form.vocabLanguages.length" class="space-y-1.5">
            <li v-for="(lang, idx) in form.vocabLanguages" :key="lang" class="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-1.5 text-sm dark:bg-slate-800/70">
              <span class="font-medium">{{ idx + 1 }}. {{ lang }}</span>
              <div class="flex items-center gap-1">
                <button type="button" class="btn btn-soft !min-h-8 !px-2 text-xs" :disabled="idx === 0" @click="moveVocabLang(idx, -1)">↑</button>
                <button type="button" class="btn btn-soft !min-h-8 !px-2 text-xs" :disabled="idx === form.vocabLanguages.length - 1" @click="moveVocabLang(idx, 1)">↓</button>
                <button type="button" class="btn btn-danger !min-h-8 !px-2 text-xs" :aria-label="t('ui.remove')" @click="removeVocabLang(idx)">✕</button>
              </div>
            </li>
          </ul>
          <div class="flex gap-2">
            <input v-model="newVocabLang" class="input" :placeholder="t('ui.profile.vocabPlaceholder')" @keydown.enter.prevent="addVocabLang()" />
            <button class="btn btn-soft shrink-0" type="button" :disabled="!newVocabLang.trim()" @click="addVocabLang()">+</button>
          </div>
        </div>

        <!-- Study session preferences -->
        <label v-if="!firstRun" class="flex min-h-11 cursor-pointer items-center justify-between gap-3">
          <span>
            <span class="block text-sm font-semibold">{{ t('ui.profile.oneSubject') }}</span>
            <span class="block text-xs text-slate-500 dark:text-slate-400">{{ t('ui.profile.oneSubjectHint') }}</span>
          </span>
          <input v-model="form.oneSubjectPerDay" type="checkbox" role="switch" class="size-6 shrink-0 accent-indigo-600" />
        </label>

        <label v-if="!firstRun" class="block text-sm font-semibold">
          {{ t('ui.profile.notes') }}
          <textarea v-model="form.notes" class="input mt-1 min-h-24" :placeholder="t('ui.profile.notesHint')" />
        </label>

        <!-- Memories -->
        <div v-if="!firstRun" class="space-y-2">
          <span class="block text-sm font-semibold">{{ t('ui.profile.memories') }}</span>
          <p class="text-xs text-slate-500 dark:text-slate-400">{{ t('ui.profile.memoriesHint') }}</p>
          <p v-if="memories.length === 0" class="text-xs italic text-slate-400">{{ t('ui.profile.memoriesEmpty') }}</p>
          <ul v-else class="space-y-1.5">
            <li v-for="m in memories" :key="m.id" class="flex items-start justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800/70">
              <div class="space-y-0.5">
                <span class="inline-block rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-200">
                  {{ t(`ui.profile.memoryCat.${m.category}`) }}
                </span>
                <p class="text-slate-700 dark:text-slate-200">{{ m.content }}</p>
              </div>
              <button type="button" class="shrink-0 rounded-full px-1.5 py-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700" :aria-label="t('ui.remove')" @click="deleteSavedMemory(m.id)">✕</button>
            </li>
          </ul>
        </div>

        <button class="btn btn-primary w-full" type="submit" :disabled="saving || !form.name.trim()">{{ t('ui.save') }}</button>
      </form>

      <!-- Standing rules (04-components.md, 07-pages.md) -->
      <section v-if="!firstRun && rules.length > 0" class="card space-y-3">
        <h2 class="text-lg font-bold">{{ t('ui.profile.rules.title') }}</h2>
        <ul class="space-y-2">
          <li v-for="r in rules" :key="r.id" class="flex items-center justify-between gap-2 rounded-xl bg-slate-50 py-1 pl-3 pr-1 text-sm dark:bg-slate-800/70">
            <span class="min-w-0 break-words py-2">{{ r.remark }}</span>
            <button type="button" class="btn btn-soft !min-h-11 shrink-0 !px-3 text-xs" :disabled="removingRule" @click="deleteRule(r)">{{ t('ui.remove') }}</button>
          </li>
        </ul>
      </section>

      <!-- PIN change -->
      <form v-if="!firstRun" class="card space-y-3" autocomplete="off" @submit.prevent="submitPin">
        <h2 class="text-lg font-bold">{{ t('ui.pin.changeTitle') }}</h2>
        <label class="block text-sm font-semibold">
          {{ t('ui.pin.currentPin') }}
          <input v-model="pinForm.current" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="current-password" class="input mt-1 text-center tracking-widest" />
        </label>
        <label class="block text-sm font-semibold">
          {{ t('ui.pin.newPin') }}
          <input v-model="pinForm.next" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" class="input mt-1 text-center tracking-widest" />
        </label>
        <label class="block text-sm font-semibold">
          {{ t('ui.pin.confirmPin') }}
          <input v-model="pinForm.confirm" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" class="input mt-1 text-center tracking-widest" />
        </label>
        <p v-if="pinError" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ pinError }}</p>
        <button class="btn btn-primary w-full" type="submit" :disabled="pinSaving || !pinValid">{{ t('ui.pin.changeSubmit') }}</button>
      </form>
    </template>
  </div>
</template>
