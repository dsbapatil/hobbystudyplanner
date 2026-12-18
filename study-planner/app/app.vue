<script setup lang="ts">
import type { ComponentName } from '#shared/ui/components'
import AgendaOptions from '~/components/AgendaOptions.vue'
import ExamManager from '~/components/ExamManager.vue'
import ProfileCard from '~/components/ProfileCard.vue'
import RichNoteView from '~/components/RichNoteView.vue'
import SpecialDayCard from '~/components/SpecialDayCard.vue'
import TaskBookCard from '~/components/TaskBookCard.vue'
import Calendar from '~/components/widgets/Calendar.vue'
import DayChecklist from '~/components/widgets/DayChecklist.vue'
import ExamProgressCard from '~/components/widgets/ExamProgressCard.vue'

const MODAL_COMPONENTS: Record<ComponentName, Component> = {
  Calendar,
  DayChecklist,
  ExamProgressCard,
  ExamManager,
  AgendaOptions,
  TaskBookCard,
  RichNoteView,
  SpecialDayCard,
  ProfileCard
}

const { t, locale } = useI18n()
const { streak, toast, profile, activeScreen, closeModal, logout } = usePlanner()
const route = useRoute()

useHead({ title: () => t('ui.appName'), htmlAttrs: { lang: () => locale.value } })

const isPin = computed(() => route.path === '/pin')
const modalSpec = computed(() => (activeScreen.value?.layout === 'modal' ? activeScreen.value.components[0] ?? null : null))

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && modalSpec.value) closeModal()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="min-h-screen">
    <NuxtRouteAnnouncer />
    <header class="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-700 dark:bg-slate-900/90">
      <div class="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2">
        <NuxtLink to="/" class="text-lg font-extrabold tracking-tight text-indigo-600 dark:text-indigo-300">{{ t('ui.appName') }}</NuxtLink>
        <span v-if="profile && route.path === '/'" class="hidden text-sm text-slate-500 sm:inline">{{ t('ui.hi', { name: profile.name }) }}</span>
        <div class="ml-auto flex items-center gap-2">
          <nav v-if="!isPin" class="hidden items-center gap-1 sm:flex" aria-label="Views">
            <NuxtLink
              to="/"
              class="btn !min-h-11 !px-3.5 text-sm"
              :class="route.path === '/' ? 'btn-primary' : 'btn-soft'"
            >
              🏠 {{ t('ui.nav.home') }}
            </NuxtLink>
            <NuxtLink
              to="/calendar"
              class="btn !min-h-11 !px-3.5 text-sm"
              :class="route.path === '/calendar' ? 'btn-primary' : 'btn-soft'"
            >
              📅 {{ t('ui.nav.calendar') }}
            </NuxtLink>
            <NuxtLink
              to="/exams"
              class="btn !min-h-11 !px-3.5 text-sm"
              :class="route.path === '/exams' ? 'btn-primary' : 'btn-soft'"
            >
              🎯 {{ t('ui.nav.exams') }}
            </NuxtLink>
            <NuxtLink
              to="/notes"
              class="btn !min-h-11 !px-3.5 text-sm"
              :class="route.path === '/notes' ? 'btn-primary' : 'btn-soft'"
            >
              📝 {{ t('ui.nav.notes') }}
            </NuxtLink>
          </nav>
          <span
            v-if="!isPin"
            class="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1.5 text-xs font-bold text-amber-800 sm:text-sm dark:bg-amber-900/40 dark:text-amber-200"
            :title="t('ui.streak')"
          >
            🔥 {{ t('ui.streakBadge', { count: streak }) }}
          </span>
          <NuxtLink
            v-if="!isPin"
            to="/profile"
            class="btn btn-soft hidden !min-h-11 !px-3.5 sm:inline-flex"
            :class="route.path === '/profile' ? '!bg-indigo-100 !text-indigo-800 dark:!bg-indigo-900/50 dark:!text-indigo-200' : ''"
            :aria-label="t('ui.profile.title')"
          >
            ⚙
          </NuxtLink>
          <button
            v-if="!isPin"
            type="button"
            class="btn btn-soft !min-h-11 !px-3.5 text-sm"
            :title="t('ui.logout.button')"
            :aria-label="t('ui.logout.button')"
            @click="logout"
          >
            <span aria-hidden="true">⇄</span>
            <span class="hidden md:inline">{{ t('ui.logout.short') }}</span>
          </button>
        </div>
      </div>
    </header>

    <main class="mx-auto max-w-6xl px-4 py-4 pb-36 sm:pb-28">
      <NuxtPage />
    </main>

    <nav
      v-if="!isPin"
      class="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur sm:hidden dark:border-slate-700 dark:bg-slate-900/95"
      aria-label="Mobile navigation"
    >
      <div class="mx-auto grid max-w-lg grid-cols-5 gap-1 px-2 py-1.5">
        <NuxtLink
          to="/"
          class="flex min-h-12 flex-col items-center justify-center rounded-2xl text-xs font-semibold transition"
          :class="route.path === '/' ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200' : 'text-slate-600 dark:text-slate-300'"
        >
          <span class="text-base leading-none">🏠</span>
          <span class="mt-0.5">{{ t('ui.nav.home') }}</span>
        </NuxtLink>
        <NuxtLink
          to="/calendar"
          class="flex min-h-12 flex-col items-center justify-center rounded-2xl text-xs font-semibold transition"
          :class="route.path === '/calendar' ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200' : 'text-slate-600 dark:text-slate-300'"
        >
          <span class="text-base leading-none">📅</span>
          <span class="mt-0.5">{{ t('ui.nav.calendar') }}</span>
        </NuxtLink>
        <NuxtLink
          to="/exams"
          class="flex min-h-12 flex-col items-center justify-center rounded-2xl text-xs font-semibold transition"
          :class="route.path === '/exams' ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200' : 'text-slate-600 dark:text-slate-300'"
        >
          <span class="text-base leading-none">🎯</span>
          <span class="mt-0.5">{{ t('ui.nav.exams') }}</span>
        </NuxtLink>
        <NuxtLink
          to="/notes"
          class="flex min-h-12 flex-col items-center justify-center rounded-2xl text-xs font-semibold transition"
          :class="route.path === '/notes' ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200' : 'text-slate-600 dark:text-slate-300'"
        >
          <span class="text-base leading-none">📝</span>
          <span class="mt-0.5">{{ t('ui.nav.notes') }}</span>
        </NuxtLink>
        <NuxtLink
          to="/profile"
          class="flex min-h-12 flex-col items-center justify-center rounded-2xl text-xs font-semibold transition"
          :class="route.path === '/profile' ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200' : 'text-slate-600 dark:text-slate-300'"
        >
          <span class="text-base leading-none">⚙</span>
          <span class="mt-0.5">{{ t('ui.nav.profile') }}</span>
        </NuxtLink>
      </div>
    </nav>

    <CornerAssistant v-if="!isPin" />

    <!-- Unified modal layout (05-layouts.md, 07-pages.md): works over any page -->
    <div
      v-if="modalSpec && !isPin"
      class="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-4 backdrop-blur-xs sm:items-center"
      @click.self="closeModal()"
    >
      <div
        class="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-white p-4 pt-12 shadow-2xl dark:bg-slate-900"
        role="dialog"
        aria-modal="true"
      >
        <button
          class="btn btn-soft absolute top-3 right-3 !min-h-9 !px-3 text-xs"
          type="button"
          :aria-label="t('ui.dismiss')"
          @click="closeModal()"
        >
          ✕
        </button>
        <component :is="MODAL_COMPONENTS[modalSpec.name]" v-bind="modalSpec.props" />
      </div>
    </div>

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
