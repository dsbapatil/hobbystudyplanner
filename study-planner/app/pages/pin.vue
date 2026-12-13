<script setup lang="ts">
import { ApiError } from '~/composables/useApi'

const { t } = useI18n()
const api = useApi()
const { errorText } = useUiText()
const pin = ref('')
const error = ref('')
const busy = ref(false)

async function submit() {
  busy.value = true
  error.value = ''
  try {
    await api.login(pin.value)
    await navigateTo('/')
  } catch (e) {
    error.value = errorText(e instanceof ApiError ? e.code : 'network')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="card mx-auto mt-10 max-w-sm space-y-3 text-center" @submit.prevent="submit">
    <p class="text-4xl">🔒</p>
    <h1 class="text-xl font-bold">{{ t('ui.pin.title') }}</h1>
    <input v-model="pin" type="password" inputmode="numeric" autocomplete="current-password" class="input text-center text-2xl tracking-widest" :aria-label="t('ui.pin.label')" autofocus />
    <p v-if="error" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ error }}</p>
    <button class="btn btn-primary w-full" type="submit" :disabled="busy || !pin">{{ t('ui.pin.submit') }}</button>
  </form>
</template>
