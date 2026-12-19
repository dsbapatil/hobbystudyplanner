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

const NAV_ITEMS = [
  { to: '/', icon: '🏠', key: 'ui.nav.home' },
  { to: '/calendar', icon: '📅', key: 'ui.nav.calendar' },
  { to: '/exams', icon: '🎯', key: 'ui.nav.exams' },
  { to: '/notes', icon: '📝', key: 'ui.nav.notes' },
  { to: '/profile', icon: '⚙', key: 'ui.nav.profile' }
] as const

const { t } = useI18n()
const { streak, toast, profile, agentEnabled, activeScreen, closeModal, logout, engineThinking } = usePlanner()
const route = useRoute()

const modalSpec = computed(() => (activeScreen.value?.layout === 'modal' ? activeScreen.value.components[0] ?? null : null))
// The notebook gets nearly the whole screen: big writing space for kids.
const wideModal = computed(() => modalSpec.value?.name === 'TaskBookCard')
// A plan card shows its calendar next to the options.
const planModal = computed(() => modalSpec.value?.name === 'AgendaOptions')

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && modalSpec.value) closeModal()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="min-h-screen">
    <header class="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-700 dark:bg-slate-900/90">
      <div class="mx-auto flex max-w-[92rem] items-center gap-3 px-4 py-2">
        <NuxtLink to="/" class="text-lg font-extrabold tracking-tight text-indigo-600 dark:text-indigo-300">{{ t('ui.appName') }}</NuxtLink>
        <span v-if="profile && route.path === '/'" class="hidden text-sm text-slate-500 sm:inline">{{ t('ui.hi', { name: profile.name }) }}</span>
        <div class="ml-auto flex items-center gap-2">
          <nav class="hidden items-center gap-1 sm:flex" aria-label="Views">
            <NuxtLink
              v-for="item in NAV_ITEMS.slice(0, 4)"
              :key="item.to"
              :to="item.to"
              class="btn !min-h-11 !px-3.5 text-sm"
              :class="route.path === item.to ? 'btn-primary' : 'btn-soft'"
            >
              {{ item.icon }} {{ t(item.key) }}
            </NuxtLink>
          </nav>
          <span
            class="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1.5 text-xs font-bold text-amber-800 sm:text-sm dark:bg-amber-900/40 dark:text-amber-200"
            :title="t('ui.streak')"
          >
            🔥 {{ t('ui.streakBadge', { count: streak }) }}
          </span>
          <NuxtLink
            to="/profile"
            class="btn btn-soft hidden !min-h-11 !px-3.5 sm:inline-flex"
            :class="route.path === '/profile' ? '!bg-indigo-100 !text-indigo-800 dark:!bg-indigo-900/50 dark:!text-indigo-200' : ''"
            :aria-label="t('ui.profile.title')"
          >
            ⚙
          </NuxtLink>
          <button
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

    <!-- Wide, but ends before the Levi button in the bottom-right corner. -->
    <main class="mx-auto max-w-[92rem] px-4 py-4 pb-36 sm:pb-28">
      <slot />
    </main>

    <!-- Bottom navigation bar (phone-first) -->
    <nav
      class="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden dark:border-slate-700 dark:bg-slate-900/95"
      aria-label="Mobile navigation"
    >
      <div class="mx-auto grid max-w-lg grid-cols-5 gap-1 px-2 py-1.5">
        <NuxtLink
          v-for="item in NAV_ITEMS"
          :key="item.to"
          :to="item.to"
          class="flex min-h-12 flex-col items-center justify-center rounded-2xl text-xs font-semibold transition"
          :class="route.path === item.to ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200' : 'text-slate-600 dark:text-slate-300'"
        >
          <span class="text-base leading-none">{{ item.icon }}</span>
          <span class="mt-0.5">{{ t(item.key) }}</span>
        </NuxtLink>
      </div>
    </nav>

    <CornerAssistant v-if="agentEnabled" />

    <!-- The engine is checking a change the kid made: Levi says so, so a slow answer never looks like nothing happened. -->
    <Transition name="levi-pop">
      <div
        v-if="engineThinking"
        class="fixed bottom-24 right-3 z-40 flex max-w-[min(22rem,92vw)] items-end gap-2 sm:bottom-6 sm:right-6"
        role="status"
        aria-live="polite"
      >
        <span class="size-12 shrink-0"><ValMascot mood="thinking" /></span>
        <p class="flex flex-col gap-1 rounded-2xl rounded-bl-sm border border-indigo-100 bg-white px-4 py-3 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-800">
          <span class="font-semibold">{{ t('ui.engineThinking.title') }}</span>
          <span class="flex items-center gap-2 text-slate-600 dark:text-slate-300">
            <span class="flex shrink-0 items-center gap-1" aria-hidden="true">
              <span class="inline-block size-2 rounded-full bg-indigo-500 motion-safe:animate-bounce" />
              <span class="inline-block size-2 rounded-full bg-indigo-500 motion-safe:animate-bounce [animation-delay:150ms]" />
              <span class="inline-block size-2 rounded-full bg-indigo-500 motion-safe:animate-bounce [animation-delay:300ms]" />
            </span>
            {{ t('ui.engineThinking.body') }}
          </span>
        </p>
      </div>
    </Transition>

    <!-- Unified modal layout (05-layouts.md, 07-pages.md): works over any page -->
    <div
      v-if="modalSpec"
      class="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-2 backdrop-blur-xs sm:items-center sm:p-4"
      @click.self="closeModal()"
    >
      <div
        class="relative w-full overflow-y-auto rounded-3xl bg-white p-4 pt-14 shadow-2xl sm:p-6 sm:pt-14 dark:bg-slate-900"
        :class="wideModal ? 'max-h-[96vh] min-h-[85vh] max-w-7xl' : planModal ? 'max-h-[92vh] max-w-5xl' : 'max-h-[90vh] max-w-2xl'"
        role="dialog"
        aria-modal="true"
      >
        <button
          class="btn btn-soft absolute top-3 right-3 !min-h-11 !px-4 text-base"
          type="button"
          :aria-label="t('ui.dismiss')"
          @click="closeModal()"
        >
          ✕
        </button>
        <div class="modal-body">
          <component :is="MODAL_COMPONENTS[modalSpec.name]" v-bind="modalSpec.props" />
        </div>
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
