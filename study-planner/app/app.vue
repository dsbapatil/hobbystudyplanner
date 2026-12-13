<script setup lang="ts">
const { t, locale, locales } = useI18n()
const { streak, toast, profile, switchLocale } = usePlanner()
const route = useRoute()

useHead({ title: () => t('ui.appName'), htmlAttrs: { lang: () => locale.value } })

const localeOptions = computed(() => (locales.value as { code: 'en' | 'nl'; name?: string }[]).map((l) => ({ code: l.code, name: l.name ?? l.code })))
</script>

<template>
  <div class="min-h-screen">
    <NuxtRouteAnnouncer />
    <header class="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-700 dark:bg-slate-900/90">
      <div class="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2">
        <NuxtLink to="/" class="text-lg font-extrabold tracking-tight text-indigo-600 dark:text-indigo-300">{{ t('ui.appName') }}</NuxtLink>
        <span v-if="profile && route.path === '/'" class="hidden text-sm text-slate-500 sm:inline">{{ t('ui.hi', { name: profile.name }) }}</span>
        <div class="ml-auto flex items-center gap-2">
          <nav v-if="route.path !== '/pin'" class="flex items-center gap-1" aria-label="Views">
            <NuxtLink
              to="/"
              class="btn !min-h-10 !px-3 text-xs"
              :class="route.path === '/' ? 'btn-primary' : 'btn-soft'"
            >
              📅 {{ t('ui.nav.calendar') }}
            </NuxtLink>
            <NuxtLink
              to="/exams"
              class="btn !min-h-10 !px-3 text-xs"
              :class="route.path === '/exams' ? 'btn-primary' : 'btn-soft'"
            >
              🎯 {{ t('ui.nav.exams') }}
            </NuxtLink>
            <NuxtLink
              to="/notes"
              class="btn !min-h-10 !px-3 text-xs"
              :class="route.path === '/notes' ? 'btn-primary' : 'btn-soft'"
            >
              📝 {{ t('ui.nav.notes') }}
            </NuxtLink>
          </nav>
          <span
            v-if="route.path === '/'"
            class="rounded-full bg-amber-100 px-3 py-1 text-sm font-bold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
            :title="t('ui.streak')"
          >
            🔥 {{ streak }}
          </span>
          <select
            :value="locale"
            class="min-h-10 rounded-xl border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-800"
            :aria-label="t('ui.language')"
            @change="switchLocale(($event.target as HTMLSelectElement).value as 'en' | 'nl')"
          >
            <option v-for="l in localeOptions" :key="l.code" :value="l.code">{{ l.name }}</option>
          </select>
          <NuxtLink v-if="route.path !== '/pin'" to="/profile" class="btn btn-soft !min-h-10 !px-3" :aria-label="t('ui.profile.title')">⚙</NuxtLink>
        </div>
      </div>
    </header>

    <main class="mx-auto max-w-6xl px-4 py-4 pb-28">
      <NuxtPage />
    </main>

    <TaskBookModal />

    <Transition name="toast">
      <div
        v-if="toast"
        :key="toast.id"
        role="status"
        class="fixed left-1/2 top-16 z-50 max-w-[90vw] -translate-x-1/2 rounded-2xl bg-slate-900 px-4 py-3 text-sm font-medium text-white shadow-lg dark:bg-slate-100 dark:text-slate-900"
      >
        {{ toast.text }}
      </div>
    </Transition>
  </div>
</template>

<style>
.toast-enter-active, .toast-leave-active { transition: all 0.25s ease; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, -12px); }
.widget-enter-active, .widget-leave-active { transition: all 0.3s ease; }
.widget-enter-from { opacity: 0; transform: translateY(12px); }
.widget-leave-to { opacity: 0; transform: translateY(-8px); }
.widget-leave-active { position: absolute; width: 100%; }
.widget-move { transition: transform 0.3s ease; }
</style>
