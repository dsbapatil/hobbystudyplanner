<script setup lang="ts">
import { dayInfo } from '#shared/utils/rules'

const { t } = useI18n()
const { snapshot, surface, setDayType } = usePlanner()
const { relativeDate } = useUiText()

const info = computed(() => (snapshot.value && surface.value ? dayInfo(surface.value.focusDate, snapshot.value) : null))
const busy = ref(false)

async function toggle() {
  if (!info.value) return
  busy.value = true
  await setDayType(info.value.date, info.value.dayType === 'vacation' ? 'school' : 'vacation')
  busy.value = false
}
</script>

<template>
  <section v-if="info" class="card">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="text-lg font-bold">{{ relativeDate(info.date) }}</h2>
        <p class="text-sm text-slate-500 dark:text-slate-400">{{ t(`ui.dayType.${info.dayType}`) }}</p>
      </div>
      <button class="btn btn-soft" :disabled="busy" @click="toggle">
        {{ info.dayType === 'vacation' ? t('ui.capacity.makeSchool') : t('ui.capacity.makeVacation') }}
      </button>
    </div>

    <div class="mt-3 flex items-center gap-2" :aria-label="t('ui.capacity.slots', { used: info.used, max: info.maxSlots })">
      <div
        v-for="n in info.maxSlots"
        :key="n"
        class="h-4 flex-1 rounded-full transition-colors duration-500"
        :class="n <= info.used ? (info.used > info.maxSlots ? 'bg-amber-500' : 'bg-indigo-500') : 'bg-slate-200 dark:bg-slate-700'"
      />
      <span class="w-14 text-right text-sm font-bold tabular-nums">{{ info.used }}/{{ info.maxSlots }}</span>
    </div>
    <p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
      {{ info.used > info.maxSlots ? t('ui.capacity.busy', { used: info.used, max: info.maxSlots }) : info.free > 0 ? t('ui.capacity.free', { count: info.free }) : t('ui.capacity.full') }}
    </p>
  </section>
</template>
