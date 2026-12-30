<script setup lang="ts">
import { ApiError, type ProfileSummary } from '~/composables/useApi'

definePageMeta({ layout: false })

type View = 'list' | 'enter' | 'create'
type CreateStep = 'name' | 'choose' | 'confirm'

const { t } = useI18n()
const api = useApi()
const { errorText } = useUiText()
const { resetAll } = usePlanner()

const view = ref<View>('list')
const profiles = ref<ProfileSummary[]>([])
const loading = ref(true)
const loadFailed = ref('')
const selected = ref<ProfileSummary | null>(null)
const pin = ref('')
const error = ref('')
const busy = ref(false)
const shake = ref(false)

// create flow
const createStep = ref<CreateStep>('name')
const newName = ref('')
const firstPin = ref('')

const AVATAR_COLORS = [
  'bg-indigo-500',
  'bg-rose-500',
  'bg-emerald-600',
  'bg-amber-500',
  'bg-sky-500',
  'bg-fuchsia-500',
  'bg-teal-600',
  'bg-orange-500'
]

function avatarColor(p: ProfileSummary) {
  return AVATAR_COLORS[Math.abs(p.id) % AVATAR_COLORS.length]
}

function initial(name: string) {
  return (name.trim().charAt(0) || '?').toUpperCase()
}

async function loadProfiles() {
  loading.value = true
  loadFailed.value = ''
  try {
    profiles.value = (await api.listProfiles()).profiles
    if (profiles.value.length === 0) startCreate()
  } catch (e) {
    reportClientError('caught', e)
    loadFailed.value = errorText(e instanceof ApiError ? e.code : 'network')
  } finally {
    loading.value = false
  }
}

function clearEntry() {
  pin.value = ''
  error.value = ''
  busy.value = false
}

function toList() {
  view.value = 'list'
  selected.value = null
  clearEntry()
}

function choose(p: ProfileSummary) {
  selected.value = p
  clearEntry()
  view.value = 'enter'
}

function startCreate() {
  clearEntry()
  createStep.value = 'name'
  newName.value = ''
  firstPin.value = ''
  view.value = 'create'
}

function badPinFeedback(message: string) {
  error.value = message
  shake.value = true
  setTimeout(() => {
    shake.value = false
    pin.value = ''
  }, 450)
}

/** Everything the previous session may have left in memory goes before the new profile loads. */
async function enterApp() {
  resetAll()
  await navigateTo('/')
}

async function submitLogin(code: string) {
  if (!selected.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await api.login(selected.value.id, code)
    await enterApp()
  } catch (e) {
    reportClientError('caught', e)
    const c = e instanceof ApiError ? e.code : 'network'
    if (c === 'pin_locked') {
      error.value = errorText(c)
      pin.value = ''
    } else {
      badPinFeedback(errorText(c))
    }
  } finally {
    busy.value = false
  }
}

function submitName() {
  if (!newName.value.trim()) return
  error.value = ''
  pin.value = ''
  createStep.value = 'choose'
}

async function onCreatePin(code: string) {
  if (busy.value) return
  if (createStep.value === 'choose') {
    firstPin.value = code
    pin.value = ''
    error.value = ''
    createStep.value = 'confirm'
    return
  }
  if (code !== firstPin.value) {
    firstPin.value = ''
    createStep.value = 'choose'
    badPinFeedback(t('ui.pin.mismatch'))
    return
  }
  busy.value = true
  error.value = ''
  try {
    await api.createLoginProfile(newName.value.trim(), code)
    await enterApp()
  } catch (e) {
    reportClientError('caught', e)
    createStep.value = 'choose'
    firstPin.value = ''
    badPinFeedback(errorText(e instanceof ApiError ? e.code : 'network'))
  } finally {
    busy.value = false
  }
}

function createBack() {
  error.value = ''
  pin.value = ''
  if (createStep.value === 'confirm') {
    firstPin.value = ''
    createStep.value = 'choose'
  } else if (createStep.value === 'choose') createStep.value = 'name'
  else if (profiles.value.length > 0) toList()
}

onMounted(loadProfiles)
</script>

<template>
  <div class="min-h-screen px-4 py-6">
    <p class="mb-4 text-center text-lg font-extrabold tracking-tight text-indigo-600 dark:text-indigo-300">{{ t('ui.appName') }}</p>
    <div class="card mx-auto max-w-sm space-y-4 text-center">
    <!-- profile list -->
    <template v-if="view === 'list'">
      <p class="text-4xl" aria-hidden="true">👋</p>
      <h1 class="text-xl font-bold">{{ t('ui.pin.whoTitle') }}</h1>
      <div v-if="loading" class="h-32 animate-pulse rounded-2xl bg-slate-200 dark:bg-slate-700" aria-busy="true" />
      <div v-else-if="loadFailed" class="space-y-3" role="alert">
        <p class="text-sm font-medium text-rose-600 dark:text-rose-300">{{ loadFailed }}</p>
        <button class="btn btn-primary" type="button" @click="loadProfiles">{{ t('ui.retry') }}</button>
      </div>
      <ul v-else class="grid grid-cols-2 gap-3">
        <li v-for="p in profiles" :key="p.id">
          <button
            type="button"
            class="flex min-h-32 w-full flex-col items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white p-3 transition hover:border-indigo-400 hover:shadow dark:border-slate-700 dark:bg-slate-800 dark:hover:border-indigo-300"
            @click="choose(p)"
          >
            <span class="flex h-14 w-14 items-center justify-center rounded-full text-2xl font-extrabold text-white" :class="avatarColor(p)" aria-hidden="true">{{ initial(p.name) }}</span>
            <span class="w-full truncate text-sm font-semibold">{{ p.name }}</span>
          </button>
        </li>
        <li>
          <button
            type="button"
            class="flex min-h-32 w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 p-3 text-slate-600 transition hover:border-indigo-400 dark:border-slate-600 dark:text-slate-300 dark:hover:border-indigo-300"
            @click="startCreate"
          >
            <span class="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100 text-3xl dark:bg-slate-700" aria-hidden="true">+</span>
            <span class="text-sm font-semibold">{{ t('ui.pin.newProfile') }}</span>
          </button>
        </li>
      </ul>
      <NuxtLink to="/admin" class="inline-flex min-h-11 items-center px-3 text-xs text-slate-500 hover:underline dark:text-slate-400">{{ t('ui.pin.admin') }}</NuxtLink>
    </template>

    <!-- enter PIN -->
    <template v-else-if="view === 'enter' && selected">
      <span class="mx-auto flex h-16 w-16 items-center justify-center rounded-full text-3xl font-extrabold text-white" :class="avatarColor(selected)" aria-hidden="true">{{ initial(selected.name) }}</span>
      <h1 class="text-xl font-bold">{{ t('ui.pin.hello', { name: selected.name }) }}</h1>
      <p class="text-sm text-slate-500 dark:text-slate-400">{{ t('ui.pin.enterPrompt') }}</p>
      <PinPad v-model="pin" :disabled="busy" :shake="shake" @complete="submitLogin" />
      <p v-if="error" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ error }}</p>
      <button class="btn btn-soft w-full" type="button" @click="toList">{{ t('ui.pin.back') }}</button>
    </template>

    <!-- new profile -->
    <template v-else>
      <p class="text-4xl" aria-hidden="true">✨</p>
      <h1 class="text-xl font-bold">{{ t('ui.pin.newProfile') }}</h1>
      <form v-if="createStep === 'name'" class="space-y-3 text-left" @submit.prevent="submitName">
        <label class="block text-sm font-semibold">
          {{ t('ui.pin.nameLabel') }}
          <input v-model="newName" class="input mt-1" maxlength="40" autocomplete="off" required autofocus />
        </label>
        <button class="btn btn-primary w-full" type="submit" :disabled="!newName.trim()">{{ t('ui.pin.next') }}</button>
      </form>
      <template v-else>
        <p class="text-sm text-slate-500 dark:text-slate-400">{{ createStep === 'choose' ? t('ui.pin.choosePrompt') : t('ui.pin.confirmPrompt') }}</p>
        <PinPad :key="createStep" v-model="pin" :disabled="busy" :shake="shake" @complete="onCreatePin" />
        <p v-if="error" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ error }}</p>
      </template>
      <button v-if="createStep !== 'name' || profiles.length > 0" class="btn btn-soft w-full" type="button" @click="createBack">{{ t('ui.pin.back') }}</button>
    </template>
    </div>
  </div>
</template>
