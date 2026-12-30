<script setup lang="ts">
import { ApiError } from '~/composables/useApi'

// Admin area (English only, for the parent/developer). The child pages only load after the admin login.
definePageMeta({ layout: false })

const TABS = [
  { to: '/admin', label: 'Levi prompt' },
  { to: '/admin/sessions', label: 'Sessions' },
  { to: '/admin/review', label: 'Levi report' },
  { to: '/admin/usage', label: 'AI usage' },
  { to: '/admin/errors', label: 'Errors' }
] as const

const { loggedIn, errorText, me, login, logout } = useAdminApi()
const route = useRoute()
const pin = ref('')
const error = ref('')
const busy = ref(false)

const isActive = (to: string) => (to === '/admin' ? route.path.replace(/\/$/, '') === to : route.path.startsWith(to))

async function submit() {
  if (busy.value || !pin.value.trim()) return
  busy.value = true
  error.value = ''
  try {
    await login(pin.value.trim())
    loggedIn.value = true
  } catch (e) {
    reportClientError('caught', e)
    error.value = errorText(e)
  } finally {
    pin.value = ''
    busy.value = false
  }
}

async function leave() {
  try {
    await logout()
    error.value = ''
    loggedIn.value = false
  } catch (e) {
    reportClientError('caught', e)
    error.value = errorText(e)
  }
}

onMounted(async () => {
  try {
    await me()
    loggedIn.value = true
  } catch (e) {
    reportClientError('caught', e)
    // Not logged in yet is the normal case, not an error.
    if (!(e instanceof ApiError && e.code === 'admin_required')) error.value = errorText(e)
    loggedIn.value = false
  }
})
</script>

<template>
  <div class="min-h-screen" lang="en">
    <p v-if="loggedIn === null" class="p-8 text-center text-slate-500">Loading…</p>

    <div v-else-if="!loggedIn" class="px-4 py-10">
      <form class="card mx-auto max-w-sm space-y-4" @submit.prevent="submit">
        <h1 class="text-xl font-bold">Admin login</h1>
        <label class="block text-sm font-semibold">
          Admin PIN
          <input v-model="pin" class="input mt-1" type="password" inputmode="numeric" autocomplete="off" maxlength="64" autofocus />
        </label>
        <p v-if="error" class="text-sm font-medium text-rose-600" role="alert">{{ error }}</p>
        <button class="btn btn-primary w-full" type="submit" :disabled="busy || !pin.trim()">Log in</button>
        <NuxtLink to="/pin" class="btn btn-soft w-full">Back to the planner</NuxtLink>
      </form>
    </div>

    <template v-else>
      <header class="border-b border-slate-200 bg-white">
        <div class="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-2">
          <span class="mr-2 font-extrabold text-indigo-600">Admin</span>
          <nav class="flex flex-wrap gap-1" aria-label="Admin pages">
            <NuxtLink v-for="tab in TABS" :key="tab.to" :to="tab.to" class="btn" :class="isActive(tab.to) ? 'btn-primary' : 'btn-soft'">{{ tab.label }}</NuxtLink>
          </nav>
          <button class="btn btn-soft ml-auto" type="button" @click="leave">Log out</button>
        </div>
      </header>
      <main class="mx-auto max-w-6xl px-4 py-4">
        <p v-if="error" class="mb-3 text-sm font-medium text-rose-600" role="alert">{{ error }}</p>
        <NuxtPage />
      </main>
    </template>
  </div>
</template>
